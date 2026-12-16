//! Google access belongs to the desktop owner. This command deliberately
//! bypasses the shared command table, events and personal-profile sync.
mod actions;
mod auth;
mod calendar;
mod http;
mod mail;
mod store;
mod triage;
use chrono::{Local, NaiveDate, Utc};
use cortex_app::ctx::AppCtx;
use http::Http;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, path::PathBuf, sync::Arc};
use store::Store;
type Res<T> = Result<T, String>;
type Accounts = BTreeMap<String, Account>;
trait Api {
    fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        etag: Option<&str>,
    ) -> Res<Value>;
}
#[derive(Default, Serialize, Deserialize, Clone, Copy)]
#[serde(default)]
struct Permissions {
    mail: bool,
    agenda: bool,
    modify: bool,
    write: bool,
}
impl Permissions {
    fn scopes(self) -> Vec<&'static str> {
        let mut scopes = vec![];
        if self.mail {
            scopes.push(if self.modify {
                "https://www.googleapis.com/auth/gmail.modify"
            } else {
                "https://www.googleapis.com/auth/gmail.readonly"
            })
        }
        if self.agenda {
            scopes.push("https://www.googleapis.com/auth/calendar.events.owned.readonly")
        }
        if self.write {
            scopes.extend([
                "https://www.googleapis.com/auth/calendar.app.created",
                "https://www.googleapis.com/auth/calendar.freebusy",
            ])
        }
        scopes
    }
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Account {
    email: String,
    grant: Permissions,
    calendar: String,
    mail: mail::Mailbox,
    mail_quota: Cooldown,
    agenda_quota: Cooldown,
    events: Vec<calendar::Event>,
    agenda_sync: i64,
    agenda_error: String,
    connected: i64,
    history: Vec<actions::Change>,
    auto: bool,
    auto_note: String,
    creating: bool,
}
#[derive(Default, Serialize, Deserialize)]
struct Cooldown {
    consecutive: u32,
    retry_at: i64,
}
impl Cooldown {
    fn record(&mut self, msg: &str, now: i64) {
        if msg == http::QUOTA {
            self.consecutive = (self.consecutive + 1).min(5);
            self.retry_at = now + 300 * (1 << self.consecutive);
        } else {
            *self = Self::default();
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Job {
    Status,
    Pause,
    Resume,
    RecoverCache,
    Connect {
        transfer: bool,
        client: String,
        secret: String,
        mail: bool,
        agenda: bool,
    },
    Consent {
        access: String,
    },
    Disconnect,
    Sync,
    Rescan,
    Filter {
        exclude: Vec<String>,
    },
    Forget {
        sender: String,
    },
    Review {
        thread: String,
        message: String,
        decision: Option<String>,
        category: Option<String>,
        remember: Option<bool>,
        draft: Option<String>,
        project: Option<String>,
    },
    Open {
        thread: String,
        message: String,
        verify: bool,
    },
    OpenEvent {
        id: String,
    },
    Task {
        thread: String,
        message: String,
        title: String,
        due: NaiveDate,
    },
    CreateCalendar,
    ReleaseCalendar,
    Plan {
        title: String,
        start: String,
        minutes: i64,
    },
    Retry {
        index: usize,
        key: String,
    },
    Change {
        thread: String,
        message: String,
        archive: bool,
        category: String,
        inbox: Vec<String>,
    },
    Reconcile {
        index: usize,
        key: String,
    },
    Undo {
        index: usize,
        key: String,
    },
    Automation {
        enable: bool,
    },
}
fn view(store: &Store, accounts: &Accounts) -> Res<Value> {
    let mut result = vec![];
    for (id, a) in accounts {
        let m = &a.mail;
        let today = Local::now().date_naive();
        let threads = m
            .threads
            .values()
            .filter(|x| a.grant.mail && !m.skipped.contains(&x.thread))
            .map(|m| m.on(today))
            .collect::<Vec<_>>();
        let events = if a.grant.agenda {
            a.events.as_slice()
        } else {
            &[]
        };
        result.push(json!({
            "id":id,"email":a.email,"grant":a.grant,"calendar":a.calendar,"creating":a.creating,
            "events":events,"agenda_sync":a.agenda_sync,"agenda_error":a.agenda_error,
            "synced":m.synced,"since":m.since,"skipped":m.skipped.len(),"warning":m.warning,
            "progress":m.scanning||!m.page.is_empty()||!m.pending.is_empty()||m.synced==0,
            "threads":threads,"rules":m.rules,"exclude":m.exclude,
            "history":a.history,"auto":a.auto,"eligible":actions::eligible(a,Utc::now().timestamp()),
            "auto_note":a.auto_note
        }));
    }
    Ok(json!({"accounts":result,"paused":store.paused()?}))
}
#[tauri::command]
pub async fn google_assistant(
    app: tauri::AppHandle,
    ctx: tauri::State<'_, Arc<AppCtx>>,
    vault: String,
    account: Option<String>,
    job: Job,
) -> Res<Value> {
    let ctx = ctx.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        run(&app, &ctx, &vault, account.unwrap_or_default(), job)
    })
    .await
    .map_err(|_| "Google worker unavailable")?
}
fn run(app: &tauri::AppHandle, ctx: &AppCtx, vault: &str, id: String, job: Job) -> Res<Value> {
    let mut store = Store::new(ctx, vault)?;
    if !matches!(job, Job::RecoverCache | Job::Pause) {
        store.binding_ok()?;
    }
    // Pause bypasses the writer lock so a long scan can be interrupted.
    if matches!(job, Job::Pause) {
        fs::create_dir_all(&store.dir).map_err(|e| e.to_string())?;
        fs::write(store.path("paused"), b"paused").map_err(|e| e.to_string())?;
        return Ok(json!({"paused":true}));
    }
    if matches!(job, Job::Status) && !store.path("bin").try_exists().map_err(|e| e.to_string())? {
        return view(&store, &Accounts::new());
    }
    let _lock = store.lock()?;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let confirm = |msg: String| {
        app.dialog()
            .message(msg)
            .title("Cortex · Google approval")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show()
    };
    if matches!(job, Job::RecoverCache) {
        if !confirm("Set aside the unreadable encrypted file? All accounts will require sign-in again. Local drafts, rules and undo receipts in that file will be unavailable.".into()){return Err("Recovery cancelled.".into())}
        store.recover()?;
        return view(&store, &Accounts::new());
    }
    let mut accounts = store.load(matches!(job, Job::Connect { .. }))?;
    if matches!(job, Job::Status) {
        return view(&store, &accounts);
    }
    if let Some(msg) = actions::approval(accounts.get(&id), &job)? {
        if !confirm(msg) {
            return Err("Cancelled. No changes made.".into());
        }
    }
    if matches!(job, Job::Resume) {
        if store.paused()? {
            fs::remove_file(store.path("paused")).map_err(|e| e.to_string())?;
        }
        return view(&store, &accounts);
    }
    if matches!(job, Job::Disconnect) {
        if !accounts.contains_key(&id) {
            return Err("Unknown account".into());
        }
        let outcome = auth::disconnect(&store.id, &id);
        if outcome
            .as_ref()
            .is_err_and(|e| !e.starts_with("Disconnected locally."))
        {
            outcome?
        } else {
            accounts.remove(&id);
            store.save(&accounts)?;
            outcome?;
        }
        return view(&store, &accounts);
    }
    store.check()?;
    let result = process(&store, &mut accounts, &id, job);
    // Persist partial scans, uncertain writes and receipts even on errors.
    if !accounts.is_empty() {
        store.save(&accounts)?;
    }
    result?;
    view(&store, &accounts)
}
fn process(store: &Store, accounts: &mut Accounts, id: &str, job: Job) -> Res<()> {
    let now = Utc::now();
    let today = Local::now().date_naive();
    if let Job::Connect {
        transfer,
        client,
        secret,
        mail,
        agenda,
    } = job
    {
        let grant = Permissions {
            mail,
            agenda,
            ..Default::default()
        };
        let who = auth::connect(
            store,
            transfer,
            &client,
            &secret,
            &grant.scopes(),
            None,
            |sub| accounts.contains_key(sub),
        )?;
        let a = accounts.entry(who.id).or_insert_with(|| Account {
            connected: now.timestamp(),
            ..Default::default()
        });
        a.email = who.email;
        a.grant = grant;
        a.auto = false;
        return Ok(());
    }
    let a = accounts.get_mut(id).ok_or("Select a connected account.")?;
    match job {
        Job::Consent { access } => {
            let mut grant = a.grant;
            match access.as_str() {
                "modify" if grant.mail => grant.modify = true,
                "calendar" if grant.agenda => grant.write = true,
                "agenda" => grant.agenda = true,
                "mail" => grant.mail = true,
                "read_only" => {
                    grant.modify = false;
                    grant.write = false;
                }
                "refresh" => {}
                _ => return Err("Invalid permission request".into()),
            }
            a.email =
                auth::connect(store, false, "", "", &grant.scopes(), Some(id), |_| false)?.email;
            a.grant = grant;
            if a.connected <= 0 {
                a.connected = now.timestamp();
                a.auto = false;
            }
            if access != "refresh" {
                a.auto = false;
            }
        }
        Job::Sync => {
            let api = match Http::new(store, id, a) {
                Ok(api) => api,
                Err(e) => {
                    if a.grant.mail {
                        a.mail.warning = e.clone()
                    }
                    if a.grant.agenda {
                        a.agenda_error = e
                    }
                    return Ok(());
                }
            };
            if a.grant.agenda
                && a.agenda_quota.retry_at <= now.timestamp()
                && (now.timestamp() - a.agenda_sync > 120
                    || !a.grant.mail
                    || a.mail.synced > 0
                        && !a.mail.scanning
                        && a.mail.pending.is_empty()
                        && a.mail.page.is_empty())
            {
                match calendar::agenda(&api, now) {
                    Ok(events) => {
                        a.events = events;
                        a.agenda_sync = now.timestamp();
                        a.agenda_error.clear();
                    }
                    Err(e) => a.agenda_error = e,
                }
                a.agenda_quota.record(&a.agenda_error, now.timestamp());
            }
            if a.grant.mail && a.mail_quota.retry_at <= now.timestamp() {
                match a.mail.step(&api, now.timestamp(), today) {
                    Ok(_) => a.mail.warning.clear(),
                    Err(e) => a.mail.warning = e,
                }
                a.mail_quota.record(&a.mail.warning, now.timestamp());
            }
            if a.auto
                && a.agenda_quota.retry_at <= now.timestamp()
                && a.grant.write
                && a.agenda_error.is_empty()
                && now.timestamp() - a.agenda_sync < 180
            {
                actions::automatic(store, accounts, id, &api)?;
            }
        }
        Job::Rescan => a.mail.rescan(),
        Job::Filter { exclude } => {
            if exclude.len() > 100 || exclude.iter().any(|e| e.trim().is_empty() || e.len() > 200) {
                return Err("Use up to 100 sender filters.".into());
            }
            a.mail.exclude = exclude.iter().map(|s| s.trim().to_lowercase()).collect();
            a.mail.threads.retain(|_, m| {
                !a.mail
                    .exclude
                    .iter()
                    .any(|e| m.sender.contains(e) || m.participants.contains(e))
            });
            a.mail
                .rules
                .retain(|s, _| !a.mail.exclude.iter().any(|e| s.contains(e)));
            a.mail.rescan()
        }
        Job::Forget { sender } => {
            a.mail.rules.remove(&sender);
        }
        Job::Review {
            thread,
            message,
            decision,
            category,
            remember,
            draft,
            project,
        } => {
            let m = a
                .mail
                .threads
                .get_mut(&thread)
                .filter(|m| m.id == message)
                .ok_or("Thread changed.")?;
            if let Some(s) = decision {
                if !matches!(s.as_str(), "done" | "")
                    && !s
                        .parse::<NaiveDate>()
                        .is_ok_and(|d| d >= today && d <= today + chrono::Duration::days(365))
                {
                    return Err("Invalid snooze".into());
                }
                m.changed = false;
                m.decision = s;
            }
            if let Some(k) = category {
                if !mail::KINDS.contains(&k.as_str()) {
                    return Err("Unknown category".into());
                }
                if remember == Some(true) && !m.outgoing && !m.sender.is_empty() {
                    a.mail.rules.insert(m.sender.clone(), k.clone());
                }
                m.changed = false;
                m.correction = k;
            }
            if let Some(s) = project {
                if s.contains(char::is_control) || s.chars().count() > 80 {
                    return Err("Invalid project name".into());
                }
                m.project = s.trim().to_owned()
            }
            if let Some(s) = draft {
                if s.len() > 10000 {
                    return Err("Draft too long.".into());
                }
                m.draft = (!s.is_empty()).then_some(s);
                m.older_draft = None;
            }
        }
        Job::OpenEvent { id } => {
            let event = a
                .events
                .iter()
                .find(|e| e.id == id && !e.link.is_empty())
                .ok_or("Event unavailable")?;
            open::that_detached(&event.link).map_err(|_| "Could not open Calendar.")?;
        }
        Job::Automation { enable } => {
            if enable && (!a.grant.write || !actions::eligible(a, now.timestamp())) {
                return Err("Review more focus plans first.".into());
            }
            a.auto = enable;
            a.auto_note.clear();
        }
        job => {
            let api = Http::new(store, id, a)?;
            actions::act(store, accounts, id, &api, job)?
        }
    }
    Ok(())
}

#[test]
fn profile_upgrade_preserves_drafts_and_grants_without_guessing_writes() {
    let data = json!({"email":"a@example.org","grant":{"mail":true},"mail":{"threads":{"t":{
    "thread":"t","id":"id","at":1,"sender":"s","subject":"title","outgoing":false,"inbox":true,"partial":false,
    "decision":"done","correction":"","draft":"keep","hint":{"kind":"reply","urgent":false,"reason":"","evidence":"hello"}
    }}}});
    let mut a: Account = serde_json::from_value(data).unwrap();
    assert!(a.grant.mail && !a.grant.modify && !a.auto);
    assert_eq!(a.mail.threads["t"].draft.as_deref(), Some("keep"));
    a.mail_quota.record(http::QUOTA, 100);
    assert_eq!(a.mail_quota.retry_at, 700);
    assert_eq!(a.agenda_quota.retry_at, 0);
}
