//! Linux-only, user-scoped reminder delivery. No GUI, writer lock, server,
//! provider, watcher or cached notification contents in the timer process.
use chrono::{Duration, Local, NaiveDate, NaiveDateTime, NaiveTime};
use cortex_app::{
    ctx::{AppCtx, AppDirs, APP_IDENTIFIER},
    personal,
};
use cortex_core::intelligence;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Sent = BTreeMap<String, NaiveDate>;

// Tests never contact a live user manager or post a desktop notification.
#[cfg(not(test))]
const SYSTEMCTL: &str = "/usr/bin/systemctl";
#[cfg(not(test))]
const NOTIFY: &str = "/usr/bin/notify-send";
#[cfg(test)]
const SYSTEMCTL: &str = "/usr/bin/true";
#[cfg(test)]
const NOTIFY: &str = "/usr/bin/true";

#[derive(Serialize, Deserialize)]
struct Settings {
    lead: u8,
    start: String,
    end: String,
}

#[derive(Serialize, Deserialize)]
struct Job {
    root: PathBuf,
    settings: Settings,
    sent: Sent,
    #[serde(default)]
    checked_at: Option<i64>,
}

#[derive(Deserialize)]
struct Preferences {
    enabled: bool,
    paused: bool,
    morning: String,
    muted: Vec<String>,
    folders: Vec<String>,
    hidden: BTreeMap<String, String>,
    #[serde(skip)]
    decisions: Value,
}

fn time(value: &str) -> Result<NaiveTime> {
    Ok(NaiveTime::parse_from_str(value, "%H:%M")?)
}

impl Settings {
    fn permitted(&self, p: &Preferences, now: NaiveDateTime) -> Result<bool> {
        let (start, end, t) = (time(&self.start)?, time(&self.end)?, now.time());
        let quiet = if start > end {
            t >= start || t < end
        } else {
            t >= start && t < end
        };
        Ok(self.lead <= 2 && p.enabled && !p.paused && !quiet && t >= time(&p.morning)?)
    }
}

// Keep the same one-per-day choice as dailyReview in decisions.ts.
// Only opaque identifiers enter the notification ledger.
fn review_key(
    sent: &Sent,
    ctx: &AppCtx,
    p: &Preferences,
    root: &Path,
    today: NaiveDate,
) -> Option<String> {
    let store = p.decisions.as_object()?;
    store
        .get("decision/consent")?
        .as_str()?
        .parse::<NaiveDate>()
        .ok()?;
    let records = store
        .iter()
        .filter_map(|(key, value)| {
            let id = key.strip_prefix("decision/item/")?;
            let d: Value = serde_json::from_str(value.as_str()?).ok()?;
            (d["id"] == id).then_some((id, d))
        })
        .collect::<BTreeMap<_, _>>();
    let mut due = Vec::new();
    for (&id, d) in &records {
        if !d["showToday"].as_bool().unwrap_or(d["remind"] == true) {
            continue;
        }
        if d["history"].as_array()?.iter().any(|e| {
            e["date"] == today.to_string()
                && matches!(
                    e["kind"].as_str(),
                    Some("helped" | "not" | "unknown" | "postponed" | "ended" | "upheld")
                )
        }) {
            return None;
        }
        let Some(date) = d["review"]
            .as_str()
            .and_then(|v| v.parse::<NaiveDate>().ok())
        else {
            continue;
        };
        if d["remind"] != true
            || d["status"] != "active"
            || !(today - Duration::days(7)..=today).contains(&date)
            || store
                .keys()
                .any(|k| k.starts_with(&format!("decision/conflict/{id}/")))
        {
            continue;
        }
        let children = |key: &str| {
            records
                .values()
                .filter(|v| v["previous"] == key && v["status"] != "stopped")
                .count()
        };
        let mut current = d;
        if children(id) > 0 {
            continue;
        }
        let mut seen = std::collections::BTreeSet::new();
        let mut ambiguous = false;
        while let Some(previous) = current["previous"].as_str() {
            if !seen.insert(previous) || children(previous) > 1 {
                ambiguous = true;
                break;
            }
            let Some(parent) = records.get(previous) else {
                break;
            };
            current = parent;
        }
        if !ambiguous {
            due.push((date, id))
        }
    }
    due.sort_unstable();
    let mut scope = None;
    for (date, id) in due.into_iter().rev() {
        let key = format!("review:{id}:{date}");
        if sent.contains_key(&key) {
            continue;
        }
        let record = &records[id];
        let mut allowed = true;
        for key in ["source", "project"] {
            if let Some(path) = record[key].as_str() {
                if !cortex_app::commands::organize::enabled(ctx, root)
                    || p.folders.iter().any(|folder| path.starts_with(folder))
                {
                    allowed = false;
                    break;
                }
                if scope.is_none() {
                    scope = Some(intelligence::organizer::inbox(root, 0, 1).ok()?.sources)
                }
                if !scope.as_ref()?.iter().any(|source| source.path == path) {
                    allowed = false;
                    break;
                }
            }
        }
        if allowed {
            return Some(key);
        }
    }
    None
}

fn check(
    ctx: &AppCtx,
    job: &mut Job,
    clock: impl Fn() -> NaiveDateTime,
    notify: impl FnOnce(usize) -> Result<()>,
) -> Result<()> {
    let preferences = || -> Result<Option<Preferences>> {
        let data = personal::owner(ctx, &job.root, false)?;
        if data["brief"]["enabled"] != true {
            return Ok(None);
        }
        let mut prefs: Preferences = serde_json::from_value(data["brief"].clone())?;
        prefs.decisions = data["organizer"]["decisions"].clone();
        Ok(Some(prefs))
    };
    let now = clock();
    let Some(p) = preferences()? else {
        return Ok(());
    };
    if !job.settings.permitted(&p, now)? {
        return Ok(());
    }
    let today = now.date();
    let b = intelligence::brief(&job.root, today)?;
    // Changes and quiet-hour boundaries during a large scan take effect too.
    let Some(p) = preferences()? else {
        return Ok(());
    };
    let after = clock();
    if after.date() != today || !job.settings.permitted(&p, after)? {
        return Ok(());
    }
    let window = today - Duration::days(7)..=today + Duration::days(job.settings.lead.into());
    let date = today.to_string();
    let due: Sent = b
        .queue
        .iter()
        .chain(&b.upcoming)
        .chain(&b.remaining)
        .filter(|i| {
            i.kind != "insight"
                && !p.muted.contains(&i.kind)
                && !p.folders.iter().any(|folder| i.path.starts_with(folder))
                && !p
                    .hidden
                    .get(&i.id)
                    .is_some_and(|until| until == "dismissed" || until > &date)
        })
        .filter_map(|i| {
            i.date
                .filter(|d| {
                    window.contains(d)
                        || p.hidden
                            .get(&i.id)
                            .is_some_and(|s| s >= &window.start().to_string() && s <= &date)
                })
                .and_then(|d| {
                    let mut key = if d > today {
                        i.id.clone()
                    } else {
                        format!("{}:due", i.id)
                    };
                    if let Some(wake) = p
                        .hidden
                        .get(&i.id)
                        .filter(|wake| !wake.is_empty() && *wake <= &date)
                    {
                        key.push_str(":wake:");
                        key.push_str(wake);
                    }
                    (!job.sent.contains_key(&key)).then_some((key, today))
                })
        })
        .collect();
    let review_day = format!("review-day:{date}");
    let review = if job.sent.contains_key(&review_day) {
        None
    } else {
        review_key(&job.sent, ctx, &p, &job.root, today)
    };
    if !due.is_empty() || review.is_some() {
        notify(due.len() + usize::from(review.is_some()))?;
        if let Some(key) = review {
            job.sent.insert(key, today);
            job.sent.insert(review_day, today);
        }
        job.sent.extend(due);
    }
    job.sent.retain(|_, d| *d >= today - Duration::days(7));
    Ok(())
}

struct Files {
    config: PathBuf,
    id: String,
}
impl Files {
    fn new(ctx: &AppCtx, id: String) -> Result<Self> {
        if id.len() != 40 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid reminder identifier".into());
        }
        Ok(Self {
            config: ctx.config_dir()?,
            id,
        })
    }
    fn state(&self) -> PathBuf {
        self.config.join(format!("reminders-{}.json", self.id))
    }
    fn lock(&self) -> Result<fs::File> {
        let lock = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(self.state().with_extension("lock"))?;
        lock.lock()?;
        Ok(lock)
    }
    fn load(&self) -> Result<Option<Job>> {
        let path = self.state();
        if !path.try_exists()? {
            return Ok(None);
        }
        Ok(Some(serde_json::from_slice(&fs::read(path)?)?))
    }
    fn units(&self) -> PathBuf {
        self.config.parent().unwrap().join("systemd/user")
    }
    fn name(&self) -> String {
        format!("cortex-reminders-{}", self.id)
    }
    fn systemctl(&self, args: &[&str]) -> Result<()> {
        let mut cmd = Command::new(SYSTEMCTL);
        cmd.arg("--user")
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if args[0] != "daemon-reload" {
            cmd.arg(format!("{}.timer", self.name()));
        }
        if !cmd.status()?.success() {
            return Err("Check your systemd user session and local reminder timer.".into());
        }
        Ok(())
    }
    fn install(&self, exe: &Path) -> Result<()> {
        let dir = self.units();
        fs::create_dir_all(&dir)?;
        let service = service_text(exe, &self.id)?;
        for (extension, text) in [("service", service.as_str()), ("timer", TIMER)] {
            let path = dir.join(format!("{}.{extension}", self.name()));
            let mut file = tempfile::NamedTempFile::new_in(&dir)?;
            file.write_all(text.as_bytes())?;
            file.persist(path)?;
        }
        let result = self
            .systemctl(&["daemon-reload"])
            .and_then(|_| self.systemctl(&["enable", "--now"]));
        if result.is_err() {
            let _ = self.uninstall();
        }
        result
    }
    fn uninstall(&self) -> Result<()> {
        let stopped = self.systemctl(&["disable", "--now"]);
        for ext in ["timer", "service"] {
            let path = self.units().join(format!("{}.{ext}", self.name()));
            if path.try_exists()? {
                fs::remove_file(path)?;
            }
        }
        stopped?;
        self.systemctl(&["daemon-reload"])
    }
}

const TIMER: &str = "[Unit]
Description=Cortex private reminders

[Timer]
OnCalendar=*:0/5
AccuracySec=30s
Persistent=true

[Install]
WantedBy=timers.target
";

fn service_text(exe: &Path, id: &str) -> Result<String> {
    let path = exe.to_str().ok_or("Unsupported executable path")?;
    if !exe.is_absolute() || path.chars().any(char::is_control) || path.contains(['"', '\\', '$']) {
        return Err("Unsupported executable path for systemd".into());
    }
    let path = path.replace('%', "%%");
    Ok(format!("[Unit]\nDescription=Cortex private reminders\n\n[Service]\nType=oneshot\nExecStart=\"{path}\" --cortex-reminders {id}\n"))
}

pub fn configure(ctx: &AppCtx, vault: String, update: Option<Value>) -> Result<Value> {
    let root = ctx.vault_path()?;
    if root != Path::new(&vault) {
        return Err("The open vault changed".into());
    }
    let root = root.canonicalize()?;
    let files = Files::new(ctx, personal::id(&root, "owner")?)?;
    if update.is_none() && !files.state().try_exists()? {
        return Ok(json!({}));
    }
    let _guard = files.lock()?;
    let current = files.load()?;
    let mut sent = current.as_ref().map(|j| j.sent.clone()).unwrap_or_default();
    let mut warning = None;
    let settings = match update {
        None => {
            if current.is_some() && files.systemctl(&["is-active", "--quiet"]).is_err() {
                warning = Some("The timer is inactive. Turn background reminders off and back on.");
            }
            if let Some(job) = &current {
                let last = job.checked_at.unwrap_or_else(|| {
                    files
                        .state()
                        .metadata()
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map_or(0, |t| t.as_secs() as i64)
                });
                if warning.is_none() && Local::now().timestamp() - last > 12 * 60 {
                    warning=Some("The last background check is overdue. Check the desktop notification service or switch to while-open reminders.");
                }
            }
            current.map(|j| j.settings)
        }
        Some(change) if change["enabled"] == false => {
            // Revoke first, even if systemd is unavailable. A pending service
            // finds no consent once it acquires the lock.
            if current.is_some() {
                fs::remove_file(files.state())?;
                if files.uninstall().is_err() {
                    warning = Some("Delivery stopped. Could not clean up the systemd user timer.");
                }
            }
            None
        }
        Some(change) => {
            if change["enabled"] != true {
                return Err("Invalid reminder change".into());
            }
            let settings: Settings = serde_json::from_value(change["settings"].clone())?;
            time(&settings.start)?;
            time(&settings.end)?;
            if settings.lead > 2 {
                return Err("Invalid lead time".into());
            }
            if current.is_none() {
                if !Path::new(NOTIFY).is_file() {
                    return Err("Install notify-send to use background reminders.".into());
                }
                sent = serde_json::from_value(change["sent"].clone())?;
                let exe = std::env::var_os("APPIMAGE")
                    .map(PathBuf::from)
                    .unwrap_or(std::env::current_exe()?);
                files.install(&exe)?;
            }
            let job = Job {
                root,
                settings,
                sent: sent.clone(),
                checked_at: current.as_ref().and_then(|j| j.checked_at),
            };
            if let Err(e) = personal::publish(&files.state(), &json!(job)) {
                if current.is_none() {
                    let _ = files.uninstall();
                }
                return Err(e.into());
            }
            Some(job.settings)
        }
    };
    Ok(json!({"settings":settings,"sent":sent,"warning":warning}))
}

pub fn run() -> Result<()> {
    let ctx = AppCtx::new(AppDirs::for_identifier(APP_IDENTIFIER));
    let files = Files::new(
        &ctx,
        std::env::args()
            .nth(2)
            .ok_or("Missing reminder identifier")?,
    )?;
    let _guard = files.lock()?;
    let Some(mut job) = files.load()? else {
        return Ok(());
    };
    if job.root.canonicalize()? != job.root || personal::id(&job.root, "owner")? != files.id {
        return Err("Vault changed".into());
    }

    check(
        &ctx,
        &mut job,
        || Local::now().naive_local(),
        |count| {
            let body = if count == 1 {
                "One item needs review.".into()
            } else {
                format!("{count} items need review.")
            };
            if !Command::new(NOTIFY)
                .args(["--app-name=Cortex", "Cortex", &body])
                .status()?
                .success()
            {
                return Err("Desktop notification failed".into());
            }
            Ok(())
        },
    )?;
    job.checked_at = Some(Local::now().timestamp());
    personal::publish(&files.state(), &json!(job))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn current_scope_saved_preferences_and_delivery() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("vault");
        fs::create_dir_all(root.join(".cortex"))?;
        let ctx = AppCtx::new(AppDirs {
            config: Some(tmp.path().join("config")),
            cache: None,
        });
        let id = personal::id(&root, "owner")?;
        let path = ctx.config_dir()?.join(format!("personal-{id}.json"));
        let mut prefs = json!({"brief":{"enabled":true,"paused":false,"morning":"08:00","folders":[],"muted":[],"hidden":{}}});
        let note = root.join("private.md");
        let scope = root.join(".cortex/intelligence.yaml");
        fs::write(&note,"- [ ] Call @due(2026-12-15)\n- [ ] Catch up @due(2026-12-13)\n- [ ] Older @due(2026-12-12)")?;
        let mut job = Job {
            root: root.clone(),
            settings: Settings {
                lead: 1,
                start: "22:00".into(),
                end: "07:00".into(),
            },
            sent: Sent::new(),
            checked_at: None,
        };
        let count = Cell::new(0);
        let date = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        let run = |job: &mut Job, hour| {
            check(
                &ctx,
                job,
                || date.and_hms_opt(hour, 0, 0).unwrap(),
                |_| {
                    count.set(count.get() + 1);
                    Ok(())
                },
            )
        };
        run(&mut job, 9)?;
        personal::publish(&path, &prefs)?;
        run(&mut job, 7)?;
        run(&mut job, 22)?;
        fs::write(&scope, "excluded: [private.md]")?;
        run(&mut job, 9)?;
        fs::remove_file(&scope)?;
        for (field, value) in [
            ("folders", json!(["private"])),
            ("muted", json!(["checkbox"])),
            ("paused", json!(true)),
            ("enabled", json!(false)),
        ] {
            let mut changed = prefs.clone();
            changed["brief"][field] = value;
            personal::publish(&path, &changed)?;
            run(&mut job, 9)?;
        }
        let mut hidden = json!({});
        for item in intelligence::brief(&root, date)?.queue {
            hidden[item.id] = json!("dismissed");
        }
        job.settings.lead = 0;
        prefs["brief"]["hidden"] = hidden;
        personal::publish(&path, &prefs)?;
        run(&mut job, 9)?;
        assert_eq!(count.get(), 0);
        job.settings.lead = 1;
        prefs["brief"]["hidden"] = json!({});
        personal::publish(&path, &prefs)?;
        assert!(check(
            &ctx,
            &mut job,
            || date.and_hms_opt(9, 0, 0).unwrap(),
            |_| Err("offline".into())
        )
        .is_err());
        assert!(job.sent.is_empty());
        run(&mut job, 9)?;
        run(&mut job, 10)?;
        assert_eq!(count.get(), 1);
        assert_eq!(job.sent.len(), 3);
        let files = Files::new(&ctx, id)?;
        personal::publish(&files.state(), &json!(job))?;
        let mut restored = files.load()?.unwrap();
        run(&mut restored, 11)?;
        assert_eq!(count.get(), 1);
        let tomorrow = date.succ_opt().unwrap();
        let wake = tomorrow.succ_opt().unwrap();
        let item = intelligence::brief(&root, tomorrow)?
            .queue
            .into_iter()
            .find(|i| i.title == "Call")
            .unwrap();
        let mut alerts = Vec::new();
        for day in [tomorrow, tomorrow, wake, wake] {
            if day == wake {
                prefs["brief"]["hidden"][&item.id] = json!(wake);
                personal::publish(&path, &prefs)?;
            }
            check(
                &ctx,
                &mut restored,
                || day.and_hms_opt(9, 0, 0).unwrap(),
                |n| {
                    alerts.push(n);
                    Ok(())
                },
            )?;
        }
        assert_eq!(alerts, [1, 1]);
        let much_later = wake + Duration::days(30);
        prefs["brief"]["hidden"][&item.id] = json!(much_later);
        personal::publish(&path, &prefs)?;
        for _ in 0..2 {
            check(
                &ctx,
                &mut restored,
                || much_later.and_hms_opt(9, 0, 0).unwrap(),
                |n| {
                    alerts.push(n);
                    Ok(())
                },
            )?;
        }
        assert_eq!(alerts, [1, 1, 1]);
        let months_later = much_later + Duration::days(90);
        let decision = json!({"id":"first","status":"active","remind":true,"history":[],"review":months_later,"source":"private.md"});
        prefs["organizer"] = json!({"decisions":{"decision/consent":date,"decision/item/first":decision.to_string()}});
        personal::publish(&path, &prefs)?;
        fs::write(&scope, "excluded: [private.md]")?;
        *ctx.vault.0.lock().unwrap() = Some(root.clone());
        for n in 0..4 {
            if n == 1 {
                fs::remove_file(&scope)?;
            }
            if n == 2 {
                cortex_app::dispatch::dispatch(
                    &ctx,
                    "organize_local",
                    json!({"vault":root,"job":{"kind":"mode","mode":"observe"}}),
                )
                .unwrap()?;
            }
            check(
                &ctx,
                &mut restored,
                || months_later.and_hms_opt(9, 0, 0).unwrap(),
                |n| {
                    alerts.push(n);
                    Ok(())
                },
            )?;
            assert_eq!(alerts.len(), if n < 2 { 3 } else { 4 });
        }
        assert!(restored
            .sent
            .contains_key(&format!("review:first:{months_later}")));
        let mut other = decision.clone();
        other["id"] = json!("another");
        prefs["organizer"]["decisions"]["decision/item/another"] = json!(other.to_string());
        personal::publish(&path, &prefs)?;
        for offset in [0, 1, 1] {
            check(
                &ctx,
                &mut restored,
                || {
                    (months_later + Duration::days(offset))
                        .and_hms_opt(9, 0, 0)
                        .unwrap()
                },
                |n| {
                    alerts.push(n);
                    Ok(())
                },
            )?;
        }
        assert_eq!(alerts.len(), 5);
        assert_eq!(
            restored.sent[&format!("review:another:{months_later}")],
            months_later + Duration::days(1)
        );
        fs::remove_file(files.state())?;
        assert!(files.load()?.is_none());
        Ok(())
    }

    #[test]
    fn desktop_handoff_keeps_sent_ids_and_disable_removes_consent() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("vault");
        fs::create_dir(&root)?;
        let ctx = AppCtx::new(AppDirs {
            config: Some(tmp.path().join("config")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(root.clone());
        let files = Files::new(&ctx, personal::id(&root, "owner")?)?;
        let service = files.units().join(format!("{}.service", files.name()));
        let timer = service.with_extension("timer");
        let apply = |update| configure(&ctx, root.display().to_string(), update);
        assert!(apply(None)?["settings"].is_null());
        assert!(!files.state().exists() && !files.units().exists());
        let mut change = json!({"enabled":true, "settings":{"lead":0,"start":"22:00","end":"07:00"}, "sent":{"open":"2026-12-14"}});
        apply(Some(change.clone()))?;
        assert!(service.exists() && timer.exists());
        assert!(!fs::read_to_string(&service)?.contains(root.to_str().unwrap()));
        let mut job = files.load()?.unwrap();
        job.sent.insert("closed".into(), "2026-12-15".parse()?);
        personal::publish(&files.state(), &json!(job))?;
        change["settings"]["lead"] = json!(2);
        apply(Some(change))?;
        assert_eq!(apply(None)?["settings"]["lead"], 2);
        let mut stale = files.load()?.unwrap();
        stale.checked_at = Some(Local::now().timestamp() - 20 * 60);
        personal::publish(&files.state(), &json!(stale))?;
        assert!(apply(None)?["warning"]
            .as_str()
            .unwrap()
            .contains("overdue"));
        let status = apply(Some(json!({"enabled":false})))?;
        assert_eq!(
            status["sent"],
            json!({"open":"2026-12-14","closed":"2026-12-15"})
        );
        assert!(!files.state().exists() && !service.exists() && !timer.exists());
        Ok(())
    }

    #[test]
    fn timer_receives_only_fixed_arguments_and_opaque_id() -> Result<()> {
        let ctx = AppCtx::new(AppDirs::default());
        assert!(Files::new(&ctx, "../../vault".into()).is_err());
        let id = "a".repeat(40);
        let service = service_text(Path::new("/opt/My 100% App"), &id)?;
        assert!(service.contains(&format!(
            "ExecStart=\"/opt/My 100%% App\" --cortex-reminders {id}"
        )));
        assert!(service_text(Path::new("/tmp/unsafe\nExecStart=foo"), &id).is_err());
        Ok(())
    }
}
