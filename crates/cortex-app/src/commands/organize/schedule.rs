//! Shared slot ledger for the desktop, a headless server and scheduled CLI.
//! Store counts and input fingerprints, never note text or model responses.
use super::*;
use crate::{
    ctx::{AppDirs, APP_IDENTIFIER},
    lock::WriterLock,
    personal,
};
use chrono::{NaiveDateTime, NaiveTime};
use std::path::Path;

fn ledger(ctx: &AppCtx, dir: &Path) -> Result<PathBuf> {
    Ok(ctx
        .config_dir()?
        .join(format!("schedule-{}.json", personal::id(dir, "owner")?)))
}
fn load(path: &Path) -> Result<Value> {
    if !path.try_exists()? {
        return Ok(json!({}));
    }
    serde_json::from_slice(&fs::read(path)?)
        .map_err(|_| AppError::Other("Invalid organizer checkpoint".into()))
}
pub fn once(root: &Path, time: NaiveTime, apply: bool) -> Result<Value> {
    let ctx = AppCtx::new(AppDirs::for_identifier(APP_IDENTIFIER));
    let dir = root.canonicalize()?;
    if dir.join(".brain").is_symlink() {
        return Err(AppError::Other("Unsafe cache directory".into()));
    }
    *ctx.writer.lock().unwrap() = Some(WriterLock::acquire(&dir, "cortex schedule")?);
    *ctx.vault.0.lock().unwrap() = Some(dir);
    run(&ctx, time, apply, chrono::Local::now().naive_local())
}
pub fn run(ctx: &AppCtx, time: NaiveTime, apply: bool, now: NaiveDateTime) -> Result<Value> {
    let dir = ctx.vault_path()?;
    run_for(ctx, dir, time, apply, now)
}
pub(super) fn run_for(
    ctx: &AppCtx,
    dir: PathBuf,
    time: NaiveTime,
    apply: bool,
    now: NaiveDateTime,
) -> Result<Value> {
    if ctx.vault_path()? != dir {
        return Err(AppError::NoVault);
    }
    let slot = (now.date() - chrono::Duration::days(i64::from(now.time() < time))).to_string();
    let path = ledger(ctx, &dir)?;
    let lease = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.with_extension("lock"))?;
    lease.lock()?;
    let mut state = load(&path)?;
    let scope = cortex_core::intelligence::exclusion_revision(&dir)?;
    let changed_scope = state["scope"] != scope;
    let due = changed_scope || state["slot"].as_str().is_none_or(|s| s < slot.as_str());
    if due {
        let prefs = personal::owner(ctx, &dir, false)?;
        let p = &prefs["organizer"];
        let page = organizer::inbox(&dir, 0, 1)?;
        if page.skipped > 0 {
            return Err(AppError::Other(
                "Unreadable organizer sources. Will retry.".into(),
            ));
        }
        let mut revisions = json!({});
        let mut changed = Vec::new();
        for source in page.sources {
            let key =
                git2::Oid::hash_object(git2::ObjectType::Blob, source.path.as_bytes())?.to_string();
            if !changed_scope && state["revisions"][&key] == source.revision {
                revisions[&key] = json!(source.revision);
            } else if changed.len() < 40 {
                revisions[&key] = json!(source.revision);
                changed.push(source.path);
            }
        }
        let query = Query {
            changed: changed.clone(),
            at: Some(now.date()),
            vectors: p["vectors"].as_bool().unwrap_or(false),
            interval: p["interval"].as_u64().unwrap_or(14) as u32,
            context: p["context"]
                .as_object()
                .into_iter()
                .flat_map(|m| m.values())
                .filter_map(Value::as_str)
                .map(String::from)
                .collect(),
            paused: serde_json::from_value(p["paused"].clone()).unwrap_or_default(),
            ..Default::default()
        };
        let count = if changed.is_empty() {
            0
        } else {
            retrieval::connections(&dir, &query)?.len()
        };
        let report = retrieval::maintain(&dir, &query)?;
        if ctx.vault_path()? != dir || scope != cortex_core::intelligence::exclusion_revision(&dir)?
        {
            return Err(AppError::NoVault);
        }
        state["scope"] = json!(scope);
        state["revisions"] = revisions;
        state["slot"] = json!(slot);
        state["summary"] = json!({"slot":slot,"changed":changed.len(),"connections":count,"findings":report.findings.len()});
        // Only the owner may retrieve these paths, rechecked before display.
        if changed_scope || !changed.is_empty() {
            state["paths"] = json!(changed);
        }
        personal::publish(&path, &state)?;
    }
    let mut applied = false;
    if apply && state["applied"].as_str().is_none_or(|s| s < slot.as_str()) {
        let _guard = ctx.organizer.lock().unwrap();
        if ctx.vault_path()? != dir || ctx.writer.lock().unwrap().is_none() {
            return Err(AppError::NoVault);
        }
        let grant = policy(ctx, &dir)?;
        let rules = validated_rules(&dir, &grant)?;
        let repo = git::open(&dir)?;
        if let Some(tip) = state["pending"]["tip"].as_str() {
            let id = git2::Oid::from_str(tip)?;
            let head = repo.head()?.peel_to_commit()?.id();
            if head != id && !repo.graph_descendant_of(head, id)? {
                if state["pending"]["writer"] != grant["writer"] {
                    return Err(AppError::Other(
                        "Interrupted run needs manual review after a change of approval".into(),
                    ));
                }
                proposals::apply(&repo, &format!("{}{tip}", proposals::PREFIX))?;
            }
            applied = true;
        } else {
            let preview = actions::dry_run(&dir, &rules)?;
            if !preview.samples.is_empty() {
                let receipt = actions::plan_rules(&dir, &rules, &preview.fingerprint)?;
                // Persist the precise commit before checkout. After a crash we
                // reconcile this commit instead of selecting another batch.
                state["pending"] = json!({"tip":receipt.tip,"writer":grant["writer"]});
                personal::publish(&path, &state)?;
                proposals::apply(&repo, &receipt.branch)?;
                applied = true;
            }
        }
        state["pending"] = Value::Null;
        state["applied"] = json!(slot);
        personal::publish(&path, &state)?;
        if applied {
            ctx.emit("brief://changed", ());
        }
    }
    Ok(json!({"ran":due,"applied":applied,"summary":state["summary"]}))
}
pub(super) fn status(ctx: &AppCtx, dir: &Path) -> Result<Value> {
    let state = load(&ledger(ctx, dir)?)?;
    if state["scope"] != cortex_core::intelligence::exclusion_revision(dir)? {
        return Ok(Value::Null);
    }
    Ok(json!({"summary":state["summary"],"paths":state["paths"]}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn headless_slots_survive_restart_and_apply_at_most_one_batch() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("vault");
        fs::create_dir_all(dir.join("notes/work")).unwrap();
        let repo = git::open_or_init(&dir).unwrap();
        fs::write(dir.join("notes/topic.md"), "---\ntitle: Axum\n---\n").unwrap();
        for p in ["a", "b"] {
            fs::write(dir.join(format!("notes/work/{p}.md")), "Axum").unwrap();
        }
        git::stage_all_and_commit(&repo, "Seed").unwrap();
        let open = || {
            let ctx = AppCtx::new(AppDirs {
                config: Some(t.path().join("config")),
                cache: None,
            });
            *ctx.vault.0.lock().unwrap() = Some(dir.clone());
            *ctx.writer.lock().unwrap() = Some(WriterLock::acquire(&dir, "test").unwrap());
            ctx
        };
        let ctx = open();
        let time = NaiveTime::from_hms_opt(2, 0, 0).unwrap();
        let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 14)
            .unwrap()
            .and_hms_opt(1, 59, 0)
            .unwrap();
        assert!(run_for(&ctx, dir.join("other"), time, true, now).is_err());
        assert_eq!(
            run(&ctx, time, false, now).unwrap()["summary"]["slot"],
            "2026-12-13"
        );
        assert!(run(&ctx, time, true, now).is_err());
        let local = |job| {
            super::super::local(
                &ctx,
                Request {
                    vault: dir.display().to_string(),
                    job,
                },
            )
            .unwrap()
        };
        let rules = vec![Rule {
            kind: "link".into(),
            folder: "notes/work".into(),
            from: "Axum".into(),
            to: "notes/topic.md".into(),
            limit: 1,
        }];
        let preview = actions::dry_run(&dir, &rules).unwrap();
        local(Local::Approve {
            rules,
            fingerprint: preview.fingerprint,
            mode: "automatic".into(),
        });
        assert_eq!(run(&ctx, time, true, now).unwrap()["applied"], true);
        let path = ledger(&ctx, &dir).unwrap();
        let mut state = load(&path).unwrap();
        state["applied"] = Value::Null;
        state["pending"] = json!({"tip":repo.head().unwrap().target().unwrap().to_string()});
        personal::publish(&path, &state).unwrap();
        drop(ctx);
        let ctx = open();
        run(&ctx, time, true, now).unwrap();
        assert_eq!(run(&ctx, time, true, now).unwrap()["ran"], false);
        assert_eq!(
            fs::read_to_string(dir.join("notes/work/b.md")).unwrap(),
            "Axum"
        );
        let later = now + chrono::Duration::minutes(1);
        assert_eq!(run(&ctx, time, true, later).unwrap()["applied"], true);
        assert_eq!(
            fs::read_to_string(dir.join("notes/work/b.md")).unwrap(),
            "[[Axum]]"
        );
    }
}
