#![cfg(feature = "server")]
use cortex_app::{
    ctx::{AppCtx, AppDirs},
    serve_config::{AuthMode, ServeConfig},
    server::{DirAssets, Server},
};
use cortex_core::git;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpStream,
    sync::Arc,
    time::Duration,
};

/// Simulate the header supplied by the reverse proxy on a loopback-only
/// temporary host. No real accounts or user vaults are involved.
async fn invoke(server: &Server, user: &str, command: &str, args: Value, expected: u16) -> Value {
    let addr = server.addr();
    let raw=format!("POST /api/invoke/{command} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nSec-Fetch-Site: same-origin\r\nTailscale-User-Login: {user}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{args}",args.to_string().len());
    let response = tokio::task::spawn_blocking(move || {
        let mut connection = TcpStream::connect(addr).unwrap();
        connection
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        connection.write_all(raw.as_bytes()).unwrap();
        let mut response = String::new();
        connection.read_to_string(&mut response).unwrap();
        response
    })
    .await
    .unwrap();
    let (headers, body) = response.split_once("\r\n\r\n").unwrap();
    assert!(
        headers.starts_with(&format!("HTTP/1.1 {expected} ")),
        "{response}"
    );
    serde_json::from_str(body).unwrap()
}

#[tokio::test]
async fn phone_completes_desktop_observes_and_only_author_undoes() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("vault");
    std::fs::create_dir_all(dir.join("notes")).unwrap();
    let repo = git::open_or_init(&dir).unwrap();
    let file = dir.join("notes/list.md");
    let raw = "- [ ] Confirm venue @due(2026-12-15)\n";
    std::fs::write(&file, raw).unwrap();
    git::stage_all_and_commit(&repo, "Seed").unwrap();
    let ctx = AppCtx::new(AppDirs {
        config: Some(tmp.path().join("config")),
        cache: None,
    });
    *ctx.vault.0.lock().unwrap() = Some(dir.clone());
    let (ana, ben) = ("ana@example.test", "ben@example.test");
    let cfg = ServeConfig {
        port: 0,
        auth: AuthMode::Tailscale,
        allow: vec![ana.into(), ben.into()],
        ..Default::default()
    };
    let host = Server::start(ctx.clone(), cfg, None, Arc::new(DirAssets::new(tmp.path())))
        .await
        .unwrap();
    let date = "2026-12-15";
    let read = json!({"vault":dir,"at":date});
    let b = invoke(&host, ana, "read_brief", read.clone(), 200).await;
    let task = &b["queue"][0];
    let done = json!({"vault":dir,"id":task["id"],"revision":task["revision"],"date":date});
    let r = invoke(&host, ana, "finish_commitment", done.clone(), 200).await;
    invoke(&host, ana, "finish_commitment", done, 400).await;
    let after = invoke(&host, ben, "read_brief", read.clone(), 200).await;
    assert_eq!(after["completed"].as_array().unwrap().len(), 1);
    assert_eq!(after["queue"], json!([]));
    let request = json!({"vault":dir});
    let recent = invoke(&host, ana, "recent_completions", request.clone(), 200).await;
    assert_eq!(recent[0]["tip"], r["tip"]);
    assert_eq!(recent[0]["title"], "Confirm venue");
    assert_eq!(
        invoke(&host, ben, "recent_completions", request.clone(), 200).await,
        json!([])
    );
    let undo = json!({"vault":dir,"undo":recent[0]["tip"]});
    invoke(&host, ben, "finish_commitment", undo.clone(), 400).await;
    assert!(std::fs::read_to_string(&file)
        .unwrap()
        .contains("@completed("));
    invoke(&host, ana, "finish_commitment", undo, 200).await;
    assert_eq!(
        invoke(&host, ana, "recent_completions", request, 200).await,
        json!([])
    );
    assert_eq!(std::fs::read_to_string(file).unwrap(), raw);
}
