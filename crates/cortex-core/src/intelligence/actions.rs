use super::{
    organizer::{err, hash, words, Corpus, Doc},
    proposals::{self, Author, Edits, Receipt},
};
use crate::{
    backlinks, comments,
    error::Result,
    git,
    note::{self, Note},
    vault,
};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::Path};

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct Action {
    pub kind: String,
    pub source: String,
    pub revision: String,
    pub quote: String,
    pub title: String,
    pub target: String,
    pub project: String,
    pub person: String,
    pub tags: Vec<String>,
    pub due: Option<NaiveDate>,
    pub date: Option<NaiveDate>,
    pub capture_id: String,
    pub anchor: String,
    pub body: String,
    pub related: BTreeMap<String, String>,
    pub folder: String,
}
fn link(d: &Doc) -> String {
    format!(
        "[[{}|{}]]",
        d.info.path.trim_end_matches(".md"),
        d.info.title.replace(['|', ']', '[', '\n', '\r'], " ")
    )
}
fn named<'a>(c: &'a Corpus, key: &str, sources: &mut BTreeMap<String, String>) -> Result<&'a Doc> {
    let d = c.get(key)?;
    if d.info.path.contains(['|', ']', '[', '#', '\n']) {
        return Err(err("Unsupported link path"));
    }
    sources.insert(key.into(), d.info.revision.clone());
    Ok(d)
}
fn add(edits: &mut Edits, path: &str, data: Option<String>) -> Result<()> {
    if edits.insert(path.to_owned(), data).is_some() {
        return Err(err("Conflicting edits in the same batch"));
    }
    Ok(())
}
fn rewrite_property(
    value: &mut serde_json::Value,
    keys: &[&str],
    dest: &str,
    relation: Option<&str>,
) {
    use serde_json::Value;
    match value {
        Value::Array(values) => {
            for v in values {
                rewrite_property(v, keys, dest, relation);
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                rewrite_property(v, keys, dest, None);
            }
        }
        Value::String(s) => {
            if let Some(title) = relation {
                if keys.contains(&s.as_str()) {
                    *s = title.to_owned();
                    return;
                }
            }
            for key in keys {
                *s = note::rewrite_wiki_links(s, key, dest.trim_end_matches(".md")).0;
            }
        }
        _ => (),
    }
}
fn move_note(
    root: &Path,
    c: &Corpus,
    d: &Doc,
    a: &Action,
    edits: &mut Edits,
    sources: &mut BTreeMap<String, String>,
) -> Result<()> {
    if !d.info.path.starts_with("notes/") || c.skipped > 0 {
        return Err(err(
            "Move regular notes only, after resolving unreadable sources",
        ));
    }
    // A changed inbound reference invalidates a planned move.
    for doc in c.docs.values() {
        sources.insert(doc.info.path.clone(), doc.info.revision.clone());
    }
    let old = &d.info.path;
    if old.starts_with("notes/archive/") && a.kind != "rename" {
        return Err(err("Already archived"));
    }
    let new = if a.kind == "archive" || a.kind == "consolidate" {
        format!("notes/archive/{}", old.trim_start_matches("notes/"))
    } else {
        format!(
            "{}/{}.md",
            a.folder.trim_end_matches('/'),
            git::slugify(&a.title)
        )
    };
    if !new.starts_with("notes/")
        || new == *old
        || root.join(&new).try_exists()?
        || git::slugify(&a.title).is_empty()
    {
        return Err(err("Choose an unused note name and folder under notes/"));
    }
    let target = if a.kind == "consolidate" {
        named(c, &a.target, sources)?
    } else {
        d
    };
    if a.kind == "consolidate" && (a.target == *old || !a.target.starts_with("notes/")) {
        return Err(err("Choose another regular note"));
    }
    let dest = if a.kind == "consolidate" {
        &a.target
    } else {
        &new
    };
    let mut keys = vec![old.as_str(), old.trim_end_matches(".md")];
    for key in [vault::stem(old), &d.info.title] {
        if matches!(c.resolve(key).as_slice(),[m] if m.info.path==*old) {
            keys.push(key)
        }
    }
    for other in c.docs.values() {
        let mut body = other.note.body.clone();
        for key in &keys {
            body = note::rewrite_wiki_links(&body, key, dest.trim_end_matches(".md")).0
        }
        let mut moved = other.note.clone();
        for (name, value) in &mut moved.frontmatter {
            let relation =
                matches!(name.as_str(), "person" | "project").then_some(if a.kind == "rename" {
                    a.title.as_str()
                } else {
                    target.info.title.as_str()
                });
            rewrite_property(value, &keys, dest, relation);
        }
        if other.info.path == *old {
            moved.body = body;
            if a.kind == "rename" {
                moved
                    .frontmatter
                    .insert("title".into(), a.title.clone().into());
            } else {
                moved.frontmatter.insert("status".into(), "archived".into());
            }
            add(edits, old, None)?;
            add(edits, &new, Some(note::serialize_note(&moved)?))?;
        } else {
            if a.kind == "consolidate" && other.info.path == target.info.path {
                body.push_str(&format!(
                    "\n\n## From [[{}]]\n\n{}",
                    new.trim_end_matches(".md"),
                    d.note.body
                ));
            }
            if moved.frontmatter != other.note.frontmatter {
                moved.body = body;
                add(edits, &other.info.path, Some(note::serialize_note(&moved)?))?;
            } else if body != other.note.body {
                add(edits, &other.info.path, Some(replace_body(other, &body)?))?;
            }
        }
    }
    let side = comments::sidecar_path(old);
    if root.join(&side).try_exists()? {
        if !c.scope.allows(Path::new(&side)) || !root.join(&side).symlink_metadata()?.is_file() {
            return Err(err("Comment sidecar unavailable"));
        }
        let next = comments::sidecar_path(&new);
        if root.join(&next).try_exists()? {
            return Err(err("Comment destination exists"));
        }
        add(edits, &side, None)?;
        add(edits, &next, Some(fs::read_to_string(root.join(side))?))?;
    }
    Ok(())
}
fn replace_body(d: &Doc, body: &str) -> Result<String> {
    Ok(format!(
        "{}{body}",
        d.raw
            .strip_suffix(&d.note.body)
            .ok_or_else(|| err("Cannot locate note body"))?
    ))
}
fn generate(
    root: &Path,
    c: &Corpus,
    a: &Action,
    edits: &mut Edits,
    sources: &mut BTreeMap<String, String>,
) -> Result<()> {
    for (p, r) in &a.related {
        if named(c, p, sources)?.info.revision != *r {
            return Err(err("Related evidence changed"));
        }
    }
    if a.title.contains(['\n', '\r', '\0']) || a.title.len() > 512 || a.body.len() > 65536 {
        return Err(err("Invalid title or oversized draft"));
    }
    let d = if a.kind == "starter" {
        None
    } else {
        let d = named(c, &a.source, sources)?;
        if d.info.revision != a.revision || !d.note.body.contains(&a.quote) {
            return Err(err("Evidence changed. Refresh first."));
        }
        Some(d)
    };
    if let Some(d) = d {
        match a.kind.as_str() {
            "archive" | "rename" | "consolidate" => {
                return move_note(root, c, d, a, edits, sources)
            }
            "link" => {
                let t = named(c, &a.target, sources)?;
                if d.info.path == t.info.path {
                    return Err(err("Cannot link a note to itself"));
                }
                let text = if !a.quote.is_empty()
                    && d.note.body.matches(&a.quote).count() == 1
                    && c.resolve(&t.info.title).len() == 1
                {
                    let (changed, n) = backlinks::link_mentions(&a.quote, &t.info.title);
                    if n == 0 {
                        return Err(err("No plain mention to link"));
                    }
                    d.note.body.replacen(&a.quote, &changed, 1)
                } else {
                    format!("{}\n\nRelated · {}\n", d.note.body.trim_end(), link(t))
                };
                return add(edits, &a.source, Some(replace_body(d, &text)?));
            }
            "context" => {
                if a.body.trim().is_empty() {
                    return Err(err("Write the proposed context change"));
                }
                return add(
                    edits,
                    &a.source,
                    Some(format!("{}\n\n{}\n", d.raw.trim_end(), a.body)),
                );
            }
            _ => (),
        }
    }
    let task = matches!(a.kind.as_str(), "task" | "promise" | "waiting" | "revisit");
    let slug = git::slugify(&a.title);
    if slug.is_empty() {
        return Err(err("Enter a title"));
    }
    let mut fm = BTreeMap::new();
    fm.insert("title".into(), a.title.trim().into());
    fm.insert("type".into(), if task { "task" } else { &a.kind }.into());
    if let Some(day) = a.date {
        fm.insert("created".into(), day.to_string().into());
    }
    if !a.tags.is_empty() {
        fm.insert("tags".into(), serde_json::json!(a.tags));
    }
    let mut body = a.body.trim().to_owned();
    if let Some(d) = d {
        if !a.quote.is_empty() {
            for line in a.quote.lines() {
                body.push_str(&format!("\n> {line}"))
            }
        }
        body.push_str(&format!("\n\nSource · {}\n", link(d)));
    }
    for p in a.related.keys() {
        if p != &a.source {
            body.push_str(&format!("- {}\n", link(c.get(p)?)));
        }
    }
    for (name, p) in [("person", &a.person), ("project", &a.project)] {
        if !p.is_empty() {
            let other = named(c, p, sources)?;
            fm.insert(name.into(), other.info.title.clone().into());
            body.push_str(&format!("\n{name} · {}\n", link(other)));
        }
    }
    if !a.capture_id.is_empty() {
        let cap = super::organizer::lookup(c, &a.source, &a.anchor)?;
        if !cap.quote.contains(&a.quote)
            || hash(&format!("{}|{}", cap.id, words(&a.quote))) != a.capture_id
        {
            return Err(err("Candidate and evidence differ"));
        }
        fm.insert("capture_anchor".into(), a.anchor.clone().into());
        let evidence = super::organizer::evidence_key(&a.source, &a.quote);
        fm.insert("capture_evidence".into(), evidence.clone().into());
        if a.quote.is_empty()
            || c.docs.values().any(|d| {
                super::field(&d.note, "capture_id") == a.capture_id
                    || super::field(&d.note, "capture_evidence") == evidence
            })
        {
            return Err(err("This capture was already filed or lacks evidence"));
        }
        fm.insert("capture_id".into(), a.capture_id.clone().into());
    }
    let folder = if task {
        if c.docs.values().any(|d| {
            d.info.kind == "task"
                && !super::organizer::closed(&d.info.status)
                && words(&d.info.title) == words(&a.title)
        }) {
            return Err(err("A matching task already exists"));
        }
        let pack = c.scope.allows(Path::new("collections/tasks"))
            && (root.join("collections/tasks/_index.md").is_file()
                || c.destination() == "collections/tasks");
        let default_mapping = super::Mapping::default();
        let m = if pack {
            &c.scope.collections["tasks"]
        } else {
            &default_mapping
        };
        let waiting = a.kind == "waiting";
        fm.insert(
            m.status.clone(),
            if waiting { m.waiting.as_str() } else { "todo" }.into(),
        );
        fm.insert("commitment".into(), a.kind.clone().into());
        if let Some(due) = a.due {
            let key = if waiting {
                m.follow_up.as_ref().unwrap_or(&m.due)
            } else {
                &m.due
            };
            fm.insert(key.clone(), due.to_string().into());
        }
        if pack {
            "collections/tasks"
        } else {
            let marker = a.due.map(|d| format!(" @due({d})")).unwrap_or_default();
            body = format!("- [ ] {}{marker}\n\n{}", a.title, body.trim());
            "notes/tasks"
        }
    } else {
        match a.kind.as_str() {
            "starter" => "notes/me",
            "template" => "templates",
            "overview" => "notes/topics",
            "project" => "notes/projects",
            "person" => "notes/people",
            "research" => "notes/research",
            "idea" | "decision" | "question" | "note" => {
                if a.folder.is_empty() {
                    "notes/filed"
                } else if a.folder.starts_with("notes/") {
                    a.folder.trim_end_matches('/')
                } else {
                    return Err(err("Choose a folder under notes/"));
                }
            }
            _ => return Err(err("Unknown action")),
        }
    };
    let path = format!("{folder}/{slug}.md");
    if root.join(&path).try_exists()? {
        return Err(err("Destination exists. Choose another title."));
    }
    let n = Note {
        path: path.clone(),
        frontmatter: fm,
        body: body.trim_start().to_owned(),
    };
    add(edits, &path, Some(note::serialize_note(&n)?))
}

/// Resolve every selection against the same immutable note, then edit
/// checkboxes from the bottom up so earlier byte offsets remain valid.
fn commitments(
    root: &Path,
    c: &Corpus,
    batch: &[Action],
    edits: &mut Edits,
    sources: &mut BTreeMap<String, String>,
) -> Result<String> {
    let at = batch[0]
        .date
        .ok_or_else(|| err("Choose a local completion or review date"))?;
    let kind = batch[0].kind.as_str();
    let mut groups = BTreeMap::<&str, Vec<&Action>>::new();
    let mut ids = std::collections::BTreeSet::new();
    for a in batch {
        if a.kind != kind || a.date != Some(at) || !ids.insert(&a.target) {
            return Err(err("Select distinct commitments for the same operation"));
        }
        groups.entry(&a.source).or_default().push(a);
    }
    let mut titles = vec![];
    for (path, group) in groups {
        let d = named(c, path, sources)?;
        let mut brief = super::Brief::new(at)?;
        brief.add(&d.note, &c.scope, &d.info.revision);
        brief.identify_duplicates();
        let mut selected = vec![];
        for a in group {
            let item = brief
                .queue
                .iter()
                .chain(&brief.remaining)
                .chain(&brief.upcoming)
                .find(|i| i.id == a.target && i.actionable && a.revision == i.revision)
                .ok_or_else(|| {
                    err("Commitment changed or unsupported. Refresh or open the source.")
                })?;
            titles.push(item.title.clone());
            selected.push((item, a));
        }
        selected.sort_by_key(|(i, _)| std::cmp::Reverse(i.marker));
        let mut n = d.note.clone();
        let mut properties = false;
        for (item, a) in selected {
            if kind == "remove-deadline" {
                let (Some(start), Some(day)) = (item.marker, item.date) else {
                    return Err(err("Select a dated journal checkbox"));
                };
                if !path.starts_with("notes/journal/") {
                    return Err(err("Only journal deadlines can be removed here"));
                }
                let line = n.body[start..].lines().next().unwrap().trim_end();
                let end = start + line.len();
                let before = line
                    .strip_suffix(&format!("@due({day})"))
                    .ok_or_else(|| err("Unrecognized deadline"))?
                    .trim_end();
                n.body.replace_range(start + before.len()..end, "");
                continue;
            }
            let due = if kind == "reschedule" {
                Some(
                    a.due
                        .filter(|day| Some(*day) != item.date)
                        .ok_or_else(|| err("Choose a new date"))?,
                )
            } else {
                None
            };
            if let Some(start) = item.marker {
                let line = n.body[start..].lines().next().unwrap().trim_end();
                let end = start + line.len();
                let mirrored = super::mirrored_task(&n, start);
                let before = line
                    .rsplit_once("@due(")
                    .map_or(line, |(prefix, _)| prefix.trim_end());
                if due.is_some() || mirrored {
                    let marker = due
                        .or(item.date)
                        .map(|d| format!(" @due({d})"))
                        .unwrap_or_default();
                    n.body.replace_range(start + before.len()..end, &marker);
                }
                if due.is_none() {
                    let end = start + n.body[start..].lines().next().unwrap().trim_end().len();
                    n.body.insert_str(end, &format!(" @completed({at})"));
                    n.body.replace_range(start..start + 3, "[x]");
                }
                if mirrored {
                    properties = true;
                    if let Some(day) = due {
                        n.frontmatter.insert("due".into(), day.to_string().into());
                    } else {
                        n.frontmatter.insert("status".into(), "done".into());
                        n.frontmatter
                            .insert("completed".into(), at.to_string().into());
                    }
                }
                continue;
            }
            properties = true;
            let name =
                vault::row_collection(path).ok_or_else(|| err("Expected a mapped collection"))?;
            let m = &c.scope.collections[&name];
            if let Some(day) = due {
                let key = if item.kind == "follow-up" {
                    m.follow_up.as_ref().unwrap_or(&m.due)
                } else {
                    &m.due
                };
                let value = n.frontmatter.entry(key.clone()).or_default();
                if let Some(range) = value.as_object_mut() {
                    let start = item
                        .date
                        .ok_or_else(|| err("Edit this date range in the source"))?;
                    if let Some(end) = range
                        .get_mut("end")
                        .filter(|v| !v.is_null() && v.as_str() != Some(""))
                    {
                        let shifted = end
                            .as_str()
                            .and_then(super::date)
                            .and_then(|d| d.checked_add_signed(day - start))
                            .ok_or_else(|| err("Edit this date range in the source"))?;
                        *end = shifted.to_string().into();
                    }
                    range.insert("start".into(), day.to_string().into());
                } else if value.is_null() || value.is_string() {
                    *value = day.to_string().into();
                } else {
                    return Err(err("Edit this deadline in the source"));
                }
            } else {
                n.frontmatter
                    .insert(m.status.clone(), m.done.clone().into());
                n.frontmatter
                    .insert(m.completed.clone(), at.to_string().into());
                let directory = format!("collections/{name}");
                let schema = crate::schema::load(root, &name)?;
                if let Some(next) = crate::data::plan_recurrence(
                    &root.join(&directory),
                    vault::stem(path),
                    &mut n,
                    schema.as_ref(),
                    &m.status,
                    Some((&m.completed, &m.due)),
                    at,
                )? {
                    add(
                        edits,
                        &format!("{directory}/{}", next.path),
                        Some(note::serialize_note(&next)?),
                    )?;
                }
            }
        }
        let content = if properties {
            note::serialize_note(&n)?
        } else {
            replace_body(d, &n.body)?
        };
        add(edits, path, Some(content))?;
    }
    let label = if titles.len() == 1 {
        super::organizer::snippet(&titles[0])
    } else {
        format!("{} commitments", titles.len())
    };
    Ok(format!("Review {kind} · {label}"))
}

/// Explicitly checkpoint the exact, pre-edit notes backing a commitment
/// selection. This never applies the proposed changes or writes a work file.
pub fn checkpoint(root: &Path, batch: &[Action]) -> Result<String> {
    checkpoint_as(root, batch, None)
}
pub fn checkpoint_as(root: &Path, batch: &[Action], author: Author) -> Result<String> {
    if batch.is_empty()
        || batch.len() > 32
        || batch.iter().any(|a| {
            !matches!(
                a.kind.as_str(),
                "complete" | "reschedule" | "remove-deadline"
            )
        })
    {
        return Err(err("Select 1–32 commitments to complete or reschedule"));
    }
    let expected = checkpoint_head(&git::open(root)?)?.1;
    let c = Corpus::load(root)?;
    let mut sources = BTreeMap::new();
    // Resolve the IDs, eligibility and revisions with the proposal reader.
    // Discard its edits. The checkpoint must contain the original bytes.
    commitments(root, &c, batch, &mut Edits::new(), &mut sources)?;

    checkpoint_sources(root, expected, &c, sources, author)
}

/// Save only when the exact difference from history is the caller's own
/// dated captures. Both HEAD and the note are checked again under lock.
pub fn checkpoint_captured(
    root: &Path,
    action: &Action,
    author: Author,
    edits: (String, String),
) -> Result<bool> {
    let repo = git::open(root)?;
    let expected = checkpoint_head(&repo)?.1;
    let empty = git2::Oid::hash_object(git2::ObjectType::Blob, b"")?;
    let before = if let Some(head) = expected {
        match repo
            .find_commit(head)?
            .tree()?
            .get_path(Path::new(&action.source))
        {
            Ok(entry) => entry.id(),
            Err(e) if e.code() == git2::ErrorCode::NotFound => empty,
            Err(e) => return Err(e.into()),
        }
    } else {
        empty
    };
    if before.to_string() != edits.0 {
        return Ok(false);
    }
    let c = Corpus::load(root)?;
    let raw = c.get(&action.source)?.raw.as_bytes();
    if git2::Oid::hash_object(git2::ObjectType::Blob, raw)?.to_string() != edits.1 {
        return Ok(false);
    }
    let mut sources = BTreeMap::new();
    commitments(
        root,
        &c,
        std::slice::from_ref(action),
        &mut Edits::new(),
        &mut sources,
    )?;
    checkpoint_sources(root, expected, &c, sources, author)?;
    Ok(true)
}

// A newly opened folder may have no commits. Treat only a real unborn
// local branch as empty. A broken or detached HEAD must still fail closed.
fn checkpoint_head(repo: &git2::Repository) -> Result<(String, Option<git2::Oid>)> {
    let head = repo.find_reference("HEAD")?;
    let name = head
        .symbolic_target()
        .filter(|n| n.starts_with("refs/heads/"))
        .ok_or_else(|| err("Switch to a local branch first"))?;
    let id = match repo.head() {
        Ok(branch) if branch.name() == Some(name) => Some(branch.peel_to_commit()?.id()),
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => None,
        Err(e) => return Err(e.into()),
        _ => return Err(err("Active branch changed. Refresh first.")),
    };
    Ok((name.into(), id))
}

/// Only called after resolving the requested action against these exact
/// source revisions. Recheck both the snapshot and HEAD under the Git locks.
pub(super) fn checkpoint_sources(
    root: &Path,
    expected: Option<git2::Oid>,
    c: &Corpus,
    sources: BTreeMap<String, String>,
    author: Author,
) -> Result<String> {
    let repo = git::open(root)?;
    let snapshot = checkpoint_head(&repo)?;
    let reference = snapshot.0.as_str();
    let base = expected.map(|oid| repo.find_commit(oid)).transpose()?;
    let tree = match &base {
        Some(commit) => commit.tree()?,
        None => repo.find_tree(repo.treebuilder(None)?.write()?)?,
    };
    if snapshot.1 != expected {
        return Err(err("History changed during planning"));
    }
    let mut tx = repo.transaction()?;
    tx.lock_ref(reference)?;
    let mut index = repo.index()?;
    let index_path = index
        .path()
        .ok_or_else(|| err("Missing vault index"))?
        .to_owned();
    let lock_path = index_path.with_extension("lock");
    let mut file = fs::File::create_new(&lock_path)?;
    let lock = tempfile::TempPath::try_from_path(lock_path)?;
    index.read(true)?;
    if repo.state() != git2::RepositoryState::Clean
        || index.has_conflicts()
        || checkpoint_head(&repo)? != snapshot
    {
        return Err(err(
            "Resolve vault conflicts or refresh changed history first",
        ));
    }
    // Preserve index flags, and hold the standard Git index lock until the
    // updated index is ready. A failed validation leaves the index untouched.
    if expected.is_none() && !index_path.try_exists()? {
        // libgit2 needs a valid index even before the first file is staged.
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().join("index");
        git2::Index::open(&path)?.write()?;
        std::io::copy(&mut fs::File::open(path)?, &mut file)?;
    } else {
        std::io::copy(&mut fs::File::open(&index_path)?, &mut file)?;
    }
    drop(file);
    let mut next = git2::Index::open(&lock)?;
    for delta in repo
        .diff_tree_to_index(Some(&tree), Some(&index), None)?
        .deltas()
    {
        let path = delta
            .new_file()
            .path()
            .and_then(Path::to_str)
            .ok_or_else(|| err("Unsupported staged path"))?;
        if !sources.contains_key(path)
            || !matches!(delta.status(), git2::Delta::Added | git2::Delta::Modified)
            || delta.new_file().id() != repo.blob(c.get(path)?.raw.as_bytes())?
        {
            return Err(err(
                "Commit or unstage unrelated or partially staged changes first",
            ));
        }
    }
    for path in sources.keys() {
        proposals::allowed(root, &c.scope, path)?;
        let p = Path::new(path);
        if repo.status_should_ignore(p)?
            || tree
                .get_path(p)
                .is_ok_and(|entry| entry.filemode() != 0o100644)
        {
            return Err(err(
                "Only regular, included Markdown notes can be checkpointed",
            ));
        }
        index.add_path(p)?;
        let entry = index
            .get_path(p, 0)
            .ok_or_else(|| err("Source unavailable"))?;
        if entry.mode != 0o100644 || entry.id != repo.blob(c.get(path)?.raw.as_bytes())? {
            return Err(err("Source changed. Refresh first."));
        }
        next.add(&entry)?;
    }
    let updated = repo.find_tree(next.write_tree_to(&repo)?)?;
    if updated.id() == tree.id() {
        return Err(err("Sources are already committed. Refresh and retry."));
    }
    for delta in repo
        .diff_tree_to_tree(Some(&tree), Some(&updated), None)?
        .deltas()
    {
        let path = delta
            .new_file()
            .path()
            .and_then(Path::to_str)
            .ok_or_else(|| err("Unsupported checkpoint path"))?;
        if !sources.contains_key(path)
            || !matches!(delta.status(), git2::Delta::Added | git2::Delta::Modified)
        {
            return Err(err("Checkpoint would include unrelated changes"));
        }
    }
    next.write()?;
    drop(next);
    let sig = git::signature(&repo)?;
    let message = "Checkpoint commitment sources before review";
    let by = match author {
        Some((name, email)) => git2::Signature::now(name, email)?,
        None => sig.clone(),
    };
    let parents: Vec<_> = base.iter().collect();
    let tip = repo.commit(None, &by, &sig, message, &updated, &parents)?;
    tx.set_target(reference, tip, Some(&sig), message)?;
    c.check(root)?;
    for (path, revision) in sources {
        proposals::allowed(root, &c.scope, &path)?;
        if hash(&fs::read_to_string(root.join(path))?) != revision {
            return Err(err("Source changed. Refresh first."));
        }
    }
    if checkpoint_head(&repo)? != snapshot || repo.state() != git2::RepositoryState::Clean {
        return Err(err("Active branch changed. Refresh first."));
    }
    tx.commit()?;
    lock.persist(index_path).map_err(|e| e.error)?;
    Ok(tip.to_string())
}

/// Complete one commitment immediately, at its author's explicit request.
/// `before_apply` sees the exact change while the vault is still untouched.
pub fn complete_now(
    root: &Path,
    action: &Action,
    author: Author,
    before_apply: impl FnOnce(&Receipt) -> Result<()>,
) -> Result<Receipt> {
    if action.kind != "complete" {
        return Err(err("Expected one commitment to complete"));
    }
    let repo = git::open(root)?;
    let base = repo.head()?.peel_to_commit()?.id();
    let c = Corpus::load(root)?;
    let (mut edits, mut sources) = (Edits::new(), BTreeMap::new());
    let batch = std::slice::from_ref(action);
    let label = commitments(root, &c, batch, &mut edits, &mut sources)?;
    c.check(root)?;
    // Not "Review …": this never waits for review, and a distinct message
    // keeps it from adopting someone's pending proposal of the same edit.
    let message = label.replacen("Review complete", "Complete", 1);
    let mapping = Some(c.scope.mapping_revision()?);
    let r = proposals::build(&repo, base, &message, sources, edits, None, mapping, author)?;
    before_apply(&r)?;
    proposals::apply_now(&repo, &r)?;
    Ok(r)
}

pub fn propose(root: &Path, batch: &[Action]) -> Result<Receipt> {
    if batch.len() > 1
        && batch
            .iter()
            .any(|a| matches!(a.kind.as_str(), "rename" | "archive" | "consolidate"))
    {
        return Err(err("Review each move separately to keep links current"));
    }
    if batch.is_empty() || batch.len() > 32 {
        return Err(err("Select 1–32 actions"));
    }
    let repo = git::open(root)?;
    let base = repo.head()?.peel_to_commit()?.id();
    let c = Corpus::load(root)?;
    let mut edits = Edits::new();
    let mut sources = BTreeMap::new();
    if batch.iter().any(|a| {
        matches!(
            a.kind.as_str(),
            "complete" | "reschedule" | "remove-deadline"
        )
    }) {
        let message = commitments(root, &c, batch, &mut edits, &mut sources)?;
        c.check(root)?;
        return proposals::build(
            &repo,
            base,
            &message,
            sources,
            edits,
            None,
            Some(c.scope.mapping_revision()?),
            None,
        );
    }
    let mut ids = std::collections::BTreeSet::new();
    for a in batch {
        if !a.capture_id.is_empty() && !ids.insert(&a.capture_id) {
            return Err(err("Repeated capture in batch"));
        }
        generate(root, &c, a, &mut edits, &mut sources)?;
    }
    c.check(root)?;
    proposals::build(
        &repo,
        base,
        &format!("Review {} · {}", batch[0].kind, batch[0].title),
        sources,
        edits,
        None,
        None,
        None,
    )
}

#[derive(Clone, Deserialize, Serialize, Debug, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Rule {
    pub folder: String,
    pub kind: String,
    pub from: String,
    pub to: String,
    pub limit: usize,
}
#[derive(Serialize)]
pub struct Preview {
    pub fingerprint: String,
    pub samples: Vec<(String, String, String)>,
}
fn rules(c: &Corpus, rules: &[Rule]) -> Result<(Edits, BTreeMap<String, String>, Preview)> {
    if rules.is_empty() || rules.len() > 5 {
        return Err(err("Choose one to five approved rules"));
    }
    let mut edits = Edits::new();
    let mut sources = BTreeMap::new();
    let mut samples = vec![];
    for rule in rules {
        if !rule.folder.starts_with("notes/")
            || rule.folder.trim_end_matches('/') == "notes"
            || rule
                .folder
                .trim_end_matches('/')
                .split('/')
                .any(|p| p.is_empty() || p.starts_with('.') || p.contains('\\'))
            || rule.from.trim().is_empty()
            || rule.to.trim().is_empty()
        {
            return Err(err("Choose a specific notes subfolder and rule values"));
        }
        let mut count = 0;
        for (path, d) in &c.docs {
            if !Path::new(path).starts_with(&rule.folder)
                || count >= rule.limit.clamp(1, 10)
                || edits.len() >= 10
            {
                continue;
            }
            let raw = edits.get(path).and_then(|v| v.as_ref()).unwrap_or(&d.raw);
            let mut n = note::parse_note(path, raw)?;
            let changed = match rule.kind.as_str() {
                "tag" => {
                    if !rule
                        .to
                        .chars()
                        .all(|c| c.is_alphanumeric() || "-_/".contains(c))
                    {
                        return Err(err("Invalid tag"));
                    }
                    if &note::serialize_note(&n)? != raw {
                        continue;
                    }
                    let Some(list) = n.frontmatter.get_mut("tags").and_then(|v| v.as_array_mut())
                    else {
                        continue;
                    };
                    if !list.iter().any(|t| t.as_str() == Some(&rule.from))
                        || list.iter().any(|t| t.as_str() == Some(&rule.to))
                    {
                        continue;
                    }
                    for tag in list.iter_mut() {
                        if tag.as_str() == Some(&rule.from) {
                            *tag = rule.to.clone().into()
                        }
                    }
                    note::serialize_note(&n)?
                }
                "link" => {
                    let target = named(c, &rule.to, &mut sources)?;
                    let title = &target.info.title;
                    if title != &rule.from
                        || !matches!(c.resolve(title).as_slice(),[one] if one.info.path==rule.to)
                        || title.contains(['[', ']', '|', '#', '\n'])
                    {
                        return Err(err("Link target is missing or ambiguous"));
                    }
                    if path == &rule.to {
                        continue;
                    }
                    let (body, num) = backlinks::link_mentions(&n.body, title);
                    if num == 0 {
                        continue;
                    }
                    format!(
                        "{}{body}",
                        raw.strip_suffix(&n.body)
                            .ok_or_else(|| err("Could not locate body"))?
                    )
                }
                _ => {
                    return Err(err(
                        "Only tag aliases and unambiguous links can run automatically",
                    ))
                }
            };
            if &changed != raw {
                samples.push((path.clone(), rule.from.clone(), rule.to.clone()));
                sources.insert(path.clone(), d.info.revision.clone());
                edits.insert(path.clone(), Some(changed));
                count += 1;
            }
        }
    }
    let fingerprint = hash(&format!(
        "{rules:?}{sources:?}{edits:?}{:?}",
        c.scope.excluded
    ));
    Ok((
        edits,
        sources,
        Preview {
            fingerprint,
            samples,
        },
    ))
}
pub fn dry_run(root: &Path, list: &[Rule]) -> Result<Preview> {
    Ok(rules(&Corpus::load(root)?, list)?.2)
}
pub fn automate(root: &Path, list: &[Rule], expected: &str) -> Result<Receipt> {
    let r = plan_rules(root, list, expected)?;
    proposals::apply(&git::open(root)?, &r.branch)?;
    Ok(r)
}
pub fn plan_rules(root: &Path, list: &[Rule], expected: &str) -> Result<Receipt> {
    let repo = git::open(root)?;
    let base = repo.head()?.peel_to_commit()?.id();
    let c = Corpus::load(root)?;
    let (edits, sources, p) = rules(&c, list)?;
    if expected != p.fingerprint {
        return Err(err("Preview is stale"));
    }
    let r = proposals::build(
        &repo,
        base,
        "Approved organization rules",
        sources,
        edits,
        None,
        None,
        None,
    )?;
    Ok(r)
}
