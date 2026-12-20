//! Shared, scoped input for all seven jobs. Only source references and
//! short passages cross the UI boundary.
use super::{date, field, scan, Scope};
use crate::{
    error::{AppError, Result},
    note::{self, Note},
    tags, vault,
};
use chrono::{Datelike, Duration, NaiveDate};
use pulldown_cmark::{Event, Parser, Tag};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

pub(super) fn err(s: &str) -> AppError {
    AppError::Other(s.into())
}
pub(super) fn hash(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}
pub(super) fn words(s: &str) -> String {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|x| !x.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
pub(super) fn snippet(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(320)
        .collect()
}
pub(super) fn contains(text: &str, name: &str) -> bool {
    let key = words(name);
    !key.is_empty() && format!(" {} ", words(text)).contains(&format!(" {key} "))
}

#[derive(Clone, Serialize, Debug)]
pub struct Source {
    pub path: String,
    pub title: String,
    pub revision: String,
    pub kind: String,
    pub status: String,
    pub tags: Vec<String>,
    pub date: Option<NaiveDate>,
    pub project: String,
}
pub(super) struct Doc {
    pub info: Source,
    pub note: Note,
    pub raw: String,
    pub links: Vec<String>,
}
pub(super) struct Corpus {
    pub docs: BTreeMap<String, Doc>,
    aliases: BTreeMap<String, BTreeSet<String>>,
    pub scope: Scope,
    pub skipped: usize,
}
impl Corpus {
    pub fn load(root: &Path) -> Result<Self> {
        let scope = Scope::read(root)?;
        let mut docs = BTreeMap::new();
        let skipped = scan(
            root,
            &scope,
            || true,
            |n, raw| {
                let path = n.path.clone();
                let collection = vault::row_collection(&path).unwrap_or_default();
                let kind = match collection.as_str() {
                    "projects" => "project",
                    "goals" => "goal",
                    "people" | "contacts" => "person",
                    "journal" => "journal",
                    _ if scope.collections.contains_key(&collection) => "task",
                    _ if path.starts_with("notes/people/") => "person",
                    _ if path.starts_with("notes/projects/") => "project",
                    _ if path.starts_with("notes/journal/") => "journal",
                    _ => field(&n, "type"),
                };
                let status_key = scope
                    .collections
                    .get(&collection)
                    .map(|m| m.status.as_str())
                    .unwrap_or("status");
                let status = field(&n, status_key);
                let mapping = scope.collections.get(&collection);
                let info = Source {
                    path: path.clone(),
                    title: note::infer_title(&n),
                    kind: kind.into(),
                    revision: hash(raw),
                    status: if mapping.is_some_and(|m| status.eq_ignore_ascii_case(&m.done)) {
                        "done".into()
                    } else if mapping.is_some_and(|m| status.eq_ignore_ascii_case(&m.waiting)) {
                        "waiting".into()
                    } else if mapping.is_some_and(|m| status.eq_ignore_ascii_case(&m.parked)) {
                        "parked".into()
                    } else if kind == "task"
                        && path.starts_with("notes/tasks/")
                        && n.body
                            .lines()
                            .any(|l| l.starts_with("- [x] ") || l.starts_with("- [X] "))
                        && !n.body.lines().any(|l| l.starts_with("- [ ] "))
                    {
                        "done".into()
                    } else {
                        status.to_lowercase()
                    },
                    project: field(&n, "project").into(),
                    tags: tags::note_tags(&n),
                    date: date(field(&n, "date"))
                        .or_else(|| date(vault::stem(&path)))
                        .or_else(|| date(field(&n, "created"))),
                };
                let links = note::extract_wiki_links(&n.body)
                    .into_iter()
                    .map(|l| l.target)
                    .collect();
                docs.insert(
                    path,
                    Doc {
                        info,
                        note: n,
                        raw: raw.to_owned(),
                        links,
                    },
                );
            },
        )?;
        let mut aliases = BTreeMap::<String, BTreeSet<String>>::new();
        for (path, d) in &docs {
            for key in [vault::stem(path), &d.info.title] {
                aliases
                    .entry(key.to_lowercase())
                    .or_default()
                    .insert(path.clone());
            }
        }
        let c = Self {
            docs,
            aliases,
            scope,
            skipped,
        };
        c.check(root)?;
        Ok(c)
    }
    pub fn check(&self, root: &Path) -> Result<()> {
        if self.scope != Scope::read(root)? {
            return Err(err("Scope changed. Refresh first."));
        }
        Ok(())
    }
    pub fn get(&self, path: &str) -> Result<&Doc> {
        self.docs
            .get(path)
            .ok_or_else(|| err("Source unavailable or excluded"))
    }
    pub fn resolve(&self, name: &str) -> Vec<&Doc> {
        if let Some(d) = self
            .docs
            .get(name)
            .or_else(|| self.docs.get(&format!("{name}.md")))
        {
            return vec![d];
        }
        self.aliases
            .get(&name.to_lowercase())
            .into_iter()
            .flatten()
            .filter_map(|path| self.docs.get(path))
            .collect()
    }
    pub fn destination(&self) -> String {
        if self.scope.allows(Path::new("collections/tasks"))
            && (self
                .docs
                .keys()
                .any(|p| p.starts_with("collections/tasks/")))
        {
            "collections/tasks".into()
        } else {
            "notes/tasks".into()
        }
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Candidate {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub evidence: String,
    pub due: Option<NaiveDate>,
    pub uncertainty: String,
    pub people: Vec<String>,
    pub projects: Vec<String>,
    pub tags: Vec<String>,
    pub mentions: Vec<String>,
    pub existing: Vec<String>,
    pub state: String,
}
#[derive(Clone, Serialize, Debug)]
pub struct Capture {
    pub id: String,
    pub path: String,
    pub revision: String,
    pub quote: String,
    pub date: Option<NaiveDate>,
    pub occurrence: usize,
    pub candidates: Vec<Candidate>,
}
#[derive(Serialize, Debug)]
pub struct Inbox {
    pub sources: Vec<Source>,
    pub captures: Vec<Capture>,
    pub total: usize,
    pub skipped: usize,
    pub destination: String,
    pub inbox: Option<String>,
}

fn relative(text: &str, at: Option<NaiveDate>) -> (Option<NaiveDate>, String) {
    let t = words(text);
    let dates: BTreeSet<_> = text
        .split(|c: char| !c.is_ascii_digit() && c != '-')
        .filter_map(date)
        .collect();
    let mut found = dates;
    let mut ambiguous = [
        "this weekend",
        "next week",
        "later",
        "sometime",
        "next month",
        "next weekend",
        "fin de semana",
    ]
    .iter()
    .any(|s| contains(&t, s));
    let mut offset = None;
    for (name, days) in [("today", 0), ("tomorrow", 1), ("hoy", 0), ("mañana", 1)] {
        if contains(&t, name) && !(name == "mañana" && contains(&t, "la mañana")) {
            if offset.is_some() {
                ambiguous = true
            }
            offset = Some(days)
        }
    }
    for (i, names) in [
        ["monday", "lunes"],
        ["tuesday", "martes"],
        ["wednesday", "miércoles"],
        ["thursday", "jueves"],
        ["friday", "viernes"],
        ["saturday", "sábado"],
        ["sunday", "domingo"],
    ]
    .iter()
    .enumerate()
    {
        if names.iter().any(|s| contains(&t, s)) {
            if offset.is_some()
                || contains(&t, "next")
                || !names.iter().any(|s| {
                    t.ends_with(s)
                        || ["by", "before", "para", "el", "on"]
                            .iter()
                            .any(|pre| contains(&t, &format!("{pre} {s}")))
                })
            {
                ambiguous = true
            }
            offset = at.map(|d| (i as i64 + 7 - d.weekday().num_days_from_monday() as i64) % 7);
            if offset == Some(0) || at.is_none() {
                ambiguous = true
            }
        }
    }
    if let Some(days) = offset {
        if let Some(d) = at.and_then(|d| d.checked_add_signed(Duration::days(days))) {
            found.insert(d);
        } else {
            ambiguous = true
        }
    }
    if found.is_empty()
        && t.split_whitespace()
            .any(|s| s.chars().all(|c| c.is_ascii_digit()))
        && t.split_whitespace().any(|s| {
            matches!(
                s,
                "jan"
                    | "feb"
                    | "mar"
                    | "apr"
                    | "may"
                    | "jun"
                    | "jul"
                    | "aug"
                    | "sep"
                    | "oct"
                    | "nov"
                    | "dec"
                    | "ene"
                    | "abr"
                    | "ago"
                    | "dic"
                    | "january"
                    | "february"
                    | "march"
                    | "april"
                    | "june"
                    | "july"
                    | "august"
                    | "september"
                    | "october"
                    | "november"
                    | "december"
            )
        })
    {
        ambiguous = true;
    }
    if ambiguous
        || found.len() > 1
        || text
            .split_whitespace()
            .any(|s| s.contains('/') && s.chars().any(|c| c.is_ascii_digit()))
    {
        return (None, "Choose a date".into());
    }
    (found.into_iter().next(), String::new())
}

fn classify(t: &str) -> &'static str {
    let l = words(t);
    if t.trim_end().ends_with('?') || l.starts_with("question ") {
        return "question";
    }
    for (kind, patterns) in [
        (
            "decision",
            &[
                "decided",
                "decision",
                "agreed to use",
                "we chose",
                "decidimos",
            ][..],
        ),
        (
            "waiting",
            &["waiting for", "waiting on", "blocked by", "esperando a"],
        ),
        (
            "promise",
            &[
                "i ll",
                "i will",
                "i promised",
                "i promise",
                "promised to",
                "i owe",
                "me comprometo",
            ],
        ),
        (
            "revisit",
            &["revisit", "circle back", "reconsider", "revisar"],
        ),
        (
            "idea",
            &[
                "maybe", "idea", "could", "what if", "perhaps", "might", "should", "quizás",
            ],
        ),
        (
            "task",
            &[
                "todo",
                "need to",
                "must",
                "remember to",
                "follow up",
                "tengo que",
                "recordar",
            ],
        ),
    ] {
        if patterns.iter().any(|p| contains(&l, p)) {
            return kind;
        }
    }
    if [
        "ask",
        "renew",
        "call",
        "send",
        "investigate",
        "review",
        "buy",
        "write",
        "pay",
        "email",
        "finish",
        "schedule",
        "check",
        "prepare",
        "enviar",
        "llamar",
        "renovar",
    ]
    .contains(&l.split_whitespace().next().unwrap_or(""))
    {
        "task"
    } else {
        "note"
    }
}
pub(super) fn closed(status: &str) -> bool {
    matches!(
        status,
        "done"
            | "completed"
            | "cancelled"
            | "canceled"
            | "dropped"
            | "archived"
            | "superseded"
            | "resolved"
    )
}

pub(super) fn evidence_key(path: &str, quote: &str) -> String {
    hash(&format!("{path}|{}", words(quote)))
}
pub(super) fn candidate(c: &Corpus, cap: &Capture, text: &str, kind: &str) -> Candidate {
    let key = words(text);
    let evidence = evidence_key(&cap.path, text);
    let id = hash(&format!("{}|{key}", cap.id));
    let (due, mut uncertainty) = relative(text, cap.date);
    if contains(text, "this weekend") {
        if let Some(at) = cap.date {
            let sat = at.checked_add_signed(Duration::days(
                5 - at.weekday().num_days_from_monday() as i64,
            ));
            if let Some((a, b)) = sat.and_then(|s| s.succ_opt().map(|end| (s, end))) {
                uncertainty = format!("Choose a day between {a} and {b}");
            }
        }
    }
    let mut people = vec![];
    let mut projects = vec![];
    let mut mentions = vec![];
    let mut tags = BTreeSet::new();
    let mut existing = vec![];
    let mut state = "open";
    for d in c.docs.values() {
        let n = &d.info;
        if field(&d.note, "capture_id") == id
            || field(&d.note, "capture_evidence") == evidence
            || field(&d.note, "supersedes") == id
            || (n.kind == "task" && !closed(&n.status) && words(&n.title) == key)
            || d.note.body.lines().any(|l| {
                l.trim()
                    .strip_prefix("- [ ] ")
                    .is_some_and(|s| words(s.split(" @due(").next().unwrap_or(s)) == key)
            })
        {
            existing.push(n.path.clone());
            state =
                if state == "resolved" || closed(&n.status) || field(&d.note, "supersedes") == id {
                    "resolved"
                } else {
                    "tracked"
                };
        }
        if n.path == cap.path {
            continue;
        }
        for tag in &n.tags {
            if contains(text, tag) {
                tags.insert(tag.clone());
            }
        }
        let direct = n.title.chars().count() > 2 && contains(text, &n.title);
        if n.kind == "person"
            && (direct
                || n.title
                    .split_whitespace()
                    .next()
                    .is_some_and(|s| contains(text, s)))
        {
            people.push(n.path.clone())
        } else if direct && n.kind == "project" {
            projects.push(n.path.clone())
        } else if direct && !text.contains(&format!("[[{}", n.title)) {
            mentions.push(n.path.clone())
        }
    }
    if people.len() > 1
        || projects.len() > 1
        || ["him", "her", "them", "someone"]
            .iter()
            .any(|s| contains(text, s))
    {
        uncertainty.push_str(" · Confirm person or project");
    }
    if matches!(kind, "note" | "idea" | "question") {
        uncertainty.push_str(" · Not a commitment")
    }
    Candidate {
        id,
        kind: kind.into(),
        title: text.trim_end_matches(['.', '!']).to_owned(),
        evidence: text.into(),
        due,
        uncertainty: uncertainty.trim_start_matches([' ', '·']).into(),
        people,
        projects,
        tags: tags.into_iter().collect(),
        mentions,
        existing,
        state: state.into(),
    }
}

fn raw_captures(c: &Corpus) -> Vec<Capture> {
    let mut rows = vec![];
    for d in c.docs.values() {
        let n = &d.info;
        let folder = c
            .scope
            .inbox
            .as_ref()
            .is_some_and(|p| Path::new(&n.path).starts_with(p));
        if n.kind != "journal" && !folder {
            continue;
        }
        let mut quotes = vec![];
        if folder && n.kind != "journal" {
            if !d.note.body.trim().is_empty() {
                quotes.push((String::new(), d.note.body.trim().to_owned()));
            }
        } else {
            for (event, span) in Parser::new(&d.note.body).into_offset_iter() {
                if !matches!(event, Event::Start(Tag::Item)) {
                    continue;
                }
                let line = d.note.body[span].trim();
                let Some((clock, quote)) = line
                    .split_once(' ')
                    .and_then(|(_, s)| s.trim_start().split_once(' '))
                else {
                    continue;
                };
                if chrono::NaiveTime::parse_from_str(clock, "%H:%M").is_ok()
                    && !matches!(quote.trim(), "" | "—" | "-")
                {
                    let end = quote
                        .match_indices('\n')
                        .find(|(i, _)| {
                            let rest = quote[i + 1..].trim_start();
                            ["- ", "+ ", "* "].iter().any(|s| rest.starts_with(s))
                        })
                        .map_or(quote.len(), |(i, _)| i);
                    quotes.push((clock.to_owned(), quote[..end].trim().to_owned()));
                }
            }
        }
        let mut counts = BTreeMap::new();
        for (clock, quote) in quotes {
            let fingerprint = hash(&format!(
                "{:?}|{}|{}",
                n.date,
                clock,
                quote.split_whitespace().collect::<Vec<_>>().join(" ")
            ));
            let occurrence = counts.entry(fingerprint.clone()).or_insert(0usize);
            *occurrence += 1;
            rows.push(Capture {
                id: hash(&format!("{fingerprint}:{occurrence}")),
                path: n.path.clone(),
                revision: n.revision.clone(),
                quote,
                date: n.date,
                occurrence: *occurrence,
                candidates: vec![],
            });
        }
    }
    rows.sort_by(|a, b| b.date.cmp(&a.date).then(a.path.cmp(&b.path)));

    let mut duplicates = BTreeMap::new();
    for row in &rows {
        *duplicates.entry(row.id.clone()).or_insert(0usize) += 1;
    }
    for cap in &mut rows {
        if duplicates[&cap.id] > 1 {
            cap.id = hash(&format!("{}:{}", cap.id, cap.path));
        }
    }
    rows
}
pub(super) fn lookup(c: &Corpus, path: &str, id: &str) -> Result<Capture> {
    raw_captures(c)
        .into_iter()
        .find(|r| r.path == path && r.id == id)
        .ok_or_else(|| err("Capture changed or moved. Refresh the inbox."))
}
pub(super) fn captures(c: &Corpus, offset: usize, limit: usize) -> (Vec<Capture>, usize) {
    let rows = raw_captures(c);
    let total = rows.len();
    let mut page: Vec<_> = rows.into_iter().skip(offset).take(limit).collect();
    for cap in &mut page {
        let mut seen = BTreeSet::new();
        for part in cap
            .quote
            .split_inclusive(['.', '!', '?', ';', '\n'])
            .map(str::trim)
            .filter(|s| !words(s).is_empty())
            .take(32)
        {
            let mut item = candidate(c, cap, part, classify(part));
            if !seen.insert(item.id.clone()) {
                continue;
            }
            if [
                "done ",
                "cancelled ",
                "canceled ",
                "superseded ",
                "resolved ",
            ]
            .iter()
            .any(|w| words(part).starts_with(w))
            {
                item.state = "resolved".into();
            }
            cap.candidates.push(item);
        }
    }
    (page, total)
}

pub fn inbox(root: &Path, offset: usize, limit: usize) -> Result<Inbox> {
    let c = Corpus::load(root)?;
    let (captures, total) = captures(&c, offset, limit.clamp(1, 100));
    c.check(root)?;
    let destination = if root.join("collections/tasks/_index.md").is_file()
        && c.scope.allows(Path::new("collections/tasks"))
    {
        "collections/tasks".into()
    } else {
        c.destination()
    };
    Ok(Inbox {
        sources: c.docs.values().map(|d| d.info.clone()).collect(),
        captures,
        total,
        skipped: c.skipped,
        destination,
        inbox: c.scope.inbox.map(|s| s.trim_end_matches('/').to_owned()),
    })
}

/// Compute this on demand. A commitment must remain visible after its capture
/// scrolls off the inbox page, or after the journal is moved out of scope.
pub fn loops(root: &Path) -> Result<Vec<Capture>> {
    let c = Corpus::load(root)?;
    let deadline = |d: &Doc| {
        let collection = vault::row_collection(&d.info.path).unwrap_or_default();
        let key = c.scope.collections.get(&collection).map(|m| {
            if d.info.status == "waiting" {
                m.follow_up.as_ref().unwrap_or(&m.due)
            } else {
                &m.due
            }
        });
        date(field(&d.note, key.map(String::as_str).unwrap_or("due")))
    };
    let (mut rows, _) = captures(&c, 0, usize::MAX);
    let mut represented = BTreeSet::new();
    for row in &mut rows {
        row.candidates
            .retain(|i| i.state != "resolved" && !matches!(i.kind.as_str(), "note" | "decision"));
        for i in &mut row.candidates {
            for path in &i.existing {
                let d = c.get(path)?;
                if d.info.kind != "task" {
                    continue;
                }
                represented.insert(path.clone());
                i.title = d.info.title.clone();
                i.due = deadline(d);
                for (field_name, paths) in [("project", &mut i.projects), ("person", &mut i.people)]
                {
                    let value = field(&d.note, field_name);
                    if !value.is_empty() {
                        *paths = c
                            .resolve(value)
                            .iter()
                            .map(|d| d.info.path.clone())
                            .collect();
                    }
                }
                let commitment = field(&d.note, "commitment");
                if !commitment.is_empty() {
                    i.kind = commitment.into();
                }
            }
        }
    }
    rows.retain(|r| !r.candidates.is_empty());
    for d in c.docs.values() {
        let n = &d.info;
        if n.kind != "task"
            || closed(&n.status)
            || matches!(n.status.as_str(), "paused" | "someday" | "parked")
            || represented.contains(&n.path)
        {
            continue;
        }
        let relation = |name: &str| {
            let value = field(&d.note, name);
            if value.is_empty() {
                return vec![];
            }
            c.resolve(value)
                .iter()
                .map(|d| d.info.path.clone())
                .collect()
        };
        let kind = match field(&d.note, "commitment") {
            "" if n.status == "waiting" => "waiting",
            "" => "task",
            value => value,
        };
        let id = hash(&format!(
            "{}|{}|{}|{}",
            n.path,
            n.title,
            n.status,
            deadline(d).map(|date| date.to_string()).unwrap_or_default()
        ));
        let item = Candidate {
            id: id.clone(),
            kind: kind.into(),
            title: n.title.clone(),
            evidence: n.title.clone(),
            due: deadline(d),
            uncertainty: String::new(),
            people: relation("person"),
            projects: relation("project"),
            tags: n.tags.clone(),
            mentions: vec![],
            existing: vec![n.path.clone()],
            state: "tracked".into(),
        };
        rows.push(Capture {
            id,
            path: n.path.clone(),
            revision: n.revision.clone(),
            date: n.date,
            quote: n.title.clone(),
            occurrence: 1,
            candidates: vec![item],
        });
    }
    c.check(root)?;
    Ok(rows)
}

#[test]
fn bilingual_deadline_examples() {
    let capture = NaiveDate::from_ymd_opt(2026, 12, 14);
    for (lang, examples) in [
        (
            "en",
            [
                ("Call today", Some(14)),
                ("Call tomorrow", Some(15)),
                ("Renew by Friday", Some(18)),
                ("Call this weekend", None),
                ("Call next Friday", None),
                ("Call later", None),
            ],
        ),
        (
            "es",
            [
                ("Llamar hoy", Some(14)),
                ("Llamar mañana", Some(15)),
                ("Renovar el viernes", Some(18)),
                ("Llamar el fin de semana", None),
                ("Por la mañana", None),
                ("Llamar hoy o mañana", None),
            ],
        ),
    ] {
        for (text, expected) in examples {
            assert_eq!(
                relative(text, capture).0,
                expected.and_then(|day| NaiveDate::from_ymd_opt(2026, 12, day)),
                "{lang} · {text}"
            );
        }
    }
}
