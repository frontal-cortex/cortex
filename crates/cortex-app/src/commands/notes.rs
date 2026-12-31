use crate::ctx::AppCtx;
use std::collections::BTreeMap;
use walkdir::WalkDir;

use crate::watcher;
use cortex_core::error::{AppError, Result};
use cortex_core::backlinks::{Backlink, Outlink};
use cortex_core::note::{self, Note, NoteEntry};
use cortex_core::rename::RenameReport;
use cortex_core::search::SearchHit;

// ── List / Read ──────────────────────────────────────────────────────────────
pub fn list_notes(ctx: &AppCtx) -> Result<Vec<NoteEntry>> {
    Ok(cortex_core::vault::list_notes(&ctx.vault_path()?))
}

/// The vault's tag tree with counts, nested by `/` — frontmatter and inline
/// `#tags` alike. Computed from the notes on every call; nothing is stored.
pub fn list_tags(ctx: &AppCtx) -> Result<Vec<cortex_core::tags::TagNode>> {
    Ok(cortex_core::vault::list_tags(&ctx.vault_path()?))
}
pub fn read_note(ctx: &AppCtx, path: String) -> Result<Note> {
    read_note_versioned(ctx, path).map(|(note, _)| note)
}

/// The version of a note that is not there. A writer that sends it as its base
/// is saying "only if nothing is at this path yet".
pub const ABSENT: &str = "absent";

/// The version of a note's file: a token that is the same exactly when the
/// bytes on disk are. Opaque to clients; they hand back what a read gave them.
pub fn version(content: Option<&[u8]>) -> String {
    use sha2::{Digest, Sha256};
    match content {
        Some(bytes) => hex::encode(Sha256::digest(bytes)),
        None => ABSENT.to_string(),
    }
}

/// A note and the version of the file it was read from, from one read.
pub fn read_note_versioned(ctx: &AppCtx, path: String) -> Result<(Note, String)> {
    let root = ctx.vault_path()?;
    let abs = root.join(&path);
    let content = std::fs::read_to_string(&abs)?;
    let version = version(Some(content.as_bytes()));
    Ok((note::parse_note(&path, &content)?, version))
}

/// Resolved target of a `![[note#section]]` transclusion.
#[derive(serde::Serialize)]
pub struct NoteRef {
    pub path: String,
    pub title: String,
    pub body: String,
    pub found: bool,
}

fn heading_level(line: &str) -> Option<(usize, String)> {
    let t = line.trim_start();
    if !t.starts_with('#') {
        return None;
    }
    let hashes = t.chars().take_while(|c| *c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    Some((hashes, t[hashes..].trim().to_string()))
}

/// Slice out a heading's section: from the matching heading to the next heading
/// of the same or higher level (exclusive).
fn extract_section(body: &str, section: &str) -> Option<String> {
    let target = section.to_lowercase();
    let lines: Vec<&str> = body.lines().collect();
    let (start, level) = lines.iter().enumerate().find_map(|(i, l)| {
        heading_level(l).and_then(|(lvl, text)| (text.to_lowercase() == target).then_some((i, lvl)))
    })?;
    let mut end = lines.len();
    for i in (start + 1)..lines.len() {
        if let Some((lvl, _)) = heading_level(lines[i]) {
            if lvl <= level {
                end = i;
                break;
            }
        }
    }
    Some(lines[start..end].join("\n"))
}

/// Resolve a wiki-style ref in any written form (`Note Title`, `path/to/note`,
/// `Note#Section`, `Note|alias`, `![[Note#Section]]`) to a note's body, for
/// inline transclusion. The target is parsed and resolved by cortex-core, so
/// the app, the CLI and the publisher all agree on which note a link means.
pub fn resolve_ref(ctx: &AppCtx, target: String) -> Result<NoteRef> {
    let root = ctx.vault_path()?;
    let link = note::parse_wiki_link(&target);
    let notes = cortex_core::vault::list_notes(&root);
    let Some(entry) = cortex_core::vault::resolve(&notes, &link.target) else {
        return Ok(NoteRef { path: String::new(), title: link.target, body: String::new(), found: false });
    };
    let content = std::fs::read_to_string(root.join(&entry.path))?;
    let parsed = note::parse_note(&entry.path, &content)?;
    let body = match &link.section {
        Some(s) => extract_section(&parsed.body, s).unwrap_or(parsed.body),
        None => parsed.body,
    };
    Ok(NoteRef { path: entry.path.clone(), title: entry.title.clone(), body, found: true })
}

// ── Write / Create / Delete ──────────────────────────────────────────────────
pub fn write_note(ctx: &AppCtx, path: String, note: Note) -> Result<()> {
    write_note_from(ctx, path, note, None).map(|_| ())
}

/// Write a note, and when `base` is given only if the file is still at that
/// version: the one the writer's edit was made from (see [`version`]). Returns
/// the version the file has afterwards.
///
/// The comparison and the write are one step for every writer that goes
/// through the command table, because the table runs this under the vault's
/// writer mutex (`AppCtx::organizer`). Refused with [`AppError::Conflict`], and
/// nothing written, when the file has changed, gone or appeared since. A
/// writer that gives no base writes as it always did.
pub fn write_note_from(ctx: &AppCtx, path: String, note: Note, base: Option<&str>) -> Result<String> {
    let root = ctx.vault_path()?;
    let abs = root.join(&path);
    let content = note::serialize_note(&note)?;

    if let Some(base) = base {
        let current = match std::fs::read(&abs) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        let now = version(current.as_deref());
        if now != base {
            // The same save sent again, after its answer was lost on the way
            // back: what it wanted written is what is there.
            if current.as_deref() == Some(content.as_bytes()) {
                return Ok(now);
            }
            return Err(AppError::Conflict(
                match (&current, base) {
                    (None, _) => "This note was moved or deleted after it was opened, so nothing was saved.",
                    (Some(_), ABSENT) => "There is already a note here, so nothing was saved.",
                    (Some(_), _) => "This note has changed since it was opened, so nothing was saved. Open it again and make the change there.",
                }
                .into(),
            ));
        }
    }

    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)?;
    }

    watcher::record_self_write(&ctx.self_writes, &path, &content);
    std::fs::write(&abs, &content)?;

    // Keep index in sync
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &abs, db);
    }

    Ok(version(Some(content.as_bytes())))
}
pub fn create_note(ctx: &AppCtx, path: String, title: String, created: String) -> Result<Note> {
    let root = ctx.vault_path()?;
    let abs = root.join(&path);

    if abs.exists() {
        return Err(AppError::Other(format!("Note already exists: {path}")));
    }
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let mut frontmatter: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    frontmatter.insert("title".into(), serde_json::Value::String(title));
    frontmatter.insert("type".into(), serde_json::Value::String("note".into()));
    frontmatter.insert("created".into(), serde_json::Value::String(created));
    frontmatter.insert("tags".into(), serde_json::Value::Array(vec![]));

    let note = Note { path: path.clone(), frontmatter, body: String::new() };
    let content = note::serialize_note(&note)?;
    watcher::record_self_write(&ctx.self_writes, &path, &content);
    std::fs::write(&abs, &content)?;

    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &abs, db);
    }

    Ok(note)
}

/// Create a new note from a template in `templates/`, substituting `{{key}}`
/// placeholders with the supplied values (date / time / title / uuid are
/// computed by the frontend, keeping this backend dependency-free). The result
/// is normalized through parse→serialize when the substituted frontmatter is
/// valid YAML, so the new note gets clean, sorted frontmatter.
pub fn create_note_from_template(ctx: &AppCtx, template: String, path: String, vars: std::collections::HashMap<String, String>) -> Result<Note> {
    let root = ctx.vault_path()?;
    let tpl_path = root.join("templates").join(&template);
    let mut content = std::fs::read_to_string(&tpl_path)
        .map_err(|_| AppError::Other(format!("Template not found: {template}")))?;

    for (k, v) in &vars {
        let needle = ["{{", k.as_str(), "}}"].concat();
        content = content.replace(&needle, v);
    }

    let abs = root.join(&path);
    if abs.exists() {
        return Err(AppError::Other(format!("Note already exists: {path}")));
    }
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let to_write = match note::parse_note(&path, &content) {
        Ok(n) => note::serialize_note(&n).unwrap_or_else(|_| content.clone()),
        Err(_) => content.clone(),
    };
    std::fs::write(&abs, &to_write)?;

    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &abs, db);
    }

    note::parse_note(&path, &to_write)
}
pub fn delete_note(ctx: &AppCtx, path: String) -> Result<()> {
    let root = ctx.vault_path()?;
    let abs = root.join(&path);
    if !abs.exists() {
        return Err(AppError::Other(format!("Note not found: {path}")));
    }

    // Soft-delete: move to `.trash/` instead of destroying. Restorable from the
    // Trash section, and committed so it syncs to other clones.
    crate::commands::trash::move_to_trash(&root, &path)?;

    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = db.remove_note(&path);
    }

    Ok(())
}

// ── Search ───────────────────────────────────────────────────────────────────

/// Full-text search with operators (`"phrase"`, `-word`, `OR`, `tag:`,
/// `type:`, `path:`); see `cortex_core::search`. Each hit carries a snippet.
pub fn search_notes(ctx: &AppCtx, query: String) -> Result<Vec<SearchHit>> {
    super::off_thread(move || {
        let guard = ctx.db.0.lock().unwrap();
        match guard.as_ref() {
            Some(db) => db.search(&query),
            None => Ok(vec![]),
        }
    })
}

// ── Folders ──────────────────────────────────────────────────────────────────
pub fn delete_folder(ctx: &AppCtx, path: String) -> Result<()> {
    let root = ctx.vault_path()?;

    // Preflight the entire folder before moving anything. Never recursively
    // remove files that arrived after the scan or cannot be restored as notes.
    let mut abs = root.clone();
    let mut parts = std::path::Path::new(&path).components();
    let invalid = || AppError::Other("Select a folder inside Notes or Templates.".into());
    let first = parts.next().ok_or_else(invalid)?;
    if !matches!(
        first.as_os_str().to_str(),
        Some("notes" | "templates" | "collections")
    ) || parts.next().is_none()
    {
        return Err(invalid());
    }
    for part in std::path::Path::new(&path).components() {
        let std::path::Component::Normal(name) = part else {
            return Err(invalid());
        };
        abs.push(name);
        if !abs.symlink_metadata()?.is_dir() {
            return Err(invalid());
        }
    }
    if root.join(".trash").is_symlink() {
        return Err(invalid());
    }
    let mut dirs = vec![];
    let mut files = vec![];
    for entry in WalkDir::new(&abs).contents_first(true) {
        let entry = entry.map_err(|e| AppError::Other(e.to_string()))?;
        if entry.file_type().is_dir() {
            dirs.push(entry.into_path());
        } else if entry.file_type().is_file() && entry.path().extension().is_some_and(|e| e == "md")
        {
            let rel = entry
                .path()
                .strip_prefix(&root)
                .map_err(|_| invalid())?
                .to_str()
                .ok_or_else(invalid)?
                .replace(std::path::MAIN_SEPARATOR, "/");
            cortex_core::note::parse_note(&rel, &std::fs::read_to_string(entry.path())?)?;
            files.push(rel);
        } else {
            return Err(AppError::Other(
                "Move attachments or links out of the folder before trashing its notes.".into(),
            ));
        }
    }
    for rel in files {
        cortex_core::trash::move_to_trash(&root, &rel)?;
    }
    for dir in dirs {
        std::fs::remove_dir(dir)?;
    }

    // Purge index entries for all notes that were inside this folder
    let prefix = if path.ends_with('/') {
        path.clone()
    } else {
        format!("{path}/")
    };
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = db.remove_notes_by_prefix(&prefix);
    }

    Ok(())
}

/// Rename a note to a new vault-relative path (can change directory and/or
/// filename) and, if `title` is given, retitle it. Every inbound link is
/// rewritten to follow, and the change is committed when auto-commit is on —
/// all in cortex-core (`rename::rename_note`), shared with `cortex mv`.
pub fn rename_note(ctx: &AppCtx, old_path: String, new_path: String, title: Option<String>) -> Result<RenameReport> {
    let root = ctx.vault_path()?;
    let guard = ctx.db.0.lock().unwrap();
    let db = guard.as_ref().ok_or(AppError::NoVault)?;
    let report = cortex_core::rename::rename_note(&root, db, &old_path, &new_path, title.as_deref())?;
    crate::personal::moves::record(ctx, &root, &old_path, &new_path)?;
    Ok(report)
}

/// The editor saves a title as it is typed; once the edit is final it calls
/// this so links written against the old title are pointed at the new one.
pub fn title_changed(ctx: &AppCtx, path: String, old_title: String, new_title: String) -> Result<RenameReport> {
    let root = ctx.vault_path()?;
    let guard = ctx.db.0.lock().unwrap();
    let db = guard.as_ref().ok_or(AppError::NoVault)?;
    cortex_core::rename::title_changed(&root, db, &path, &old_title, &new_title)
}

/// The note a `[[wiki link]]` (any written form) points at, resolved by
/// cortex-core the same way for the app, the CLI and the publisher.
pub fn resolve_note(ctx: &AppCtx, target: String) -> Result<Option<NoteEntry>> {
    let root = ctx.vault_path()?;
    let notes = cortex_core::vault::list_notes(&root);
    Ok(cortex_core::vault::resolve(&notes, &target).cloned())
}

/// Duplicate a note as a `<stem>-copy[-N].md` sibling, bumping its title so the
/// two are distinguishable. Returns the new vault-relative path.
pub fn duplicate_note(ctx: &AppCtx, path: String) -> Result<String> {
    let root = ctx.vault_path()?;
    let from_abs = root.join(&path);
    if !from_abs.is_file() {
        return Err(AppError::Other(format!("Not a file: {path}")));
    }
    let parent = from_abs.parent().ok_or_else(|| AppError::Other("Invalid path".into()))?;
    let stem = from_abs.file_stem().and_then(|s| s.to_str()).unwrap_or("note");

    // Find a free `<stem>-copy[-N].md` next to the original.
    let mut candidate = parent.join(format!("{stem}-copy.md"));
    let mut n = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{stem}-copy-{n}.md"));
        n += 1;
    }
    let new_rel = candidate.strip_prefix(&root).unwrap().to_string_lossy().to_string();

    let content = std::fs::read_to_string(&from_abs)?;
    let mut dup = note::parse_note(&new_rel, &content)?;
    if let Some(t) = dup.frontmatter.get("title").and_then(|v| v.as_str()) {
        dup.frontmatter.insert("title".into(), serde_json::Value::String(format!("{t} copy")));
    }
    std::fs::write(&candidate, note::serialize_note(&dup)?)?;

    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &candidate, db);
    }
    Ok(new_rel)
}

/// Reveal a note in the OS file manager (Finder / Explorer / file manager).
pub fn reveal_path(ctx: &AppCtx, path: String) -> Result<()> {
    let root = ctx.vault_path()?;
    let abs = root.join(&path);
    if !abs.exists() {
        return Err(AppError::Other(format!("Path not found: {path}")));
    }
    #[cfg(target_os = "macos")]
    { std::process::Command::new("open").arg("-R").arg(&abs).spawn()?; }
    #[cfg(target_os = "windows")]
    { std::process::Command::new("explorer").arg(format!("/select,{}", abs.display())).spawn()?; }
    #[cfg(all(unix, not(target_os = "macos")))]
    { std::process::Command::new("xdg-open").arg(abs.parent().unwrap_or(&abs)).spawn()?; }
    Ok(())
}

/// Move a note to a different folder, keeping the same filename. Inbound
/// links follow (see `rename_note`). Returns the new vault-relative path.
pub fn move_note(ctx: &AppCtx, from_path: String, to_dir: String) -> Result<String> {
    let root = ctx.vault_path()?;
    let filename = std::path::Path::new(&from_path)
        .file_name()
        .and_then(|f| f.to_str())
        .ok_or_else(|| AppError::Other("Invalid source path".into()))?;
    let to_dir_clean = to_dir.trim_end_matches('/');
    let new_path = if to_dir_clean.is_empty() { filename.to_string() } else { format!("{to_dir_clean}/{filename}") };
    if root.join(&new_path).exists() {
        return Err(AppError::Other(format!("A note with this name already exists in {to_dir_clean}")));
    }
    let guard = ctx.db.0.lock().unwrap();
    let db = guard.as_ref().ok_or(AppError::NoVault)?;
    cortex_core::rename::rename_note(&root, db, &from_path, &new_path, None)?;
    crate::personal::moves::record(ctx, &root, &from_path, &new_path)?;
    Ok(new_path)
}

// ── Convert between a checklist note and a database ─────────────────────────────
//
// A todo list (a note of `- [ ]` / `- [x]` / bullet lines) and a database (a
// `collections/<name>/` folder of row-notes) hold the same information in two
// shapes. These commands transform one into the other; the frontend handles
// removing the source (trash the note / delete the folder) so the destructive
// step keeps its existing confirmation + recovery path.

#[derive(serde::Deserialize)]
pub struct TodoItem {
    text: String,
    done: bool,
}

/// Pull checklist items out of markdown: `- [ ]` / `- [x]` checkboxes (with their
/// checked state) and plain `-`/`*` bullets (unchecked).
fn parse_todo_items(body: &str) -> Vec<TodoItem> {
    let mut items = Vec::new();
    for line in body.lines() {
        let t = line.trim_start();
        let checkbox = t.strip_prefix("- [").or_else(|| t.strip_prefix("* ["));
        if let Some(rest) = checkbox {
            let b = rest.as_bytes();
            if b.len() >= 2 && b[1] == b']' {
                let text = rest[2..].trim().to_string();
                if !text.is_empty() {
                    items.push(TodoItem { text, done: b[0] == b'x' || b[0] == b'X' });
                }
                continue;
            }
        }
        for p in ["- ", "* "] {
            if let Some(text) = t.strip_prefix(p) {
                let text = text.trim();
                if !text.is_empty() {
                    items.push(TodoItem { text: text.to_string(), done: false });
                }
                break;
            }
        }
    }
    items
}

fn slugify(s: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for c in s.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let s = out.trim_matches('-').to_string();
    if s.is_empty() { "untitled".into() } else { s }
}

/// `notes/<base>[-N].md` that doesn't exist yet.
fn unique_note_path(root: &std::path::Path, base: &str) -> String {
    let mut name = base.to_string();
    let mut n = 2;
    while root.join("notes").join(format!("{name}.md")).exists() {
        name = format!("{base}-{n}");
        n += 1;
    }
    format!("notes/{name}.md")
}

/// Create a `collections/<slug>/` database from a title + items: a board (grouped
/// by status) + table index, plus one row-note per item. Returns the collection
/// directory name (slug). Shared by both "convert note" and "convert selection".
fn build_database(ctx: &AppCtx, root: &std::path::Path, title: &str, items: &[TodoItem], date: &str) -> Result<String> {
    // Unique collection directory.
    let base = slugify(title);
    let (mut dir_name, mut n) = (base.clone(), 2);
    while root.join("collections").join(&dir_name).exists() {
        dir_name = format!("{base}-{n}");
        n += 1;
    }
    let dir = root.join("collections").join(&dir_name);
    std::fs::create_dir_all(&dir)?;

    let reindex = |abs: &std::path::Path| {
        if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
            let _ = cortex_core::index::index_file(root, abs, db);
        }
    };

    // Database index: a board grouped by status + a table.
    let index_rel = format!("collections/{dir_name}/_index.md");
    let mut fm: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    fm.insert("type".into(), serde_json::json!("database"));
    fm.insert("title".into(), serde_json::json!(title));
    fm.insert("icon".into(), serde_json::json!("✅"));
    fm.insert("views".into(), serde_json::json!([
        { "name": "Board", "type": "board", "group": "status" },
        { "name": "Table", "type": "table" },
    ]));
    let index_abs = dir.join("_index.md");
    std::fs::write(&index_abs, note::serialize_note(&Note { path: index_rel, frontmatter: fm, body: String::new() })?)?;
    reindex(&index_abs);

    // One row-note per item.
    for (i, item) in items.iter().enumerate() {
        let base = slugify(&item.text);
        let base = if base == "untitled" { format!("row-{}", i + 1) } else { base };
        let (mut id, mut m) = (base.clone(), 2);
        while dir.join(format!("{id}.md")).exists() {
            id = format!("{base}-{m}");
            m += 1;
        }
        let mut rfm: BTreeMap<String, serde_json::Value> = BTreeMap::new();
        rfm.insert("title".into(), serde_json::json!(item.text));
        rfm.insert("status".into(), serde_json::json!(if item.done { "done" } else { "todo" }));
        rfm.insert("type".into(), serde_json::json!("task"));
        rfm.insert("created".into(), serde_json::json!(date));
        let row_abs = dir.join(format!("{id}.md"));
        std::fs::write(&row_abs, note::serialize_note(&Note {
            path: format!("collections/{dir_name}/{id}.md"),
            frontmatter: rfm,
            body: String::new(),
        })?)?;
        reindex(&row_abs);
    }

    // Give the database a Status property with categories, so status renders as
    // colored chips immediately and the board groups by it sensibly.
    let schema = cortex_core::schema::TypeSchema {
        description: None,
            properties: vec![cortex_core::schema::PropertyDef {
            name: "status".into(),
            ty: cortex_core::schema::PropType::Status,
            options: vec![
                cortex_core::schema::SelectOption { name: "todo".into(), color: "gray".into() },
                cortex_core::schema::SelectOption { name: "in-progress".into(), color: "blue".into() },
                cortex_core::schema::SelectOption { name: "done".into(), color: "green".into() },
            ],
            ..Default::default()
        }],
    };
    let _ = cortex_core::schema::save(root, &dir_name, &schema);

    Ok(dir_name)
}

/// Turn a whole checklist note into a database. Returns the new index path; the
/// source note is untouched (the caller trashes it).
pub fn convert_note_to_database(ctx: &AppCtx, path: String, date: String) -> Result<String> {
    let root = ctx.vault_path()?;
    let content = std::fs::read_to_string(root.join(&path))?;
    let note = note::parse_note(&path, &content)?;
    let title = note::infer_title(&note);
    let items = parse_todo_items(&note.body);
    let dir_name = build_database(ctx, &root, &title, &items, &date)?;
    Ok(format!("collections/{dir_name}/_index.md"))
}

/// Create a database from explicit items (a selection of blocks in the editor),
/// to embed inline. Returns the collection directory name (the view `source` is
/// `collections/<name>`).
pub fn create_database_from_items(ctx: &AppCtx, name: String, items: Vec<TodoItem>, date: String) -> Result<String> {
    let root = ctx.vault_path()?;
    let title = if name.trim().is_empty() { "Tasks".to_string() } else { name };
    build_database(ctx, &root, &title, &items, &date)
}

/// Turn a database into a checklist note: each row becomes a `- [ ]`/`- [x]`
/// line (checked when its status is "done"), ordered by created then title.
/// Returns the new note path. The source collection is untouched (the caller
/// deletes it after confirming).
pub fn convert_database_to_note(ctx: &AppCtx, name: String) -> Result<String> {
    let root = ctx.vault_path()?;
    let dir = root.join("collections").join(&name);
    if !dir.is_dir() {
        return Err(AppError::Other(format!("Not a database: {name}")));
    }

    let mut title = name.clone();
    if let Ok(c) = std::fs::read_to_string(dir.join("_index.md")) {
        if let Ok(idx) = note::parse_note("_index.md", &c) {
            if let Some(t) = idx.frontmatter.get("title").and_then(|v| v.as_str()) {
                title = t.to_string();
            }
        }
    }

    let mut rows: Vec<(String, String, bool)> = Vec::new();
    for entry in std::fs::read_dir(&dir)?.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("md") {
            continue;
        }
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        if stem.starts_with('_') {
            continue;
        }
        let Ok(c) = std::fs::read_to_string(&p) else { continue };
        let Ok(n) = note::parse_note(stem, &c) else { continue };
        let rtitle = n.frontmatter.get("title").and_then(|v| v.as_str()).map(str::to_string).unwrap_or_else(|| stem.to_string());
        let status = n.frontmatter.get("status").and_then(|v| v.as_str()).unwrap_or("");
        let created = n.frontmatter.get("created").and_then(|v| v.as_str()).unwrap_or("").to_string();
        rows.push((created, rtitle, status.eq_ignore_ascii_case("done")));
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));

    let mut body = String::new();
    for (_, t, done) in &rows {
        body.push_str(&format!("- [{}] {}\n", if *done { "x" } else { " " }, t));
    }

    let note_rel = unique_note_path(&root, &slugify(&title));
    let abs = root.join(&note_rel);
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut fm: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    fm.insert("title".into(), serde_json::json!(title));
    std::fs::write(&abs, note::serialize_note(&Note { path: note_rel.clone(), frontmatter: fm, body })?)?;
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &abs, db);
    }
    Ok(note_rel)
}
pub fn create_folder(ctx: &AppCtx, path: String) -> Result<()> {
    let root = ctx.vault_path()?;

    // Guard against path traversal and system directories
    if path.contains("..") || path.starts_with('/') || path.starts_with('\\') {
        return Err(AppError::Other("Invalid folder path".into()));
    }
    let first = path.split('/').next().unwrap_or("");
    if matches!(first, ".git" | ".brain") {
        return Err(AppError::Other("Cannot create folders in system directories".into()));
    }

    let abs = root.join(&path);
    std::fs::create_dir_all(&abs)?;

    // .gitkeep so git tracks the otherwise-empty directory
    let gitkeep = abs.join(".gitkeep");
    if !gitkeep.exists() {
        std::fs::write(gitkeep, "")?;
    }

    Ok(())
}

/// Return all subdirectory paths under `notes/`, relative to vault root,
/// with a trailing slash. Used by the frontend to show empty directories.
pub fn list_vault_dirs(ctx: &AppCtx) -> Result<Vec<String>> {
    let root = ctx.vault_path()?;
    let notes_root = root.join("notes");

    if !notes_root.exists() {
        return Ok(vec![]);
    }

    let mut dirs = Vec::new();
    for entry in WalkDir::new(&notes_root)
        .min_depth(1)
        .into_iter()
        // Skip hidden directories (.git, .brain, .DS_Store dirs, etc.) and never
        // descend into them — a nested repo would otherwise flood the tree.
        .filter_entry(|e| {
            e.file_name()
                .to_str()
                .map(|name| !name.starts_with('.'))
                .unwrap_or(false)
        })
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_dir())
    {
        if let Ok(rel) = entry.path().strip_prefix(&root) {
            let mut path = rel.to_string_lossy().replace('\\', "/");
            if !path.ends_with('/') {
                path.push('/');
            }
            dirs.push(path);
        }
    }

    dirs.sort();
    Ok(dirs)
}

// ── Assets ───────────────────────────────────────────────────────────────────

/// Save a binary asset (image, file) to vault/assets/ and return the relative path.
/// `data_base64` is the file content as a standard base64 string.
pub fn save_asset(ctx: &AppCtx, name: String, data_base64: String) -> Result<String> {
    use base64::{Engine as _, engine::general_purpose};

    let data = general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| AppError::Other(format!("base64 decode: {e}")))?;

    let root = ctx.vault_path()?;
    let assets_dir = root.join("assets");
    std::fs::create_dir_all(&assets_dir)?;

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let ext = std::path::Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png");

    let stem = std::path::Path::new(&name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");

    let clean_stem: String = stem
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();

    let filename = format!("{clean_stem}-{ts}.{ext}");
    std::fs::write(assets_dir.join(&filename), data)?;

    Ok(format!("assets/{filename}"))
}

/// Read an asset from vault/assets/ and return it as a base64 data URI with
/// the MIME type its extension implies (`cortex_core::assets::mime_for_path`).
/// `rel_path` is like `assets/image-1234.png` or `assets/clip-1234.mp4`.
pub fn read_asset(ctx: &AppCtx, rel_path: String) -> Result<String> {
    use base64::{Engine as _, engine::general_purpose};

    let root = ctx.vault_path()?;
    let abs = root.join(&rel_path);

    if !abs.exists() {
        return Err(AppError::Other(format!("Asset not found: {rel_path}")));
    }
    // A `cover:` value comes from frontmatter — possibly a pack's seed row. It
    // may point anywhere inside the vault, never outside it (no `..`, no symlink out).
    let (real, real_root) = (abs.canonicalize()?, root.canonicalize()?);
    if !real.starts_with(&real_root) {
        return Err(AppError::Other(format!("Asset is outside the vault: {rel_path}")));
    }

    let data = std::fs::read(&real)?;
    let b64 = general_purpose::STANDARD.encode(&data);

    // The label matters: the editor hands this URI to an <img>, <video> or
    // <audio> element, and WebKit trusts the type over the bytes.
    let mime = cortex_core::assets::mime_for_path(&rel_path);

    Ok(format!("data:{mime};base64,{b64}"))
}

// ── Graph ─────────────────────────────────────────────────────────────────────
pub fn get_all_links(ctx: &AppCtx) -> Result<Vec<(String, String)>> {
    let guard = ctx.db.0.lock().unwrap();
    match guard.as_ref() {
        Some(db) => db.get_all_links(),
        None => Ok(vec![]),
    }
}

/// Every edge in the vault with what made it: "link" for a `[[wiki link]]` in
/// a body, "relation" for a relation property pointing at another row. The
/// graph draws both, and can show one without the other.
pub fn get_link_graph(ctx: &AppCtx) -> Result<Vec<(String, String, String)>> {
    let guard = ctx.db.0.lock().unwrap();
    match guard.as_ref() {
        Some(db) => db.get_all_links_kinded(),
        None => Ok(vec![]),
    }
}

// ── Backlinks ────────────────────────────────────────────────────────────────
/// Notes linking here, each with the body lines the links sit on.
pub fn get_backlinks(ctx: &AppCtx, path: String) -> Result<Vec<Backlink>> {
    let guard = ctx.db.0.lock().unwrap();
    match guard.as_ref() {
        Some(db) => cortex_core::backlinks::backlinks(db, &path),
        None => Ok(vec![]),
    }
}

/// The links this note writes, each resolved to where it lands; a link with
/// no `path` names a note that does not exist yet.
pub fn get_outgoing_links(ctx: &AppCtx, path: String) -> Result<Vec<Outlink>> {
    let guard = ctx.db.0.lock().unwrap();
    match guard.as_ref() {
        Some(db) => cortex_core::backlinks::outgoing(db, &path),
        None => Ok(vec![]),
    }
}

/// Notes that name this one in plain text without a `[[link]]`, with the
/// lines the mentions are on.
pub fn get_unlinked_mentions(ctx: &AppCtx, path: String) -> Result<Vec<Backlink>> {
    let guard = ctx.db.0.lock().unwrap();
    match guard.as_ref() {
        Some(db) => cortex_core::backlinks::unlinked_mentions(db, &path),
        None => Ok(vec![]),
    }
}

/// Turn every plain-text mention of `path`'s title inside `source` into a
/// `[[link]]`. Writes `source` the way a save does (recorded for the watcher,
/// reindexed); returns how many mentions were linked.
pub fn link_mentions(ctx: &AppCtx, source: String, path: String) -> Result<usize> {
    let root = ctx.vault_path()?;
    let title = {
        let guard = ctx.db.0.lock().unwrap();
        guard.as_ref().and_then(|db| db.title_of(&path).ok().flatten())
    }
    .filter(|t| !t.trim().is_empty())
    .unwrap_or_else(|| cortex_core::vault::stem(&path).to_string());

    let abs = root.join(&source);
    let mut note = note::parse_note(&source, &std::fs::read_to_string(&abs)?)?;
    let (body, linked) = cortex_core::backlinks::link_mentions(&note.body, &title);
    if linked == 0 {
        return Ok(0);
    }
    note.body = body;
    let content = note::serialize_note(&note)?;
    watcher::record_self_write(&ctx.self_writes, &source, &content);
    std::fs::write(&abs, &content)?;
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &abs, db);
    }
    Ok(linked)
}

// ── Templates ────────────────────────────────────────────────────────────────
pub fn list_templates(ctx: &AppCtx) -> Result<Vec<String>> {
    let root = ctx.vault_path()?;
    let templates_dir = root.join("templates");
    if !templates_dir.exists() {
        return Ok(vec![]);
    }
    let names = std::fs::read_dir(templates_dir)?
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.path().extension().and_then(|s| s.to_str()) == Some("md")
        })
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .collect();
    Ok(names)
}

/// Read a template file by name (e.g. "daily.md") and return its raw content.
/// Returns None if the template doesn't exist — the frontend falls back gracefully.
pub fn read_template(ctx: &AppCtx, name: String) -> Result<Option<String>> {
    let root = ctx.vault_path()?;
    let path = root.join("templates").join(&name);
    if !path.exists() {
        return Ok(None);
    }
    let content = std::fs::read_to_string(path)?;
    Ok(Some(content))
}

#[cfg(test)]
mod tests {
    use super::{extract_section, heading_level, parse_todo_items, slugify};

    #[test]
    fn parse_todo_items_reads_checkboxes_and_bullets() {
        let body = "# Groceries\n\n- [ ] Milk\n- [x] Eggs\n* [X] Bread\n- Plain bullet\nnot an item\n";
        let items = parse_todo_items(body);
        let got: Vec<(&str, bool)> = items.iter().map(|i| (i.text.as_str(), i.done)).collect();
        assert_eq!(got, vec![
            ("Milk", false),
            ("Eggs", true),
            ("Bread", true),
            ("Plain bullet", false),
        ]);
    }

    #[test]
    fn slugify_is_filesystem_safe() {
        assert_eq!(slugify("Grita's To-Do!"), "grita-s-to-do");
        assert_eq!(slugify("  "), "untitled");
        assert_eq!(slugify("Café ☕ Plan"), "caf-plan");
    }

    #[test]
    fn heading_level_parses_atx() {
        assert_eq!(heading_level("## Tasks"), Some((2, "Tasks".to_string())));
        assert_eq!(heading_level("   # Title  "), Some((1, "Title".to_string())));
        assert_eq!(heading_level("not a heading"), None);
        assert_eq!(heading_level("####### too deep"), None);
    }

    #[test]
    fn extract_section_slices_to_next_same_or_higher_heading() {
        let body = "# Top\nintro\n\n## Tasks\n- a\n- b\n\n### Sub\nx\n\n## Done\ny";
        let sect = extract_section(body, "Tasks").unwrap();
        // Includes its own heading, its body, and the deeper ### Sub, but stops
        // at the next `## Done` (same level).
        assert!(sect.contains("## Tasks"));
        assert!(sect.contains("- a"));
        assert!(sect.contains("### Sub"));
        assert!(!sect.contains("## Done"));
        assert!(!sect.contains("# Top"));

        // Case-insensitive match; missing section returns None.
        assert!(extract_section(body, "tasks").is_some());
        assert!(extract_section(body, "Nope").is_none());
    }
}


#[test]
fn trash_folder_preserves_uncommitted_nested_notes() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let ctx = AppCtx::new(Default::default());
    *ctx.vault.0.lock().unwrap() = Some(tmp.path().into());
    let folder = tmp.path().join("notes/old/sub");
    std::fs::create_dir_all(&folder)?;
    let file = folder.join("draft.md");
    std::fs::write(&file, "draft")?;
    std::fs::write(folder.join("image.png"), "asset")?;
    assert!(delete_folder(&ctx, "notes/old/".into()).is_err());
    assert!(file.exists());
    std::fs::remove_file(folder.join("image.png"))?;
    delete_folder(&ctx, "notes/old/".into())?;
    assert!(!file.exists());
    let entries = super::trash::list_trash(&ctx)?;
    super::trash::restore_trashed(&ctx, entries[0].id.clone())?;
    assert_eq!(std::fs::read_to_string(file)?, "draft");
    Ok(())
}
