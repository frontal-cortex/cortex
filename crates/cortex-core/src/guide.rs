//! Collection guides — where what an agent needs to know about a collection
//! lives, so that it is not written on the collection's dashboard.
//!
//! A collection speaks to two readers, and each has its own place:
//!
//! | What | Where | For |
//! |---|---|---|
//! | The dashboard: views, buttons, a line of orientation | `collections/<name>/_index.md` | the owner |
//! | What a row is and what each property means | `description:` in `.cortex/schemas/<name>.yaml` | agents (`cortex schema`, `get_schema`) and the owner (column tooltips) |
//! | How to work here: lifecycle, write rules, what automation touches it | `collections/<name>/_agents.md` | agents |
//!
//! The guide is a `_`-prefixed file, so like `_index.md` and the row templates
//! it is never a row. It is the one piece of vault content an agent follows
//! rather than merely reads, and only for one thing: how rows of its own
//! collection are read and written. It cannot authorise a command, a setting,
//! a network request, a publish, or a write anywhere else. Every prompt that
//! hands it over says so in its own words (`vault::AGENTS_MD`, the MCP
//! server's instructions, the assistant's rules), and a guide that a template
//! pack installed (`pack: <id>` in its frontmatter) is reported as such.

use serde::Serialize;
use std::path::Path;

use crate::error::{AppError, Result};
use crate::schema::{self, PropType};

/// The guide's filename inside `collections/<name>/`.
pub const GUIDE_FILE: &str = "_agents.md";

/// `collections/<name>/_agents.md`.
pub fn guide_path(collection: &str) -> String {
    format!("collections/{collection}/{GUIDE_FILE}")
}

/// The collection a path is the guide of, if it is one.
pub fn guide_of(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("collections/")?;
    let (name, file) = rest.split_once('/')?;
    (file == GUIDE_FILE && !name.is_empty()).then_some(name)
}

/// One collection as a listing shows it: enough to choose the right one and
/// to know there is a guide to read before writing to it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CollectionInfo {
    pub name: String,
    /// The `title` of its `_index.md`, when it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The schema's `description`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The guide's vault path, when the collection has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guide: Option<String>,
}

/// A property as the guide lists it: its type and what it means.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PropertyNote {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: PropType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The allowed values of a select / multi-select / status, in order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
}

/// Everything to know before writing to a collection, in one answer.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CollectionGuide {
    pub collection: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub properties: Vec<PropertyNote>,
    /// The guide file's vault path, when there is one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guide: Option<String>,
    /// The guide's body.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// The pack that installed the guide: its author wrote it, not the owner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack: Option<String>,
}

fn valid(collection: &str) -> Result<&str> {
    let c = collection.trim_end_matches('/');
    let c = c.strip_prefix("collections/").unwrap_or(c);
    if c.is_empty() || c == "." || c.contains('/') || c.contains('\\') || c.contains("..") {
        return Err(AppError::Other(format!("'{collection}' is not a collection name")));
    }
    Ok(c)
}

fn text_of(value: Option<&String>) -> Option<String> {
    value.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn index_title(root: &Path, collection: &str) -> Option<String> {
    let text = std::fs::read_to_string(root.join("collections").join(collection).join("_index.md")).ok()?;
    let note = crate::note::parse_note("_index.md", &text).ok()?;
    note.frontmatter.get("title").and_then(|v| v.as_str()).map(str::trim).filter(|t| !t.is_empty()).map(str::to_string)
}

/// Every collection, by name, with its title, description and guide path.
pub fn collections(root: &Path) -> Vec<CollectionInfo> {
    let mut names: Vec<String> = std::fs::read_dir(root.join("collections"))
        .map(|rd| rd.flatten().filter(|e| e.path().is_dir()).filter_map(|e| e.file_name().to_str().map(str::to_string)).collect())
        .unwrap_or_default();
    names.sort();
    names.into_iter().map(|name| {
        let description = schema::load(root, &name).ok().flatten().and_then(|s| text_of(s.description.as_ref()));
        let guide = root.join("collections").join(&name).join(GUIDE_FILE).is_file().then(|| guide_path(&name));
        CollectionInfo { title: index_title(root, &name), description, guide, name }
    }).collect()
}

/// The guide of one collection: its description, its properties with what
/// each means, and the body of its `_agents.md`. A collection with neither a
/// schema nor a guide file still answers, with nothing in it; a name that is
/// not a collection is an error.
pub fn read(root: &Path, collection: &str) -> Result<CollectionGuide> {
    let name = valid(collection)?;
    if !root.join("collections").join(name).is_dir() {
        return Err(AppError::Other(format!("no collection '{name}'")));
    }
    let schema = schema::load(root, name)?.unwrap_or_default();
    let properties = schema.properties.iter().map(|p| PropertyNote {
        name: p.name.clone(),
        ty: p.ty,
        description: text_of(p.description.as_ref()),
        options: p.options.iter().map(|o| o.name.clone()).collect(),
    }).collect();
    let path = guide_path(name);
    let (mut text, mut pack) = (None, None);
    match std::fs::read_to_string(root.join(&path)) {
        Ok(raw) => match crate::note::parse_note(&path, &raw) {
            Ok(note) => {
                pack = note.frontmatter.get("pack").and_then(|v| v.as_str()).map(str::to_string);
                text = Some(note.body.trim().to_string());
            }
            // Frontmatter that does not parse is still a guide someone wrote.
            Err(_) => text = Some(raw.trim().to_string()),
        },
        // Only a file that is not there means "no guide". One that is there
        // but cannot be read is an error: its rules must not go missing quietly.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(AppError::Other(format!("{path} could not be read: {e}"))),
    }
    Ok(CollectionGuide {
        collection: name.to_string(),
        title: index_title(root, name),
        description: text_of(schema.description.as_ref()),
        properties,
        guide: text.is_some().then_some(path),
        text,
        pack,
    })
}

/// Write a collection's guide: `body` becomes the text of its `_agents.md`,
/// created if it is not there. An existing file keeps its frontmatter except
/// `pack:` — once the owner (or an agent on their behalf) has rewritten it,
/// it is no longer the pack author's text. An empty body removes the file.
/// Returns the guide's vault path.
pub fn write(root: &Path, collection: &str, body: &str) -> Result<String> {
    let name = valid(collection)?;
    let dir = root.join("collections").join(name);
    if !dir.is_dir() {
        return Err(AppError::Other(format!("no collection '{name}'")));
    }
    let path = guide_path(name);
    let abs = root.join(&path);
    if body.trim().is_empty() {
        if abs.exists() { std::fs::remove_file(&abs)?; }
        return Ok(path);
    }
    // A guide that is there keeps its frontmatter, so one whose frontmatter
    // does not parse is not written over: that would drop all of it.
    let existing = match std::fs::read_to_string(&abs) {
        Ok(raw) => Some(crate::note::parse_note(&path, &raw).map_err(|e| AppError::Other(format!(
            "{path} has frontmatter that does not parse ({e}); fix it, or remove the guide by writing an empty one, before rewriting it"
        )))?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(AppError::Other(format!("{path} could not be read: {e}"))),
    };
    let new = existing.is_none();
    let mut note = existing.unwrap_or_else(|| crate::note::Note { path: path.clone(), frontmatter: Default::default(), body: String::new() });
    note.frontmatter.remove("pack");
    if new {
        note.frontmatter.insert("created".into(), serde_json::Value::String(crate::placeholders::today().format("%Y-%m-%d").to_string()));
    }
    if !note.frontmatter.contains_key("title") {
        let title = index_title(root, name).unwrap_or_else(|| name.to_string());
        note.frontmatter.insert("title".into(), serde_json::Value::String(format!("{title} agent guide")));
    }
    note.body = format!("{}\n", body.trim());
    std::fs::write(&abs, crate::note::serialize_note(&note)?)?;
    Ok(path)
}

/// The guide as plain text, the way `cortex guide` prints it.
pub fn render(g: &CollectionGuide) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {}", g.title.as_deref().unwrap_or(&g.collection)));
    if g.title.is_some() { out.push_str(&format!(" (collections/{})", g.collection)); }
    out.push('\n');
    if let Some(d) = &g.description { out.push_str(&format!("\n{d}\n")); }
    if !g.properties.is_empty() {
        out.push_str("\n## Properties\n\n");
        for p in &g.properties {
            let ty = serde_json::to_value(p.ty).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
            out.push_str(&format!("- `{}` ({ty}", p.name));
            if !p.options.is_empty() { out.push_str(&format!(": {}", p.options.join(" | "))); }
            out.push(')');
            if let Some(d) = &p.description { out.push_str(&format!(" — {d}")); }
            out.push('\n');
        }
    }
    match (&g.text, &g.guide) {
        (Some(text), Some(path)) => {
            out.push_str(&format!("\n## Guide ({path}"));
            if let Some(pack) = &g.pack { out.push_str(&format!(", written by the author of the `{pack}` pack")); }
            out.push_str(")\n\n");
            out.push_str(text);
            out.push('\n');
        }
        _ => out.push_str(&format!("\nNo guide yet ({}).\n", guide_path(&g.collection))),
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{PropertyDef, SelectOption, TypeSchema};

    fn vault(tag: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("cortex-guide-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("collections/backlog")).unwrap();
        std::fs::write(root.join("collections/backlog/_index.md"), "---\ntitle: Backlog\ntype: database\n---\n\nThe queue.\n").unwrap();
        root
    }

    #[test]
    fn guide_paths() {
        assert_eq!(guide_path("backlog"), "collections/backlog/_agents.md");
        assert_eq!(guide_of("collections/backlog/_agents.md"), Some("backlog"));
        assert_eq!(guide_of("collections/backlog/_index.md"), None);
        assert_eq!(guide_of("notes/_agents.md"), None);
    }

    #[test]
    fn a_collection_with_nothing_written_still_answers() {
        let root = vault("empty");
        let g = read(&root, "backlog").unwrap();
        assert_eq!(g.title.as_deref(), Some("Backlog"));
        assert!(g.description.is_none() && g.guide.is_none() && g.text.is_none() && g.properties.is_empty());
        assert!(render(&g).contains("No guide yet (collections/backlog/_agents.md)"));
        assert!(read(&root, "nope").is_err());
        assert!(read(&root, "../etc").is_err());
        // `collections/` itself is not a collection.
        for name in [".", "./", "collections/."] {
            assert!(read(&root, name).is_err(), "{name}");
            assert!(write(&root, name, "Rules.").is_err(), "{name}");
        }
        assert!(!root.join("collections/_agents.md").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn descriptions_and_the_guide_come_back_together() {
        let root = vault("full");
        schema::save(&root, "backlog", &TypeSchema {
            description: Some("One row per task for the overnight runner.".into()),
            properties: vec![
                PropertyDef {
                    name: "status".into(), ty: PropType::Select,
                    description: Some("Where the runner is with it.".into()),
                    options: vec![SelectOption { name: "planned".into(), color: "gray".into() }, SelectOption { name: "done".into(), color: "green".into() }],
                    ..Default::default()
                },
                PropertyDef { name: "priority".into(), ty: PropType::Number, ..Default::default() },
            ],
        }).unwrap();
        let path = write(&root, "backlog", "The runner takes `planned` rows, lowest `priority` first.").unwrap();
        assert_eq!(path, "collections/backlog/_agents.md");

        let g = read(&root, "collections/backlog/").unwrap();
        assert_eq!(g.description.as_deref(), Some("One row per task for the overnight runner."));
        assert_eq!(g.properties[0].options, vec!["planned", "done"]);
        assert_eq!(g.properties[0].description.as_deref(), Some("Where the runner is with it."));
        assert!(g.properties[1].description.is_none());
        assert_eq!(g.text.as_deref(), Some("The runner takes `planned` rows, lowest `priority` first."));
        assert!(g.pack.is_none());

        let text = render(&g);
        assert!(text.contains("# Backlog (collections/backlog)"));
        assert!(text.contains("- `status` (select: planned | done) — Where the runner is with it."));
        assert!(text.contains("- `priority` (number)\n"));
        assert!(text.contains("## Guide (collections/backlog/_agents.md)"));

        let list = collections(&root);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title.as_deref(), Some("Backlog"));
        assert_eq!(list[0].guide.as_deref(), Some("collections/backlog/_agents.md"));
        assert!(list[0].description.is_some());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_guide_is_never_a_row() {
        let root = vault("row");
        std::fs::write(root.join("collections/backlog/first.md"), "---\ntitle: First\n---\n").unwrap();
        write(&root, "backlog", "Rules.").unwrap();
        let table = crate::data::resolve_view(&root, "source: collections/backlog\n").unwrap();
        assert_eq!(table.rows.len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rewriting_a_pack_guide_makes_it_the_owners_and_empty_removes_it() {
        let root = vault("pack");
        let abs = root.join("collections/backlog/_agents.md");
        std::fs::write(&abs, "---\npack: tasks\ntitle: Backlog guide\n---\n\nFrom the pack.\n").unwrap();
        let g = read(&root, "backlog").unwrap();
        assert_eq!(g.pack.as_deref(), Some("tasks"));
        assert!(render(&g).contains("written by the author of the `tasks` pack"));

        write(&root, "backlog", "Mine now.").unwrap();
        let g = read(&root, "backlog").unwrap();
        assert!(g.pack.is_none());
        assert_eq!(g.text.as_deref(), Some("Mine now."));
        assert!(std::fs::read_to_string(&abs).unwrap().contains("title: Backlog guide"));

        write(&root, "backlog", "  \n").unwrap();
        assert!(!abs.exists());
        assert!(read(&root, "backlog").unwrap().guide.is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_guide_that_cannot_be_read_is_an_error_not_an_absence() {
        let root = vault("unreadable");
        let abs = root.join("collections/backlog/_agents.md");

        // Frontmatter with a typo: still read as a guide, never written over.
        let broken = "---\ntitle: [Backlog\nowner: me\n---\n\nKeep `owner`.\n";
        std::fs::write(&abs, broken).unwrap();
        assert!(read(&root, "backlog").unwrap().text.unwrap().contains("Keep `owner`."));
        let e = write(&root, "backlog", "New rules.").unwrap_err().to_string();
        assert!(e.contains("does not parse"), "{e}");
        assert_eq!(std::fs::read_to_string(&abs).unwrap(), broken);

        // Not text at all: the collection still lists a guide, so reading it says why it has none to give.
        std::fs::write(&abs, [0xff, 0xfe, 0x00, 0xc3]).unwrap();
        assert!(collections(&root)[0].guide.is_some());
        let e = read(&root, "backlog").unwrap_err().to_string();
        assert!(e.contains("could not be read"), "{e}");
        assert!(write(&root, "backlog", "New rules.").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
