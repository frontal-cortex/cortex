//! Everything in the vault that belongs to a day, for a calendar of the whole
//! vault rather than of one collection.
//!
//! A note or a row is on a day when it was logged that day (`created`), when
//! any other property of it holds that date (an issue's `visit_on`, a
//! measurement's `date`, a task's `due`) or a range that covers it, when it is
//! that day's journal note, or when an open task in the briefing is dated to
//! it. One thing on one day is one item, with every reason it is there:
//! an issue found and logged on the 27th is on the 27th once, as "Logged" and
//! "Found on".
//!
//! Nothing is written, and nothing here decides what a date means: the
//! property's own name is the label.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use chrono::NaiveDate;
use serde::Serialize;

use crate::error::{AppError, Result};

/// The most days one reading covers: a year and its neighbouring weeks.
pub const LONGEST: i64 = 400;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Item {
    /// The note or row to open, vault-relative.
    pub path: String,
    pub title: String,
    /// What it is filed under, as a person reads it: a collection's own
    /// title, "Journal", "Notes" or "Tasks".
    pub group: String,
    /// The collection's folder name, for a row.
    pub collection: Option<String>,
    /// row | note | journal | task
    pub kind: String,
    /// Why it is on this day: "Logged", "Visit on", "Due". Never empty.
    pub labels: Vec<String>,
    /// For a range that covers this day, where it starts and ends.
    pub start: Option<String>,
    pub end: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Day {
    pub date: String,
    pub items: Vec<Item>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Calendar {
    pub from: String,
    pub to: String,
    /// Only the days that hold something, earliest first.
    pub days: Vec<Day>,
}

/// One dated property of a file: its key and the days it covers.
#[derive(Debug, Clone)]
struct Dated {
    key: String,
    start: NaiveDate,
    end: NaiveDate,
}

/// What a file says about days, kept while the file is unchanged.
#[derive(Debug, Clone)]
struct Facts {
    title: String,
    dated: Vec<Dated>,
}

struct Kept {
    len: u64,
    modified: SystemTime,
    facts: Option<Facts>,
}

/// A month is asked for again each time it is turned to, and a vault is
/// mostly files that have not changed: only a changed file is parsed again.
fn kept() -> &'static Mutex<HashMap<PathBuf, Kept>> {
    static KEPT: OnceLock<Mutex<HashMap<PathBuf, Kept>>> = OnceLock::new();
    KEPT.get_or_init(Default::default)
}

fn day(text: &str) -> Option<NaiveDate> {
    // A date with a time after it is that day.
    let head = text.get(..10)?;
    if text.len() > 10 && !matches!(text.as_bytes()[10], b'T' | b' ') {
        return None;
    }
    NaiveDate::parse_from_str(head, "%Y-%m-%d").ok()
}

/// The days a frontmatter value names: a date, or a `{start, end}` range.
fn span(value: &serde_json::Value) -> Option<(NaiveDate, NaiveDate)> {
    match value {
        serde_json::Value::String(text) => day(text).map(|d| (d, d)),
        serde_json::Value::Object(map) => {
            let start = day(map.get("start")?.as_str()?)?;
            let end = map.get("end").and_then(|e| e.as_str()).and_then(day).unwrap_or(start);
            Some((start, end.max(start)))
        }
        _ => None,
    }
}

fn facts(path: &Path) -> Option<Facts> {
    let meta = std::fs::metadata(path).ok()?;
    let (len, modified) = (meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH));
    // File times tick in coarse steps: a file touched a moment ago is read again.
    let settled = SystemTime::now().duration_since(modified).is_ok_and(|age| age.as_secs() >= 2);
    if settled {
        if let Some(k) = kept().lock().unwrap().get(path) {
            if k.len == len && k.modified == modified {
                return k.facts.clone();
            }
        }
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    let found = std::fs::read_to_string(path).ok().and_then(|text| crate::note::parse_note(stem, &text).ok()).map(|note| {
        let title = note.frontmatter.get("title").and_then(|t| t.as_str()).map(str::trim).filter(|t| !t.is_empty()).unwrap_or(stem).to_string();
        let dated = note
            .frontmatter
            .iter()
            // A row named for its day ("2026-12-27") is not on that day for its name.
            .filter(|(key, _)| key.as_str() != "title")
            .filter_map(|(key, value)| span(value).map(|(start, end)| Dated { key: key.clone(), start, end }))
            .collect();
        Facts { title, dated }
    });
    kept().lock().unwrap().insert(path.to_path_buf(), Kept { len, modified, facts: found.clone() });
    found
}

/// A property's name as a label: `visit_on` reads "Visit on".
fn label(key: &str, row: bool) -> String {
    if key == "created" {
        return if row { "Logged" } else { "Created" }.into();
    }
    let words = key.replace(['_', '-'], " ");
    let mut letters = words.trim().chars();
    match letters.next() {
        Some(first) => first.to_uppercase().collect::<String>() + letters.as_str(),
        None => "Date".into(),
    }
}

/// A collection's own title (its `_index.md`), or its folder name set as a title.
fn collection_title(root: &Path, name: &str) -> String {
    let index = root.join("collections").join(name).join("_index.md");
    std::fs::read_to_string(index)
        .ok()
        .and_then(|text| crate::note::parse_note("_index", &text).ok())
        .and_then(|note| note.frontmatter.get("title").and_then(|t| t.as_str()).map(str::trim).filter(|t| !t.is_empty()).map(str::to_string))
        .unwrap_or_else(|| label(name, false))
}

/// The day a journal note is for: a file named for a date, in a folder named
/// `journal` or in someone's own folder inside it (`notes/journal/sam/`). The
/// side panels leave these notes out of their lists by the same rule, because
/// they are found here.
fn journal_day(rel: &str) -> Option<NaiveDate> {
    let path = Path::new(rel);
    let kept = path.parent()?.components().any(|c| c.as_os_str().to_str().is_some_and(|name| name.eq_ignore_ascii_case("journal")));
    if !kept {
        return None;
    }
    let stem = path.file_stem()?.to_str()?;
    (stem.len() == 10).then(|| day(stem)).flatten()
}

/// Journal first, then collections by title, then loose notes, then tasks.
fn rank(item: &Item) -> u8 {
    match item.kind.as_str() {
        "journal" => 0,
        "row" => 1,
        "note" => 2,
        _ => 3,
    }
}

struct Gathering {
    from: NaiveDate,
    to: NaiveDate,
    days: BTreeMap<NaiveDate, Vec<Item>>,
}

impl Gathering {
    /// Put one thing on one day, or add a reason to it if it is there already.
    fn put(&mut self, on: NaiveDate, item: Item) {
        if on < self.from || on > self.to {
            return;
        }
        let items = self.days.entry(on).or_default();
        match items.iter_mut().find(|i| i.path == item.path && i.title == item.title) {
            Some(there) => {
                for label in item.labels {
                    if !there.labels.contains(&label) {
                        there.labels.push(label);
                    }
                }
                if there.start.is_none() {
                    there.start = item.start;
                    there.end = item.end;
                }
            }
            None => items.push(item),
        }
    }
}

/// Everything dated from `from` to `to`, both included.
///
/// `tasks` are open tasks from the briefing, as (path, title, date): they are
/// handed in because the briefing is read with the vault's own scope and the
/// viewer's date, which the caller has.
pub fn read(root: &Path, from: NaiveDate, to: NaiveDate, tasks: &[(String, String, NaiveDate)]) -> Result<Calendar> {
    if to < from {
        return Err(AppError::Other("A calendar ends on or after the day it starts.".into()));
    }
    if (to - from).num_days() > LONGEST {
        return Err(AppError::Other("That is more of the calendar than is read at once.".into()));
    }
    let mut gathering = Gathering { from, to, days: BTreeMap::new() };
    let mut titles: HashMap<String, String> = HashMap::new();
    for entry in walkdir::WalkDir::new(root).sort_by_file_name().into_iter().filter_entry(|e| {
        if e.depth() == 0 {
            return true;
        }
        let name = e.file_name().to_string_lossy();
        // Hidden folders are the app's own, the trash and git; templates and
        // assets hold nothing that happened on a day.
        !name.starts_with('.') && !(e.depth() == 1 && matches!(name.as_ref(), "templates" | "assets" | "AGENTS.md" | "VAULT.md"))
    }) {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
        // `_index.md` is a collection's page and `_template-…` a row to copy.
        if !entry.file_type().is_file() || path.extension().and_then(|s| s.to_str()) != Some("md") || stem.starts_with('_') {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let rel = rel.to_string_lossy().replace('\\', "/");
        let Some(found) = facts(path) else { continue };
        let collection = rel.strip_prefix("collections/").and_then(|rest| rest.split_once('/')).map(|(name, _)| name.to_string());
        let journal = journal_day(&rel);
        let (group, kind) = match (&collection, journal) {
            (_, Some(_)) => ("Journal".to_string(), "journal"),
            (Some(name), None) => (titles.entry(name.clone()).or_insert_with(|| collection_title(root, name)).clone(), "row"),
            (None, None) => ("Notes".to_string(), "note"),
        };
        let item = |labels: Vec<String>, range: Option<(NaiveDate, NaiveDate)>| Item {
            path: rel.clone(),
            title: found.title.clone(),
            group: group.clone(),
            collection: collection.clone(),
            kind: kind.into(),
            labels,
            start: range.map(|(start, _)| start.to_string()),
            end: range.map(|(_, end)| end.to_string()),
        };
        if let Some(on) = journal {
            gathering.put(on, item(vec!["Journal".into()], None));
        }
        for dated in &found.dated {
            // A journal note is on its own day already; being made that day adds nothing.
            if journal == Some(dated.start) && dated.key == "created" {
                continue;
            }
            let label = label(&dated.key, collection.is_some());
            if dated.start == dated.end {
                gathering.put(dated.start, item(vec![label], None));
                continue;
            }
            // A range is on every day it covers, inside what was asked for.
            let mut on = dated.start.max(from);
            while on <= dated.end.min(to) {
                gathering.put(on, item(vec![label.clone()], Some((dated.start, dated.end))));
                on = on.succ_opt().ok_or_else(|| AppError::Other("That date is out of range.".into()))?;
            }
        }
    }
    for (path, title, on) in tasks {
        // A task that is a note or a row of its own is on that day already, by its date property.
        let there = gathering.days.get(on).is_some_and(|items| items.iter().any(|i| &i.path == path && &i.title == title));
        if !there {
            gathering.put(*on, Item {
                path: path.clone(),
                title: title.clone(),
                group: "Tasks".into(),
                collection: None,
                kind: "task".into(),
                labels: vec!["Due".into()],
                start: None,
                end: None,
            });
        }
    }
    let days = gathering
        .days
        .into_iter()
        .map(|(date, mut items)| {
            items.sort_by(|a, b| (rank(a), &a.group, &a.title, &a.path).cmp(&(rank(b), &b.group, &b.title, &b.path)));
            Day { date: date.to_string(), items }
        })
        .collect();
    Ok(Calendar { from: from.to_string(), to: to.to_string(), days })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(text: &str) -> NaiveDate {
        NaiveDate::parse_from_str(text, "%Y-%m-%d").unwrap()
    }

    fn vault() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let put = |rel: &str, text: &str| {
            let path = dir.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        put("collections/apartment/_index.md", "---\ntitle: Apartment Issues\ncreated: 2026-12-27\n---\n");
        put("collections/apartment/_template-apartment.md", "---\ntitle: New issue\ncreated: 2026-12-27\n---\n");
        put(
            "collections/apartment/garage-door.md",
            "---\ntitle: Garage door stuck\ncreated: 2026-12-27\nfound_on: 2026-12-27\nvisit_on: 2027-01-03\nfixed_on: null\ncost: 750\n---\n",
        );
        put("collections/muscle/row-1.md", "---\ntitle: 2026-12-27\ncreated: 2026-12-27\ndate: 2026-12-27\narm_left: 1\n---\n");
        put("collections/trips/lisbon.md", "---\ntitle: Lisbon\ncreated: 2026-11-02\ntrip:\n  start: 2026-12-30\n  end: 2027-01-02\n---\n");
        put("notes/journal/2026-12-27.md", "---\ntitle: 2026-12-27\ncreated: 2026-12-27\n---\nA day.\n");
        put("notes/ideas/boat.md", "---\ntitle: Build a boat\ncreated: 2026-12-28T09:30\ndue: 2027-01-03\n---\n");
        put("notes/plain.md", "No frontmatter at all.\n");
        put("templates/daily.md", "---\ntitle: Daily\ncreated: 2026-12-27\n---\n");
        put(".trash/old.md", "---\ntitle: Old\ncreated: 2026-12-27\n---\n");
        put("VAULT.md", "---\ncreated: 2026-12-27\n---\n");
        dir
    }

    fn on<'a>(calendar: &'a Calendar, date: &str) -> Vec<(&'a str, &'a str, Vec<&'a str>)> {
        calendar
            .days
            .iter()
            .find(|day| day.date == date)
            .map(|day| day.items.iter().map(|i| (i.group.as_str(), i.title.as_str(), i.labels.iter().map(String::as_str).collect())).collect())
            .unwrap_or_default()
    }

    #[test]
    fn a_journal_day_is_named_for_a_date_under_a_journal_folder() {
        assert_eq!(journal_day("notes/journal/2026-12-27.md"), day("2026-12-27"));
        assert_eq!(journal_day("notes/journal/sam/2026-12-27.md"), day("2026-12-27"));
        assert_eq!(journal_day("notes/Journal/2026-12-27.md"), day("2026-12-27"));
        assert_eq!(journal_day("notes/journal/how-i-journal.md"), None);
        assert_eq!(journal_day("notes/2026-12-27.md"), None);
    }

    #[test]
    fn a_day_holds_what_was_logged_on_it_and_what_is_dated_to_it() {
        let dir = vault();
        let calendar = read(dir.path(), d("2026-12-01"), d("2027-01-31"), &[]).unwrap();
        assert_eq!(
            on(&calendar, "2026-12-27"),
            [
                ("Journal", "2026-12-27", vec!["Journal"]),
                ("Apartment Issues", "Garage door stuck", vec!["Logged", "Found on"]),
                ("Muscle", "2026-12-27", vec!["Logged", "Date"]),
            ]
        );
        assert_eq!(on(&calendar, "2026-12-28"), [("Notes", "Build a boat", vec!["Created"])]);
        assert_eq!(
            on(&calendar, "2027-01-03"),
            [("Apartment Issues", "Garage door stuck", vec!["Visit on"]), ("Notes", "Build a boat", vec!["Due"])]
        );
        // Only days that hold something are listed, earliest first.
        let dates: Vec<&str> = calendar.days.iter().map(|day| day.date.as_str()).collect();
        assert_eq!(dates, ["2026-12-27", "2026-12-28", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
    }

    #[test]
    fn a_range_is_on_every_day_it_covers_and_says_where_it_runs() {
        let dir = vault();
        let calendar = read(dir.path(), d("2026-12-31"), d("2027-01-01"), &[]).unwrap();
        assert_eq!(calendar.days.len(), 2);
        let trip = &calendar.days[0].items[0];
        assert_eq!((trip.title.as_str(), trip.labels.as_slice()), ("Lisbon", ["Trip".to_string()].as_slice()));
        assert_eq!((trip.start.as_deref(), trip.end.as_deref()), (Some("2026-12-30"), Some("2027-01-02")));
        assert_eq!(trip.collection.as_deref(), Some("trips"));
    }

    #[test]
    fn templates_the_trash_and_a_collections_own_page_are_not_on_any_day() {
        let dir = vault();
        let calendar = read(dir.path(), d("2026-12-27"), d("2026-12-27"), &[]).unwrap();
        let paths: Vec<&str> = calendar.days[0].items.iter().map(|i| i.path.as_str()).collect();
        assert_eq!(paths, ["notes/journal/2026-12-27.md", "collections/apartment/garage-door.md", "collections/muscle/row-1.md"]);
    }

    #[test]
    fn an_open_task_is_on_its_day_once() {
        let dir = vault();
        let tasks = [
            ("notes/journal/2026-12-27.md".to_string(), "Call the landlord".to_string(), d("2027-01-03")),
            // This one is the note itself, already there by its `due`.
            ("notes/ideas/boat.md".to_string(), "Build a boat".to_string(), d("2027-01-03")),
            ("notes/ideas/boat.md".to_string(), "Out of range".to_string(), d("2028-01-01")),
        ];
        let calendar = read(dir.path(), d("2027-01-03"), d("2027-01-03"), &tasks).unwrap();
        assert_eq!(
            on(&calendar, "2027-01-03"),
            [
                ("Apartment Issues", "Garage door stuck", vec!["Visit on"]),
                ("Notes", "Build a boat", vec!["Due"]),
                ("Tasks", "Call the landlord", vec!["Due"]),
            ]
        );
        assert_eq!(calendar.days[0].items[2].kind, "task");
    }

    #[test]
    fn a_changed_file_is_read_again() {
        let dir = vault();
        let row = dir.path().join("collections/muscle/row-1.md");
        assert_eq!(on(&read(dir.path(), d("2026-12-29"), d("2026-12-29"), &[]).unwrap(), "2026-12-29"), []);
        std::fs::write(&row, "---\ntitle: Moved\ncreated: 2026-12-29\n---\n").unwrap();
        assert_eq!(on(&read(dir.path(), d("2026-12-29"), d("2026-12-29"), &[]).unwrap(), "2026-12-29"), [("Muscle", "Moved", vec!["Logged"])]);
    }

    #[test]
    fn a_span_that_is_backwards_or_too_long_is_refused() {
        let dir = vault();
        assert!(read(dir.path(), d("2026-12-02"), d("2026-12-01"), &[]).is_err());
        assert!(read(dir.path(), d("2026-01-01"), d("2027-12-31"), &[]).is_err());
        assert!(read(dir.path(), d("2026-01-01"), d("2026-12-31"), &[]).is_ok());
    }

    #[test]
    fn only_a_date_is_read_as_one() {
        assert_eq!(day("2026-12-27"), Some(d("2026-12-27")));
        assert_eq!(day("2026-12-27T09:30"), Some(d("2026-12-27")));
        assert_eq!(day("2026-12-27 09:30"), Some(d("2026-12-27")));
        for not in ["2026-12-277", "2026-13-01", "27/12/2026", "", "2026-12-27x", "tomorrow"] {
            assert_eq!(day(not), None, "{not}");
        }
        assert_eq!(label("visit_on", true), "Visit on");
        assert_eq!(label("created", true), "Logged");
        assert_eq!(label("created", false), "Created");
    }
}
