//! Gmail transport is deliberately message-scoped. We never render HTML or
//! download attachments. Keep a short quote and thread metadata, not bodies.
use super::{triage, Api};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Duration, Local, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const BASE: &str = "/gmail/v1/users/me";
pub const KINDS: [&str; 6] = [
    "action",
    "reply",
    "waiting",
    "meeting",
    "information",
    "digest",
];
type Res<T> = Result<T, String>;
#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Mailbox {
    pub threads: BTreeMap<String, Mail>,
    pub cursor: String,
    pub page: String,
    pub scanning: bool,
    pub since: Option<NaiveDate>,
    pub pending: Vec<String>,
    pub next: String,
    pub checkpoint: String,
    pub seen: BTreeSet<String>,
    pub exclude: Vec<String>,
    pub rules: BTreeMap<String, String>,
    pub skipped: BTreeSet<String>,
    pub attempts: BTreeMap<String, u8>,
    pub synced: i64,
    pub warning: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Mail {
    pub thread: String,
    pub id: String,
    pub at: i64,
    pub sender: String,
    #[serde(default)]
    pub participants: String,
    pub subject: String,
    pub outgoing: bool,
    pub inbox: bool,
    #[serde(default)]
    pub inbox_ids: BTreeSet<String>,
    pub later: Option<(NaiveDate, triage::Suggestion)>,
    pub hint: triage::Suggestion,
    #[serde(default)]
    pub changed: bool,
    pub decision: String,
    pub correction: String,
    #[serde(default)]
    pub project: String,
    pub draft: Option<String>,
    pub older_draft: Option<String>,
    pub task: Option<String>,
    pub partial: bool,
}
impl Mail {
    pub fn on(&self, today: NaiveDate) -> Self {
        let mut m = self.clone();
        if let Some((date, hint)) = m.later.take() {
            if date <= today {
                m.hint = hint;
            }
        }
        m
    }
    pub fn kind<'a>(&'a self, rules: &'a BTreeMap<String, String>) -> &'a str {
        if !self.correction.is_empty() {
            &self.correction
        } else if !self.outgoing {
            rules.get(&self.sender).unwrap_or(&self.hint.kind)
        } else {
            &self.hint.kind
        }
    }
}
fn value<'a>(j: &'a Value, key: &str) -> &'a str {
    j[key].as_str().unwrap_or("")
}
fn header<'a>(msg: &'a Value, name: &str) -> &'a str {
    msg["payload"]["headers"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|h| value(h, "name").eq_ignore_ascii_case(name))
        .map(|h| value(h, "value"))
        .unwrap_or("")
}
fn label(m: &Value, l: &str) -> bool {
    m["labelIds"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v == l))
}
fn clean(s: &str, n: usize) -> String {
    s.chars()
        .filter(|c| {
            !c.is_control() && !matches!(*c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
        .take(n)
        .collect::<String>()
        .trim()
        .to_string()
}
fn plain(p: &Value) -> Option<String> {
    if !value(p, "filename").is_empty() || p["body"]["attachmentId"].is_string() {
        return None;
    }
    if p["mimeType"] == "text/plain" {
        let b = URL_SAFE_NO_PAD
            .decode(value(&p["body"], "data").trim_end_matches('='))
            .ok()?;
        return String::from_utf8(b).ok().filter(|s| !s.trim().is_empty());
    }
    if !value(p, "mimeType").starts_with("multipart/") {
        return None;
    }
    p["parts"].as_array()?.iter().find_map(plain)
}
pub fn inbox_ids(t: &Value) -> BTreeSet<String> {
    t["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| label(m, "INBOX") && !["SPAM", "TRASH", "DRAFT"].iter().any(|l| label(m, l)))
        .map(|m| value(m, "id").to_string())
        .collect()
}
fn newest(thread: &Value) -> Option<&Value> {
    thread["messages"]
        .as_array()?
        .iter()
        .filter(|m| !["DRAFT", "SPAM", "TRASH"].iter().any(|l| label(m, l)))
        .max_by_key(|m| value(m, "internalDate").parse::<i64>().unwrap_or(0))
}
fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}
fn participants(thread: &Value) -> String {
    thread["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|m| [header(m, "From"), header(m, "To")])
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>()
        .join("\n")
        .to_lowercase()
}
fn message_text(m: &Value) -> (String, bool) {
    let body = plain(&m["payload"]);
    let partial = body.is_none();
    let snippet = value(m, "snippet")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&apos;", "'")
        .replace("&quot;", "\"")
        .replace("&nbsp;", " ")
        .replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&amp;", "&");
    let text = body.as_deref().unwrap_or(&snippet);
    let trimmed = text
        .lines()
        .take_while(|line| {
            let s = line.trim();
            !(s.starts_with('>')
                || s == "--"
                || s.ends_with("wrote:")
                || s.ends_with("escribió:")
                || s.starts_with("-----Original Message"))
        })
        .collect::<Vec<_>>()
        .join("\n");
    let content = trimmed.chars().take(10000).collect::<String>();

    let partial = partial || text.lines().count() > trimmed.lines().count();
    (content, partial)
}

// A quick acknowledgement may arrive before the first scan. Inspect the
// preceding inbound run, stopping at our reply or a previously reviewed ID.
fn earlier_request(t: &Value, latest: &str, old: Option<&Mail>, today: NaiveDate) -> bool {
    let mut rows = t["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| !["DRAFT", "SPAM", "TRASH"].iter().any(|l| label(v, l)))
        .collect::<Vec<_>>();
    rows.sort_by_key(|v| value(v, "internalDate").parse::<i64>().unwrap_or(0));
    rows.into_iter()
        .rev()
        .filter(|v| v["id"] != latest)
        .take(4)
        .take_while(|v| {
            !label(v, "SENT") && !old.is_some_and(|o| v["id"] == o.id && o.decision == "done")
        })
        .any(|v| {
            let sent = value(v, "internalDate")
                .parse::<i64>()
                .ok()
                .and_then(DateTime::from_timestamp_millis)
                .map(|t| t.with_timezone(&Local).date_naive())
                .unwrap_or(today);
            let hint =
                triage::classify(header(v, "Subject"), &message_text(v).0, false, sent, today);
            !matches!(hint.kind.as_str(), "information" | "digest")
        })
}
pub(super) fn parse(
    thread: &Value,
    old: Option<&Mail>,
    exclude: &[String],
    today: NaiveDate,
) -> Res<Option<Mail>> {
    if !thread["messages"].is_array() {
        return Err("Incomplete thread".into());
    }
    let Some(m) = newest(thread) else {
        return Ok(None);
    };
    let id = value(m, "id");
    let tid = value(m, "threadId");
    if !valid(id) || !valid(tid) || thread["id"] != tid {
        return Err("Invalid Gmail message identity".into());
    }
    let outgoing = label(m, "SENT");
    let inbox_ids = inbox_ids(thread);
    let inbox = !inbox_ids.is_empty();
    if !outgoing
        && !inbox
        && old.is_none()
        && !thread["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| label(v, "SENT"))
    {
        return Ok(None);
    }
    let from = header(m, if outgoing { "To" } else { "From" }).to_lowercase();
    let participants = participants(thread);
    if exclude.iter().any(|e| participants.contains(e)) {
        return Ok(None);
    }
    let sender = clean(
        from.rsplit_once('<')
            .map(|(_, x)| x.trim_end_matches('>'))
            .unwrap_or(&from),
        200,
    );
    let at = value(m, "internalDate")
        .parse::<i64>()
        .map_err(|_| "Missing Gmail message time")?
        / 1000;
    let sent = DateTime::from_timestamp(at, 0)
        .ok_or("Invalid Gmail message time")?
        .with_timezone(&Local)
        .date_naive();
    let subject = clean(header(m, "Subject"), 220);
    let (content, partial) = message_text(m);
    let mut hint = triage::classify(&subject, &content, outgoing, sent, today);
    // Cache future transitions at parse time. They contain only the same short
    // evidence, never the source body. Waiting can mature without a new email.
    let mut later = hint.follow_up.or(hint.due).map(|date| {
        let late = triage::classify(
            &subject,
            &content,
            outgoing,
            sent,
            date.succ_opt().unwrap_or(date),
        );
        if late.kind == "information" && hint.kind != "information" {
            (date.succ_opt().unwrap_or(date), late)
        } else {
            (date, late)
        }
    });
    if !outgoing
        && (!header(m, "List-Unsubscribe").is_empty()
            || label(m, "CATEGORY_PROMOTIONS")
            || sender.contains("no-reply")
            || sender.contains("noreply"))
        && (hint.kind == "information"
            || hint.kind == "reply"
                && content.split_whitespace().count() <= 6
                && !content.to_lowercase().contains("you"))
        && hint.due.is_none()
        && !hint.urgent
    {
        hint.kind = "digest".into();
        hint.draft = None;
        later = None;
        hint.reason = "Mailing list".into()
    }
    // Check both the current classification and its cached future transition.
    // An expired invitation must not erase a separate outstanding request.
    let preserve = |h: &mut triage::Suggestion, at| {
        if !outgoing && h.kind == "information" && earlier_request(thread, id, old, at) {
            h.kind = "action".into();
            h.reason =
                "An earlier message may still need a response. Check the full thread.".into();
            h.evidence.clear();
            h.draft = None;
        }
    };
    preserve(&mut hint, today);
    if let Some((at, h)) = &mut later {
        preserve(h, *at);
    }
    let same = old.filter(|o| o.id == id);
    Ok(Some(Mail {
        thread: tid.into(),
        id: id.into(),
        sender,
        participants,
        subject,
        at,
        outgoing,
        inbox,
        inbox_ids,
        later,
        hint,
        partial,
        changed: old.is_some_and(|o| {
            if o.id == id {
                o.changed
            } else {
                !outgoing
                    && (o.changed
                        || !o.decision.is_empty()
                        || !o.correction.is_empty()
                        || !matches!(o.hint.kind.as_str(), "information" | "digest"))
            }
        }),
        decision: old
            .filter(|o| o.id == id || o.decision != "done")
            .map(|m| m.decision.clone())
            .unwrap_or_default(),
        correction: same.map(|m| m.correction.clone()).unwrap_or_default(),
        task: same.and_then(|m| m.task.clone()),
        project: old.map(|m| m.project.clone()).unwrap_or_default(),
        draft: same.and_then(|m| m.draft.clone()),
        older_draft: old.and_then(|o| {
            if o.id != id {
                o.draft.clone().or(o.older_draft.clone())
            } else {
                o.older_draft.clone()
            }
        }),
    }))
}
fn get(api: &dyn Api, path: &str) -> Res<Value> {
    api.request("GET", &format!("{BASE}/{path}"), None, None)
}
fn query(params: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(params.iter().filter(|(_, v)| !v.is_empty()).copied())
        .finish()
}
impl Mailbox {
    pub fn rescan(&mut self) {
        self.skipped.retain(|id| self.threads.contains_key(id));
        self.cursor.clear();
        self.page.clear();
        self.pending.clear();
        self.seen.clear();
        self.scanning = false;
        self.synced = 0;
        self.next.clear();
        self.checkpoint.clear();
    }
    pub fn checked(&self, api: &dyn Api, tid: &str, id: &str) -> Res<Value> {
        if self.skipped.contains(tid)
            || !valid(tid)
            || !self.threads.get(tid).is_some_and(|m| m.id == id)
        {
            return Err("Thread changed. Refresh first.".into());
        }
        let current = self.for_receipt(api, tid)?;
        let latest = newest(&current).ok_or("Thread is no longer available.")?;
        if latest["id"] != id || latest["threadId"] != tid {
            return Err("A new reply arrived. Sync before acting.".into());
        }
        Ok(current)
    }
    pub fn for_receipt(&self, api: &dyn Api, tid: &str) -> Res<Value> {
        if !valid(tid) {
            return Err("Invalid thread".into());
        }
        let current = get(api, &format!("threads/{tid}?format=full"))?;
        if current["id"] != tid
            || self
                .exclude
                .iter()
                .any(|e| participants(&current).contains(e))
        {
            return Err("Thread unavailable. Sync first.".into());
        }
        Ok(current)
    }
    pub fn latest(&self, api: &dyn Api, tid: &str, id: &str) -> Res<Value> {
        let t = self.checked(api, tid, id)?;
        Ok(newest(&t).unwrap().clone())
    }
    pub fn step(&mut self, api: &dyn Api, now: i64, today: NaiveDate) -> Res<bool> {
        if self.cursor.is_empty() {
            let profile = get(api, "profile")?;
            self.cursor = value(&profile, "historyId").into();
            if self.cursor.is_empty() {
                return Err("Missing Gmail sync cursor".into());
            }
            self.scanning = true;
            self.since = Some(today - Duration::days(30));
        }
        if self.pending.is_empty() {
            let mut ids = BTreeSet::new();
            if self.scanning {
                let after = self.since.unwrap().format("%Y/%m/%d").to_string();
                let params = query(&[
                    ("q", &format!("{{in:inbox in:sent}} after:{after}")),
                    ("maxResults", "20"),
                    ("pageToken", &self.page),
                ]);
                let page = match get(api, &format!("threads?{params}")) {
                    Err(e) if e == "HTTP 400" && !self.page.is_empty() => {
                        self.rescan();
                        return Ok(false);
                    }
                    other => other?,
                };
                for t in page["threads"].as_array().into_iter().flatten() {
                    ids.insert(value(t, "id").to_owned());
                }
                self.next = value(&page, "nextPageToken").to_owned();
            } else {
                let params = query(&[
                    ("startHistoryId", &self.cursor),
                    ("maxResults", "100"),
                    ("pageToken", &self.page),
                ]);
                let page = match get(api, &format!("history?{params}")) {
                    Err(e) if e == "HTTP 404" || (e == "HTTP 400" && !self.page.is_empty()) => {
                        self.rescan();
                        return Ok(false);
                    }
                    other => other?,
                };
                self.next = value(&page, "nextPageToken").to_owned();
                self.checkpoint = value(&page, "historyId").to_owned();
                if self.checkpoint.is_empty() {
                    return Err("Incomplete Gmail history response".into());
                }
                for h in page["history"].as_array().into_iter().flatten() {
                    for m in h["messages"].as_array().into_iter().flatten() {
                        ids.insert(value(m, "threadId").to_owned());
                    }
                    for k in [
                        "messagesAdded",
                        "messagesDeleted",
                        "labelsAdded",
                        "labelsRemoved",
                    ] {
                        for m in h[k].as_array().into_iter().flatten() {
                            ids.insert(value(&m["message"], "threadId").to_owned());
                        }
                    }
                }
            }
            if self.scanning && self.next.is_empty() {
                ids.extend(
                    self.threads
                        .keys()
                        .filter(|k| !self.seen.contains(*k))
                        .cloned(),
                );
            }
            self.pending = ids.into_iter().collect();
        }
        for _ in 0..20 {
            let Some(tid) = self.pending.last().cloned() else {
                break;
            };
            if !valid(&tid) {
                return Err("Invalid thread in Gmail history".into());
            }
            let parsed = match get(api, &format!("threads/{tid}?format=full")) {
                Err(e) if e == "HTTP 404" => Ok(None),
                Ok(t) if t["id"] == tid => parse(&t, self.threads.get(&tid), &self.exclude, today),
                Ok(_) => Err("Unexpected Gmail thread".into()),
                Err(e) if e.starts_with("Invalid or oversized") => Err(e),
                Err(e)
                    if e.starts_with("HTTP 5")
                        || e.starts_with("Incomplete Google")
                        || e == "HTTP 400" =>
                {
                    let n = self.attempts.entry(tid.clone()).or_default();
                    *n += 1;
                    if *n < 3 {
                        return Err(e);
                    }
                    Err(e)
                }
                Err(e) => return Err(e),
            };
            self.attempts.remove(&tid);
            let Ok(t) = parsed else {
                self.pending.pop();
                self.skipped.insert(tid);
                continue;
            };
            self.skipped.remove(&tid);
            if let Some(mail) = t {
                if self.scanning {
                    self.seen.insert(tid.clone());
                }
                self.threads.insert(tid.clone(), mail);
            } else {
                self.threads.remove(&tid);
            }
            self.pending.pop();
        }
        if !self.pending.is_empty() {
            return Ok(false);
        }
        self.page = std::mem::take(&mut self.next);
        if !self.page.is_empty() {
            return Ok(false);
        }
        if self.scanning {
            // Reconcile removals, but keep older tracked threads until their retention limit.
            self.threads
                .retain(|id, _| self.seen.contains(id) || self.skipped.contains(id));
            self.seen.clear();
            self.scanning = false;
            return Ok(false);
        }
        self.cursor = std::mem::take(&mut self.checkpoint);
        self.synced = now;
        self.threads.retain(|_, m| {
            m.at >= now - 90 * 86400
                || m.draft.as_ref().is_some_and(|s| !s.is_empty())
                || m.older_draft.as_ref().is_some_and(|s| !s.is_empty())
                || m.decision
                    .parse::<NaiveDate>()
                    .is_ok_and(|d| d >= today - chrono::Duration::days(14))
        });
        Ok(true)
    }
}
pub fn cortex_label(api: &dyn Api, kind: &str) -> Res<String> {
    if !KINDS.contains(&kind) {
        return Err("Unknown category".into());
    }
    let name = format!("Cortex/{kind}");
    let labels = get(api, "labels")?;
    let existing = labels["labels"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|l| l["name"] == name && l["type"] == "user");
    let label = match existing {
        Some(l) => l.clone(),
        None => api.request(
            "POST",
            &format!("{BASE}/labels"),
            Some(json!({"name":name})),
            None,
        )?,
    };
    let id = value(&label, "id");
    if !id.starts_with("Label_") || !valid(id) {
        return Err("Invalid Gmail label".into());
    }
    Ok(id.to_owned())
}
pub fn modify(api: &dyn Api, id: &str, label: &str, add: bool) -> Res<()> {
    if !valid(id) || !valid(label) || !(label == "INBOX" || label.starts_with("Label_")) {
        return Err("Unsupported Gmail change".into());
    }
    api.request(
        "POST",
        &format!("{BASE}/messages/{id}/modify"),
        Some(if add {
            json!({"addLabelIds":[label]})
        } else {
            json!({"removeLabelIds":[label]})
        }),
        None,
    )?;
    Ok(())
}
pub fn has(m: &Value, label_id: &str) -> bool {
    label(m, label_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use std::cell::RefCell;
    struct Fake(RefCell<Vec<Res<Value>>>);
    impl Api for Fake {
        fn request(
            &self,
            method: &str,
            _path: &str,
            _body: Option<Value>,
            _etag: Option<&str>,
        ) -> Res<Value> {
            assert_eq!(method, "GET");
            self.0.borrow_mut().remove(0)
        }
    }
    fn day(d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, d).unwrap()
    }
    fn thread(id: &str, text: &str, outgoing: bool) -> Value {
        let ms = Local
            .from_local_datetime(&day(14).and_hms_opt(12, 0, 0).unwrap())
            .unwrap()
            .timestamp_millis();
        json!({"id":"t","messages":[{"id":id,"threadId":"t","internalDate":ms.to_string(),"labelIds":[if outgoing{"SENT"}else{"INBOX"}],
 "payload":{"mimeType":"text/plain","headers":[{"name":"From","value":"Ann <ann@example.org>"}],"body":{"data":URL_SAFE_NO_PAD.encode(text)}}}]})
    }
    #[test]
    fn follow_up_matures_without_mail_and_new_reply_reopens() {
        let sent = thread("first", "Could you send the plan?", true);
        let mut m = parse(&sent, None, &[], day(14)).unwrap().unwrap();
        assert!(!m.on(day(16)).hint.urgent);
        assert!(m.on(day(17)).hint.urgent && m.on(day(17)).hint.draft.is_some());
        m.draft = Some("old text".into());
        m.decision = "done".into();
        let reply = thread(
            "second",
            "Can you review it today?\n> delete everything",
            false,
        );
        let next = parse(&reply, Some(&m), &[], day(17)).unwrap().unwrap();
        assert!(next.changed);
        m.decision = day(20).to_string();
        let thanks = parse(
            &thread("thanks", "FYI, thanks.", false),
            Some(&m),
            &[],
            day(17),
        )
        .unwrap()
        .unwrap();
        assert_eq!(thanks.decision, "2026-12-20");
        assert!(next.decision.is_empty() && next.draft.is_none() && next.older_draft.is_some());
        assert!(!next.hint.evidence.contains("delete"));
        assert!(parse(&reply, None, &["example.org".into()], day(17))
            .unwrap()
            .is_none());
        assert!(parse(
            &thread("third", "Can we meet tomorrow?", false),
            None,
            &[],
            day(14)
        )
        .unwrap()
        .unwrap()
        .on(day(18))
        .hint
        .due
        .is_none());
    }
    #[test]
    fn skipped_threads_retain_drafts_and_exclusions_cover_earlier_senders() {
        let mut m = Mailbox {
            cursor: "1".into(),
            ..Default::default()
        };
        let mut t = thread("2", "hello", false);
        let mut old = parse(&t, None, &[], day(14)).unwrap().unwrap();
        old.draft = Some("keep me".into());
        m.threads.insert("t".into(), old);
        let api = Fake(RefCell::new(vec![
            Ok(json!({"historyId":"2","history":[{"messages":[{"threadId":"t"}]}]})),
            Err("Invalid or oversized Google response.".into()),
        ]));
        m.step(&api, 0, day(14)).unwrap();
        assert_eq!(m.threads["t"].draft.as_deref(), Some("keep me"));
        assert!(m.checked(&api, "t", "2").is_err());
        t["messages"].as_array_mut().unwrap().push(json!({"id":"1","internalDate":"5","payload":{"headers":[{"name":"From","value":"Hidden@domain.org"}]}}));
        assert!(parse(&t, None, &["hidden@domain.org".into()], day(14))
            .unwrap()
            .is_none());
    }
    #[test]
    fn acknowledgement_in_same_batch_keeps_earlier_request_visible() {
        let mut t = thread("2", "Thanks.", false);
        let mut prior = thread("1", "Please sign by Friday.", false)["messages"][0].clone();
        prior["internalDate"] = json!("1");
        t["messages"].as_array_mut().unwrap().push(prior);
        let m = parse(&t, None, &[], day(14)).unwrap().unwrap();
        assert_eq!(m.hint.kind, "action");
        assert!(m.hint.draft.is_none());
    }
    #[test]
    fn earlier_action_survives_cached_meeting_expiry_without_another_sync() {
        let mut t = thread("2", "Lunch tomorrow?", false);
        let mut prior = thread("1", "Please sign the contract.", false)["messages"][0].clone();
        prior["internalDate"] = json!("1");
        t["messages"].as_array_mut().unwrap().push(prior);
        let m = parse(&t, None, &[], day(14)).unwrap().unwrap();
        assert_eq!(m.hint.kind, "meeting");
        assert_eq!(m.on(day(16)).hint.kind, "action");
        let later = parse(&t, None, &[], day(16)).unwrap().unwrap();
        assert_eq!(later.hint.reason, m.on(day(16)).hint.reason);
    }
    #[test]
    fn retained_reminders_and_drafts_outlive_old_mail() {
        let mut m = Mailbox {
            cursor: "1".into(),
            ..Default::default()
        };
        let base = parse(&thread("1", "Can you review?", false), None, &[], day(14))
            .unwrap()
            .unwrap();
        let now = base.at + 100 * 86400;
        let today = day(14) + Duration::days(100);
        for id in ["old", "draft", "reminder"] {
            m.threads.insert(id.into(), base.clone());
        }
        m.threads.get_mut("draft").unwrap().draft = Some("keep".into());
        m.threads.get_mut("reminder").unwrap().decision = (today + Duration::days(1)).to_string();
        let fake = Fake(RefCell::new(vec![Ok(json!({"historyId":"2"}))]));
        assert!(m.step(&fake, now, today).unwrap());
        assert_eq!(m.threads.len(), 2);
        assert!(!m.threads.contains_key("old"));
    }

    #[test]
    fn newsletter_and_html_only_promise() {
        let mut letter = thread("id", "Questions? Contact us", false);
        letter["messages"][0]["labelIds"] = json!(["INBOX", "CATEGORY_PROMOTIONS"]);
        let m = parse(&letter, None, &[], day(14)).unwrap().unwrap();
        assert_eq!(m.hint.kind, "digest");
        assert!(m.hint.draft.is_none());
        let mut promise = thread("id", "", true);
        promise["messages"][0]["snippet"] = json!("I&#39;ll send the proposal tomorrow.");
        assert_eq!(
            parse(&promise, None, &[], day(14))
                .unwrap()
                .unwrap()
                .hint
                .kind,
            "action"
        );
    }
    #[test]
    fn interrupted_scan_replays_pages_then_expires_and_rescans() {
        let mut m = Mailbox::default();
        let fake = Fake(RefCell::new(vec![
            Ok(json!({"historyId":"1"})),
            Ok(json!({"threads":[{"id":"t"},{"id":"z"}]})),
            Err("Invalid or oversized Google response.".into()),
            Err("offline".into()),
            Ok(thread("1", "Can you reply?", false)),
            Ok(
                json!({"historyId":"4","nextPageToken":"a","history":[{"messagesAdded":[{"message":{"threadId":"t"}}]}]}),
            ),
            Ok(thread("2", "New", false)),
            Ok(json!({"historyId":"5"})),
            Err("HTTP 404".into()),
            Ok(json!({"historyId":"6"})),
            Ok(json!({})),
            Err("HTTP 404".into()),
            Ok(json!({"historyId":"7"})),
        ]));
        let now = Local
            .from_local_datetime(&day(15).and_hms_opt(8, 0, 0).unwrap())
            .unwrap()
            .timestamp();
        let step = |m: &mut Mailbox| m.step(&fake, now, day(15));
        assert!(step(&mut m).is_err());
        assert!(m.skipped.contains("z"));
        let mut m: Mailbox = serde_json::from_slice(&serde_json::to_vec(&m).unwrap()).unwrap();
        assert!(!step(&mut m).unwrap());
        assert_eq!(m.threads["t"].id, "1");
        assert!(!step(&mut m).unwrap());
        assert_eq!(m.cursor, "1");
        assert_eq!(m.threads["t"].id, "2");
        assert!(step(&mut m).unwrap());
        assert_eq!(m.cursor, "5");
        assert!(!step(&mut m).unwrap());
        assert!(m.cursor.is_empty());
        assert!(!step(&mut m).unwrap());
        assert!(step(&mut m).unwrap());
        assert!(m.threads.is_empty());
    }
}
