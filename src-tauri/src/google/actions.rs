use super::*;
use chrono::{DateTime, Datelike, Duration, TimeZone, Timelike};
use sha2::{Digest, Sha256};
#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub(super) struct Change {
    key: String,
    at: i64,
    kind: String,
    title: String,
    start: String,
    end: String,
    thread: String,
    message: String,
    label: String,
    revision: String,
    undone: bool,
    automatic: bool,
    undo_pending: bool,
    retired: bool,
}
fn digest(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}
fn link(email: &str, tid: &str) -> String {
    let address: String = url::form_urlencoded::byte_serialize(email.as_bytes()).collect();
    format!("https://mail.google.com/mail/u/{address}/#all/{tid}")
}
fn slot(start: &str, minutes: i64, now: DateTime<Local>) -> Res<(String, String)> {
    let from = start
        .parse::<DateTime<chrono::FixedOffset>>()
        .map_err(|_| "Invalid start")?
        .with_timezone(&Local);
    if !(15..=120).contains(&minutes) || from <= now || from > now + Duration::days(60) {
        return Err("Choose a future time within 60 days and 15–120 minutes.".into());
    }
    let to = from + Duration::minutes(minutes);
    if from.hour() < 8
        || to.time() > chrono::NaiveTime::from_hms_opt(19, 0, 0).unwrap()
        || from.date_naive() != to.date_naive()
    {
        return Err("Choose a time between 08:00 and 19:00 local time.".into());
    }
    Ok((from.to_rfc3339(), to.to_rfc3339()))
}
fn reviewed_focus(c: &Change) -> bool {
    if c.retired
        || c.kind != "event"
        || c.title != "Focus"
        || c.automatic
        || c.revision.is_empty()
        || c.undone
        || c.undo_pending
    {
        return false;
    }
    let Ok(s) = c.start.parse::<DateTime<chrono::FixedOffset>>() else {
        return false;
    };
    s.hour() == 10
        && s.minute() == 0
        && s.weekday().number_from_monday() <= 5
        && c.end.parse::<DateTime<chrono::FixedOffset>>().ok() == Some(s + Duration::minutes(30))
}
pub(super) fn eligible(a: &Account, now: i64) -> bool {
    !a.calendar.is_empty()
        && a.connected > 0
        && now - a.connected >= 14 * 86400
        && a.history
            .iter()
            .filter(|c| reviewed_focus(c))
            .map(|c| &c.start[..10])
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            >= 3
}
pub(super) fn automatic(
    store: &Store,
    accounts: &mut Accounts,
    id: &str,
    api: &dyn Api,
) -> Res<()> {
    let a = accounts.get_mut(id).unwrap();
    let now = Local::now();
    if !eligible(a, now.timestamp()) {
        a.auto = false;
        return Ok(());
    }
    if now.weekday().number_from_monday() > 5 || now.hour() >= 10 {
        return Ok(());
    }
    let Some(start) = Local
        .from_local_datetime(&now.date_naive().and_hms_opt(10, 0, 0).unwrap())
        .single()
    else {
        return Ok(());
    };
    if a.history
        .iter()
        .any(|c| !c.retired && c.kind == "event" && c.start == start.to_rfc3339())
    {
        return Ok(());
    }
    let end = start + Duration::minutes(30);
    if let Err(e) = calendar::check_free(api, &a.calendar, &start.to_rfc3339(), &end.to_rfc3339()) {
        if e == http::QUOTA {
            a.agenda_quota.record(&e, now.timestamp());
        }
        a.auto_note = format!("{} · Focus skipped. {e}", now.date_naive());
        return Ok(());
    }
    a.auto_note.clear();
    if let Err(e) = plan(
        store,
        accounts,
        id,
        api,
        "Focus".into(),
        start.to_rfc3339(),
        30,
        true,
    ) {
        let a = accounts.get_mut(id).unwrap();
        a.auto = false;
        a.auto_note = format!("Automatic focus stopped. {e}");
    }
    Ok(())
}
fn plan(
    store: &Store,
    accounts: &mut Accounts,
    id: &str,
    api: &dyn Api,
    title: String,
    start: String,
    minutes: i64,
    automatic: bool,
) -> Res<()> {
    let a = accounts.get_mut(id).unwrap();
    if !a.grant.write || a.calendar.is_empty() {
        return Err("Set up the Cortex calendar first.".into());
    }
    let title = title.trim().to_owned();
    if title.is_empty() || title.len() > 200 || title.contains(char::is_control) {
        return Err("Enter a short private title.".into());
    }
    let now = Local::now();
    let (start, end) = slot(&start, minutes, now)?;
    let generation = a
        .history
        .iter()
        .filter(|c| {
            c.undone && c.kind == "event" && c.start == start && c.end == end && c.title == title
        })
        .count();
    let key = digest(&format!(
        "{id}|{}|{start}|{end}|{title}|{generation}",
        a.calendar
    ));
    if a.history.iter().any(|c| c.key == key) {
        return Err("Already attempted. Check Activity before planning again.".into());
    }
    if !automatic {
        calendar::check_free(api, &a.calendar, &start, &end)?;
    }
    let i = a.history.len();
    a.history.push(Change {
        kind: "event".into(),
        key,
        title,
        at: now.timestamp(),
        start,
        end,
        automatic,
        ..Default::default()
    });
    store.save(accounts)?;
    write_event(accounts.get_mut(id).unwrap(), api, i)
}
fn write_event(a: &mut Account, api: &dyn Api, index: usize) -> Res<()> {
    let c = &mut a.history[index];
    if c.retired || c.kind != "event" || !c.revision.is_empty() || c.undone {
        return Err("Already handled.".into());
    }
    c.revision = calendar::insert(api, &a.calendar, &c.key, &c.title, &c.start, &c.end)?;
    Ok(())
}
// Native confirmation is required even if a renderer invokes the command directly.
// Derive account and mail identity from the encrypted profile, not display text.
pub(super) fn approval(a: Option<&Account>, job: &Job) -> Res<Option<String>> {
    if let Job::Connect { transfer: true, .. } = job {
        return Ok(Some("Move the account you sign in with to this vault? This replaces its previous keyring grant. The previous vault will stop syncing. Cached drafts and history stay in its old profile.".into()));
    }
    if matches!(job, Job::Resume) {
        return Ok(Some(
            "Resume sync and any approved weekday focus plans for this vault?".into(),
        ));
    }
    let Some(a) = a else { return Ok(None) };
    let source = |tid: &str, id: &str| {
        a.mail
            .threads
            .get(tid)
            .filter(|m| m.id == id)
            .ok_or("Thread changed.")
    };
    let desc=match job{
      Job::Consent{access} if access=="modify"=>"Authorize Gmail label and archive changes? Google's permission also grants sending. Cortex blocks sending in its client.".into(),
      Job::Consent{access} if access=="calendar"=>"Authorize reading availability and managing app-created calendars?".into(),
      Job::Disconnect=>"Disconnect and erase this local account, drafts and undo history? Google may revoke all access for this account in the same project. Exported tasks and Google changes remain.".into(),
      Job::ReleaseCalendar=>"Check whether the Cortex calendar is missing and unlink it if Google cannot find it? This disables automatic focus and permanently retires retry and undo for the old calendar. No calendars or events will be deleted.".into(),
      Job::CreateCalendar=>format!("Create a separate Cortex calendar using Google's default sharing settings? {}",if a.creating{"Check Google first. A previous attempt may already have succeeded."}else{""}),
      Job::Change{thread,message,archive,category,inbox}=>{
        let m=source(thread,message)?;
        let change=if *archive{format!("Archive {} {} (one undo per message)",inbox.len(), if inbox.len()==1{"message"}else{"messages"})}else{format!("Label the latest message Cortex/{category}")};
        format!("{change}? Simultaneous Gmail edits can conflict.\n\n{}\n{}",m.sender,m.subject)
      }
      Job::Task{thread,message,title,due}=>{
        source(thread,message)?;
        format!("Append this to today's journal? Your address and thread link enter Git, sync and connected tools.\n\n- [ ] {} [Gmail]({}) @due({due})",title.trim(),link(&a.email,thread))
      }
      Job::Plan{title,start,minutes}=>{
        let (from,_)=slot(start,*minutes,Local::now())?;
        format!("Create this private plan on the Cortex calendar? Its title goes to Google.\n\n{from} · {minutes} minutes\n{title}")
      }
      Job::Automation{enable:true}=>"Allow one private Focus plan every free weekday at 10:00–10:30 local time while this desktop vault is running?".into(),
      Job::Retry{index,key}|Job::Undo{index,key}=>{
        let c=a.history.get(*index).filter(|c|&c.key==key).ok_or("Unknown change")?;
        let verb=if matches!(job,Job::Retry{..}){"Check and create if missing"}else{"Undo"};
        let subject=a.mail.threads.get(&c.thread).map_or("",|m|m.subject.as_str());
        format!("{verb} this {} change?\n\n{} {} {subject}",c.kind,c.title,c.start)
      }
      _=>return Ok(None)
    };
    Ok(Some(format!("{}\n\n{desc}", a.email)))
}

// Only detach after an explicit confirmation and a missing-resource response.
// Old receipts stay visible, but can never act against the replacement.
fn release_missing(a: &mut Account, api: &dyn Api) -> Res<()> {
    calendar::secondary(&a.calendar)?;
    let probe = format!("/calendar/v3/calendars/{}?fields=id", a.calendar);
    match api.request("GET", &probe, None, None) {
        Ok(_) => return Err("The Cortex calendar still exists. No changes made.".into()),
        Err(e) if e == "HTTP 404" || e == "HTTP 410" => {}
        Err(e) => return Err(e),
    }
    for c in &mut a.history {
        if c.kind == "event" {
            c.retired = true;
        }
    }
    a.auto = false;
    a.auto_note.clear();
    a.creating = false;
    a.calendar.clear();
    Ok(())
}

pub(super) fn act(
    store: &Store,
    accounts: &mut Accounts,
    id: &str,
    api: &dyn Api,
    job: Job,
) -> Res<()> {
    let a = accounts.get_mut(id).unwrap();
    let now = Local::now();
    match job {
        Job::ReleaseCalendar if a.grant.write => release_missing(a, api)?,
        Job::CreateCalendar if a.grant.write && a.calendar.is_empty() => {
            a.creating = true;
            store.save(accounts)?;
            let calendar = calendar::create_calendar(api)?;
            let a = accounts.get_mut(id).unwrap();
            a.calendar = calendar;
            a.creating = false;
        }
        Job::Plan {
            title,
            start,
            minutes,
        } => plan(store, accounts, id, api, title, start, minutes, false)?,
        Job::Retry { index, key } => {
            let c = a
                .history
                .get(index)
                .filter(|c| c.key == key)
                .ok_or("Unknown change")?;
            if c.start
                .parse::<DateTime<chrono::FixedOffset>>()
                .is_ok_and(|s| s.timestamp() <= now.timestamp())
            {
                return Err("Time passed. Check Google Calendar.".into());
            }
            write_event(a, api, index)?;
        }
        Job::Open {
            thread,
            message,
            verify,
        } => {
            if verify {
                a.mail.latest(api, &thread, &message)?;
            }
            if !a.mail.threads.get(&thread).is_some_and(|m| m.id == message) {
                return Err("Thread changed.".into());
            }
            open::that_detached(link(&a.email, &thread)).map_err(|_| "Could not open Gmail.")?;
        }
        Job::Task {
            thread,
            message,
            title,
            due,
        } => {
            if title.trim().is_empty() || title.len() > 200 || title.contains(char::is_control) {
                return Err("Enter a short task title".into());
            }
            a.mail.latest(api, &thread, &message)?;
            let text = format!("{} [Gmail]({})", title.trim(), link(&a.email, &thread));
            let capture=serde_json::from_value(json!({"vault":store.root,"id":&digest(&format!("google-task:{id}:{message}"))[..32],"user":"","date":now.date_naive(),"time":now.format("%H:%M").to_string(),"text":text,"folder":false,"due":due})).map_err(|_|"Invalid task")?;
            let _guard = store.ctx.organizer.lock().map_err(|_| "Vault busy")?;
            store.check()?;
            let path = cortex_app::commands::capture::append(store.ctx, capture)
                .map_err(|e| e.to_string())?;
            a.mail.threads.get_mut(&thread).unwrap().task = Some(path);
            store.ctx.emit("brief://changed", ());
        }
        Job::Change {
            thread,
            message,
            archive,
            category,
            inbox,
        } if a.grant.modify => {
            let m = a
                .mail
                .threads
                .get(&thread)
                .filter(|m| {
                    m.id == message && m.on(now.date_naive()).kind(&a.mail.rules) == category
                })
                .ok_or("Suggestion changed.")?;
            if archive
                && (inbox.is_empty() || inbox != m.inbox_ids.iter().cloned().collect::<Vec<_>>())
            {
                return Err("Inbox changed. Review again.".into());
            }
            let before = a.mail.checked(api, &thread, &message)?;
            if archive && mail::inbox_ids(&before) != m.inbox_ids {
                return Err("Inbox changed. Sync first.".into());
            }
            let label = if archive {
                "INBOX".to_string()
            } else {
                mail::cortex_label(api, &category)?
            };
            let targets = if archive {
                inbox
            } else {
                vec![message.clone()]
            };
            for target in targets {
                let a = accounts.get_mut(id).unwrap();
                let current = a.mail.checked(api, &thread, &message)?;
                let row = reviewed(&current, &target)?;
                if mail::has(row, &label) != archive {
                    return Err("Label changed. Refresh first.".into());
                }
                let key = digest(&format!(
                    "{target}:{label}:{}:{}",
                    row["historyId"],
                    a.history.len()
                ));
                let i = a.history.len();
                a.history.push(Change {
                    key,
                    at: now.timestamp(),
                    kind: if archive { "archive" } else { "label" }.into(),
                    title: category.clone(),
                    thread: thread.clone(),

                    message: target.clone(),
                    label: label.clone(),
                    ..Default::default()
                });
                store.save(accounts)?;
                let a = accounts.get_mut(id).unwrap();
                let attempt = mail::modify(api, &target, &label, !archive);
                let done = reconcile(a, api, i)?;
                if !done {
                    attempt?;
                    return Err("Gmail change not applied. Review and retry.".into());
                }
                store.save(accounts)?;
            }
        }
        Job::Reconcile { index, key } => {
            a.history
                .get(index)
                .filter(|c| c.key == key && c.kind != "event" && c.revision.is_empty() && !c.undone)
                .ok_or("Unknown Gmail change.")?;
            reconcile(a, api, index)?;
        }
        Job::Undo { index, key } => {
            let c = a
                .history
                .get_mut(index)
                .filter(|c| c.key == key && !c.retired && !c.undone && !c.revision.is_empty())
                .ok_or("Cannot undo this change.")?;
            if c.kind == "event" {
                if calendar::prepare_undo(api, &a.calendar, &c.key, &c.revision)? {
                    c.undo_pending = true;
                    store.save(accounts)?;
                    let a = accounts.get_mut(id).unwrap();
                    let c = &mut a.history[index];
                    let result = calendar::delete_checked(api, &a.calendar, &c.key, &c.revision);
                    if result.as_ref().is_err_and(|e| e == "HTTP 412") {
                        c.undo_pending = false;
                        return Err(
                            "Calendar event changed during undo. Nothing was deleted.".into()
                        );
                    }
                    result?;
                    c.undone = true;
                    c.undo_pending = false;
                    return Ok(());
                }
            } else {
                let current = a.mail.for_receipt(api, &c.thread)?;
                let row = reviewed(&current, &c.message)?;
                let archive = c.kind == "archive";
                if mail::has(row, &c.label) != archive {
                    c.undo_pending = true;
                    store.save(accounts)?;
                    let a = accounts.get_mut(id).unwrap();
                    let c = &mut a.history[index];
                    let attempt = mail::modify(api, &c.message, &c.label, archive);
                    if !reconcile(a, api, index)? {
                        attempt?;
                        return Err("Could not verify undo. Check Gmail.".into());
                    }
                    return Ok(());
                }
                update_inbox(&mut a.mail, &c.thread, &current);
            }
            c.undone = true;
            c.undo_pending = false;
        }
        _ => return Err("This action requires a separate permission.".into()),
    }
    Ok(())
}

fn reviewed<'a>(thread: &'a Value, id: &str) -> Res<&'a Value> {
    thread["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|m| m["id"] == id && !["DRAFT", "SPAM", "TRASH"].iter().any(|l| mail::has(m, l)))
        .ok_or_else(|| "Message moved or no longer available.".into())
}
fn update_inbox(mail: &mut mail::Mailbox, thread: &str, current: &Value) {
    if let Some(m) = mail.threads.get_mut(thread) {
        m.inbox_ids = mail::inbox_ids(current);
        m.inbox = !m.inbox_ids.is_empty();
    }
}
// A modify response may be lost or contain only a message id. Treat Google
// as authoritative and check only the label Cortex actually touched.
fn reconcile(a: &mut Account, api: &dyn Api, index: usize) -> Res<bool> {
    let c = &mut a.history[index];
    let t = a.mail.for_receipt(api, &c.thread)?;
    let row = reviewed(&t, &c.message)?;
    let applied = mail::has(row, &c.label) != (c.kind == "archive");
    update_inbox(&mut a.mail, &c.thread, &t);
    if c.undo_pending {
        c.undo_pending = false;
        if !applied {
            c.undone = true;
            c.undo_pending = false;
        }
        return Ok(!applied);
    }
    if applied {
        c.revision = row["historyId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("verified")
            .into()
    } else {
        c.undone = true;
    }
    Ok(applied)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    #[test]
    fn lost_calendar_recovery_preserves_mail_and_never_redirects_old_retries() {
        struct Probe(Res<Value>);
        impl Api for Probe {
            fn request(
                &self,
                method: &str,
                path: &str,
                _: Option<Value>,
                _: Option<&str>,
            ) -> Res<Value> {
                assert_eq!(method, "GET");
                assert_eq!(
                    path,
                    "/calendar/v3/calendars/lost@group.calendar.google.com?fields=id"
                );
                self.0.clone()
            }
        }
        let mut a = Account {
            calendar: "lost@group.calendar.google.com".into(),
            auto: true,
            history: vec![
                Change {
                    kind: "event".into(),
                    ..Default::default()
                },
                Change {
                    kind: "archive".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        for response in [
            Ok(json!({})),
            Err(http::QUOTA.into()),
            Err("HTTP 403".into()),
        ] {
            assert!(release_missing(&mut a, &Probe(response)).is_err());
            assert!(a.auto && !a.history[0].retired);
        }
        let missing = Probe(Err("HTTP 404".into()));
        release_missing(&mut a, &missing).unwrap();
        assert!(a.calendar.is_empty() && !a.auto);
        assert!(a.history[0].retired && !a.history[1].retired);
        a.calendar = "new@group.calendar.google.com".into();
        assert!(write_event(&mut a, &missing, 0).is_err());
    }
    struct Gmail(RefCell<Value>);
    impl Api for Gmail {
        fn request(
            &self,
            method: &str,
            path: &str,
            body: Option<Value>,
            _: Option<&str>,
        ) -> Res<Value> {
            let mut t = self.0.borrow_mut();
            if method == "GET" && path.contains("/threads/t?") {
                return Ok(t.clone());
            }
            assert_eq!(method, "POST");
            let mut found = false;
            for m in t["messages"].as_array_mut().unwrap() {
                if path
                    == format!(
                        "/gmail/v1/users/me/messages/{}/modify",
                        m["id"].as_str().unwrap()
                    )
                {
                    m["labelIds"] = if body.as_ref().unwrap()["addLabelIds"][0] == "INBOX" {
                        json!(["INBOX"])
                    } else {
                        json!([])
                    };
                    found = true;
                }
            }
            assert!(found);
            Err("lost response".into())
        }
    }
    #[test]
    fn archive_only_reviewed_ids_and_undo_after_lost_replies() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        fs::create_dir(&vault).unwrap();
        let ctx = AppCtx::new(cortex_app::ctx::AppDirs {
            config: Some(dir.path().join("config")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(vault.clone());
        let mut store = Store::new(&ctx, vault.to_str().unwrap()).unwrap();
        let _lock = store.lock().unwrap();
        store.test_key();
        let mut accounts = Accounts::new();
        let mut a = Account::default();
        a.grant.modify = true;
        let row = |id: &str, at: i64, label: &str| json!({"id":id,"threadId":"t","internalDate":at.to_string(),"labelIds":[label],"snippet":"hello"});
        let api = Gmail(RefCell::new(
            json!({"id":"t","messages":[row("a",10,"INBOX"),row("b",20,"INBOX"),row("c",30,"SENT")]}),
        ));
        let today = Local::now().date_naive();
        a.mail.threads.insert(
            "t".into(),
            mail::parse(&api.0.borrow(), None, &[], today)
                .unwrap()
                .unwrap(),
        );
        accounts.insert("owner".into(), a);
        let job = || Job::Change {
            thread: "t".into(),
            message: "c".into(),
            archive: true,
            category: "information".into(),
            inbox: vec!["a".into(), "b".into()],
        };
        let run = |accounts: &mut Accounts, job| act(&store, accounts, "owner", &api, job);
        run(&mut accounts, job()).unwrap();
        assert!(mail::inbox_ids(&api.0.borrow()).is_empty());
        assert_eq!(accounts["owner"].history.len(), 2);
        for index in 0..2 {
            let key = accounts["owner"].history[index].key.clone();
            run(&mut accounts, Job::Undo { index, key }).unwrap();
        }
        assert_eq!(mail::inbox_ids(&api.0.borrow()).len(), 2);
        let task = || Job::Task {
            thread: "t".into(),
            message: "c".into(),
            title: "Review proposal".into(),
            due: today,
        };
        for _ in 0..2 {
            run(&mut accounts, task()).unwrap()
        }
        let text = fs::read_to_string(vault.join(format!("notes/journal/{today}.md"))).unwrap();
        assert_eq!(text.matches("Review proposal").count(), 1);
        assert!(!text.contains("hello"));
        api.0.borrow_mut()["messages"]
            .as_array_mut()
            .unwrap()
            .push(row("d", 40, "INBOX"));
        assert!(run(&mut accounts, job()).is_err());
        assert_eq!(mail::inbox_ids(&api.0.borrow()).len(), 3);
        fs::write(store.path("paused"), "").unwrap();
        assert!(store.check().is_err());
        assert!(cortex_app::dispatch::info("google_assistant").is_none());
    }
    #[test]
    fn remote_writes_require_native_approval_and_never_accept_raw_requests() {
        let a = Account::default();
        for job in [
            Job::CreateCalendar,
            Job::ReleaseCalendar,
            Job::Automation { enable: true },
            Job::Consent {
                access: "modify".into(),
            },
            Job::Disconnect,
        ] {
            assert!(approval(Some(&a), &job).unwrap().is_some());
        }
        for v in [
            json!({"kind":"send"}),
            json!({"kind":"plan","title":"OK","start":"now","minutes":30,"attendees":["someone"]}),
        ] {
            assert!(serde_json::from_value::<Job>(v).is_err());
        }
    }
    #[test]
    fn automation_needs_distinct_confirmed_manual_slots() {
        let mut a = Account {
            calendar: "test".into(),
            ..Default::default()
        };
        for d in [14, 15, 16] {
            a.history.push(Change {
                kind: "event".into(),
                title: "Focus".into(),
                start: format!("2026-12-{d}T10:00:00+01:00"),
                end: format!("2026-12-{d}T10:30:00+01:00"),
                revision: "ok".into(),
                ..Default::default()
            })
        }
        assert!(!eligible(&a, 100 * 86400));
        a.connected = 1;
        assert!(!eligible(&a, 13 * 86400));
        assert!(eligible(&a, 14 * 86400 + 1));
        a.history[1].undone = true;
        assert!(!eligible(&a, 15 * 86400));
    }
}
