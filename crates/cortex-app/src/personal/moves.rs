//! Follow explicit moves on this host. Only opaque profile identifiers are
//! registered, so no additional history of note names or user names is kept.
use super::*;
use cortex_core::{git, intelligence::proposals};
use std::path::PathBuf;

fn registry(ctx: &AppCtx, root: &Path) -> Result<PathBuf> {
    Ok(ctx
        .config_dir()?
        .join(format!("members-{}", id(root, "owner")?)))
}

pub(super) fn register(ctx: &AppCtx, root: &Path, who: &str) -> Result<()> {
    if who == "owner" {
        return Ok(());
    }
    let path = registry(ctx, root)?;
    fs::create_dir_all(&path)?;
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.join(id(root, who)?))?;
    Ok(())
}

pub fn record(ctx: &AppCtx, root: &Path, from: &str, to: &str) -> Result<()> {
    if from == to {
        return Ok(());
    }
    let mut ids = vec![id(root, "owner")?];
    let dir = registry(ctx, root)?;
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let hash = entry?.file_name().to_string_lossy().to_string();
            if hash.len() == 40 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                ids.push(hash)
            }
        }
    }
    let mut failed = false;
    for hash in ids {
        let path = ctx.config_dir()?.join(format!("personal-{hash}.json"));
        if path.try_exists()? && update(&path, from, to).is_err() {
            failed = true
        }
    }
    ctx.emit("personal://changed", ());
    if failed {
        return Err(AppError::Other(
            "Note moved. Some personal links could not be updated. Check Decisions in Browse."
                .into(),
        ));
    }
    Ok(())
}
fn update(path: &Path, from: &str, to: &str) -> Result<()> {
    let lock = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.with_extension("lock"))?;
    lock.lock()?;
    let mut state: Value = serde_json::from_slice(&fs::read(path)?).map_err(|_| invalid())?;
    if state["organizer"].is_object() {
        let before = state["organizer"].clone();
        remap(&mut state["organizer"], from, to);
        if state["organizer"] != before {
            check("organizer", &state["organizer"])?;
            publish(path, &state)?;
        }
    }
    Ok(())
}

// Organizer moves are single-action proposals. Never interpret a normal
// branch merge, an ordinary edit or a batch of additions as a rename.
pub fn apply(ctx: &AppCtx, repo: &git2::Repository, branch: &str) -> Result<()> {
    let mut moved = None;
    if branch.starts_with(proposals::PREFIX) {
        let receipt = proposals::review(repo, branch)?;
        let base = repo.find_commit(receipt.base.parse()?)?.tree()?;
        let tip = repo.find_commit(receipt.tip.parse()?)?.tree()?;
        let mut removed = vec![];
        let mut added = vec![];
        for path in receipt.paths.iter().filter(|s| s.ends_with(".md")) {
            let p = Path::new(path);
            match (base.get_path(p).is_ok(), tip.get_path(p).is_ok()) {
                (true, false) => removed.push(path.clone()),
                (false, true) => added.push(path.clone()),
                _ => {}
            }
        }
        if added.len() == 1 && removed.len() == 1 {
            moved = Some((removed.remove(0), added.remove(0)))
        }
    }
    git::apply_agent_branch(repo, branch)?;
    if let Some((from, to)) = moved {
        record(ctx, repo.workdir().ok_or(AppError::NoVault)?, &from, &to)?;
    }
    Ok(())
}

fn remap(org: &mut Value, from: &str, to: &str) {
    let replace = |v: &mut Value| {
        if *v == from {
            *v = json!(to)
        }
    };
    if let Some(a) = org.get_mut("paused").and_then(Value::as_array_mut) {
        a.iter_mut().for_each(replace)
    }
    if let Some(m) = org.get_mut("context").and_then(Value::as_object_mut) {
        m.values_mut().for_each(replace);
        if let Some(value) = m.remove(from) {
            m.entry(to).or_insert(value);
        }
    }
    for field in ["decisions", "learning"] {
        let Some(map) = org.get_mut(field).and_then(Value::as_object_mut) else {
            continue;
        };
        for (key, raw) in map.clone() {
            if field == "decisions"
                && !(key.starts_with("decision/item/") || key.starts_with("decision/conflict/"))
            {
                continue;
            }
            let Some(mut item) = raw
                .as_str()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
            else {
                continue;
            };
            let before = item.clone();
            for prop in ["source", "project", "path"] {
                if let Some(v) = item.get_mut(prop) {
                    replace(v)
                }
            }
            if let Some(a) = item.get_mut("unlinked").and_then(Value::as_array_mut) {
                a.iter_mut().for_each(replace)
            }
            if let Some(a) = item
                .get_mut("fields")
                .and_then(|f| f.get_mut("person"))
                .and_then(Value::as_array_mut)
            {
                a.iter_mut().for_each(replace)
            }
            let mut dest = key.clone();
            if let Some((prefix, parts)) =
                key.strip_prefix("@learn/").and_then(|s| s.split_once('/'))
            {
                if let Ok(mut a) = serde_json::from_str::<Vec<Value>>(parts) {
                    let old = a.clone();
                    match prefix {
                        "default" if a.len() == 3 => {
                            replace(&mut a[0]);
                            if a[1] == "person" {
                                replace(&mut a[2]);
                                if let Some(v) = item.get_mut("to") {
                                    replace(v)
                                }
                            }
                        }
                        "less" | "trial" if a.len() > 1 => replace(&mut a[1]),
                        "defer" if !a.is_empty() => replace(&mut a[0]),
                        _ => {}
                    }
                    if a != old {
                        dest = format!("@learn/{prefix}/{}", json!(a))
                    }
                }
            }
            if dest != key && map.contains_key(&dest) {
                continue;
            }
            if dest != key || before != item {
                map.remove(&key);
                map.insert(dest, json!(item.to_string()));
            }
        }
    }
}

#[test]
fn moves_follow_each_profile_once_without_changing_prose() -> Result<()> {
    let t = tempfile::tempdir()?;
    let ctx = AppCtx::new(crate::ctx::AppDirs {
        config: Some(t.path().join("cfg")),
        cache: None,
    });
    let root = t.path();
    let org = json!({"paused":["a.md"],"context":{"a.md":"a.md"},"learning":{"@learn/default/[\"a.md\",\"kind\",\"task\"]":"{}","@learn/focus":"{\"project\":\"a.md\"}"},"decisions":{"decision/item/1":json!({"source":"a.md","title":"a.md","review":"2026-12-15","remind":true}).to_string()}});
    for who in ["owner", "guest"] {
        access(
            &ctx,
            root,
            who,
            Some(Request {
                vault: String::new(),
                section: "organizer".into(),
                before: None,
                mutation: None,
                after: org.clone(),
            }),
            false,
        )?;
    }
    fs::create_dir_all(root.join(".cortex"))?;
    fs::write(root.join("a.md"), "# Draft")?;
    *ctx.vault.0.lock().unwrap() = Some(root.to_path_buf());
    *ctx.db.0.lock().unwrap() = Some(cortex_core::db::Db::open(root)?);
    crate::commands::notes::rename_note(&ctx, "a.md".into(), "b.md".into(), None)?;
    crate::commands::notes::rename_note(&ctx, "b.md".into(), "new.md".into(), None)?;
    for who in ["owner", "guest", "owner"] {
        let state = access(&ctx, root, who, None, false)?;
        let o = &state["organizer"];
        assert_eq!(o["paused"][0], "new.md");
        assert_eq!(o["context"]["new.md"], "new.md");
        assert_eq!(
            o["learning"]["@learn/default/[\"new.md\",\"kind\",\"task\"]"],
            "{}"
        );
        let d: Value =
            serde_json::from_str(o["decisions"]["decision/item/1"].as_str().unwrap()).unwrap();
        assert_eq!(d["source"], "new.md");
        assert_eq!(d["title"], "a.md");
        assert_eq!(d["remind"], true);
        assert!(state.get("_moves").is_none());
    }
    Ok(())
}
