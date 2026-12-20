//! Who may complete a task over HTTP, and as whom. The identity comes from the
//! transport; nothing in the request body can stand in for it.
#![cfg(feature = "server")]

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;

use cortex_app::ctx::{AppCtx, AppDirs};
use cortex_app::serve_config::{AuthMode, ServeConfig};
use cortex_app::server::{DirAssets, Server};
use cortex_core::git;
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

#[tokio::test(flavor = "multi_thread")]
async fn a_verified_login_completes_as_that_member_and_a_token_does_not() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("vault");
    std::fs::create_dir_all(dir.join("notes")).unwrap();
    std::fs::create_dir_all(dir.join(".cortex")).unwrap();
    std::fs::write(dir.join("notes/a.md"), "- [ ] Call @due(2026-12-14)\n").unwrap();
    std::fs::write(
        dir.join(".cortex/members.yaml"),
        "- name: Ana\n  email: ana@example.com\n",
    )
    .unwrap();
    let repo = git::open_or_init(&dir).unwrap();
    git::stage_all_and_commit(&repo, "Seed").unwrap();
    let ctx = AppCtx::new(AppDirs { config: Some(tmp.path().join("config")), cache: None });
    *ctx.vault.0.lock().unwrap() = Some(dir.clone());

    let token = ServeConfig { port: 0, auth: AuthMode::Token, token: "abc".into(), ..Default::default() };
    let assets = Arc::new(DirAssets::new(tmp.path()));
    let server = Server::start(ctx, token, Some("host@example.com".into()), assets).await.unwrap();
    let addr = server.addr();
    let brief = cortex_core::intelligence::brief(&dir, "2026-12-14".parse().unwrap()).unwrap();
    let item = &brief.queue[0];
    let task = json!({"vault": dir, "date": "2026-12-14", "id": item.id, "revision": item.revision});

    // A forged login beside a valid token is still nobody in particular.
    let forged = "X-Cortex-Token: abc\r\nTailscale-User-Login: ana@example.com";
    assert_eq!(invoke(addr, "finish_commitment", forged, &task).0, 403);

    let allow = ["ana@example.com", "bo@example.com", "host@example.com"].map(String::from).to_vec();
    server.set_config(ServeConfig { port: 0, allow, ..Default::default() });
    let ana = "Tailscale-User-Login: Ana@Example.com";
    let (status, done) = invoke(addr, "finish_commitment", ana, &task);
    assert_eq!((status, &done["title"]), (200, &json!("Call")), "{done}");
    let author = repo.head().unwrap().peel_to_commit().unwrap().author().email().map(str::to_owned);
    assert_eq!(author.as_deref(), Some("ana@example.com"));

    let undo = json!({"vault": dir, "undo": done["tip"]});
    for other in ["bo", "host"] {
        let login = format!("Tailscale-User-Login: {other}@example.com");
        assert_eq!(invoke(addr, "finish_commitment", &login, &undo).0, 400);
    }
    assert_eq!(invoke(addr, "finish_commitment", ana, &undo).0, 200);
    assert_eq!(std::fs::read_to_string(dir.join("notes/a.md")).unwrap(), "- [ ] Call @due(2026-12-14)\n");
    // The general review surface stays on the desktop.
    assert_eq!(invoke(addr, "organize_review", ana, &undo).0, 404);
}
