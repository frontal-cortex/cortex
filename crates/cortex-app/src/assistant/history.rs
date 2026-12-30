//! What the assistant was asked, and what came of it.
//!
//! Each request that ends leaves one entry: when it was asked, the words, how
//! it ended, what the assistant said, which notes it created or changed and
//! the commit that holds the change. A person looks back through them, opens
//! a note one made, or takes one back.
//!
//! The record is a file in the vault's cache, `.brain/assistant/history.jsonl`,
//! one entry a line, oldest first. It is there, and not read back from the
//! commits, because a commit cannot say most of it: a request that only
//! answered a question makes no commit, a commit's title holds sixty
//! characters of the request and none of the reply, and nothing in it says
//! "stopped" or "failed". And it is in the cache, not in a committed file,
//! because the words of a request are the user's own: `.brain/` is ignored by
//! git, so they stay on the computer that holds the vault and are never pushed
//! with it. Nothing here is logged.
//!
//! The assistant can write files in the vault, this one included. So an entry
//! is believed for what it shows, never for what it may undo: `undo` takes
//! back only a commit this module made, on the history the vault is on (see
//! `super::take_back`).

use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use cortex_core::error::Result;

/// Where the record is, inside the vault.
pub(super) const FILE: &str = ".brain/assistant/history.jsonl";
/// How many requests are remembered. Older ones are dropped, a batch at a time.
const KEEP: usize = 500;
const BATCH: usize = 50;
/// The most one page holds, and what a page holds when no size is asked for.
pub(super) const MOST: usize = 100;
pub(super) const USUAL: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    /// It finished and answered (perhaps with a question back).
    Done,
    /// The person stopped it. What it had written by then stayed.
    Stopped,
    /// It could not finish. `say` is why.
    Failed,
    /// It was taken back afterwards.
    Undone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Change {
    Created,
    Changed,
    Deleted,
}

/// A note a request touched, as it was named when the request ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Touched {
    pub path: String,
    pub title: String,
    pub change: Change,
}

/// What carrying a request out took, as Claude Code counted it: how many
/// times the model was called, and the tokens sent to it (new, written to its
/// cache, read back from its cache) and written by it. How long it took is
/// already there, in when it was asked and when it ended.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Usage {
    #[serde(default)]
    pub turns: u64,
    #[serde(default)]
    pub input: u64,
    #[serde(default)]
    pub cache_write: u64,
    #[serde(default)]
    pub cache_read: u64,
    #[serde(default)]
    pub output: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    /// When it was asked and when it ended: RFC 3339, UTC.
    pub at: String,
    pub ended: String,
    /// The request, in the person's words. Empty when it was only a picture.
    pub text: String,
    /// Pictures sent with it, as paths inside the vault.
    #[serde(default)]
    pub images: Vec<String>,
    pub model: String,
    pub outcome: Outcome,
    /// What the assistant said at the end, or why it could not finish.
    pub say: String,
    /// The question it ended on, when it needed an answer to go on.
    #[serde(default)]
    pub question: Option<String>,
    /// The note it named as the one to open.
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub notes: Vec<Touched>,
    /// Whatever else it changed that is not a note: pictures, a collection's
    /// properties.
    #[serde(default)]
    pub files: Vec<String>,
    /// The commit that holds what it changed. None when it changed nothing,
    /// or the vault does not save versions by itself.
    #[serde(default)]
    pub commit: Option<String>,
    /// The Claude Code conversation it was carried out in, so a later request
    /// can go on with it. None for one written before this was kept, or that
    /// never got as far as a conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// The first request of the conversation this one went on with, by its
    /// id. None when it began a conversation of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    /// What it took. None for one written before this was kept, or that
    /// ended before Claude Code said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    /// The folders it was handed the form of before it began (see
    /// `super::habits`). Empty when it was handed none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub primed: Vec<String>,
}

impl Entry {
    /// Whether there is anything of this request left to take back.
    pub fn can_undo(&self) -> bool {
        self.commit.is_some() && self.outcome != Outcome::Undone
    }

    /// The conversation it belongs to: the id of the request that began it,
    /// which is its own when it went on with nothing.
    pub fn conversation(&self) -> &str {
        self.thread.as_deref().unwrap_or(&self.id)
    }
}

/// The most requests of a conversation that are told again, and the most of
/// any one request's words and of its answer.
const TOLD: usize = 8;
const TOLD_ASKED: usize = 1000;
const TOLD_SAID: usize = 3000;

fn cut(text: &str, most: usize) -> String {
    let text = text.trim();
    match text.char_indices().nth(most) {
        Some((at, _)) => format!("{} […]", &text[..at]),
        None => text.to_string(),
    }
}

/// The requests of one conversation, oldest first.
pub(super) fn conversation<'a>(all: &'a [Entry], id: &str) -> Vec<&'a Entry> {
    all.iter().filter(|e| e.conversation() == id).collect()
}

/// What the record holds of a conversation, in words: what goes in front of a
/// request that goes on with it when the conversation itself is no longer on
/// this machine (Claude Code keeps one for a few weeks), or was never kept.
/// It ends where the request begins.
pub(super) fn retell(entries: &[&Entry]) -> String {
    let mut told = String::from(
        "This request goes on with an earlier conversation in this vault, which you no longer have in front of you. \
Below is what the record holds of it, oldest first. It is background: carry out only the request at the end.\n",
    );
    for entry in entries.iter().skip(entries.len().saturating_sub(TOLD)) {
        let day = entry.at.get(..10).unwrap_or(&entry.at);
        let asked = cut(&entry.text, TOLD_ASKED);
        told.push_str(&format!("\nAsked on {day}: {}\n", if asked.is_empty() { "(only pictures)" } else { &asked }));
        if !entry.images.is_empty() {
            told.push_str(&format!("Pictures sent with it: {}\n", entry.images.join(", ")));
        }
        match entry.outcome {
            Outcome::Stopped => told.push_str("It was stopped before you finished.\n"),
            Outcome::Failed => told.push_str("You could not finish it.\n"),
            Outcome::Done | Outcome::Undone => {
                told.push_str(&format!("You answered: {}\n", cut(&entry.say, TOLD_SAID)));
                if let Some(question) = entry.question.as_deref().filter(|q| !q.trim().is_empty()) {
                    told.push_str(&format!("You asked back: {}\n", cut(question, TOLD_ASKED)));
                }
            }
        }
        let touched: Vec<String> = entry
            .notes
            .iter()
            .map(|n| format!("{} ({})", n.path, match n.change { Change::Created => "created", Change::Changed => "changed", Change::Deleted => "deleted" }))
            .chain(entry.files.iter().cloned())
            .collect();
        if !touched.is_empty() {
            told.push_str(&format!("What it wrote: {}\n", touched.join(", ")));
        }
        if entry.outcome == Outcome::Undone {
            told.push_str("The person has since taken that back: what it wrote is gone or as it was before.\n");
        }
    }
    told.push_str("\nThe request now:\n");
    told
}

fn file(root: &Path) -> PathBuf {
    root.join(FILE)
}

/// Every entry, oldest first. A line that does not read as an entry is passed
/// over, so one damaged line costs one entry and not the record.
pub(super) fn load(root: &Path) -> Vec<Entry> {
    std::fs::read_to_string(file(root))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

fn line(entry: &Entry) -> Result<String> {
    Ok(serde_json::to_string(entry).map_err(|e| cortex_core::error::AppError::Other(e.to_string()))? + "\n")
}

/// Replace the record whole: written beside it and moved into place, so a
/// reader never finds half a file.
fn replace(root: &Path, entries: &[Entry]) -> Result<()> {
    let path = file(root);
    let dir = path.parent().unwrap_or(root);
    std::fs::create_dir_all(dir)?;
    let mut text = String::new();
    for entry in entries {
        text.push_str(&line(entry)?);
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(text.as_bytes())?;
    tmp.persist(&path).map_err(|e| e.error)?;
    Ok(())
}

/// Add one entry at the end.
pub(super) fn append(root: &Path, entry: &Entry) -> Result<()> {
    let mut all = load(root);
    if all.len() >= KEEP + BATCH {
        all.drain(..all.len() + 1 - KEEP);
        all.push(entry.clone());
        return replace(root, &all);
    }
    let path = file(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut out = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    out.write_all(line(entry)?.as_bytes())?;
    Ok(())
}

/// Mark an entry as taken back.
pub(super) fn mark_undone(root: &Path, id: &str) -> Result<()> {
    let mut all = load(root);
    let Some(entry) = all.iter_mut().find(|e| e.id == id) else { return Ok(()) };
    entry.outcome = Outcome::Undone;
    replace(root, &all)
}

/// One page, newest first: up to `limit` entries older than the one called
/// `before` (from the newest when none is named), and the id to ask with for
/// the page after it, when there is one.
pub(super) fn page<'a>(all: &'a [Entry], limit: usize, before: Option<&str>) -> (Vec<&'a Entry>, Option<String>) {
    let end = match before {
        None => all.len(),
        // An entry that is no longer kept has nothing older than it either.
        Some(id) => all.iter().position(|e| e.id == id).unwrap_or(0),
    };
    let limit = limit.clamp(1, MOST);
    let start = end.saturating_sub(limit);
    let entries: Vec<&Entry> = all[start..end].iter().rev().collect();
    let next = (start > 0).then(|| entries.last().map(|e| e.id.clone())).flatten();
    (entries, next)
}

/// Whether a changed path is a note: Markdown, outside the folders Cortex
/// keeps for itself.
fn is_note(path: &str) -> bool {
    path.ends_with(".md") && !Path::new(path).components().next().is_some_and(|first| cortex_core::vault::is_hidden_component(&first))
}

fn title(path: &str, content: Option<&str>) -> String {
    let parsed = content.and_then(|text| cortex_core::note::parse_note(path, text).ok());
    match parsed {
        Some(note) => cortex_core::note::infer_title(&note),
        None => cortex_core::vault::stem(path).to_string(),
    }
}

/// A note's title as it is on disk now.
pub(super) fn title_now(root: &Path, path: &str) -> String {
    title(path, std::fs::read_to_string(root.join(path)).ok().as_deref())
}

/// Sort what a request changed into notes, each with its title, and the rest.
/// A note that was deleted is named from `earlier`, the version of the vault
/// the request started from.
pub(super) fn sort(root: &Path, earlier: Option<&git2::Tree<'_>>, repo: Option<&git2::Repository>, changes: &[(String, Change)]) -> (Vec<Touched>, Vec<String>) {
    let mut notes = Vec::new();
    let mut files = Vec::new();
    for (path, change) in changes {
        if !is_note(path) {
            files.push(path.clone());
            continue;
        }
        let title = if *change == Change::Deleted {
            let was = earlier
                .and_then(|tree| tree.get_path(Path::new(path)).ok())
                .and_then(|entry| repo.and_then(|repo| repo.find_blob(entry.id()).ok()))
                .and_then(|blob| std::str::from_utf8(blob.content()).ok().map(str::to_string));
            self::title(path, was.as_deref())
        } else {
            title_now(root, path)
        };
        notes.push(Touched { path: path.clone(), title, change: *change });
    }
    (notes, files)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(n: usize) -> Entry {
        Entry {
            id: format!("r{n}"),
            at: "2026-12-28T10:00:00Z".into(),
            ended: "2026-12-28T10:00:05Z".into(),
            text: format!("request {n}"),
            images: Vec::new(),
            model: "opus".into(),
            outcome: Outcome::Done,
            say: "Done.".into(),
            question: None,
            note: None,
            notes: Vec::new(),
            files: Vec::new(),
            commit: None,
            session: None,
            thread: None,
            usage: None,
            primed: Vec::new(),
        }
    }

    #[test]
    fn pages_run_from_the_newest_back_and_end() {
        let all: Vec<Entry> = (1..=5).map(entry).collect();
        let ids = |page: &[&Entry]| page.iter().map(|e| e.id.clone()).collect::<Vec<_>>();
        let (first, next) = page(&all, 2, None);
        assert_eq!((ids(&first), next.as_deref()), (vec!["r5".into(), "r4".into()], Some("r4")));
        let (second, next) = page(&all, 2, Some("r4"));
        assert_eq!((ids(&second), next.as_deref()), (vec!["r3".into(), "r2".into()], Some("r2")));
        let (last, next) = page(&all, 2, Some("r2"));
        assert_eq!((ids(&last), next), (vec!["r1".into()], None));
        // Exactly the rest is the last page too.
        assert_eq!(page(&all, 5, None).1, None);
        // An entry made since the first page does not shift the second.
        let mut grown = all.clone();
        grown.push(entry(6));
        assert_eq!(ids(&page(&grown, 2, Some("r4")).0), ["r3", "r2"]);
        // Nothing is older than an entry that is not kept, and no page is unbounded.
        assert!(page(&all, 2, Some("nope")).0.is_empty());
        assert_eq!(page(&all, 0, None).0.len(), 1);
        let many: Vec<Entry> = (1..=150).map(entry).collect();
        assert_eq!(page(&many, 1000, None).0.len(), MOST);
    }

    #[test]
    fn the_record_is_kept_a_line_an_entry_and_survives_a_damaged_line() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(load(root).is_empty());
        append(root, &entry(1)).unwrap();
        append(root, &entry(2)).unwrap();
        // Half a line, as a computer that lost power mid-write would leave.
        std::fs::OpenOptions::new().append(true).open(file(root)).unwrap().write_all(b"{\"id\":\"r3\",\"at\"\n").unwrap();
        append(root, &entry(4)).unwrap();
        assert_eq!(load(root).iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["r1", "r2", "r4"]);
        mark_undone(root, "r2").unwrap();
        let all = load(root);
        assert_eq!(all.iter().map(|e| e.outcome).collect::<Vec<_>>(), [Outcome::Done, Outcome::Undone, Outcome::Done]);
        assert_eq!(all[0], entry(1));
        // Nothing but the record is left in its folder.
        let left: Vec<_> = std::fs::read_dir(file(root).parent().unwrap()).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, ["history.jsonl"]);
    }

    #[test]
    fn only_the_most_recent_requests_are_remembered() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for n in 1..=KEEP + BATCH + 1 {
            append(root, &entry(n)).unwrap();
        }
        let all = load(root);
        assert_eq!(all.len(), KEEP);
        assert_eq!(all.last().unwrap().id, format!("r{}", KEEP + BATCH + 1));
        assert_eq!(all[0].id, format!("r{}", BATCH + 2));
    }

    #[test]
    fn what_changed_is_sorted_into_notes_with_titles_and_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("notes/research")).unwrap();
        std::fs::write(root.join("notes/research/flights.md"), "---\ntitle: Flights to Houston\n---\n\nBody\n").unwrap();
        std::fs::write(root.join("notes/plain-name.md"), "No frontmatter\n").unwrap();
        let changes = vec![
            ("notes/research/flights.md".to_string(), Change::Created),
            ("notes/plain-name.md".to_string(), Change::Changed),
            ("notes/gone.md".to_string(), Change::Deleted),
            ("assets/lunch.jpg".to_string(), Change::Created),
            (".cortex/schemas/apartment.yaml".to_string(), Change::Created),
        ];
        let (notes, files) = sort(root, None, None, &changes);
        assert_eq!(
            notes,
            [
                Touched { path: "notes/research/flights.md".into(), title: "Flights to Houston".into(), change: Change::Created },
                Touched { path: "notes/plain-name.md".into(), title: "plain-name".into(), change: Change::Changed },
                Touched { path: "notes/gone.md".into(), title: "gone".into(), change: Change::Deleted },
            ]
        );
        assert_eq!(files, ["assets/lunch.jpg", ".cortex/schemas/apartment.yaml"]);
    }

    #[test]
    fn an_entry_reads_and_writes_as_the_documented_json() {
        let mut one = entry(7);
        one.notes = vec![Touched { path: "notes/a.md".into(), title: "A".into(), change: Change::Created }];
        one.commit = Some("abc".into());
        let json = serde_json::to_value(&one).unwrap();
        assert_eq!(json["outcome"], "done");
        assert_eq!(json["notes"][0], serde_json::json!({"path": "notes/a.md", "title": "A", "change": "created"}));
        assert_eq!(json["question"], serde_json::Value::Null);
        assert!(one.can_undo());
        one.outcome = Outcome::Undone;
        assert!(!one.can_undo());
        // A line written before a field existed still reads.
        let old: Entry = serde_json::from_str(r#"{"id":"r1","at":"a","ended":"b","text":"t","model":"opus","outcome":"stopped","say":"Stopped."}"#).unwrap();
        assert_eq!((old.outcome, old.notes.len(), old.commit), (Outcome::Stopped, 0, None));
        // What it went on with is written only when there is something to write.
        assert!(json.get("session").is_none() && json.get("thread").is_none());
        let old: Entry = serde_json::from_str(r#"{"id":"r1","at":"a","ended":"b","text":"t","model":"opus","outcome":"done","say":""}"#).unwrap();
        assert_eq!((old.session.clone(), old.conversation()), (None, "r1"));
        one.session = Some("0a-1".into());
        one.thread = Some("r3".into());
        let json = serde_json::to_value(&one).unwrap();
        assert_eq!((json["session"].as_str(), json["thread"].as_str(), one.conversation()), (Some("0a-1"), Some("r3"), "r3"));
    }

    #[test]
    fn a_conversation_is_told_again_from_what_the_record_holds() {
        let mut first = entry(1);
        first.text = "Find flights to Houston".into();
        first.say = "The cheapest is 412.".into();
        first.question = Some("Which dates?".into());
        first.notes = vec![Touched { path: "notes/research/flights.md".into(), title: "Flights".into(), change: Change::Created }];
        let mut second = entry(2);
        second.thread = Some("r1".into());
        second.text = "x".repeat(TOLD_ASKED + 50);
        second.outcome = Outcome::Undone;
        let other = entry(3);
        let all = [first, second, other];
        let talk = conversation(&all, "r1");
        assert_eq!(talk.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["r1", "r2"]);
        let told = retell(&talk);
        assert!(told.contains("Asked on 2026-12-28: Find flights to Houston\nYou answered: The cheapest is 412.\nYou asked back: Which dates?\nWhat it wrote: notes/research/flights.md (created)\n"), "{told}");
        // A long request is cut, and one taken back is said to be.
        assert!(told.contains(&format!("{} […]\n", "x".repeat(TOLD_ASKED))) && !told.contains(&"x".repeat(TOLD_ASKED + 1)));
        assert!(told.contains("taken that back"));
        assert!(!told.contains("request 3") && told.ends_with("\nThe request now:\n"));
        // Only the last few requests of a long conversation are told.
        let long: Vec<Entry> = (0..TOLD + 3).map(entry).collect();
        let told = retell(&long.iter().collect::<Vec<_>>());
        assert!(!told.contains("request 2\n") && told.contains("request 3\n") && told.contains(&format!("request {}\n", TOLD + 2)));
    }
}
