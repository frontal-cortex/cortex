//! Offline briefings. The caller supplies its local calendar date. No index
//! refresh, recurrence processing, note writes or personal decisions here.
pub mod actions;
mod neural;
pub mod organizer;
pub mod proposals;
pub mod provider;
pub mod retrieval;

use crate::{
    error::{AppError, Result},
    note::{self, Note},
    vault,
};
use chrono::{Datelike, Duration, NaiveDate};
use pulldown_cmark::{Event, Options, Parser, Tag};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};

#[derive(Default, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
struct Scope {
    excluded: Vec<String>,
    inbox: Option<String>,
    topic_threshold: Option<usize>,
    project_threshold: Option<usize>,
    collections: BTreeMap<String, Mapping>,
}
#[derive(Deserialize, Serialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
struct Mapping {
    status: String,
    due: String,
    follow_up: Option<String>,
    priority: String,
    completed: String,
    done: String,
    waiting: String,
    parked: String,
}
impl Default for Mapping {
    fn default() -> Self {
        Self {
            status: "status".into(),
            due: "due".into(),
            follow_up: None,
            priority: "priority".into(),
            completed: "completed".into(),
            done: "done".into(),
            waiting: "waiting".into(),
            parked: "someday".into(),
        }
    }
}

impl Scope {
    fn read(root: &Path) -> Result<Self> {
        let path = root.join(".cortex/intelligence.yaml");
        let mut scope: Self = match fs::read_to_string(path) {
            Ok(raw) => serde_yaml::from_str(&raw)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(e) => return Err(e.into()),
        };
        scope.collections.entry("tasks".into()).or_default();
        let local = root.join(".git/info/cortex-exclusions");
        match fs::read_to_string(local) {
            Ok(raw) => scope.excluded.extend(
                raw.lines()
                    .filter(|l| !l.trim().is_empty())
                    .map(String::from),
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        for p in &mut scope.excluded {
            *p = p.trim().trim_end_matches('/').to_lowercase();
            if p.split('/').any(|s| matches!(s, "" | "." | "..")) || p.contains(['\\', '*', '?']) {
                return Err(AppError::Other(
                    "Use vault-relative paths in intelligence.yaml exclusions".into(),
                ));
            }
        }
        Ok(scope)
    }
    fn mapping_revision(&self) -> Result<String> {
        Ok(organizer::hash(&serde_yaml::to_string(&self.collections)?))
    }

    fn allows(&self, path: &Path) -> bool {
        let folded = path.to_string_lossy().to_lowercase();
        !self
            .excluded
            .iter()
            .any(|p| Path::new(&folded).starts_with(p))
    }
}

#[derive(Serialize, Debug, Clone)]
pub struct Item {
    pub id: String,
    pub thread: String,
    pub path: String,
    pub title: String,
    pub kind: String,
    pub date: Option<NaiveDate>,
    pub reason: String,
    pub priority: u8,
    pub occurrence: usize,
    pub revision: String,
    pub actionable: bool,
    #[serde(skip)]
    marker: Option<usize>,
}
#[derive(Default, Serialize, Debug)]
pub struct Brief {
    pub date: NaiveDate,
    pub monday: NaiveDate,
    pub queue: Vec<Item>,
    pub completed: Vec<Item>,
    #[serde(skip)]
    all_history: bool,
    pub unknown: Vec<Item>,
    pub upcoming: Vec<Item>,
    pub remaining: Vec<Item>,
    pub followups: Vec<Item>,
    pub captures: Vec<Item>,
    pub reviews: Vec<String>,
    pub skipped: usize,
}

fn field<'a>(n: &'a Note, key: &str) -> &'a str {
    n.frontmatter
        .get(key)
        .and_then(|v| v.get("start").unwrap_or(v).as_str())
        .unwrap_or("")
        .trim()
}
fn date(s: &str) -> Option<NaiveDate> {
    s.parse().ok()
}

fn mirrored_task(n: &Note, start: usize) -> bool {
    n.path.starts_with("notes/tasks/")
        && field(n, "type") == "task"
        && n.body[..start].trim() == "-"
        && n.body.lines().filter(|l| l.starts_with("- [")).count() == 1
}

impl Brief {
    fn new(at: NaiveDate) -> Result<Self> {
        let monday = at
            .checked_sub_signed(Duration::days(at.weekday().num_days_from_monday() as i64))
            .ok_or_else(|| AppError::Other("Date outside supported range".into()))?;
        Ok(Self {
            date: at,
            monday,
            ..Default::default()
        })
    }

    fn identify_duplicates(&mut self) {
        // A changed duplicate set is ambiguous. Never transfer an old dismissal
        // to the last surviving checkbox when an identical sibling disappears.
        let mut duplicates = BTreeMap::new();
        let key = |i: &Item| (i.path.clone(), i.title.clone(), i.date);
        for i in self
            .remaining
            .iter()
            .chain(self.upcoming.iter().filter(|i| {
                i.date
                    .is_some_and(|d| d.signed_duration_since(self.monday).num_days() >= 7)
            }))
            .filter(|i| i.kind == "checkbox")
        {
            *duplicates.entry(key(i)).or_insert(0usize) += 1;
        }
        for i in self
            .queue
            .iter_mut()
            .chain(&mut self.remaining)
            .chain(&mut self.upcoming)
            .filter(|i| i.kind == "checkbox")
        {
            if let Some(total) = duplicates.get(&key(i)).filter(|n| **n > 1) {
                i.id.push_str(&format!("-{total}"));
            }
        }
    }

    fn in_week(&self, d: NaiveDate) -> bool {
        (self.monday..=self.date).contains(&d)
    }

    fn task(&mut self, mut item: Item, done: bool) {
        if done {
            item.actionable = false;
            if item.date.is_none() {
                item.reason = "Completion date unknown".into();
                self.unknown.push(item)
            } else if item
                .date
                .is_some_and(|d| self.in_week(d) || (self.all_history && d <= self.date))
            {
                item.reason = "Completed".into();
                self.completed.push(item)
            }
            return;
        }
        if self.all_history {
            return;
        }
        let waiting = item.kind == "follow-up";
        if let Some(d) = item.date {
            if d <= self.date {
                item.reason = match (waiting, d == self.date) {
                    (true, true) => "Follow up today",
                    (true, false) => "Follow-up overdue",
                    (false, true) => "Due today",
                    (false, false) => "Overdue",
                }
                .into();
                self.queue.push(item.clone());
                if waiting {
                    self.followups.push(item);
                    return;
                }
            } else {
                item.reason = if waiting {
                    "Upcoming follow-up"
                } else {
                    "Upcoming deadline"
                }
                .into();
                self.upcoming.push(item.clone());
                if waiting {
                    return;
                }
            }
        }
        if item
            .date
            .is_none_or(|d| d.signed_duration_since(self.monday).num_days() < 7)
        {
            if item.reason.is_empty() {
                item.reason = if item.date.is_some() {
                    "Due this week"
                } else {
                    "Undated"
                }
                .into();
            }
            self.remaining.push(item);
        }
    }

    fn add(&mut self, n: &Note, scope: &Scope, revision: &str) {
        let mut counts = BTreeMap::new();
        let mut threads = BTreeMap::new();
        // Keep equal lines distinct, but ignore unrelated line insertions and whitespace.
        let mut make = |title: String, kind: &str, date: Option<NaiveDate>, priority: u8| {
            let normalized = title.split_whitespace().collect::<Vec<_>>().join(" ");
            let key = format!("{}\0{}\0{}\0{:?}", n.path, kind, normalized, date);
            let count = counts.entry(key.clone()).or_insert(0usize);
            *count += 1;
            let id = hex::encode(Sha256::digest(format!("{key}\0{count}")));
            let thread_key = format!("{}\0{}\0{}", n.path, kind, normalized);
            let occurrence = threads.entry(thread_key.clone()).or_insert(0usize);
            *occurrence += 1;
            Item {
                thread: hex::encode(Sha256::digest(format!("{thread_key}\0{occurrence}"))),
                id,
                occurrence: *count,
                revision: revision.to_owned(),
                actionable: kind != "capture",
                marker: None,
                path: n.path.clone(),
                title,
                kind: kind.into(),
                date,
                priority,
                reason: String::new(),
            }
        };
        if let Some(collection) = vault::row_collection(&n.path) {
            if collection == "weeks" && date(field(n, "week")) == Some(self.monday) {
                self.reviews.push(n.path.clone());
            }
            if let Some(m) = scope.collections.get(&collection) {
                if date(field(n, "created")).is_some_and(|d| d > self.date) {
                    return;
                }
                if let Some(history) = n
                    .frontmatter
                    .get("completion_history")
                    .and_then(|v| v.as_array())
                {
                    for entry in history {
                        let day = entry
                            .get("completed")
                            .and_then(|v| v.as_str())
                            .and_then(date);
                        self.task(make(note::infer_title(n), "task", day, 4), true);
                    }
                }
                let status = field(n, &m.status);
                if status.eq_ignore_ascii_case(&m.parked)
                    || matches!(
                        status.to_lowercase().as_str(),
                        "parked" | "cancelled" | "canceled" | "archived" | "dropped"
                    )
                {
                    return;
                }
                let done = status.eq_ignore_ascii_case(&m.done);
                let waiting = status.eq_ignore_ascii_case(&m.waiting);
                let key = if done {
                    &m.completed
                } else if waiting {
                    m.follow_up.as_ref().unwrap_or(&m.due)
                } else {
                    &m.due
                };
                let priority = match field(n, &m.priority) {
                    "p1" | "high" => 1,
                    "p2" | "medium" => 2,
                    "p3" | "low" => 3,
                    _ => 4,
                };
                let mut item = make(
                    note::infer_title(n),
                    if waiting { "follow-up" } else { "task" },
                    date(field(n, key)),
                    priority,
                );
                let fields = [&m.status, &m.completed, key];
                item.actionable = fields.iter().all(|f| !f.trim().is_empty())
                    && fields
                        .into_iter()
                        .collect::<std::collections::BTreeSet<_>>()
                        .len()
                        == 3
                    && m.due != m.status
                    && m.due != m.completed
                    && !m.done.trim().is_empty()
                    && n.frontmatter
                        .get(&m.status)
                        .is_none_or(|v| v.is_string() || v.is_null())
                    && n.frontmatter
                        .get("repeat")
                        .is_none_or(|v| v.as_str().and_then(crate::recurrence::parse).is_some());
                self.task(item, done);
                // Spawned rows carry their checklist forward. Count those
                // lines on the current occurrence only.
                if done && crate::recurrence::parse(field(n, "repeat")).is_some() {
                    return;
                }
            }
        }
        // Preserve previously recorded, explicit completions on standalone
        // notes. Organizer notes store the same event on their checkbox.
        if !n.path.starts_with("notes/tasks/")
            && !vault::row_collection(&n.path).is_some_and(|k| scope.collections.contains_key(&k))
            && organizer::closed(&field(n, "status").to_lowercase())
        {
            if let Some(day) = date(field(n, "completed")) {
                self.task(make(note::infer_title(n), "task", Some(day), 4), true);
            }
        }
        let journal = if self.all_history {
            None
        } else if n.path.starts_with("collections/journal/") {
            date(field(n, "date")).or_else(|| date(vault::stem(&n.path)))
        } else {
            n.path
                .strip_prefix("notes/journal/")
                .and_then(|p| p.rsplit('/').next())
                .and_then(|p| p.strip_suffix(".md"))
                .and_then(date)
        }
        .filter(|d| self.in_week(*d));
        let organizer = n.path.starts_with("notes/tasks/");
        if !organizer
            && journal.is_none()
            && !n.body.contains("@due(")
            && !n.body.contains("[ ]")
            && !n.body.contains("[x]")
            && !n.body.contains("[X]")
        {
            return;
        }
        for (event, range) in Parser::new_ext(&n.body, Options::ENABLE_TASKLISTS).into_offset_iter()
        {
            match event {
                Event::TaskListMarker(done) => {
                    let line = n.body[range.end..].lines().next().unwrap_or("").trim();
                    let split = |s: &str, tag: &str| {
                        s.rsplit_once(tag).and_then(|(text, suffix)| {
                            let day = date(suffix.strip_suffix(')')?)?;
                            text.ends_with(char::is_whitespace)
                                .then_some((text.trim_end().len(), day))
                        })
                    };
                    let completed = split(line, "@completed(");
                    let text = completed.map_or(line, |(len, _)| &line[..len]);
                    let due = split(text, "@due(");
                    let title = due.map_or(text, |(len, _)| &text[..len]);
                    if title.is_empty() {
                        continue;
                    }
                    let kind = if field(n, "commitment") == "waiting" {
                        "follow-up"
                    } else {
                        "checkbox"
                    };
                    let mut when = if done { completed } else { due }.map(|(_, day)| day);
                    let mut finished = done;
                    if organizer && mirrored_task(n, range.start) {
                        let status = field(n, "status").to_lowercase();
                        if matches!(status.as_str(), "done" | "resolved" | "completed") {
                            finished = true;
                            when = date(field(n, "completed")).or(completed.map(|(_, day)| day));
                        } else if organizer::closed(&status)
                            || matches!(status.as_str(), "parked" | "someday")
                        {
                            continue;
                        } else if !done && n.frontmatter.contains_key("due") {
                            when = date(field(n, "due"));
                        }
                    }
                    let mut item = make(title.to_owned(), kind, when, 4);
                    item.marker = Some(range.start);
                    item.actionable = !(organizer && n.frontmatter.contains_key("repeat"))
                        && !title.contains("@due(")
                        && !line.contains("@completed(")
                        && n.body[range.start..].starts_with("[ ]");
                    self.task(item, finished);
                }
                Event::Start(Tag::Item) if journal.is_some() => {
                    let line = n.body[range].trim();
                    if let Some((clock, text)) =
                        line.strip_prefix("- ").and_then(|s| s.split_once(' '))
                    {
                        if chrono::NaiveTime::parse_from_str(clock, "%H:%M").is_ok()
                            && !matches!(text.trim(), "" | "—" | "-")
                            && !text.contains("[[")
                            && !text
                                .split_whitespace()
                                .any(|w| w.starts_with('#') && w.len() > 1)
                        {
                            let mut item = make(text.to_owned(), "capture", journal, 4);
                            item.reason = clock.to_owned();
                            self.captures.push(item);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

fn scan(
    root: &Path,
    scope: &Scope,
    active: impl Fn() -> bool,
    mut visit: impl FnMut(Note, &str),
) -> Result<usize> {
    let mut skipped = 0;
    for entry in walkdir::WalkDir::new(root)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let rel = e.path().strip_prefix(root).unwrap();
            scope.allows(rel)
                && !e.file_name().to_string_lossy().starts_with('.')
                && !(e.depth() == 1
                    && matches!(
                        rel.to_str(),
                        Some("templates" | "assets" | "AGENTS.md" | "VAULT.md")
                    ))
        })
    {
        if !active() {
            return Err(AppError::NoVault);
        }
        let Ok(entry) = entry else {
            skipped += 1;
            continue;
        };
        if !entry.file_type().is_file()
            || entry.path().extension().and_then(|s| s.to_str()) != Some("md")
        {
            continue;
        }
        let path = entry
            .path()
            .strip_prefix(root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        if path.starts_with("collections/") && vault::row_collection(&path).is_none() {
            continue;
        }
        let Ok(s) = fs::read_to_string(entry.path()) else {
            skipped += 1;
            continue;
        };
        match note::parse_note(&path, &s).ok() {
            Some(n) => visit(n, &s),
            None => skipped += 1,
        }
    }
    Ok(skipped)
}

pub fn brief(root: &Path, at: NaiveDate) -> Result<Brief> {
    brief_while(root, at, || true)
}

/// The app can switch vaults while this runs on its blocking pool.
pub fn brief_while(root: &Path, at: NaiveDate, active: impl Fn() -> bool) -> Result<Brief> {
    let scope = Scope::read(root)?;
    let mut b = Brief::new(at)?;
    let mut filed = std::collections::BTreeSet::new();
    b.skipped = scan(root, &scope, active, |n, raw| {
        let key = field(&n, "capture_evidence");
        if !key.is_empty() {
            filed.insert(key.to_owned());
        }
        b.add(&n, &scope, &organizer::hash(raw))
    })?;
    b.captures.retain(|i| {
        i.title
            .split_inclusive(['.', '!', '?', ';', '\n'])
            .any(|s| {
                !organizer::words(s).is_empty()
                    && !filed.contains(&organizer::evidence_key(&i.path, s))
            })
    });
    b.identify_duplicates();
    b.upcoming.sort_by_key(|i| (i.date, i.priority));
    b.queue.sort_by(|a, b| {
        (a.date, a.priority, &a.path, &a.id).cmp(&(b.date, b.priority, &b.path, &b.id))
    });
    if scope != Scope::read(root)? {
        return Err(AppError::Other(
            "Briefing settings changed during refresh. Please retry.".into(),
        ));
    }
    Ok(b)
}

impl Brief {
    /// Explicit, dated copy. Quote evidence as code so captured Markdown can
    /// never become another checkbox, embed or executable view in the copy.
    pub fn snapshot(&self) -> String {
        let mut text = format!(
            "---\ntitle: Weekly summary · {end}\ncreated: '{end}'\ntype: note\n---\n\nWeek of {start} through {end}\n",
            end = self.date, start = self.monday
        );
        for (label, items) in [
            ("Completed", &self.completed),
            ("Remaining commitments", &self.remaining),
            ("Follow-ups due", &self.followups),
            ("Uncategorized captures", &self.captures),
        ] {
            text.push_str(&format!("\n## {label} ({})\n\n", items.len()));
            for item in items {
                let title = item
                    .title
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .replace('`', "ˋ");
                let path = item.path.replace(['\n', '\r', '`'], " ");
                text.push_str(&format!(
                    "- `{title}` · {} {} · `{path}`\n",
                    item.reason,
                    item.date.map(|d| d.to_string()).unwrap_or_default()
                ));
            }
        }
        if !self.reviews.is_empty() {
            text.push_str("\n## Weekly Review\n\n");
            for path in &self.reviews {
                text.push_str(&format!(
                    "- [[{}]]\n",
                    path.trim_end_matches(".md")
                        .replace(['\n', '\r', '[', ']'], " ")
                ));
            }
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(std::path::PathBuf);
    impl Fixture {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("brief-{}-{name}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn put(&self, path: &str, text: &str) {
            let path = self.0.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        fn read(&self) -> Brief {
            brief(&self.0, date("2026-12-14").unwrap()).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn ranking_scope_and_history() {
        let f = Fixture::new("ranking");
        assert!(f.read().queue.is_empty());
        f.put(".cortex/intelligence.yaml","excluded: [notes/private/]\ncollections:\n  work:\n    due: deadline\n    status: stage\n    done: shipped\n    follow_up: chase\n");
        f.put("notes/private/one.md", "- [ ] Secret @due(2026-12-01)");
        f.put(
            "collections/work/x.md",
            "---\ntitle: Early\ndeadline: 2026-12-12\n---",
        );
        f.put(
            "collections/work/y.md",
            "---\nstage: waiting\ndeadline: 2026-12-10\nchase: 2026-12-19\n---",
        );
        for (name, status, priority, due) in [
            ("B", "doing", "p2", "14"),
            ("A", "todo", "p1", "14"),
            ("C", "waiting", "p3", "13"),
            ("D", "someday", "p1", "12"),
            ("E", "done", "p1", "12"),
            ("F", "todo", "p1", "18"),
            ("_template", "todo", "p1", "11"),
        ] {
            f.put(&format!("collections/tasks/{name}.md"),&format!("---\ntitle: {name}\nstatus: {status}\npriority: {priority}\ndue: 2026-12-{due}\ncompleted: 2026-12-14\n---"));
        }
        let b = f.read();
        assert_eq!(
            b.queue.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(),
            ["Early", "C", "A", "B"]
        );
        assert_eq!(b.queue[1].reason, "Follow-up overdue");
        assert_eq!(b.completed[0].title, "E");
        assert_eq!(b.remaining.len(), 4);
        assert_eq!(b.followups.len(), 1);
        assert!(!f.0.join(".brain").exists());
        f.put(".cortex/intelligence.yaml", "exclude: [notes/private]");
        assert!(brief(&f.0, b.date).is_err());
    }
    #[test]
    fn single_organizer_task_respects_property_edits() {
        let f = Fixture::new("mirrored");
        for status in ["cancelled", "someday", "done", "todo"] {
            f.put("notes/tasks/task.md",&format!("---\ntype: task\nstatus: {status}\ndue: 2026-12-30\ncompleted: 2026-12-14\n---\n- [ ] Call @due(2026-12-14)"));
            let b = f.read();
            assert!(b.queue.is_empty());
            assert_eq!(b.completed.len(), usize::from(status == "done"));
            assert_eq!(b.upcoming.len(), usize::from(status == "todo"));
        }
    }
    #[test]
    fn markdown_and_review() {
        let f = Fixture::new("markdown");
        let body="- [ ] Buy milk @due(2026-12-14)\n- [ ] Buy milk @due(2026-12-14)\n- [X] Done @due(2026-12-10)\n- [x] Sent @completed(2026-12-14)\n\n```\n- [ ] Ignore @due(2026-12-12)\n```";
        f.put("notes/list.md", body);
        f.put(
            "notes/journal/me/2026-12-14.md",
            "- 11:12 Untagged\n- 12:45 #work Filed\n- 13:15 [[Linked]]",
        );
        f.put("notes/journal/2026-12-13.md", "- 12:00 Last week");
        f.put(
            "collections/weeks/plan.md",
            "---\nweek: 2026-12-14\n---\nMy plan",
        );
        let b = f.read();
        assert_eq!(b.queue.len(), 2);
        assert_ne!(b.queue[0].id, b.queue[1].id);
        assert!(b
            .queue
            .iter()
            .all(|i| b.remaining.iter().any(|r| r.id == i.id)));
        f.put("notes/list.md", "- [ ] Buy milk @due(2026-12-14)");
        assert!(b.queue.iter().all(|i| i.id != f.read().queue[0].id));
        assert_eq!(b.completed.len(), 1);
        assert_eq!(b.captures.len(), 1);
        assert_eq!(b.reviews, ["collections/weeks/plan.md"]);
        assert!(b.snapshot().contains("[[collections/weeks/plan]]"));
        assert_eq!(b.unknown.len(), 1);
        assert!(!b.snapshot().contains("Completion date unknown"));
        f.put("notes/ideas.md", "- [ ] Try this");
        assert!(f.read().remaining.iter().any(|i| i.title == "Try this"));
        f.put("notes/list.md", &format!("Some prose\n\n{body}"));
        assert_eq!(b.queue[0].id, f.read().queue[0].id);
    }

    #[test]
    fn ignores_private_sources_and_rechecks_scope() {
        let f = Fixture::new("scope");
        f.put("notes/PRIVATE/a.md", "- [ ] Secret @due(2026-12-14)");
        f.put("templates/task.md", "- [ ] Template @due(2026-12-14)");
        f.put(
            "collections/journal/log.md",
            "---\ndate: 2026-12-14\n---\n- 08:00 —\n- 09:00 A thought\n- 10:00 Filed\n  #work",
        );
        f.put(
            "collections/tasks/future.md",
            "---\ncreated: 2026-12-18\ndue: 2026-12-13\n---",
        );
        f.put(".cortex/intelligence.yaml", "excluded: [notes/private]");
        let b = f.read();
        assert!(b.queue.is_empty());
        assert_eq!(b.captures.len(), 1);
        assert_eq!(b.captures[0].title, "A thought");
        assert!(!b.snapshot().contains("Secret"));
        assert!(brief_while(&f.0, b.date, || false).is_err());
        assert!(brief_while(&f.0, b.date, || {
            f.put(".cortex/intelligence.yaml", "excluded: [notes]");
            true
        })
        .is_err());
    }
}

#[cfg(test)]
mod workflow;

pub fn capture_folder(root: &Path) -> Result<String> {
    let scope = Scope::read(root)?;
    let p = scope.inbox.as_deref().unwrap_or("").trim_end_matches('/');
    if !p.starts_with("notes/")
        || p.contains(['\\', ':'])
        || p.split('/').any(|s| s.is_empty() || s.starts_with('.'))
        || !scope.allows(Path::new(p))
    {
        return Err(AppError::Other(
            "Configure an included inbox folder under notes/".into(),
        ));
    }
    Ok(p.to_owned())
}

/// Any change in what a rule is permitted to see needs a fresh dry run.
pub fn exclusion_revision(root: &Path) -> Result<String> {
    Ok(organizer::hash(&format!(
        "{:?}",
        Scope::read(root)?.excluded
    )))
}
