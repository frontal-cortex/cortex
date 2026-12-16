//! Shared read surface. The desktop owner alone can start network jobs or
//! approve unattended actions. Grants are scoped to this machine and vault.
pub mod schedule;
use crate::ctx::AppCtx;
use cortex_core::{
    error::{AppError, Result},
    git,
    intelligence::{
        actions::{self, Action, Rule},
        organizer, proposals, provider,
        retrieval::{self, Query},
    },
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, io::Write, path::PathBuf};

#[derive(Deserialize)]
pub struct Request<T> {
    vault: String,
    job: T,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Read {
    Inbox { offset: usize },
    Loops,
    Related { query: Query },
    Connections { query: Query },
    Maintenance { query: Query },
    History,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Local {
    Nightly {
        apply: bool,
    },
    Checkpoint,
    NeuralPermission {
        enabled: bool,
    },
    Neural {
        query: Query,
        connections: bool,
    },
    Analyze {
        request: provider::Request,
    },
    Research {
        request: provider::Research,
    },
    Preview {
        rules: Vec<Rule>,
    },
    Approve {
        rules: Vec<Rule>,
        fingerprint: String,
        mode: String,
    },
    Mode {
        mode: String,
    },
    Run,
    Revoke,
    Grants,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Review {
    Propose { actions: Vec<Action> },
    Checkpoint { actions: Vec<Action> },
    Undo { tip: String },
}
fn root(ctx: &AppCtx, vault: &str) -> Result<PathBuf> {
    let dir = ctx.vault_path()?;
    if dir != PathBuf::from(vault) {
        return Err(AppError::NoVault);
    }
    Ok(dir)
}
pub fn read(ctx: &AppCtx, r: Request<Read>) -> Result<Value> {
    let dir = root(ctx, &r.vault)?;
    let v = match r.job {
        Read::Loops => json!(organizer::loops(&dir)?),
        Read::Inbox { offset } => json!(organizer::inbox(&dir, offset, 25)?),
        Read::Related { query } => json!(retrieval::related(&dir, &query)?),
        Read::Connections { query } => json!(retrieval::connections(&dir, &query)?),
        Read::Maintenance { query } => json!(retrieval::maintain(&dir, &query)?),
        Read::History => json!(proposals::history(&git::open(&dir)?)?),
    };
    root(ctx, &r.vault)?;
    Ok(v)
}
fn policy_file(ctx: &AppCtx, dir: &std::path::Path) -> Result<PathBuf> {
    let id = git2::Oid::hash_object(
        git2::ObjectType::Blob,
        dir.canonicalize()?.to_string_lossy().as_bytes(),
    )?;
    Ok(ctx.config_dir()?.join(format!("organizer-{id}.json")))
}
fn policy(ctx: &AppCtx, dir: &std::path::Path) -> Result<Value> {
    let file = policy_file(ctx, dir)?;
    if !file.try_exists()? {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&fs::read(file)?)
        .map_err(|_| AppError::Other("Invalid organizer policy".into()))
}
/// A background reader may inspect linked decisions only while the owner
/// has enabled the Organizer on this machine.
pub fn enabled(ctx: &AppCtx, dir: &std::path::Path) -> bool {
    policy(ctx, dir).is_ok_and(|p| {
        matches!(
            p["mode"].as_str(),
            Some("observe" | "suggest" | "propose" | "automatic" | "autonomous")
        )
    })
}
fn store(file: &std::path::Path, value: Value) -> Result<Value> {
    let mut out = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
    out.write_all(value.to_string().as_bytes())?;
    out.as_file().sync_all()?;
    out.persist(file).map_err(|e| e.error)?;
    Ok(value)
}
pub(super) fn require_propose(ctx: &AppCtx) -> Result<()> {
    let dir = ctx.vault_path()?;
    if !matches!(
        policy(ctx, &dir)?["mode"].as_str(),
        Some("propose" | "automatic" | "autonomous")
    ) {
        return Err(AppError::Other(
            "Enable Propose on this desktop first".into(),
        ));
    }
    Ok(())
}
pub fn review(ctx: &AppCtx, r: Request<Review>) -> Result<Value> {
    let dir = root(ctx, &r.vault)?;
    require_propose(ctx)?;
    let receipt = match r.job {
        Review::Checkpoint { actions } => {
            let tip = actions::checkpoint(&dir, &actions)?;
            root(ctx, &r.vault)?;
            return Ok(json!({ "tip": tip }));
        }
        Review::Propose { actions } => actions::propose(&dir, &actions)?,
        Review::Undo { tip } => proposals::undo(&git::open(&dir)?, &tip)?,
    };
    root(ctx, &r.vault)?;
    Ok(json!(receipt))
}

fn validated_rules(dir: &std::path::Path, grant: &Value) -> Result<Vec<Rule>> {
    if grant["vault"] != json!(dir.canonicalize()?)
        || grant["scope"] != json!(cortex_core::intelligence::exclusion_revision(&dir)?)
        || grant["writer"]
            != json!(fs::read_to_string(
                git::open(&dir)?.path().join("cortex-writer")
            )?)
        || !matches!(grant["mode"].as_str(), Some("automatic" | "autonomous"))
    {
        return Err(AppError::Other("No approval for this vault".into()));
    }
    let rules: Vec<Rule> = serde_json::from_value(grant["rules"].clone())
        .map_err(|_| AppError::Other("Invalid approved rules".into()))?;
    Ok(rules)
}
pub fn local(ctx: &AppCtx, r: Request<Local>) -> Result<Value> {
    let dir = root(ctx, &r.vault)?;
    if let Local::Nightly { apply } = &r.job {
        return schedule::run_for(
            ctx,
            dir,
            chrono::NaiveTime::from_hms_opt(2, 0, 0).unwrap(),
            *apply,
            chrono::Local::now().naive_local(),
        );
    }
    let _job = (!matches!(
        &r.job,
        Local::Analyze { .. } | Local::Research { .. } | Local::Neural { .. }
    ))
    .then(|| ctx.organizer.lock().unwrap());
    let file = policy_file(ctx, &dir)?;
    let grants = || policy(ctx, &dir);
    let permit = file.with_extension("neural");
    let revoke_neural = || -> Result<()> {
        if permit.try_exists()? {
            fs::remove_file(&permit)?;
        }
        Ok(())
    };
    if matches!(
        &r.job,
        Local::Analyze { .. } | Local::Research { .. } | Local::Neural { .. }
    ) && !matches!(
        grants()?["mode"].as_str(),
        Some("suggest" | "propose" | "automatic" | "autonomous")
    ) {
        return Err(AppError::Other(
            "Enable suggestions on this desktop first".into(),
        ));
    }
    let v = match r.job {
        Local::Nightly { .. } => unreachable!(),
        Local::Checkpoint => schedule::status(ctx, &dir)?,
        Local::NeuralPermission { enabled } => {
            if enabled {
                let scope = cortex_core::intelligence::exclusion_revision(&dir)?;
                store(&permit, json!(scope))?;
            } else {
                revoke_neural()?;
            }
            Value::Null
        }
        Local::Neural {
            mut query,
            connections,
        } => {
            let expected = json!(cortex_core::intelligence::exclusion_revision(&dir)?).to_string();
            if fs::read_to_string(&permit).ok().as_deref() != Some(&expected) {
                return Err(AppError::Other(
                    "Re-enable neural search to approve the current scope".into(),
                ));
            }
            query.neural_permission = Some((permit, expected));
            query.neural = true;
            if connections {
                json!(retrieval::connections(&dir, &query)?)
            } else {
                json!(retrieval::related(&dir, &query)?)
            }
        }
        Local::Analyze { request } => json!(provider::analyze(&dir, request)?),
        Local::Research { request } => json!(provider::research(&dir, request)?),
        Local::Preview { rules } => json!(actions::dry_run(&dir, &rules)?),
        Local::Grants => {
            let g = grants()?;
            if g["rules"].is_array() {
                g
            } else {
                Value::Null
            }
        }
        Local::Mode { mode } => {
            if !matches!(mode.as_str(), "off" | "observe" | "suggest" | "propose") {
                return Err(AppError::Other("Invalid manual mode".into()));
            }
            if mode == "off" {
                revoke_neural()?;
            }
            store(&file, json!({"mode":mode}))?
        }
        Local::Revoke => {
            revoke_neural()?;
            if file.try_exists()? {
                fs::remove_file(file)?;
            }
            Value::Null
        }
        Local::Approve {
            rules,
            fingerprint,
            mode,
        } => {
            if !matches!(mode.as_str(), "automatic" | "autonomous")
                || (mode == "automatic" && rules.len() != 1)
                || actions::dry_run(&dir, &rules)?.fingerprint != fingerprint
            {
                return Err(AppError::Other(
                    "Run a fresh preview before approval".into(),
                ));
            }
            let repo = git::open(&dir)?;
            let marker = repo.path().join("cortex-writer");
            let nonce = tempfile::Builder::new()
                .rand_bytes(24)
                .tempfile_in(repo.path())?;
            let writer = nonce
                .path()
                .file_name()
                .unwrap()
                .to_string_lossy()
                .to_string();
            fs::write(marker, &writer)?;
            let grant = json!({"rules":rules,"mode":mode,"vault":dir.canonicalize()?,"writer":writer,"scope":cortex_core::intelligence::exclusion_revision(&dir)?});
            store(&file, grant)?
        }
        Local::Run => {
            let grant = grants()?;
            let rules = validated_rules(&dir, &grant)?;
            let preview = actions::dry_run(&dir, &rules)?;
            if preview.samples.is_empty() {
                Value::Null
            } else {
                let guard = ctx.vault.0.lock().unwrap();
                if guard.as_ref() != Some(&dir) || grants()? != grant {
                    return Err(AppError::NoVault);
                }
                let receipt = actions::automate(&dir, &rules, &preview.fingerprint)?;
                drop(guard);
                ctx.emit("brief://changed", ());
                json!(receipt)
            }
        }
    };
    root(ctx, &r.vault)?;
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ctx::AppDirs, dispatch};
    #[test]
    fn checkpoint_new_journal_requires_policy_and_separate_review() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("vault");
        fs::create_dir_all(dir.join("notes/journal")).unwrap();
        let repo = git::open_or_init(&dir).unwrap();
        fs::write(dir.join("notes/other.md"), "Before").unwrap();
        git::stage_all_and_commit(&repo, "Seed").unwrap();
        let previous = repo.head().unwrap().target().unwrap();
        let ctx = AppCtx::new(AppDirs {
            config: Some(t.path().join("config")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(dir.clone());
        let source = "notes/journal/2026-12-14.md";
        let original = "- [ ] Submit @due(2026-12-14)\n- 10:00 Unrelated entry\n";
        fs::write(dir.join(source), original).unwrap();
        fs::write(dir.join("notes/other.md"), "Still editing").unwrap();
        let b = cortex_core::intelligence::brief(&dir, "2026-12-14".parse().unwrap()).unwrap();
        let i = &b.queue[0];
        let review = |kind| {
            dispatch::dispatch(&ctx,"organize_review",json!({
            "vault":dir, "job":{"kind":kind, "actions":[{"kind":"complete","source":i.path,"revision":i.revision,"target":i.id,"date":b.date}]}
        })).unwrap()
        };
        assert!(review("checkpoint").is_err());
        dispatch::dispatch(
            &ctx,
            "organize_local",
            json!({"vault":dir,"job":{"kind":"mode","mode":"propose"}}),
        )
        .unwrap()
        .unwrap();
        assert!(review("propose").is_err());
        assert_eq!(repo.head().unwrap().target(), Some(previous));
        let result = review("checkpoint").unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(result["tip"], head.id().to_string());
        assert_eq!(head.parent_id(0).unwrap(), previous);
        assert_eq!(fs::read_to_string(dir.join(source)).unwrap(), original);
        assert_eq!(
            repo.status_file(std::path::Path::new("notes/other.md"))
                .unwrap(),
            git2::Status::WT_MODIFIED
        );
        assert!(review("checkpoint").is_err());
        let pending = review("propose").unwrap();
        assert_eq!(fs::read_to_string(dir.join(source)).unwrap(), original);
        proposals::apply(&repo, pending["branch"].as_str().unwrap()).unwrap();
        assert!(fs::read_to_string(dir.join(source))
            .unwrap()
            .contains("[x] Submit @due(2026-12-14) @completed(2026-12-14)"));
        assert_eq!(
            fs::read_to_string(dir.join("notes/other.md")).unwrap(),
            "Still editing"
        );
    }

    #[test]
    fn replay_and_owner_policy() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("vault");
        fs::create_dir_all(dir.join("notes/work")).unwrap();
        let repo = git::open_or_init(&dir).unwrap();
        fs::write(dir.join("notes/a.md"), "---\ntitle: Axum\n---").unwrap();
        fs::write(dir.join("notes/work/log.md"), "Axum").unwrap();
        git::stage_all_and_commit(&repo, "Seed").unwrap();
        let ctx = AppCtx::new(AppDirs {
            config: Some(t.path().join("config")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(dir.clone());
        let capture = json!({"vault":dir,"user":"","id":"1234567890abcdef1234567890abcdef","date":"2026-12-14","time":"19:02","text":"Ask Alex","folder":false});
        for _ in 0..2 {
            dispatch::dispatch(&ctx, "append_capture", capture.clone())
                .unwrap()
                .unwrap();
        }
        let body = fs::read_to_string(dir.join("notes/journal/2026-12-14.md")).unwrap();
        assert_eq!(body.matches("Ask Alex").count(), 1);
        // Simulate process death after the journal fsync, before the final
        // receipt was published. Replay must preserve later journal entries.
        let ticket = fs::read_dir(t.path().join("config/capture-receipts"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let digest = |data: &[u8]| {
            git2::Oid::hash_object(git2::ObjectType::Blob, data)
                .unwrap()
                .to_string()
        };
        fs::remove_file(&ticket).unwrap();
        fs::write(
            ticket.with_extension("pending"),
            json!([0, body.len(), digest(b""), digest(body.as_bytes())]).to_string(),
        )
        .unwrap();
        let journal = dir.join("notes/journal/2026-12-14.md");
        let later = format!("{body}- 19:03 Another entry\n");
        fs::write(&journal, &later).unwrap();
        dispatch::dispatch(&ctx, "append_capture", capture)
            .unwrap()
            .unwrap();
        assert_eq!(fs::read_to_string(journal).unwrap(), later);
        let local = |job: Value| {
            dispatch::dispatch(&ctx, "organize_local", json!({"vault":dir,"job":job})).unwrap()
        };
        let review = || {
            dispatch::dispatch(&ctx,"organize_review",json!({"vault":dir,"job":{"kind":"propose","actions":[{"kind":"starter","title":"Goals"}]}})).unwrap()
        };
        assert!(review().is_err());
        local(json!({"kind":"mode","mode":"observe"})).unwrap();
        assert!(review().is_err());
        local(json!({"kind":"mode","mode":"propose"})).unwrap();
        review().unwrap();
        let rules = json!([{"kind":"link","folder":"notes/work","from":"Axum","to":"notes/a.md","limit":1}]);
        let preview = local(json!({"kind":"preview","rules":rules})).unwrap();
        let approve = |fp: Value| {
            local(json!({"kind":"approve","mode":"automatic","rules":rules,"fingerprint":fp}))
        };
        assert!(approve(json!("stale")).is_err());
        approve(preview["fingerprint"].clone()).unwrap();
        assert!(!policy_file(&ctx, &dir).unwrap().starts_with(&dir));
        let exclusions = repo.path().join("info/cortex-exclusions");
        fs::create_dir_all(exclusions.parent().unwrap()).unwrap();
        fs::write(&exclusions, "notes/private").unwrap();
        assert!(local(json!({"kind":"run"})).is_err());
        fs::remove_file(exclusions).unwrap();
        fs::remove_file(repo.path().join("cortex-writer")).unwrap();
        assert!(local(json!({"kind":"run"})).is_err());
        approve(preview["fingerprint"].clone()).unwrap();
        local(json!({"kind":"mode","mode":"propose"})).unwrap();
        assert!(local(json!({"kind":"run"})).is_err());
        assert_eq!(
            fs::read_to_string(dir.join("notes/work/log.md")).unwrap(),
            "Axum"
        );
    }
}
