//! `cortex serve` — the vault as an installed web app for your own devices.
//!
//! Opens the vault the way the desktop app does (index, watcher, writer lock),
//! then serves the app bundle and every command on 127.0.0.1 until Ctrl-C.
//! `tailscale serve` puts it on the tailnet; see docs/SERVE.md.

use std::path::PathBuf;
use std::sync::Arc;

use cortex_app::ctx::{AppCtx, AppDirs, APP_IDENTIFIER};
use cortex_app::serve_config::{new_token, AuthMode, ServeConfig};
use cortex_app::server::{DirAssets, Server};
use cortex_app::tailscale;
use cortex_core::error::AppError;

use crate::ops::Vault;

pub struct ServeArgs {
    pub organize_at:Option<chrono::NaiveTime>,
    pub brief_at: Option<chrono::NaiveTime>,
    pub review_day: chrono::Weekday,
    pub port: Option<u16>,
    pub dist: Option<PathBuf>,
    /// Sign devices in with a pairing code instead of their Tailscale login.
    pub token: bool,
    pub allow: Vec<String>,
    pub terminal: bool,
    /// Running as the login service (`--service run`): the output is a log
    /// file, so it never holds the pairing code or who signs in.
    pub service: bool,
}

pub const NO_DIST: &str = "The app bundle wasn't found. Build the frontend first (npm run build), or pass --dist <dir>.";

/// The built frontend: `--dist`, `$CORTEX_DIST`, or the repository's own
/// `dist/` when running from a checkout.
pub fn find_dist(explicit: Option<PathBuf>) -> Option<PathBuf> {
    explicit
        .into_iter()
        .chain(std::env::var_os("CORTEX_DIST").map(PathBuf::from))
        .chain(std::iter::once(PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../dist"))))
        .find(|d| d.join("index.html").is_file())
}

pub async fn serve(vault: Vault, args: ServeArgs) -> crate::ops::Result<()> {
    let Some(dist) = find_dist(args.dist) else {
        return Err(AppError::Other(NO_DIST.into()).into());
    };

    let ctx = AppCtx::new(AppDirs::for_identifier(APP_IDENTIFIER));
    ctx.set_host_kind("cortex serve");
    let root = vault.root.to_string_lossy().into_owned();
    let info = {
        let ctx = ctx.clone();
        tokio::task::spawn_blocking(move || cortex_app::commands::vault::open_vault(&ctx, root))
            .await
            .map_err(|e| AppError::Other(format!("opening the vault failed: {e}")))??
    };

    let config_dir = ctx.config_dir()?;
    let mut config = ServeConfig::load(&config_dir);
    if let Some(port) = args.port {
        config.port = port;
    }
    if args.token {
        config.auth = AuthMode::Token;
    }
    if !args.allow.is_empty() {
        config.allow = args.allow;
    }
    if args.terminal {
        config.terminal = true;
    }
    if config.auth == AuthMode::Token && config.token.is_empty() {
        config.token = new_token();
        config.save(&config_dir)?;
    }

    let me = tokio::task::spawn_blocking(tailscale::status).await.ok().flatten();
    let host_login = me.as_ref().and_then(|t| t.login.clone());
    let server = Server::start(ctx.clone(), config.clone(), host_login.clone(), Arc::new(DirAssets::new(&dist))).await?;
    let local = format!("http://127.0.0.1:{}", server.addr().port());

    if args.service {
        println!("\nStarted {}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
    }
    // Under the service this goes to a log: say where the code is, not what.
    let pairing = if args.service {
        format!("the `token` in {}", config_dir.join("serve.yaml").display())
    } else {
        config.token.clone()
    };
    println!("Serving {} at {local}", info.name);
    println!("  app bundle  {}", dist.display());
    match config.auth {
        AuthMode::Tailscale => {
            let who = match (config.allow.is_empty(), args.service) {
                (true, false) => host_login.clone().map(|l| format!("{l} (this machine's Tailscale login)")),
                (true, true) => host_login.as_ref().map(|_| "this machine's Tailscale login".to_string()),
                (false, false) => Some(config.allow.join(", ")),
                (false, true) => Some(format!("the allow-list ({} Tailscale login(s))", config.allow.len())),
            };
            match who {
                Some(who) => println!("  signs in    {who}"),
                None => println!("  signs in    nobody yet — Tailscale reports no login here; pass --allow <login> or --token"),
            }
            if !config.token.is_empty() {
                println!("  pairing     {pairing}");
            }
        }
        AuthMode::Token => println!("  pairing     {pairing}"),
    }
    println!("  terminal    {}", if config.terminal { "on — served devices can run a shell here" } else { "off" });
    println!();
    match me.as_ref().filter(|t| t.running) {
        Some(t) => {
            println!("On your tailnet:");
            println!("  tailscale serve --bg {local}");
            if let Some(url) = t.url() {
                println!("  then open {url} on your phone and add it to the home screen.");
            }
            if !t.https {
                println!("  (turn on HTTPS certificates in the Tailscale admin console first: installing needs HTTPS.)");
            }
        }
        None => println!("Tailscale isn't running here. Start it, or use --token to pair devices on another network."),
    }
    if !args.service {
        println!("\nPress Ctrl-C to stop.");
    }

    let schedule = args.brief_at.map(|time| {
        println!("Host briefing at {time} local time, weekly review on {}", args.review_day);
        tokio::spawn(host_briefings(ctx.clone(), time, args.review_day))
    });
    let organizer=args.organize_at.map(|time|{
        let ctx=ctx.clone();
        tokio::spawn(async move{
            loop{
                let host=ctx.clone();
                let result=tokio::task::spawn_blocking(move||cortex_app::commands::organize::schedule::run(&host,time,false,chrono::Local::now().naive_local())).await;
                match result{
                    Ok(Ok(v)) if v["ran"]==true => {println!("Organizer {}",v["summary"]);ctx.emit("brief://changed",());}
                    Ok(Ok(_))=>(),
                    _=>eprintln!("Organizer pass failed. Will retry."),
                }
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            }
        })
    });
    stop_signal().await;
    if let Some(task)=organizer{task.abort();}
    if let Some(task) = schedule { task.abort(); }
    drop(server);
    let _ = cortex_app::commands::vault::close_vault(&ctx);
    println!("Stopped.");
    Ok(())
}

/// Ctrl-C, or the service manager asking it to stop: either way the vault is
/// closed and the writer lock released before the process ends.
async fn stop_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut asked) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = asked.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

pub fn parse_time(value: &str) -> Result<chrono::NaiveTime, String> {
    chrono::NaiveTime::parse_from_str(value, "%H:%M").map_err(|_| "Expected local HH:MM".into())
}

/// The latest due slots, including one catch-up after sleep or restart.
/// A scheduled review always covers a Monday–Sunday week.
fn slots(now: chrono::NaiveDateTime, time: chrono::NaiveTime, weekday: chrono::Weekday)
    -> (chrono::NaiveDate, chrono::NaiveDate)
{
    use chrono::{Datelike, Duration};
    let daily = now.date() - Duration::days(i64::from(now.time() < time));
    let offset = (daily.weekday().num_days_from_monday() + 7 - weekday.num_days_from_monday()) % 7;
    let review = daily - Duration::days(offset.into());
    (daily, review - Duration::days(weekday.num_days_from_sunday().into()))
}

/// Separate from personal preferences. No account data, excerpts or generated
/// notes go to the server log. Connected clients recompute in their own zone.
async fn host_briefings(ctx: Arc<AppCtx>, time: chrono::NaiveTime, weekday: chrono::Weekday) {
    let mut last = None;
    loop {
        let now = chrono::Local::now().naive_local();
        let dates = slots(now, time, weekday);
        if last != Some(dates) {
            let Ok(root) = ctx.vault_path() else { return };
            let weekly = last.is_none_or(|(_, end)| end != dates.1);
            let result = tokio::task::spawn_blocking(move || {
                let b = cortex_core::intelligence::brief(&root, now.date())?;
                let summary = if weekly {
                    let review = cortex_core::intelligence::brief(&root, dates.1)?;
                    Some((review.completed.len(), review.remaining.len(), review.skipped))
                } else { None };
                Ok::<_, AppError>((b.queue.len(), b.skipped, summary))
            }).await;
            if let Ok(Ok((due, skipped, summary))) = result {
                println!("Briefing {} · {due} due · {skipped} skipped", now.date());
                if let Some((done, open, missed)) = summary {
                    println!("Week ending {} · {done} completed · {open} remaining · {missed} skipped", dates.1);
                }
                last = Some(dates);
                ctx.emit("brief://changed", ());
            } else {
                eprintln!("Host briefing failed. Check vault access and intelligence.yaml.");
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn host_schedule_uses_local_calendar_slots() {
        let time = parse_time("08:00").unwrap();
        let before = slots("2026-12-14T07:59:00".parse().unwrap(), time, chrono::Weekday::Mon);
        let after = slots("2026-12-14T08:00:00".parse().unwrap(), time, chrono::Weekday::Mon);
        assert_eq!(before.1.to_string(), "2026-12-06");
        assert_eq!(after.0.to_string(), "2026-12-14");
        assert_eq!(after.1.to_string(), "2026-12-13");
        assert!(parse_time("25:74").is_err());
    }
}
