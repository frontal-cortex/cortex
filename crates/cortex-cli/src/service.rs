//! `cortex serve --service install | remove | status` — the server as a login
//! service, so it outlives the terminal, a restart and a crash.
//!
//! A per-user service and nothing more: a LaunchAgent on macOS, a systemd user
//! unit on Linux, no root. It runs the serve the person would have typed — the
//! same flags, and the environment that serve needs — is started again
//! whenever it exits, and sends its output to a log file. There is one service
//! per vault, named with the opaque per-vault ID the Linux reminders timer
//! uses (docs/background-reminders.md), so two vaults never collide and
//! installing again replaces the first.
//!
//! Nothing secret goes into the service file or the log: a variable that looks
//! like a secret is refused, and under the service (`--service run`) serve
//! names the file the pairing code is in instead of printing it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use cortex_app::ctx::APP_IDENTIFIER;
use cortex_app::serve_config::ServeConfig;
use serde_json::json;

use crate::ops::{Result, Vault};
use crate::serve::ServeArgs;

#[derive(Clone, Copy, PartialEq, Eq, Debug, clap::ValueEnum)]
pub enum Action {
    /// Register the service for this vault with these serve flags, and start it
    Install,
    /// Stop it and delete what install wrote
    Remove,
    /// Whether it is installed and running, the address it serves and its log
    Status,
    /// What the service itself runs: serve, with no pairing code in the output
    #[value(hide = true)]
    Run,
}

/// Who keeps the service running.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Manager {
    /// macOS: a LaunchAgent in the person's own `gui/<uid>` domain.
    Launchd,
    /// Linux: a systemd user unit.
    Systemd,
}

impl Manager {
    fn current() -> Result<Manager> {
        if cfg!(target_os = "macos") {
            Ok(Manager::Launchd)
        } else if cfg!(target_os = "linux") {
            Ok(Manager::Systemd)
        } else {
            Err("Running cortex serve as a login service is supported on macOS and Linux only. \
                 On this system, start `cortex serve` from your own task scheduler."
                .into())
        }
    }

    /// The service's name for a vault ID: a launchd label, a systemd unit.
    pub fn name(self, id: &str) -> String {
        format!("{}{id}", self.prefix())
    }

    fn prefix(self) -> &'static str {
        match self {
            Manager::Launchd => "com.cortex.app.serve.",
            Manager::Systemd => "cortex-serve-",
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Manager::Launchd => "plist",
            Manager::Systemd => "service",
        }
    }
}

/// Where one account's service files and logs live.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Layout {
    pub manager: Manager,
    /// The account's own home, from the user database — not `$HOME`, which a
    /// wrapper may have pointed elsewhere and which the service manager never
    /// looks at.
    pub home: PathBuf,
    pub units: PathBuf,
    pub logs: PathBuf,
}

impl Layout {
    /// `xdg_config` and `xdg_state` are `$XDG_CONFIG_HOME` and
    /// `$XDG_STATE_HOME` when they are the account's own (Linux only).
    pub fn new(manager: Manager, home: &Path, xdg_config: Option<PathBuf>, xdg_state: Option<PathBuf>) -> Layout {
        let (units, logs) = match manager {
            Manager::Launchd => (home.join("Library/LaunchAgents"), home.join("Library/Logs/Cortex")),
            Manager::Systemd => (
                xdg_config.unwrap_or_else(|| home.join(".config")).join("systemd/user"),
                xdg_state.unwrap_or_else(|| home.join(".local/state")).join("cortex"),
            ),
        };
        Layout { manager, home: home.to_path_buf(), units, logs }
    }

    pub fn unit_file(&self, id: &str) -> PathBuf {
        self.units.join(format!("{}.{}", self.manager.name(id), self.manager.extension()))
    }

    pub fn log_file(&self, id: &str) -> PathBuf {
        self.logs.join(format!("serve-{id}.log"))
    }
}

/// What a service file says: the name, the command, its environment, its log.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Spec {
    pub name: String,
    /// The executable, then its arguments.
    pub program: Vec<String>,
    /// Sorted by name.
    pub env: Vec<(String, String)>,
    pub log: String,
}

impl Spec {
    /// The value following `flag` on the command line.
    fn arg(&self, flag: &str) -> Option<&str> {
        let at = self.program.iter().position(|a| a == flag)?;
        self.program.get(at + 1).map(String::as_str)
    }

    fn env(&self, name: &str) -> Option<&str> {
        self.env.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }
}

// ── The command line and the environment ────────────────────────────────────

fn utf8<'a>(path: &'a Path, what: &str) -> Result<&'a str> {
    path.to_str().ok_or_else(|| format!("{what} is not valid UTF-8, which a service file cannot hold: {}", path.display()).into())
}

/// The serve the person typed, as the service runs it: every flag given at
/// install time, with the vault and the app bundle as absolute paths.
/// Destructured in full, so a new serve flag cannot be left out by accident.
pub fn serve_argv(root: &str, dist: &str, args: &ServeArgs) -> Vec<String> {
    let ServeArgs { organize_at, brief_at, review_day, port, dist: _, token, allow, terminal, service: _ } = args;
    let mut argv: Vec<String> = ["serve", "--vault", root, "--service", "run", "--dist", dist].map(String::from).into();
    if let Some(port) = port {
        argv.extend(["--port".into(), port.to_string()]);
    }
    if *token {
        argv.push("--token".into());
    }
    // `=`: a login is free text and must never read as a flag.
    argv.extend(allow.iter().map(|login| format!("--allow={login}")));
    if *terminal {
        argv.push("--terminal".into());
    }
    if let Some(time) = organize_at {
        argv.extend(["--organize-at".into(), time.format("%H:%M").to_string()]);
    }
    if let Some(time) = brief_at {
        argv.extend(["--brief-at".into(), time.format("%H:%M").to_string()]);
        argv.extend(["--review-day".into(), review_day.to_string().to_lowercase()]);
    }
    argv
}

/// Carried into the service whenever they are set at install time: what Cortex
/// reads (the app bundle, where the agent CLIs are, the embedding model, how
/// it reaches a git remote, `PATH` to find `tailscale`, `git` and the agents)
/// and what its speech libraries need in order to load.
const CARRIED: &[&str] = &[
    "PATH",
    "CORTEX_DIST",
    "CORTEX_CLAUDE_PATH",
    "CORTEX_CODEX_PATH",
    "CORTEX_EMBED_MODEL",
    "CORTEX_EMBED_REVISION",
    "CORTEX_EMBED_DIM",
    "CORTEX_GIT_TRANSPORT",
    "CORTEX_GIT_USERNAME",
    "DYLD_LIBRARY_PATH",
    "DYLD_FALLBACK_LIBRARY_PATH",
    "LD_LIBRARY_PATH",
];

/// Where a Linux account keeps its files when it has moved them: the config
/// directory decides which `serve.yaml` the service reads.
const CARRIED_XDG: &[&str] = &["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"];

/// Read by Cortex and never carried: they are secrets.
const WITHHELD: &[&str] = &["CORTEX_GIT_TOKEN", "CORTEX_OPENAI_KEY"];

/// A name that says its value is a secret: `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`.
pub fn looks_secret(name: &str) -> bool {
    name.to_ascii_uppercase().split('_').any(|part| {
        matches!(part, "TOKEN" | "SECRET" | "SECRETS" | "PASSWORD" | "PASSWD" | "PASSPHRASE" | "KEY" | "APIKEY" | "CREDENTIAL" | "CREDENTIALS")
    })
}

fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Environment {
    /// Sorted by name.
    pub vars: Vec<(String, String)>,
    /// Secrets Cortex reads that are set here and were left out.
    pub withheld: Vec<String>,
}

/// The service's environment: the variables Cortex reads that are set now,
/// `HOME` when it is not the account's own, and each `--env NAME` (its value
/// now) or `--env NAME=VALUE`. `get` reads the installing process's
/// environment.
pub fn environment(manager: Manager, explicit: &[String], home: &Path, get: impl Fn(&str) -> Option<String>) -> Result<Environment> {
    let mut vars = BTreeMap::new();
    let xdg: &[&str] = if manager == Manager::Systemd { CARRIED_XDG } else { &[] };
    for name in CARRIED.iter().chain(xdg) {
        if let Some(value) = get(name).filter(|v| !v.is_empty()) {
            vars.insert(name.to_string(), value);
        }
    }
    // A wrapper that serves under another HOME keeps its settings and pairing
    // code there; the service must look in the same place.
    if let Some(value) = get("HOME").filter(|v| !v.is_empty() && Path::new(v) != home) {
        vars.insert("HOME".into(), value);
    }
    for item in explicit {
        let (name, value) = match item.split_once('=') {
            Some((name, value)) => (name, Some(value.to_string())),
            None => (item.as_str(), None),
        };
        if !valid_name(name) {
            return Err(format!("--env takes NAME or NAME=VALUE; `{name}` is not a variable name").into());
        }
        if looks_secret(name) {
            return Err(format!(
                "{name} looks like a secret, and a service file is no place for one: it is plain text that outlives this terminal. \
                 Leave it where the tool that needs it already keeps it (a login, a keychain, its own config file)."
            )
            .into());
        }
        let value = match value {
            Some(value) => value,
            None => get(name).ok_or_else(|| format!("{name} is not set in this environment; write --env {name}=VALUE"))?,
        };
        vars.insert(name.to_string(), value);
    }
    let withheld = WITHHELD.iter().filter(|name| get(name).is_some()).map(|name| name.to_string()).collect();
    Ok(Environment { vars: vars.into_iter().collect(), withheld })
}

// ── The service file ────────────────────────────────────────────────────────

/// A value either file can hold: no control characters (a newline would start
/// a new directive), and not empty where a path is expected.
fn plain(value: &str, what: &str) -> Result<()> {
    if value.chars().any(char::is_control) {
        return Err(format!("{what} contains a control character, which a service file cannot hold").into());
    }
    Ok(())
}

fn check(spec: &Spec) -> Result<()> {
    let exe = spec.program.first().ok_or("a service needs a command")?;
    if !Path::new(exe).is_absolute() || !Path::new(&spec.log).is_absolute() {
        return Err("a service needs absolute paths for its executable and its log".into());
    }
    plain(&spec.name, "The service name")?;
    plain(&spec.log, "The log path")?;
    for arg in &spec.program {
        plain(arg, "The command")?;
    }
    for (name, value) in &spec.env {
        if !valid_name(name) {
            return Err(format!("`{name}` is not a variable name").into());
        }
        plain(value, name)?;
    }
    Ok(())
}

pub fn render(manager: Manager, spec: &Spec) -> Result<String> {
    check(spec)?;
    match manager {
        Manager::Launchd => Ok(plist(spec)),
        Manager::Systemd => unit(spec),
    }
}

pub fn parse(manager: Manager, text: &str) -> Option<Spec> {
    match manager {
        Manager::Launchd => parse_plist(text),
        Manager::Systemd => parse_unit(text),
    }
}

fn xml(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn unxml(value: &str) -> String {
    value.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

/// A LaunchAgent: started at login (`RunAtLoad`), started again whenever it
/// exits (`KeepAlive`), at most once every ten seconds.
fn plist(spec: &Spec) -> String {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n<dict>\n",
    );
    let string = |out: &mut String, key: &str, value: &str| {
        out.push_str(&format!("\t<key>{key}</key>\n\t<string>{}</string>\n", xml(value)));
    };
    string(&mut out, "Label", &spec.name);
    out.push_str("\t<key>ProgramArguments</key>\n\t<array>\n");
    for arg in &spec.program {
        out.push_str(&format!("\t\t<string>{}</string>\n", xml(arg)));
    }
    out.push_str("\t</array>\n");
    if !spec.env.is_empty() {
        out.push_str("\t<key>EnvironmentVariables</key>\n\t<dict>\n");
        for (name, value) in &spec.env {
            out.push_str(&format!("\t\t<key>{}</key>\n\t\t<string>{}</string>\n", xml(name), xml(value)));
        }
        out.push_str("\t</dict>\n");
    }
    out.push_str("\t<key>RunAtLoad</key>\n\t<true/>\n\t<key>KeepAlive</key>\n\t<true/>\n\t<key>ThrottleInterval</key>\n\t<integer>10</integer>\n");
    string(&mut out, "StandardOutPath", &spec.log);
    string(&mut out, "StandardErrorPath", &spec.log);
    out.push_str("</dict>\n</plist>\n");
    out
}

/// Reads back a plist this module wrote: the strings under the keys it uses.
fn parse_plist(text: &str) -> Option<Spec> {
    let mut spec = Spec::default();
    let mut key = String::new();
    // The collection being read, when it is one of ours.
    let mut inside = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('<') {
        rest = &rest[start + 1..];
        let end = rest.find('>')?;
        let tag = &rest[..end];
        rest = &rest[end + 1..];
        match tag {
            "key" | "string" => {
                let close = rest.find("</")?;
                let value = unxml(&rest[..close]);
                rest = &rest[close..];
                if tag == "key" {
                    key = value;
                    continue;
                }
                match (inside.as_str(), key.as_str()) {
                    ("ProgramArguments", _) => spec.program.push(value),
                    ("EnvironmentVariables", name) => spec.env.push((name.to_string(), value)),
                    ("", "Label") => spec.name = value,
                    ("", "StandardOutPath") => spec.log = value,
                    _ => {}
                }
            }
            "array" | "dict" if matches!(key.as_str(), "ProgramArguments" | "EnvironmentVariables") => inside = key.clone(),
            "/array" | "/dict" => {
                inside.clear();
                key.clear();
            }
            _ => {}
        }
    }
    (!spec.name.is_empty() && !spec.program.is_empty()).then_some(spec)
}

/// One double-quoted word of a systemd command line or `Environment=`: C-style
/// escapes for `\` and `"`, and `%%` because `%` starts a specifier.
fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%"))
}

/// A systemd user unit: wanted by the session's default target (so it starts
/// at login), restarted whenever it exits.
fn unit(spec: &Spec) -> Result<String> {
    let (exe, args) = spec.program.split_first().ok_or("a service needs a command")?;
    // systemd expands `$NAME` in arguments (`$$` is a literal dollar) but
    // takes the executable's path as written, so a dollar there has no
    // spelling that is safe on every version.
    if exe.contains('$') {
        return Err(format!("systemd cannot run an executable with `$` in its path: {exe}").into());
    }
    let mut command = quoted(exe);
    for arg in args {
        command.push(' ');
        command.push_str(&quoted(arg).replace('$', "$$"));
    }
    let mut out = format!("[Unit]\nDescription=Cortex serve\n\n[Service]\nExecStart={command}\n");
    for (name, value) in &spec.env {
        out.push_str(&format!("Environment={}\n", quoted(&format!("{name}={value}"))));
    }
    let log = spec.log.replace('%', "%%");
    out.push_str(&format!(
        "Restart=always\nRestartSec=5\nStandardOutput=append:{log}\nStandardError=append:{log}\n\n[Install]\nWantedBy=default.target\n"
    ));
    Ok(out)
}

/// The double-quoted words of a line this module wrote, unescaped.
fn words(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c != '"' {
            continue;
        }
        let mut word = String::new();
        while let Some(c) = chars.next() {
            match c {
                '"' => break,
                '\\' => word.extend(chars.next()),
                c => word.push(c),
            }
        }
        words.push(word.replace("%%", "%"));
    }
    words
}

fn parse_unit(text: &str) -> Option<Spec> {
    let mut spec = Spec::default();
    for line in text.lines() {
        if let Some(command) = line.strip_prefix("ExecStart=") {
            let mut program = words(command);
            for arg in program.iter_mut().skip(1) {
                *arg = arg.replace("$$", "$");
            }
            spec.program = program;
        } else if let Some(pair) = line.strip_prefix("Environment=") {
            let pair = words(pair).into_iter().next()?;
            let (name, value) = pair.split_once('=')?;
            spec.env.push((name.to_string(), value.to_string()));
        } else if let Some(log) = line.strip_prefix("StandardOutput=append:") {
            spec.log = log.replace("%%", "%");
        }
    }
    (!spec.program.is_empty()).then_some(spec)
}

// ── What the service manager says ───────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct State {
    /// The manager knows the service and will start it at login.
    pub loaded: bool,
    pub running: bool,
    pub pid: Option<u32>,
    /// How the last run ended, when the manager says.
    pub last_exit: Option<String>,
}

/// `launchctl print gui/<uid>/<label>`: the service's own `state`, `pid` and
/// `last exit code` lines, which sit one tab in.
pub fn parse_launchctl_print(text: &str) -> State {
    let mut state = State { loaded: true, ..State::default() };
    for line in text.lines() {
        let Some(line) = line.strip_prefix('\t').filter(|l| !l.starts_with('\t')) else { continue };
        if let Some(value) = line.strip_prefix("state = ") {
            state.running = value.trim() == "running";
        } else if let Some(value) = line.strip_prefix("pid = ") {
            state.pid = value.trim().parse().ok();
        } else if let Some(value) = line.strip_prefix("last exit code = ") {
            state.last_exit = Some(value.trim().to_string()).filter(|v| v != "(never exited)");
        }
    }
    state
}

/// `systemctl --user show <unit> -p UnitFileState -p ActiveState -p MainPID -p ExecMainStatus`.
pub fn parse_systemctl_show(text: &str) -> State {
    let value = |key: &str| text.lines().find_map(|line| line.strip_prefix(key)?.strip_prefix('=')).map(str::trim);
    let running = value("ActiveState") == Some("active");
    State {
        loaded: value("UnitFileState") == Some("enabled"),
        running,
        pid: value("MainPID").and_then(|pid| pid.parse().ok()).filter(|pid| *pid != 0),
        last_exit: value("ExecMainStatus").filter(|code| !running && *code != "0").map(str::to_string),
    }
}

/// Runs a service-manager command; its success and what it said.
fn manager_says(program: &str, args: &[&str]) -> (bool, String) {
    match Command::new(program).args(args).stdin(Stdio::null()).output() {
        Ok(out) => {
            let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
            text.push_str(&String::from_utf8_lossy(&out.stderr));
            (out.status.success(), text)
        }
        Err(e) => (false, format!("{program} could not be run: {e}")),
    }
}

/// One installed (or about to be installed) service and the calls that manage it.
struct Service {
    layout: Layout,
    uid: u32,
    id: String,
}

impl Service {
    fn name(&self) -> String {
        self.layout.manager.name(&self.id)
    }

    fn file(&self) -> PathBuf {
        self.layout.unit_file(&self.id)
    }

    fn log(&self) -> PathBuf {
        self.layout.log_file(&self.id)
    }

    /// `gui/<uid>/<label>`, launchd's name for the service.
    fn target(&self) -> String {
        format!("gui/{}/{}", self.uid, self.name())
    }

    fn unit(&self) -> String {
        format!("{}.service", self.name())
    }

    fn installed(&self) -> Option<Spec> {
        let text = std::fs::read_to_string(self.file()).ok()?;
        let mut spec = parse(self.layout.manager, &text)?;
        spec.name = self.name();
        Some(spec)
    }

    fn state(&self) -> State {
        match self.layout.manager {
            Manager::Launchd => match manager_says("launchctl", &["print", &self.target()]) {
                (true, text) => parse_launchctl_print(&text),
                _ => State::default(),
            },
            Manager::Systemd => {
                let unit = self.unit();
                let (_, text) = manager_says(
                    "systemctl",
                    &["--user", "show", &unit, "-p", "UnitFileState", "-p", "ActiveState", "-p", "MainPID", "-p", "ExecMainStatus"],
                );
                parse_systemctl_show(&text)
            }
        }
    }

    /// Stop it and make the manager forget it. Fine when it was never there.
    fn stop(&self) -> Result<()> {
        match self.layout.manager {
            Manager::Launchd => {
                if !self.state().loaded {
                    return Ok(());
                }
                // Boot-out returns before the process is gone, and loading the
                // same label again in that window fails.
                let (_, said) = manager_says("launchctl", &["bootout", &self.target()]);
                let deadline = Instant::now() + Duration::from_secs(30);
                while self.state().loaded {
                    if Instant::now() > deadline {
                        return Err(format!("launchd did not stop {}: {}", self.name(), said.trim()).into());
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
                Ok(())
            }
            Manager::Systemd => {
                if !self.file().exists() {
                    return Ok(());
                }
                let (ok, said) = manager_says("systemctl", &["--user", "disable", "--now", &self.unit()]);
                if ok { Ok(()) } else { Err(format!("systemd did not stop {}: {}", self.unit(), said.trim()).into()) }
            }
        }
    }

    /// Hand the written file to the manager and start it.
    fn start(&self) -> Result<()> {
        let failed = |said: String| -> Result<()> { Err(format!("The service could not be started: {}", said.trim()).into()) };
        match self.layout.manager {
            Manager::Launchd => {
                let domain = format!("gui/{}", self.uid);
                let file = self.file();
                let (ok, mut said) = manager_says("launchctl", &["bootstrap", &domain, utf8(&file, "The service file")?]);
                if ok {
                    return Ok(());
                }
                let (_, disabled) = manager_says("launchctl", &["print-disabled", &domain]);
                if disabled.lines().any(|l| l.contains(&format!("\"{}\"", self.name())) && (l.contains("disabled") || l.contains("true"))) {
                    said.push_str(&format!("\nIt has been disabled by hand. Allow it again with: launchctl enable {}", self.target()));
                }
                failed(said)
            }
            Manager::Systemd => {
                let unit = self.unit();
                for args in [vec!["--user", "daemon-reload"], vec!["--user", "enable", &unit], vec!["--user", "restart", &unit]] {
                    let (ok, said) = manager_says("systemctl", &args);
                    if !ok {
                        return failed(said);
                    }
                }
                Ok(())
            }
        }
    }

    /// Delete everything install wrote. The manager must have let go first.
    fn delete(&self) -> Result<()> {
        for path in [self.file(), self.log()] {
            match std::fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("could not delete {}: {e}", path.display()).into()),
            }
        }
        // The log folder is ours; it goes with its last log.
        let _ = std::fs::remove_dir(&self.layout.logs);
        if self.layout.manager == Manager::Systemd {
            let _ = manager_says("systemctl", &["--user", "daemon-reload"]);
        }
        Ok(())
    }
}

// ── The account ─────────────────────────────────────────────────────────────

/// This account's user ID and home directory, from the user database.
#[cfg(unix)]
fn account() -> Result<(u32, PathBuf)> {
    use std::os::unix::ffi::OsStrExt;
    // SAFETY: getuid cannot fail and touches no memory.
    let uid = unsafe { libc::getuid() };
    let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut buffer = vec![0 as libc::c_char; 16 * 1024];
    let mut found = std::ptr::null_mut();
    // SAFETY: every pointer is to memory owned here and alive for the call;
    // `found` is set to `entry` or null.
    let failed = unsafe { libc::getpwuid_r(uid, entry.as_mut_ptr(), buffer.as_mut_ptr(), buffer.len(), &mut found) };
    if failed == 0 && !found.is_null() {
        // SAFETY: `found` is non-null, so the entry is initialised and
        // `pw_dir` points at a NUL-terminated string inside `buffer`.
        let dir = unsafe { std::ffi::CStr::from_ptr((*found).pw_dir) };
        let home = PathBuf::from(std::ffi::OsStr::from_bytes(dir.to_bytes()));
        if home.is_absolute() {
            return Ok((uid, home));
        }
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).filter(|h| h.is_absolute());
    Ok((uid, home.ok_or("this account has no home directory to keep a service in")?))
}

#[cfg(not(unix))]
fn account() -> Result<(u32, PathBuf)> {
    Err("login services are not supported on this platform".into())
}

/// Where this account's services live, and who it is.
fn layout() -> Result<(Layout, u32)> {
    let manager = Manager::current()?;
    let (uid, home) = account()?;
    if uid == 0 {
        return Err("This is a service for your own login. Run it as yourself, not as root.".into());
    }
    // XDG directories exported next to a HOME that is not the account's own
    // describe that other home, not the place systemd reads units from.
    let own_home = std::env::var_os("HOME").is_none_or(|h| Path::new(&h) == home);
    let xdg = |name: &str| std::env::var_os(name).map(PathBuf::from).filter(|p| own_home && p.is_absolute());
    Ok((Layout::new(manager, &home, xdg("XDG_CONFIG_HOME"), xdg("XDG_STATE_HOME")), uid))
}

fn service_for(root: &Path) -> Result<Service> {
    let (layout, uid) = layout()?;
    // The ID the reminders timer uses for this vault and this machine's owner.
    let id = cortex_app::personal::id(root, "owner")?;
    Ok(Service { layout, uid, id })
}

/// The app config directory a service sees, which holds its `serve.yaml`.
pub fn config_dir(layout: &Layout, spec: &Spec) -> PathBuf {
    let home = spec.env("HOME").map(PathBuf::from).unwrap_or_else(|| layout.home.clone());
    let base = match layout.manager {
        Manager::Launchd => home.join("Library/Application Support"),
        Manager::Systemd => spec.env("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".config")),
    };
    base.join(APP_IDENTIFIER)
}

// ── Reporting ───────────────────────────────────────────────────────────────

/// A command line a person can read, and paste: quoted only where needed.
fn shown(program: &[String]) -> String {
    let word = |arg: &String| {
        if !arg.is_empty() && arg.chars().all(|c| c.is_ascii_alphanumeric() || "_@%+=:,./-".contains(c)) {
            arg.clone()
        } else {
            format!("'{}'", arg.replace('\'', "'\\''"))
        }
    };
    program.iter().map(word).collect::<Vec<_>>().join(" ")
}

fn answering(port: u16) -> bool {
    std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(400)).is_ok()
}

/// Everything `status` says about one service.
fn report(service: &Service, spec: &Spec, state: &State) -> serde_json::Value {
    let config = config_dir(&service.layout, spec);
    let saved = ServeConfig::load(&config);
    let port = spec.arg("--port").and_then(|p| p.parse::<u16>().ok()).unwrap_or(saved.port);
    let pairing = spec.program.iter().any(|a| a == "--token") || !saved.token.is_empty();
    let tailnet = cortex_app::tailscale::status().filter(|t| t.running).and_then(|t| t.url());
    json!({
        "installed": true,
        "loaded": state.loaded,
        "running": state.running,
        "pid": state.pid,
        "last_exit": state.last_exit,
        "service": spec.name,
        "file": service.file(),
        "vault": spec.arg("--vault"),
        "command": spec.program,
        "env": spec.env.iter().map(|(name, _)| name).collect::<Vec<_>>(),
        "port": port,
        "address": format!("http://127.0.0.1:{port}"),
        // Only its own answer counts: another server may hold the port.
        "answering": state.running && answering(port),
        "tailnet": tailnet,
        // Where the code is, never the code.
        "pairing_file": pairing.then(|| config.join("serve.yaml")),
        "log": spec.log,
    })
}

fn print_report(service: &Service, r: &serde_json::Value) {
    let text = |key: &str| r[key].as_str().unwrap_or_default().to_string();
    let vault = text("vault");
    let name = Path::new(&vault).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(vault.clone());
    let how = match (r["running"] == true, r["loaded"] == true) {
        (true, _) => match r["pid"].as_u64() {
            Some(pid) => format!("running (pid {pid})"),
            None => "running".into(),
        },
        (false, true) => match r["last_exit"].as_str() {
            Some(code) => format!("not running; it last exited with {code}, and is started again shortly"),
            None => "not running; it is started again shortly".into(),
        },
        (false, false) => "installed, but not started in this login".into(),
    };
    println!("Cortex serve for {name}: {how}");
    println!("  vault       {vault}");
    println!("  service     {}", text("service"));
    println!("  file        {}", text("file"));
    println!("  starts      at login, and again whenever it exits");
    let command: Vec<String> = r["command"].as_array().into_iter().flatten().filter_map(|a| a.as_str().map(String::from)).collect();
    println!("  runs        {}", shown(&command));
    let env: Vec<&str> = r["env"].as_array().into_iter().flatten().filter_map(|n| n.as_str()).collect();
    if !env.is_empty() {
        println!("  carries     {}", env.join(", "));
    }
    let address = text("address");
    println!("  address     {address} ({})", if r["answering"] == true { "answering" } else { "not answering" });
    if let Some(url) = r["tailnet"].as_str() {
        println!("  tailnet     {url}, once `tailscale serve --bg {address}` has been run");
    }
    if let Some(file) = r["pairing_file"].as_str() {
        println!("  pairing     the code is the `token` in {file}");
    }
    println!("  log         {}", text("log"));
    if r["loaded"] != true {
        match service.layout.manager {
            Manager::Launchd => println!("\nStart it now with: launchctl bootstrap gui/{} {}", service.uid, shown(&[text("file")])),
            Manager::Systemd => println!("\nStart it now with: systemctl --user enable --now {}", service.unit()),
        }
    }
}

/// The last lines the log gained after its first `from` bytes, for a service
/// that did not come up.
fn log_tail(log: &Path, from: u64, lines: usize) -> Vec<String> {
    let bytes = std::fs::read(log).unwrap_or_default();
    let text = String::from_utf8_lossy(bytes.get(from as usize..).unwrap_or_default());
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].iter().map(|l| l.to_string()).collect()
}

// ── The commands ────────────────────────────────────────────────────────────

/// Write `text` to `path` for this user's eyes only, in one step.
fn write_private(path: &Path, text: &str) -> Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text)?;
    private(&tmp);
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(unix)]
fn private(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn private(_path: &Path) {}

pub fn run(json: bool, vault: &Vault, action: Action, args: ServeArgs, env: Vec<String>) -> Result<()> {
    let root = vault.root.canonicalize()?;
    let service = service_for(&root)?;
    match action {
        Action::Install => install(json, &service, &root, args, env),
        Action::Remove => remove(json, &service, &root),
        Action::Status => {
            let Some(spec) = service.installed() else {
                if json {
                    println!("{}", serde_json::to_string_pretty(&json!({ "installed": false, "vault": root }))?);
                } else {
                    println!("No login service is installed for {}.", root.display());
                    println!("Install one with: cortex serve --service install   (with the serve flags you use)");
                }
                return Ok(());
            };
            let r = report(&service, &spec, &service.state());
            if json { println!("{}", serde_json::to_string_pretty(&r)?) } else { print_report(&service, &r) }
            Ok(())
        }
        Action::Run => unreachable!("--service run is serve itself"),
    }
}

fn install(json: bool, service: &Service, root: &Path, args: ServeArgs, env: Vec<String>) -> Result<()> {
    let manager = service.layout.manager;
    // Fail here, in front of the person, rather than every ten seconds in a log.
    let Some(dist) = crate::serve::find_dist(args.dist.clone()) else {
        return Err(crate::serve::NO_DIST.into());
    };
    let dist = dist.canonicalize()?;
    let exe = std::path::absolute(std::env::current_exe()?)?;
    let environment = environment(manager, &env, &service.layout.home, |name| std::env::var(name).ok())?;

    let mut program = vec![utf8(&exe, "The path to cortex")?.to_string()];
    program.extend(serve_argv(utf8(root, "The vault path")?, utf8(&dist, "The app bundle path")?, &args));
    let log = service.log();
    let spec = Spec { name: service.name(), program, env: environment.vars, log: utf8(&log, "The log path")?.to_string() };
    let text = render(manager, &spec)?;

    let before = service.state();
    let port = spec.arg("--port").and_then(|p| p.parse::<u16>().ok()).unwrap_or_else(|| ServeConfig::load(&config_dir(&service.layout, &spec)).port);
    let taken = !before.running && answering(port);

    // Replace an earlier install cleanly: stop it, then write, then start.
    service.stop()?;
    std::fs::create_dir_all(&service.layout.units)?;
    std::fs::create_dir_all(&service.layout.logs)?;
    // The log exists before the manager opens it, so it is never anyone
    // else's to read.
    std::fs::OpenOptions::new().create(true).append(true).open(&log)?;
    private(&log);
    let logged = std::fs::metadata(&log).map(|m| m.len()).unwrap_or(0);
    write_private(&service.file(), &text)?;
    if let Err(e) = service.start() {
        let _ = service.stop();
        let _ = service.delete();
        return Err(e);
    }

    // Give it a moment to open the vault and listen, unless it has already
    // exited or cannot have the port.
    let deadline = Instant::now() + Duration::from_secs(15);
    while !taken && Instant::now() < deadline {
        let state = service.state();
        if (state.running && answering(port)) || (!state.running && state.last_exit.is_some()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    let r = report(service, &spec, &service.state());
    if json {
        println!("{}", serde_json::to_string_pretty(&r)?);
        return Ok(());
    }
    println!("Installed.");
    print_report(service, &r);
    for name in &environment.withheld {
        println!("\n{name} is set here and was not carried: it is a secret, and the service file is plain text.");
    }
    if taken {
        println!("\nSomething else is already listening on port {port}. If that is a `cortex serve` in a terminal, stop it: the service keeps trying and takes over when the port and the vault are free.");
    } else if !(r["running"] == true && r["answering"] == true) {
        println!("\nIt has not come up yet. The end of its log:");
        for line in log_tail(&log, logged, 12) {
            println!("  {line}");
        }
    }
    Ok(())
}

fn remove(json: bool, service: &Service, root: &Path) -> Result<()> {
    let existed = service.file().exists() || service.log().exists() || service.state().loaded;
    service.stop()?;
    service.delete()?;
    if json {
        println!("{}", serde_json::to_string_pretty(&json!({ "removed": existed, "vault": root }))?);
    } else if existed {
        println!("Removed the login service for {}: stopped, and its service file and log deleted.", root.display());
    } else {
        println!("No login service is installed for {}.", root.display());
    }
    Ok(())
}

/// `status` outside a vault: every Cortex serve service this account has.
pub fn status_all(json: bool) -> Result<()> {
    let (layout, uid) = layout()?;
    let manager = layout.manager;
    let suffix = format!(".{}", manager.extension());
    let mut ids: Vec<String> = std::fs::read_dir(&layout.units)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter_map(|name| Some(name.strip_prefix(manager.prefix())?.strip_suffix(&suffix)?.to_string()))
        .collect();
    ids.sort();
    let mut reports = Vec::new();
    for id in ids {
        let service = Service { layout: layout.clone(), uid, id };
        let Some(spec) = service.installed() else { continue };
        let r = report(&service, &spec, &service.state());
        if !json {
            if !reports.is_empty() {
                println!();
            }
            print_report(&service, &r);
        }
        reports.push(r);
    }
    if json {
        println!("{}", serde_json::to_string_pretty(&reports)?);
    } else if reports.is_empty() {
        println!("No Cortex login service is installed for this account.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "3b18e512dba79e4c8300dd08aeb37f8e728b8dad";

    fn spec(manager: Manager) -> Spec {
        Spec {
            name: manager.name(ID),
            program: ["/opt/Cortex Dev/cortex", "serve", "--vault", "/home/ada/My Notes", "--service", "run", "--port", "4871"]
                .map(String::from)
                .into(),
            env: vec![("CORTEX_DIST".into(), "/opt/Cortex Dev/dist".into()), ("PATH".into(), "/usr/local/bin:/usr/bin".into())],
            log: "/home/ada/.local/state/cortex/serve.log".into(),
        }
    }

    /// Paths and values with everything either format gives a meaning to.
    fn awkward(manager: Manager) -> Spec {
        Spec {
            name: manager.name(ID),
            program: [
                "/opt/it's \"100%\" <mine> & yours\\bin/cortex",
                "serve",
                "--vault",
                "/home/ada/Notes & \"Drafts\" <2026> $HOME ${HOME} 50% it's\\here",
                "--allow=a&b@example.com",
                ";",
                "$PATH",
            ]
            .map(String::from)
            .into(),
            env: vec![("QUOTED".into(), "say \"hi\" & <go> 100% $HOME back\\slash it's".into()), ("SPACED".into(), "  two  spaces  ".into())],
            log: "/home/ada/Logs & more/100%/serve.log".into(),
        }
    }

    #[test]
    fn names_are_per_vault_and_per_manager() {
        assert_eq!(Manager::Launchd.name(ID), format!("com.cortex.app.serve.{ID}"));
        assert_eq!(Manager::Systemd.name(ID), format!("cortex-serve-{ID}"));
        let other = "0000000000000000000000000000000000000000";
        assert_ne!(Manager::Launchd.name(ID), Manager::Launchd.name(other));

        let mac = Layout::new(Manager::Launchd, Path::new("/Users/ada"), None, None);
        assert_eq!(mac.unit_file(ID), Path::new(&format!("/Users/ada/Library/LaunchAgents/com.cortex.app.serve.{ID}.plist")));
        assert_eq!(mac.log_file(ID), Path::new(&format!("/Users/ada/Library/Logs/Cortex/serve-{ID}.log")));
        assert_ne!(mac.log_file(ID), mac.log_file(other));

        let linux = Layout::new(Manager::Systemd, Path::new("/home/ada"), None, None);
        assert_eq!(linux.unit_file(ID), Path::new(&format!("/home/ada/.config/systemd/user/cortex-serve-{ID}.service")));
        assert_eq!(linux.log_file(ID), Path::new(&format!("/home/ada/.local/state/cortex/serve-{ID}.log")));
        let moved = Layout::new(Manager::Systemd, Path::new("/home/ada"), Some("/cfg".into()), Some("/state".into()));
        assert_eq!(moved.unit_file(ID), Path::new(&format!("/cfg/systemd/user/cortex-serve-{ID}.service")));
        assert_eq!(moved.log_file(ID), Path::new(&format!("/state/cortex/serve-{ID}.log")));
    }

    #[test]
    fn the_same_vault_always_gets_the_same_name_and_another_vault_another() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("cortex-service-test-{}", std::process::id()));
        let (a, b) = (dir.join("Field notes"), dir.join("Other"));
        std::fs::create_dir_all(&a)?;
        std::fs::create_dir_all(&b)?;
        let id = |root: &Path| cortex_app::personal::id(root, "owner");
        assert_eq!(id(&a)?, id(&a.join("../Field notes"))?);
        assert_ne!(id(&a)?, id(&b)?);
        assert!(id(&a)?.len() == 40 && id(&a)?.bytes().all(|b| b.is_ascii_hexdigit()));
        std::fs::remove_dir_all(&dir)?;
        Ok(())
    }

    #[test]
    fn plist_text() -> Result<()> {
        let text = render(Manager::Launchd, &spec(Manager::Launchd))?;
        assert_eq!(
            text,
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>com.cortex.app.serve.{ID}</string>
	<key>ProgramArguments</key>
	<array>
		<string>/opt/Cortex Dev/cortex</string>
		<string>serve</string>
		<string>--vault</string>
		<string>/home/ada/My Notes</string>
		<string>--service</string>
		<string>run</string>
		<string>--port</string>
		<string>4871</string>
	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>CORTEX_DIST</key>
		<string>/opt/Cortex Dev/dist</string>
		<key>PATH</key>
		<string>/usr/local/bin:/usr/bin</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>ThrottleInterval</key>
	<integer>10</integer>
	<key>StandardOutPath</key>
	<string>/home/ada/.local/state/cortex/serve.log</string>
	<key>StandardErrorPath</key>
	<string>/home/ada/.local/state/cortex/serve.log</string>
</dict>
</plist>
"#
            )
        );
        Ok(())
    }

    #[test]
    fn plist_escapes_markup_and_reads_back() -> Result<()> {
        let spec = awkward(Manager::Launchd);
        let text = render(Manager::Launchd, &spec)?;
        assert!(text.contains("<string>/opt/it's \"100%\" &lt;mine&gt; &amp; yours\\bin/cortex</string>"));
        assert!(text.contains("<string>--allow=a&amp;b@example.com</string>"));
        assert!(text.contains("<string>say \"hi\" &amp; &lt;go&gt; 100% $HOME back\\slash it's</string>"));
        assert!(text.contains("<string>  two  spaces  </string>"));
        // Nothing of ours opens a tag or an entity of its own.
        assert!(!text.contains("<mine>") && !text.contains("& "));
        assert_eq!(parse(Manager::Launchd, &text), Some(spec));

        let mut bare = self::spec(Manager::Launchd);
        bare.env.clear();
        let text = render(Manager::Launchd, &bare)?;
        assert!(!text.contains("EnvironmentVariables"));
        assert_eq!(parse(Manager::Launchd, &text), Some(bare));
        Ok(())
    }

    #[test]
    fn unit_text() -> Result<()> {
        let text = render(Manager::Systemd, &spec(Manager::Systemd))?;
        assert_eq!(
            text,
            r#"[Unit]
Description=Cortex serve

[Service]
ExecStart="/opt/Cortex Dev/cortex" "serve" "--vault" "/home/ada/My Notes" "--service" "run" "--port" "4871"
Environment="CORTEX_DIST=/opt/Cortex Dev/dist"
Environment="PATH=/usr/local/bin:/usr/bin"
Restart=always
RestartSec=5
StandardOutput=append:/home/ada/.local/state/cortex/serve.log
StandardError=append:/home/ada/.local/state/cortex/serve.log

[Install]
WantedBy=default.target
"#
        );
        Ok(())
    }

    #[test]
    fn unit_escapes_quotes_specifiers_and_variables_and_reads_back() -> Result<()> {
        let spec = awkward(Manager::Systemd);
        // The one thing systemd has no spelling for.
        assert!(render(Manager::Systemd, &Spec { program: vec!["/opt/$x/cortex".into()], ..spec.clone() }).is_err());
        let text = render(Manager::Systemd, &spec)?;
        let exec = text.lines().find(|l| l.starts_with("ExecStart=")).unwrap();
        assert_eq!(
            exec,
            r#"ExecStart="/opt/it's \"100%%\" <mine> & yours\\bin/cortex" "serve" "--vault" "/home/ada/Notes & \"Drafts\" <2026> $$HOME $${HOME} 50%% it's\\here" "--allow=a&b@example.com" ";" "$$PATH""#
        );
        // `$` means nothing in Environment=, so it is left alone there.
        assert!(text.contains(r#"Environment="QUOTED=say \"hi\" & <go> 100%% $HOME back\\slash it's""#));
        assert!(text.contains(r#"Environment="SPACED=  two  spaces  ""#));
        assert!(text.contains("StandardOutput=append:/home/ada/Logs & more/100%%/serve.log\n"));
        // Every directive is one line of its own.
        assert_eq!(text.lines().filter(|l| l.starts_with("ExecStart=")).count(), 1);

        let mut read = parse(Manager::Systemd, &text).unwrap();
        read.name = spec.name.clone();
        assert_eq!(read, spec);
        Ok(())
    }

    #[test]
    fn a_line_break_cannot_add_a_directive() {
        for manager in [Manager::Launchd, Manager::Systemd] {
            let good = spec(manager);
            let mut arg = good.clone();
            arg.program.push("x\nExecStartPre=/bin/rm -rf /".into());
            let mut value = good.clone();
            value.env.push(("EDITOR".into(), "vi\nEnvironment=LD_PRELOAD=/tmp/x.so".into()));
            let mut name = good.clone();
            name.env.push(("A B".into(), "x".into()));
            let mut log = good.clone();
            log.log = "/tmp/a\rb".into();
            let relative = Spec { program: vec!["cortex".into()], ..good.clone() };
            for bad in [arg, value, name, log, relative] {
                assert!(render(manager, &bad).is_err());
            }
            assert!(render(manager, &good).is_ok());
        }
    }

    fn args() -> ServeArgs {
        ServeArgs {
            organize_at: None,
            brief_at: None,
            review_day: chrono::Weekday::Sun,
            port: None,
            dist: None,
            token: false,
            allow: Vec::new(),
            terminal: false,
            service: false,
        }
    }

    #[test]
    fn the_service_runs_the_serve_that_was_typed() {
        assert_eq!(serve_argv("/v", "/d", &args()), ["serve", "--vault", "/v", "--service", "run", "--dist", "/d"]);
        let full = ServeArgs {
            organize_at: crate::serve::parse_time("02:30").ok(),
            brief_at: crate::serve::parse_time("07:05").ok(),
            review_day: chrono::Weekday::Fri,
            port: Some(4871),
            dist: Some("relative/dist".into()),
            token: true,
            allow: vec!["me@example.com".into(), "-odd".into()],
            terminal: true,
            service: false,
        };
        let argv = serve_argv("/home/ada/My Notes", "/abs/dist", &full);
        assert_eq!(
            argv,
            [
                "serve", "--vault", "/home/ada/My Notes", "--service", "run", "--dist", "/abs/dist", "--port", "4871", "--token",
                "--allow=me@example.com", "--allow=-odd", "--terminal", "--organize-at", "02:30", "--brief-at", "07:05", "--review-day", "fri",
            ]
        );
        // The pairing code is never an argument: `--token` is only a switch.
        assert!(!argv.iter().any(|a| a.len() == 48 && a.bytes().all(|b| b.is_ascii_hexdigit())));
    }

    #[test]
    fn carries_what_cortex_reads_and_what_is_named() -> Result<()> {
        let set = |pairs: &'static [(&'static str, &'static str)]| move |name: &str| pairs.iter().find(|(n, _)| *n == name).map(|(_, v)| v.to_string());
        let here = set(&[
            ("HOME", "/Users/ada"),
            ("PATH", "/opt/homebrew/bin:/usr/bin"),
            ("CORTEX_DIST", "/src/cortex/dist"),
            ("CORTEX_CLAUDE_PATH", "/opt/homebrew/bin/claude"),
            ("DYLD_LIBRARY_PATH", "/src/cortex/target/debug"),
            ("CORTEX_OPENAI_KEY", "sk-not-for-the-file"),
            ("CORTEX_GIT_TOKEN", "ghp-not-for-the-file"),
            ("CORTEX_VAULT", "/elsewhere"),
            ("XDG_CONFIG_HOME", "/Users/ada/.cfg"),
            ("EDITOR", "vi"),
            ("EMPTY", ""),
        ]);
        let home = Path::new("/Users/ada");
        let env = environment(Manager::Launchd, &["EDITOR".into(), "TZ=Europe/Madrid".into(), "EMPTY".into()], home, here)?;
        let names: Vec<&str> = env.vars.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["CORTEX_CLAUDE_PATH", "CORTEX_DIST", "DYLD_LIBRARY_PATH", "EDITOR", "EMPTY", "PATH", "TZ"]);
        assert!(env.vars.contains(&("TZ".into(), "Europe/Madrid".into())));
        assert_eq!(env.withheld, ["CORTEX_GIT_TOKEN", "CORTEX_OPENAI_KEY"]);
        assert!(!format!("{env:?}").contains("not-for-the-file"));

        // The account's own HOME is left to the service manager; another one is carried.
        let wrapped = set(&[("HOME", "/Users/ada/phone-home"), ("XDG_CONFIG_HOME", "/Users/ada/.cfg")]);
        assert_eq!(environment(Manager::Launchd, &[], home, wrapped)?.vars, [("HOME".to_string(), "/Users/ada/phone-home".to_string())]);
        let linux: Vec<String> = environment(Manager::Systemd, &[], home, wrapped)?.vars.into_iter().map(|(n, _)| n).collect();
        assert_eq!(linux, ["HOME", "XDG_CONFIG_HOME"]);
        // Named on the command line, a value wins over the one set here.
        let named = environment(Manager::Launchd, &["HOME=/srv/cortex home".into(), "CORTEX_DIST=/other".into()], home, here)?;
        assert!(named.vars.contains(&("HOME".into(), "/srv/cortex home".into())));
        assert!(named.vars.contains(&("CORTEX_DIST".into(), "/other".into())));
        Ok(())
    }

    #[test]
    fn secrets_and_bad_names_are_refused() {
        let none = |_: &str| None;
        let home = Path::new("/Users/ada");
        for name in ["CORTEX_OPENAI_KEY", "CORTEX_GIT_TOKEN", "ANTHROPIC_API_KEY", "github_token", "DB_PASSWORD", "AWS_SECRET_ACCESS_KEY"] {
            assert!(looks_secret(name), "{name}");
            let err = environment(Manager::Launchd, &[format!("{name}=hunter2")], home, none).unwrap_err().to_string();
            assert!(err.contains("looks like a secret") && !err.contains("hunter2"), "{err}");
        }
        for name in ["PATH", "HOME", "CORTEX_CLAUDE_PATH", "DYLD_LIBRARY_PATH", "KEYBOARD", "SSH_AUTH_SOCK", "TOKENIZERS_PARALLELISM"] {
            assert!(!looks_secret(name), "{name}");
        }
        for bad in ["", "=x", "1ST=x", "A B=x", "A-B"] {
            assert!(environment(Manager::Launchd, &[bad.to_string()], home, none).is_err(), "{bad}");
        }
        // Named without a value, it has to be set here.
        assert!(environment(Manager::Launchd, &["EDITOR".into()], home, none).unwrap_err().to_string().contains("not set"));
    }

    #[test]
    fn settings_are_read_from_the_home_the_service_sees() {
        let mac = Layout::new(Manager::Launchd, Path::new("/Users/ada"), None, None);
        let mut s = spec(Manager::Launchd);
        assert_eq!(config_dir(&mac, &s), Path::new("/Users/ada/Library/Application Support/com.cortex.app"));
        s.env.push(("HOME".into(), "/Users/ada/phone-home".into()));
        assert_eq!(config_dir(&mac, &s), Path::new("/Users/ada/phone-home/Library/Application Support/com.cortex.app"));

        let linux = Layout::new(Manager::Systemd, Path::new("/home/ada"), None, None);
        assert_eq!(config_dir(&linux, &s), Path::new("/Users/ada/phone-home/.config/com.cortex.app"));
        s.env.push(("XDG_CONFIG_HOME".into(), "/cfg".into()));
        assert_eq!(config_dir(&linux, &s), Path::new("/cfg/com.cortex.app"));
        assert_eq!(s.arg("--port"), Some("4871"));
        assert_eq!(s.arg("--vault"), Some("/home/ada/My Notes"));
    }

    #[test]
    fn reads_what_launchctl_prints() {
        let running = "gui/501/com.cortex.app.serve.x = {\n\tactive count = 1\n\tpath = /Users/ada/Library/LaunchAgents/x.plist\n\ttype = LaunchAgent\n\tstate = running\n\n\tprogram = /opt/cortex\n\targuments = {\n\t\t/opt/cortex\n\t\tserve\n\t}\n\n\tdefault environment = {\n\t\tPATH => /usr/bin:/bin:/usr/sbin:/sbin\n\t}\n\n\tdomain = gui/501 [100003]\n\truns = 2\n\tpid = 4242\n\timmediate reason = inefficient\n\tforks = 0\n\tlast exit code = 1\n\n\tresource coalition = {\n\t\tID = 9\n\t\tstate = active\n\t\tname = x\n\t}\n}\n";
        assert_eq!(parse_launchctl_print(running), State { loaded: true, running: true, pid: Some(4242), last_exit: Some("1".into()) });
        let waiting = "gui/501/x = {\n\tstate = spawn scheduled\n\tlast exit code = 78: EX_CONFIG\n\tjetsam coalition = {\n\t\tstate = active\n\t}\n}\n";
        assert_eq!(parse_launchctl_print(waiting), State { loaded: true, running: false, pid: None, last_exit: Some("78: EX_CONFIG".into()) });
        let fresh = "gui/501/x = {\n\tstate = running\n\tpid = 7\n\tlast exit code = (never exited)\n}\n";
        assert_eq!(parse_launchctl_print(fresh), State { loaded: true, running: true, pid: Some(7), last_exit: None });
    }

    #[test]
    fn reads_what_systemctl_shows() {
        let active = "MainPID=4242\nExecMainStatus=0\nActiveState=active\nUnitFileState=enabled\n";
        assert_eq!(parse_systemctl_show(active), State { loaded: true, running: true, pid: Some(4242), last_exit: None });
        let failing = "MainPID=0\nExecMainStatus=1\nActiveState=activating\nUnitFileState=enabled\n";
        assert_eq!(parse_systemctl_show(failing), State { loaded: true, running: false, pid: None, last_exit: Some("1".into()) });
        let absent = "MainPID=0\nExecMainStatus=0\nActiveState=inactive\nUnitFileState=\n";
        assert_eq!(parse_systemctl_show(absent), State::default());
    }

    #[test]
    fn a_command_is_shown_so_it_can_be_pasted() {
        let program: Vec<String> = ["/opt/cortex", "serve", "--vault", "/home/ada/My Notes", "--allow=it's@example.com", ""].map(String::from).into();
        assert_eq!(shown(&program), r#"/opt/cortex serve --vault '/home/ada/My Notes' '--allow=it'\''s@example.com' ''"#);
    }
}
