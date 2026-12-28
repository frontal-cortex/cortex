//! Saving a note only if it is still the note the edit was made from, over
//! HTTP as a phone does it, and who is shown the assistant's history.
#![cfg(feature = "server")]

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;

use cortex_app::ctx::{AppCtx, AppDirs};
use cortex_app::serve_config::{AuthMode, ServeConfig};
use cortex_app::server::{DirAssets, Server};
use serde_json::{json, Value};

fn invoke(addr: SocketAddr, cmd: &str, header: &str, body: &Value) -> (u16, Value) {
    let body = body.to_string();
    let mut s = TcpStream::connect(addr).unwrap();
    write!(
        s,
        "POST /api/invoke/{cmd} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\n{header}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, serde_json::from_str(body).unwrap())
}

const PAIRED: &str = "X-Cortex-Token: abc";

async fn serve(dir: &std::path::Path, config: ServeConfig) -> Server {
    let ctx = AppCtx::new(AppDirs { config: Some(dir.join("config")), cache: None });
    *ctx.vault.0.lock().unwrap() = Some(dir.join("vault"));
    Server::start(ctx, config, Some("host@example.com".into()), Arc::new(DirAssets::new(dir))).await.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_note_is_saved_only_if_it_is_still_the_one_that_was_read() {
    let tmp = tempfile::tempdir().unwrap();
    let vault = tmp.path().join("vault");
    std::fs::create_dir_all(vault.join("notes")).unwrap();
    let file = vault.join("notes/a.md");
    std::fs::write(&file, "---\ntitle: A\n---\n\nAs first written\n").unwrap();
    let server = serve(tmp.path(), ServeConfig { port: 0, auth: AuthMode::Token, token: "abc".into(), ..Default::default() }).await;
    let addr = server.addr();
    let call = |cmd: &str, body: Value| invoke(addr, cmd, PAIRED, &body);

    // A read is the note as it always was, with its version beside it.
    let (status, read) = call("read_note", json!({"path": "notes/a.md"}));
    assert_eq!(status, 200);
    assert_eq!((&read["path"], &read["body"], &read["frontmatter"]["title"]), (&json!("notes/a.md"), &json!("As first written\n"), &json!("A")));
    let first = read["version"].as_str().unwrap().to_string();
    assert_eq!(first.len(), 64);
    assert_eq!(call("read_note", json!({"path": "notes/a.md"})).1["version"], json!(first), "the same file is the same version");

    let note = |body: &str| json!({"path": "notes/a.md", "frontmatter": {"title": "A"}, "body": body});

    // Saved from the version that is there: written, and answered with the new one.
    let (status, saved) = call("write_note", json!({"path": "notes/a.md", "note": note("From the phone\n"), "baseVersion": first}));
    assert_eq!(status, 200, "{saved}");
    let second = saved["version"].as_str().unwrap().to_string();
    assert_ne!(second, first);
    assert_eq!(call("read_note", json!({"path": "notes/a.md"})).1["version"], json!(second));

    // The same save again, as after an answer lost on the way back, is not a refusal.
    let (status, again) = call("write_note", json!({"path": "notes/a.md", "note": note("From the phone\n"), "baseVersion": first}));
    assert_eq!((status, &again["version"]), (200, &json!(second)));

    // Changed on the computer meanwhile: refused with 409, in words, and nothing written.
    std::fs::write(&file, "---\ntitle: A\n---\n\nFrom the desktop\n").unwrap();
    let (status, refused) = call("write_note", json!({"path": "notes/a.md", "note": note("From the phone, again\n"), "baseVersion": second}));
    assert_eq!(status, 409);
    assert_eq!(refused, json!("This note has changed since it was opened, so nothing was saved. Open it again and make the change there."));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "---\ntitle: A\n---\n\nFrom the desktop\n");

    // A version carried inside the note is not a base: only `baseVersion` is.
    let mut stale = note("Old clients spread what they read\n");
    stale["version"] = json!(first);
    assert_eq!(call("write_note", json!({"path": "notes/a.md", "note": stale})), (200, Value::Null));
    assert!(std::fs::read_to_string(&file).unwrap().ends_with("Old clients spread what they read\n"));

    // No version named: written whatever is there and answered with nothing, as before.
    assert_eq!(call("write_note", json!({"path": "notes/a.md", "note": note("An older client\n")})), (200, Value::Null));
    assert!(std::fs::read_to_string(&file).unwrap().ends_with("An older client\n"));

    // Deleted meanwhile: not quietly brought back.
    let third = call("read_note", json!({"path": "notes/a.md"})).1["version"].as_str().unwrap().to_string();
    std::fs::remove_file(&file).unwrap();
    let (status, gone) = call("write_note", json!({"path": "notes/a.md", "note": note("Edited after it was deleted\n"), "baseVersion": third}));
    assert_eq!((status, gone), (409, json!("This note was moved or deleted after it was opened, so nothing was saved.")));
    assert!(!file.exists());

    // "Only if nothing is there yet", for a note made on a device.
    let fresh = json!({"path": "notes/new.md", "frontmatter": {"title": "New"}, "body": "Made on the phone\n"});
    let (status, made) = call("write_note", json!({"path": "notes/new.md", "note": fresh, "baseVersion": "absent"}));
    assert_eq!(status, 200, "{made}");
    let other = json!({"path": "notes/new.md", "frontmatter": {"title": "New"}, "body": "Another device, same name\n"});
    let (status, taken) = call("write_note", json!({"path": "notes/new.md", "note": other, "baseVersion": "absent"}));
    assert_eq!((status, taken), (409, json!("There is already a note here, so nothing was saved.")));
    assert!(std::fs::read_to_string(vault.join("notes/new.md")).unwrap().ends_with("Made on the phone\n"));
}

#[tokio::test(flavor = "multi_thread")]
async fn of_two_saves_from_the_same_version_exactly_one_lands() {
    let tmp = tempfile::tempdir().unwrap();
    let vault = tmp.path().join("vault");
    std::fs::create_dir_all(vault.join("notes")).unwrap();
    std::fs::write(vault.join("notes/a.md"), "Start\n").unwrap();
    let server = serve(tmp.path(), ServeConfig { port: 0, auth: AuthMode::Token, token: "abc".into(), ..Default::default() }).await;
    let addr = server.addr();
    for round in 0..20 {
        let base = invoke(addr, "read_note", PAIRED, &json!({"path": "notes/a.md"})).1["version"].clone();
        let writers: Vec<_> = (0..4)
            .map(|n| {
                let base = base.clone();
                std::thread::spawn(move || {
                    let note = json!({"path": "notes/a.md", "frontmatter": {}, "body": format!("Round {round}, writer {n}\n")});
                    invoke(addr, "write_note", PAIRED, &json!({"path": "notes/a.md", "note": note, "baseVersion": base})).0
                })
            })
            .collect();
        let mut statuses: Vec<u16> = writers.into_iter().map(|w| w.join().unwrap()).collect();
        statuses.sort_unstable();
        assert_eq!(statuses, [200, 409, 409, 409], "round {round}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_assistants_history_is_for_someone_signed_in() {
    let tmp = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(tmp.path().join("vault/notes")).unwrap();
    let server = serve(tmp.path(), ServeConfig { port: 0, auth: AuthMode::Token, token: "abc".into(), ..Default::default() }).await;
    let addr = server.addr();
    let (status, refused) = invoke(addr, "assistant_history", PAIRED, &json!({}));
    assert_eq!((status, refused), (400, json!("Sign in on this device to use the assistant.")));

    server.set_config(ServeConfig { port: 0, ..Default::default() });
    let owner = "Tailscale-User-Login: host@example.com";
    assert_eq!(invoke(addr, "assistant_history", owner, &json!({})), (200, json!({"entries": [], "next": null})));
    assert_eq!(invoke(addr, "assistant_history", owner, &json!({"limit": 5, "before": "r1"})).0, 200);
    let (status, unknown) = invoke(addr, "assistant_undo", owner, &json!({"id": "r1"}));
    assert_eq!((status, unknown), (400, json!("That request is no longer known.")));
}
