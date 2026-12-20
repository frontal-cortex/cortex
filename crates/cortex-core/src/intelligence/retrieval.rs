//! Scope first, then rank. The transient FTS table cannot contain a private
//! source. Only one-way hashes and feature vectors survive in the cache.
use super::{
    date, field,
    organizer::{closed, contains, err, hash, snippet, words, Corpus, Doc},
};
use crate::error::Result;
use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

#[derive(Serialize, Debug, Clone)]
pub struct Finding {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub reason: String,
    pub source: String,
    pub revision: String,
    pub evidence: String,
    pub other: String,
    pub related: BTreeMap<String, String>,
    pub score: i32,
}
fn finding(d: &Doc, kind: &str, title: &str, reason: &str, others: &[&Doc], score: i32) -> Finding {
    let related: BTreeMap<_, _> = others
        .iter()
        .map(|o| (o.info.path.clone(), o.info.revision.clone()))
        .collect();
    let evidence = snippet(&d.note.body);
    let other = others
        .first()
        .map(|o| snippet(&o.note.body))
        .unwrap_or_default();
    Finding {
        id: hash(&format!(
            "{kind}|{title}|{}|{evidence}|{other}|{:?}",
            d.info.path,
            related.keys()
        )),
        kind: kind.into(),
        title: title.into(),
        reason: reason.into(),
        source: d.info.path.clone(),
        revision: d.info.revision.clone(),
        evidence,
        other,
        related,
        score,
    }
}
#[derive(Default, Deserialize, Clone)]
#[serde(default, deny_unknown_fields)]
pub struct Query {
    pub path: String,
    pub text: String,
    pub vectors: bool,
    #[serde(skip)]
    pub neural: bool,
    #[serde(skip)]
    pub neural_permission: Option<(std::path::PathBuf, String)>,
    pub context: Vec<String>,
    pub paused: Vec<String>,
    pub interval: u32,
    pub changed: Vec<String>,
    pub trials: BTreeSet<String>,
    pub at: Option<NaiveDate>,
}
impl Query {
    fn active(&self, d: &Doc) -> bool {
        !self.paused.contains(&d.info.path)
            && !matches!(
                d.info.status.as_str(),
                "paused" | "on_hold" | "archived" | "someday" | "dropped"
            )
    }
    fn today(&self) -> NaiveDate {
        self.at.unwrap_or_else(|| chrono::Local::now().date_naive())
    }
}
fn tokens(s: &str) -> BTreeSet<String> {
    words(s)
        .split_whitespace()
        .filter(|w| {
            w.len() > 2
                && !matches!(
                    *w,
                    "the"
                        | "and"
                        | "for"
                        | "are"
                        | "this"
                        | "that"
                        | "our"
                        | "has"
                        | "was"
                        | "not"
                        | "use"
                        | "with"
                        | "from"
                        | "what"
                        | "how"
                        | "can"
                        | "you"
                        | "will"
                        | "todo"
                        | "due"
                        | "notes"
                        | "source"
                        | "when"
                        | "why"
                        | "into"
                )
        })
        .take(160)
        .map(String::from)
        .collect()
}
fn similarity(a: &BTreeSet<String>, b: &BTreeSet<String>) -> f32 {
    a.intersection(b).count() as f32 / ((a.len() * b.len()).max(1) as f32).sqrt()
}

// Small deterministic concept embedding for offline installations. Hash
// dimensions keep vocabulary out of the cache. Bump VERSION on feature changes.
const VERSION: &str = "concepts-1";
type Vector = BTreeMap<u32, f32>;
fn embed(text: &str) -> Vector {
    let mut v = Vector::new();
    for term in tokens(text) {
        let key = match term.as_str() {
            "speed" | "latency" | "slow" | "faster" | "performance" | "benchmark"
            | "benchmarks" => "performance",
            "backend" | "server" | "http" | "web" | "endpoint" | "api" | "routing" | "router" => {
                "server"
            }
            "experiment" | "trial" | "prototype" | "spike" | "experimented" | "tested"
            | "evaluation" => "experiment",
            "login" | "auth" | "authentication" | "signin" | "password" => "auth",
            "storage" | "database" | "persistence" | "db" => "storage",
            "migration" | "migrate" | "moving" | "switching" | "move" => "migrate",
            "chosen" | "selected" | "chose" | "picked" | "decision" | "decided" => "decision",
            "invoice" | "payment" | "pay" | "billing" => "payment",
            "renew" | "renewal" | "expire" | "expiration" => "renew",
            "idea" | "possibility" | "suggestion" | "proposal" => "idea",
            _ => term.trim_end_matches('s'),
        };
        let idx = u32::from_str_radix(&hash(key)[..8], 16).unwrap();
        v.insert(idx, 1.);
    }
    let norm = (v.len().max(1) as f32).sqrt();
    for a in v.values_mut() {
        *a /= norm
    }
    v
}
fn cosine(a: &Vector, b: &Vector) -> f32 {
    a.iter().map(|(k, x)| x * b.get(k).unwrap_or(&0.)).sum()
}

struct Passage<'a> {
    doc: &'a Doc,
    text: String,
    vector: Vector,
}
struct Index<'a> {
    db: Connection,
    passages: Vec<Passage<'a>>,
    space: Option<super::neural::Space<'a>>,
    dense: Vec<Vec<f32>>,
}
impl<'a> Index<'a> {
    fn new(root: &'a Path, c: &'a Corpus, q: &Query) -> Result<Self> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE VIRTUAL TABLE passages USING fts5(title, body); BEGIN;")?;
        let mut passages = vec![];
        let folder = root.join(".brain");
        let file = folder.join("connections.db");
        let mut cache = if q.vectors || file.exists() {
            fs::create_dir_all(&folder)?;
            if !fs::symlink_metadata(&folder)?.is_dir() || file.is_symlink() {
                return Err(err("Unsafe vector cache path"));
            }
            Some(Connection::open(file)?)
        } else {
            None
        };
        let tx = cache.as_mut().map(|db| db.transaction()).transpose()?;
        if let Some(t) = &tx {
            t.execute_batch("CREATE TABLE IF NOT EXISTS embeddings (key TEXT PRIMARY KEY, vector TEXT);CREATE TEMP TABLE live (key TEXT PRIMARY KEY);")?;
        }
        for d in c.docs.values().filter(|d| q.active(d)) {
            let mut chunks = d
                .note
                .body
                .split("\n\n")
                .filter(|p| !p.trim().is_empty())
                .take(100)
                .collect::<Vec<_>>();
            if chunks.is_empty() {
                chunks.push("")
            }
            for chunk in chunks {
                let text = snippet(chunk);
                let vector = if let Some(t) = tx.as_ref().filter(|_| q.vectors) {
                    let input = format!("{} {text}", d.info.title);
                    let key = hash(&format!("{VERSION}|{}|{input}", d.info.path));
                    t.execute("INSERT OR IGNORE INTO live VALUES (?)", [&key])?;
                    let cached = t
                        .query_row("SELECT vector FROM embeddings WHERE key=?", [&key], |row| {
                            row.get::<_, String>(0)
                        })
                        .ok()
                        .and_then(|v| serde_json::from_str::<Vector>(&v).ok());
                    if let Some(v) = cached {
                        v
                    } else {
                        let v = embed(&input);
                        t.execute(
                            "INSERT OR REPLACE INTO embeddings VALUES (?,?)",
                            params![key, serde_json::to_string(&v).unwrap()],
                        )?;
                        v
                    }
                } else {
                    Vector::new()
                };
                db.execute(
                    "INSERT INTO passages(rowid,title,body) VALUES(?,?,?)",
                    params![passages.len() as i64 + 1, d.info.title, text],
                )?;
                passages.push(Passage {
                    doc: d,
                    text,
                    vector,
                });
            }
        }
        db.execute_batch("COMMIT;")?;
        if let Some(t) = tx {
            t.execute(
                "DELETE FROM embeddings WHERE key NOT IN (SELECT key FROM live)",
                [],
            )?;
            t.commit()?;
        }
        let inputs = if q.neural || root.join(".brain/neural.db").exists() {
            passages
                .iter()
                .map(|p| {
                    (
                        p.doc.info.path.clone(),
                        format!("{} {}", p.doc.info.title, p.text),
                    )
                })
                .collect::<Vec<_>>()
        } else {
            vec![]
        };
        super::neural::prune(root, &inputs)?;
        let space = if q.neural {
            Some(super::neural::Space::new(
                root,
                c,
                q.neural_permission.clone(),
            )?)
        } else {
            None
        };
        let dense = if let Some(space) = &space {
            space.passages(&inputs)?
        } else {
            vec![]
        };
        Ok(Self {
            db,
            passages,
            space,
            dense,
        })
    }
    fn rank(
        &self,
        c: &Corpus,
        source: Option<&Doc>,
        text: &str,
        q: &Query,
    ) -> Result<Vec<Finding>> {
        let query = tokens(text)
            .into_iter()
            .take(40)
            .map(|w| format!("\"{w}\""))
            .collect::<Vec<_>>()
            .join(" OR ");
        let mut hits = BTreeMap::new();
        if !query.is_empty() {
            let mut stmt=self.db.prepare("SELECT rowid FROM passages WHERE passages MATCH ? ORDER BY bm25(passages, 3.0,1.0) ,rowid")?;
            let mut ranks = BTreeMap::new();
            for row in stmt.query_map([query], |row| row.get::<_, usize>(0))? {
                let idx = row? - 1;
                let path = &self.passages[idx].doc.info.path;
                if source.is_some_and(|s| &s.info.path == path) {
                    continue;
                }
                let n = ranks.len();
                let rank = *ranks.entry(path).or_insert(n);
                if rank < 150 {
                    hits.insert(idx, rank);
                }
            }
        }
        let vector = if q.vectors {
            embed(text)
        } else {
            Vector::new()
        };
        let dense_query = if let Some(space) = &self.space {
            // A connection query describes a source already embedded above.
            // Reuse its first passage instead of sending it a second time.
            if let Some(doc) = source.filter(|_| q.text.is_empty()) {
                self.passages
                    .iter()
                    .position(|p| p.doc.info.path == doc.info.path)
                    .map(|i| self.dense[i].clone())
            } else {
                Some(space.query(text)?)
            }
        } else {
            None
        };
        let mut best = BTreeMap::<String, Finding>::new();
        let focus: Vec<_> = q
            .context
            .iter()
            .filter_map(|p| c.docs.get(p))
            .filter(|d| q.active(d))
            .map(|d| tokens(&d.note.body))
            .collect();
        for (i, p) in self.passages.iter().enumerate() {
            let d = p.doc;
            if source.is_some_and(|s| s.info.path == d.info.path) {
                continue;
            }
            let mut reasons = vec![];
            let mut score = 0;
            if let Some(rank) = hits.get(&i) {
                score += 40 - (*rank as i32).min(35);
                reasons.push("matching words")
            }
            if let Some(v) = &dense_query {
                let similarity = v
                    .iter()
                    .zip(&self.dense[i])
                    .map(|(a, b)| a * b)
                    .sum::<f32>();
                if similarity > 0.36 {
                    score += ((similarity - 0.30) * 125.).min(80.) as i32;
                    reasons.push("local neural similarity");
                }
            }
            let semantic = cosine(&vector, &p.vector);
            if semantic > 0.19 {
                score += (semantic * 80.) as i32;
                reasons.push("related concepts")
            }
            if let Some(s) = source {
                let linked = |a: &Doc, b: &Doc| {
                    a.links.iter().any(|key|matches!(c.resolve(key).as_slice(),[one] if one.info.path==b.info.path))
                };
                if linked(d, s) || linked(s, d) {
                    score += 28;
                    reasons.push("direct link")
                } else if contains(&p.text, &s.info.title) || contains(text, &d.info.title) {
                    score += 18;
                    reasons.push("unlinked mention")
                }
                if s.info.tags.iter().any(|t| d.info.tags.contains(t))
                    || (!s.info.project.is_empty() && s.info.project == d.info.project)
                {
                    score += 22;
                    reasons.push("shared tag or project")
                }
            }
            if score == 0 {
                continue;
            }
            if focus.iter().any(|f| similarity(f, &tokens(&p.text)) > 0.24) {
                score += 10;
                reasons.push("matches your focus")
            }
            let negative = |s: &str| {
                [
                    "no longer",
                    "avoid",
                    "rejected",
                    "not",
                    "never",
                    "cannot",
                    "deprecated",
                ]
                .iter()
                .any(|w| contains(s, w))
            };
            let kind = if source.is_some()
                && negative(text) != negative(&p.text)
                && tokens(text).intersection(&tokens(&p.text)).count() >= 2
            {
                "Possible contradiction"
            } else if p.text.contains('?') {
                "Open question"
            } else if ["decided", "decision", "chose", "rejected"]
                .iter()
                .any(|w| contains(&p.text, w))
            {
                "Prior decision"
            } else if d.info.kind == "idea" || contains(&p.text, "idea") {
                "Earlier idea"
            } else {
                "Connection"
            };
            if best.get(&d.info.path).is_some_and(|r| r.score >= score) {
                continue;
            }
            let mut f = if let Some(s) = source {
                finding(s, kind, &d.info.title, &reasons.join(" · "), &[d], score)
            } else {
                finding(d, kind, &d.info.title, &reasons.join(" · "), &[], score)
            };
            if source.is_some() {
                f.evidence = snippet(text);
                f.other = p.text.clone()
            } else {
                f.evidence = p.text.clone()
            }
            best.insert(d.info.path.clone(), f);
        }
        let mut out: Vec<_> = best.into_values().collect();
        out.sort_by_key(|r| std::cmp::Reverse(r.score));
        out.truncate(5);
        Ok(out)
    }
}
pub fn related(root: &Path, q: &Query) -> Result<Vec<Finding>> {
    let c = Corpus::load(root)?;
    let source = if q.path.is_empty() {
        None
    } else {
        Some(c.get(&q.path)?)
    };
    if source.is_some_and(|d| !q.active(d)) {
        return Ok(vec![]);
    }
    let text = if !q.text.trim().is_empty() {
        q.text.clone()
    } else if let Some(d) = source {
        format!("{} {}", d.info.title, snippet(&d.note.body))
    } else {
        return Ok(vec![]);
    };
    let results = Index::new(root, &c, q)?.rank(&c, source, &text, q)?;
    c.check(root)?;
    Ok(results)
}
pub fn connections(root: &Path, q: &Query) -> Result<Vec<Finding>> {
    let c = Corpus::load(root)?;
    let index = Index::new(root, &c, q)?;
    let mut out = vec![];
    let mut pairs = BTreeSet::new();
    for d in c
        .docs
        .values()
        .filter(|d| q.active(d) && (q.changed.is_empty() || q.changed.contains(&d.info.path)))
        .take(40)
    {
        for f in index.rank(
            &c,
            Some(d),
            &format!("{} {}", d.info.title, snippet(&d.note.body)),
            q,
        )? {
            let Some(other) = f.related.keys().next() else {
                continue;
            };
            let mut pair = [d.info.path.clone(), other.clone()];
            pair.sort();
            if (f.score >= 48 || (f.reason.contains("neural") && f.score >= 35))
                && !f.reason.contains("direct link")
                && pairs.insert(pair)
            {
                out.push(f);
                break;
            }
        }
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.score));
    c.check(root)?;
    Ok(out)
}

#[derive(Serialize)]
pub struct Report {
    pub trial_completions: BTreeMap<String, NaiveDate>,
    pub findings: Vec<Finding>,
    pub weekly: String,
    pub monthly: String,
    pub skipped: usize,
}
pub fn maintain(root: &Path, q: &Query) -> Result<Report> {
    let c = Corpus::load(root)?;
    let at = q.today();
    let docs: Vec<_> = c.docs.values().filter(|d| q.active(d)).collect();
    let mut out = vec![];
    let mut clusters = BTreeMap::<(String, String), Vec<&Doc>>::new();
    let mut spellings = BTreeMap::<String, BTreeSet<String>>::new();
    let mut previous = BTreeMap::<String, Vec<usize>>::new();
    let mut sets: Vec<BTreeSet<String>> = vec![];
    // Use the briefing's occurrence reader for both ranges, including
    // dates before this month needed to distinguish project check-ins.
    let mut history = super::Brief::new(at)?;
    history.all_history = true;
    for d in &docs {
        history.add(&d.note, &c.scope, &d.info.revision);
    }
    let mut last_completion = BTreeMap::new();
    for item in &history.completed {
        if let Some(day) = item.date {
            let last = last_completion.entry(&item.path).or_insert(day);
            *last = day.max(*last);
        }
    }
    for (i, d) in docs.iter().copied().enumerate() {
        let n = &d.info;
        let summary =
            |kind: &str, title: &str, why: &str, score| finding(d, kind, title, why, &[], score);
        let tokens_here = tokens(&d.note.body);
        let mut candidates = BTreeSet::new();
        for token in &tokens_here {
            let bucket = previous.entry(token.clone()).or_default();
            candidates.extend(bucket.iter().rev().take(12).copied());
            bucket.push(i);
        }
        for j in candidates.into_iter().rev().take(80) {
            let other = docs[j];
            let score = similarity(&tokens_here, &sets[j]);
            if (score >= 0.84 && tokens_here.len() >= 5)
                || (d.note.body.trim() == other.note.body.trim() && tokens_here.len() >= 2)
            {
                out.push(finding(
                    d,
                    "Near duplicate",
                    &format!("{} and {}", n.title, other.info.title),
                    "Compare both notes before consolidating",
                    &[other],
                    85,
                ));
                break;
            }
            let negative = |s: &str| {
                [
                    "no longer",
                    "deprecated",
                    "instead",
                    "replaced",
                    "not supported",
                    "rejected",
                ]
                .iter()
                .any(|w| contains(s, w))
            };
            if score >= 0.42
                && tokens_here.len() >= 4
                && negative(&d.note.body) != negative(&other.note.body)
                && n.date.is_some()
                && other.info.date.is_some()
                && n.date != other.info.date
            {
                let (older, newer) = if n.date < other.info.date {
                    (d, other)
                } else {
                    (other, d)
                };
                out.push(finding(
                    older,
                    "Possible stale claim",
                    &older.info.title,
                    &format!(
                        "Compare {} with newer evidence from {}",
                        older.info.date.unwrap(),
                        newer.info.date.unwrap()
                    ),
                    &[newer],
                    77,
                ));
                break;
            }
        }
        sets.push(tokens_here);
        for key in d.links.iter().collect::<BTreeSet<_>>() {
            if key.is_empty() {
                continue;
            }
            let targets = c.resolve(key);
            if targets.is_empty() {
                out.push(summary(
                    "Unresolved link",
                    key,
                    "No matching note in the visible scope",
                    62,
                ));
                if key.split_whitespace().count() == 2
                    && key
                        .split_whitespace()
                        .all(|w| w.starts_with(char::is_uppercase))
                {
                    clusters
                        .entry(("Person".into(), key.clone()))
                        .or_default()
                        .push(d)
                }
            } else if targets.len() > 1 {
                out.push(summary(
                    "Ambiguous link",
                    key,
                    "Multiple notes match this name",
                    65,
                ))
            }
        }
        for tag in &n.tags {
            spellings
                .entry(words(tag).replace(' ', ""))
                .or_default()
                .insert(tag.clone());
            clusters
                .entry(("Topic".into(), tag.clone()))
                .or_default()
                .push(d);
        }
        if n.kind == "task" && !closed(&n.status) && !n.project.is_empty() {
            clusters
                .entry(("Project".into(), n.project.clone()))
                .or_default()
                .push(d)
        }
        let headings = d
            .note
            .body
            .lines()
            .filter(|l| l.starts_with("## "))
            .take(8)
            .collect::<Vec<_>>();
        if headings.len() >= 2 {
            clusters
                .entry(("Template".into(), headings.join(" / ")))
                .or_default()
                .push(d)
        }
        if matches!(n.kind.as_str(), "project" | "goal") && !closed(&n.status) {
            let tasks: Vec<_> = docs
                .iter()
                .filter(|t| t.info.kind == "task" && t.info.project.eq_ignore_ascii_case(&n.title))
                .collect();
            let open = tasks
                .iter()
                .filter(|t| {
                    !closed(&t.info.status)
                        && !matches!(t.info.status.as_str(), "waiting" | "someday" | "on_hold")
                })
                .count();
            let last = tasks
                .iter()
                .filter_map(|t| last_completion.get(&t.info.path).copied())
                .chain(last_completion.get(&n.path).copied())
                .chain(
                    [
                        date(field(&d.note, "reviewed_on")),
                        date(field(&d.note, "updated")),
                        n.date,
                    ]
                    .into_iter()
                    .flatten(),
                )
                .filter(|day| *day <= at)
                .max();
            let priority = if field(&d.note, "priority") == "p1"
                || q.context
                    .iter()
                    .filter_map(|p| c.docs.get(p))
                    .any(|ctx| contains(&ctx.note.body, &n.title))
            {
                10
            } else {
                0
            };
            let episode = |kind, reason: &str, score| {
                let mut f = summary(kind, &n.title, reason, score);
                f.id = hash(&format!("{}|{last:?}", f.id));
                f
            };
            if open == 0 && !d.note.body.lines().any(|l| l.trim().starts_with("- [ ] ")) {
                out.push(episode(
                    "No next action",
                    "No open linked task or unchecked step",
                    80 + priority,
                ));
            }
            if let Some(days) = last
                .map(|when| (at - when).num_days())
                .filter(|days| *days >= i64::from(if q.interval == 0 { 14 } else { q.interval }))
            {
                out.push(episode(
                    "Check-in",
                    &format!("Last recorded update or completion was {days} days ago"),
                    72 + priority,
                ));
            }
            if n.kind == "project" {
                for goal in docs
                    .iter()
                    .copied()
                    .filter(|g| g.info.kind == "goal" && !closed(&g.info.status))
                {
                    if n.tags.iter().any(|t| goal.info.tags.contains(t))
                        && !d
                            .links
                            .iter()
                            .any(|k| c.resolve(k).iter().any(|t| t.info.path == goal.info.path))
                    {
                        out.push(finding(
                            d,
                            "Goal link",
                            &goal.info.title,
                            "Shared project and goal tags",
                            &[goal],
                            56,
                        ));
                    }
                }
            }
        }
        if closed(&n.status) && n.kind == "project" && n.path.starts_with("notes/projects/") {
            out.push(summary("Archive", &n.title, "Project is marked closed", 55))
        }
        for line in d
            .note
            .body
            .lines()
            .filter(|s| {
                s.trim_end().ends_with('?')
                    && (s.contains("#research") || s.trim_start().starts_with("Research:"))
            })
            .take(8)
        {
            let mut f = summary("Research", line.trim(), "Explicitly flagged question", 60);
            f.evidence = line.trim().to_owned();
            out.push(f)
        }
    }
    for variants in spellings.values().filter(|v| v.len() > 1) {
        if let Some(d) = docs
            .iter()
            .find(|d| d.info.tags.iter().any(|t| variants.contains(t)))
        {
            out.push(finding(
                d,
                "Tag aliases",
                &variants.iter().cloned().collect::<Vec<_>>().join(" · "),
                "Check spelling before creating an alias rule",
                &[],
                50,
            ))
        }
    }
    for ((kind, name), group) in clusters {
        let threshold = match kind.as_str() {
            "Topic" => c.scope.topic_threshold.unwrap_or(5),
            "Project" => c.scope.project_threshold.unwrap_or(3),
            _ => 3,
        }
        .max(2);
        if group.len() < threshold || !c.resolve(&name).is_empty() {
            continue;
        }
        let title = if kind == "Template" {
            format!("Template for {}", group[0].info.title)
        } else {
            name
        };
        if !c.resolve(&title).is_empty()
            || (kind == "Template"
                && root
                    .join(format!("templates/{}.md", crate::git::slugify(&title)))
                    .exists())
        {
            continue;
        }
        let mut f = finding(
            group[0],
            &kind,
            &title,
            &format!("{} related sources", group.len()),
            &group[1..group.len().min(30)],
            52,
        );
        if kind == "Template" {
            f.other = group[0]
                .note
                .body
                .lines()
                .filter(|l| l.starts_with("## "))
                .collect::<Vec<_>>()
                .join("\n\n")
        }
        out.push(f);
    }
    out.sort_by_key(|r| std::cmp::Reverse(r.score));
    let mut unique = BTreeSet::new();
    out.retain(|f| unique.insert(f.id.clone()));
    let narrative = |start: NaiveDate| {
        let wins = history
            .completed
            .iter()
            .filter(|i| i.date.is_some_and(|d| d >= start))
            .map(|i| i.title.clone())
            .collect::<Vec<_>>();
        let stalled = out.iter().filter(|f| f.kind == "No next action").count();
        let examples = if wins.is_empty() {
            String::new()
        } else {
            format!(
                " including {}",
                wins.iter().take(4).cloned().collect::<Vec<_>>().join(", ")
            )
        };
        let unknown = if history.unknown.is_empty() {
            String::new()
        } else if history.unknown.len() == 1 {
            " 1 checked item has no completion date and is excluded.".into()
        } else {
            format!(
                " {} checked items have no completion date and are excluded.",
                history.unknown.len()
            )
        };
        format!("From {start} through {at}, you recorded {} completions{examples}.{unknown} {stalled} active projects or goals currently lack a next action.",wins.len())
    };
    let weekly = narrative(at - chrono::Duration::days(at.weekday().num_days_from_monday().into()));
    let monthly = narrative(at.with_day(1).unwrap());
    c.check(root)?;
    // A disappearing checkbox need not be a completion. Return only dated
    // evidence from in-scope threads that have an active user-authored trial.
    let mut trial_completions = BTreeMap::new();
    for item in &history.completed {
        if q.trials.contains(&item.thread) {
            if let Some(date) = item.date {
                let latest = trial_completions.entry(item.thread.clone()).or_insert(date);
                *latest = date.max(*latest);
            }
        }
    }
    Ok(Report {
        trial_completions,
        findings: out,
        weekly,
        monthly,
        skipped: c.skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trial_evidence_requires_a_requested_thread_in_current_scope() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        std::fs::create_dir_all(r.join("notes")).unwrap();
        std::fs::create_dir_all(r.join(".cortex")).unwrap();
        std::fs::write(
            r.join("notes/log.md"),
            "- [x] Call @completed(2026-12-15)\n- [x] Other @completed(2026-12-15)",
        )
        .unwrap();
        let date = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
        let thread = super::super::brief(r, date - chrono::Duration::days(7))
            .unwrap()
            .completed[0]
            .thread
            .clone();
        let mut q = Query {
            at: Some(date),
            ..Default::default()
        };
        assert!(maintain(r, &q).unwrap().trial_completions.is_empty());
        q.trials.insert(thread.clone());
        assert_eq!(
            maintain(r, &q).unwrap().trial_completions,
            BTreeMap::from([(thread, date - chrono::Duration::days(7))])
        );
        std::fs::write(
            r.join(".cortex/intelligence.yaml"),
            "excluded: [notes/log.md]",
        )
        .unwrap();
        assert!(maintain(r, &q).unwrap().trial_completions.is_empty());
    }
    #[test]
    fn paraphrase_and_exclusion() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        fs::create_dir(r.join("notes")).unwrap();
        fs::create_dir(r.join(".cortex")).unwrap();
        fs::write(
            r.join("notes/axum.md"),
            "Axum HTTP prototype latency benchmark",
        )
        .unwrap();
        fs::write(r.join("notes/book.md"), "Best fiction of the year").unwrap();
        let mut q = Query {
            text: "server speed experiment".into(),
            ..Default::default()
        };
        assert!(related(r, &q).unwrap().is_empty());
        q.vectors = true;
        assert_eq!(related(r, &q).unwrap()[0].source, "notes/axum.md");
        fs::write(
            r.join(".cortex/intelligence.yaml"),
            "excluded: [notes/axum.md]",
        )
        .unwrap();
        assert!(related(r, &q).unwrap().is_empty());
        let db = Connection::open(r.join(".brain/connections.db")).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM embeddings", [], |row| row
                .get::<_, usize>(0))
                .unwrap(),
            1
        );
    }
}
