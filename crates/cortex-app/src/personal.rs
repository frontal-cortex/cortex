//! Host-owned personal settings. The authenticated principal is bound by the
//! transport, never deserialized from a request. No execution grants live here.
pub mod backup;
pub mod moves;
use crate::ctx::AppCtx;
use cortex_core::error::{AppError, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    vault: String,
    section: String,
    before: Option<Value>,
    mutation: Option<String>,
    after: Value,
}
fn invalid() -> AppError {
    AppError::Other("Invalid personal preferences".into())
}
pub fn id(root: &Path, principal: &str) -> Result<String> {
    Ok(git2::Oid::hash_object(
        git2::ObjectType::Blob,
        format!("{}\0{}", root.canonicalize()?.display(), principal).as_bytes(),
    )?
    .to_string())
}
pub fn publish(path: &Path, value: &Value) -> Result<()> {
    let mut out = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    out.write_all(value.to_string().as_bytes())?;
    out.as_file().sync_all()?;
    out.persist(path).map_err(|e| e.error)?;
    Ok(())
}
fn check(section: &str, v: &Value) -> Result<()> {
    if v.to_string().len() > 2_000_000 {
        return Err(invalid());
    }
    let strings = |a: &Value| {
        a.as_array()
            .is_some_and(|arr| arr.iter().all(Value::is_string))
    };
    for (key, val) in v.as_object().ok_or_else(invalid)? {
        let map = || {
            val.as_object()
                .is_some_and(|o| o.values().all(Value::is_string))
        };
        let valid = match (section, key.as_str()) {
            ("brief", "focus") => val.is_string(),
            ("brief", "rejected") => map(),
            ("brief", "deferrals") => val
                .as_object()
                .is_some_and(|o| o.values().all(Value::is_u64)),
            ("brief", "enabled" | "paused" | "extractDates" | "declinedDates")
            | ("organizer", "vectors") => val.is_boolean(),
            ("brief", "weekday") => val.as_u64().is_some_and(|n| n < 7),
            ("brief", "morning") => val
                .as_str()
                .is_some_and(|s| chrono::NaiveTime::parse_from_str(s, "%H:%M").is_ok()),
            ("brief", "lastMorning" | "lastWeekly" | "reviewed" | "lastRun")
            | ("organizer", "defaultFolder") => val.is_string(),
            ("brief", "muted" | "folders") | ("organizer", "paused") => strings(val),
            ("brief", "seen") => val.as_object().is_some_and(|o| {
                o.values()
                    .all(|a| strings(a) && a.as_array().unwrap().len() <= 3)
            }),
            ("brief" | "organizer", "hidden")
            | ("organizer", "context" | "learning" | "decisions") => map(),
            ("organizer", "interval") => val.as_u64().is_some_and(|n| (1..=365).contains(&n)),
            ("organizer", "filed") => val
                .as_object()
                .is_some_and(|o| o.values().all(Value::is_u64)),
            ("organizer", "feedback") => val.as_object().is_some_and(|o| {
                o.values().all(|row| {
                    ["accepted", "dismissed", "edited"]
                        .iter()
                        .all(|k| row[k].is_u64())
                })
            }),
            _ => false,
        };
        if !valid {
            return Err(invalid());
        }
    }
    Ok(())
}
fn merge(live: &mut Value, old: &Value, new: &Value, field: &str) {
    if old == new {
        return;
    }
    if let Some(obj) = new.as_object() {
        if !live.is_object() {
            *live = json!({});
        }
        if let Some(previous) = old.as_object() {
            for k in previous.keys().filter(|k| !obj.contains_key(*k)) {
                if live[k] == old[k] {
                    live.as_object_mut().unwrap().remove(k);
                }
            }
        }
        for (k, v) in obj {
            if old[k] != *v {
                // Each decision is an opaque record. Keep a concurrent edit
                // for explicit review, but never resurrect a deleted record.
                if field == "decisions" && live[k] != old[k] && live[k] != *v {
                    if let Some(id) = k.strip_prefix("decision/item/") {
                        if !live[k].is_null() {
                            if let Ok(hash) = git2::Oid::hash_object(
                                git2::ObjectType::Blob,
                                v.to_string().as_bytes(),
                            ) {
                                live[format!("decision/conflict/{id}/{hash}")] = v.clone();
                            }
                        }
                        continue;
                    }
                }
                if field == "feedback" && v.is_object() && !live[k].is_object() {
                    live[k] = json!({"accepted":0,"edited":0,"dismissed":0});
                }
                merge(
                    &mut live[k],
                    &old[k],
                    v,
                    if field.is_empty() { k } else { field },
                );
            }
        }
    } else if field == "seen" && new.is_array() {
        let mut ids = live.as_array().cloned().unwrap_or_default();
        for v in new.as_array().unwrap() {
            if ids.len() < 3 && !ids.contains(v) {
                ids.push(v.clone());
            }
        }
        *live = Value::Array(ids);
    } else if matches!(field, "feedback" | "filed") && new.is_u64() {
        let delta = new
            .as_u64()
            .unwrap()
            .saturating_sub(old.as_u64().unwrap_or(0));
        *live = json!(live.as_u64().unwrap_or(0).saturating_add(delta));
    } else if matches!(field, "paused" | "muted" | "folders") && new.is_array() && old.is_array() {
        let mut entries = live.as_array().cloned().unwrap_or_default();
        let before = old.as_array().unwrap();
        let after = new.as_array().unwrap();
        entries.retain(|v| !before.contains(v) || after.contains(v));
        for v in after {
            if !before.contains(v) && !entries.contains(v) {
                entries.push(v.clone());
            }
        }
        *live = json!(entries);
    } else {
        *live = new.clone();
    }
}
fn access(
    ctx: &AppCtx,
    dir: &Path,
    principal: &str,
    request: Option<Request>,
    reset: bool,
) -> Result<Value> {
    let path = ctx
        .config_dir()?
        .join(format!("personal-{}.json", id(dir, principal)?));
    let lock = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.with_extension("lock"))?;
    lock.lock()?;
    let mut state = if path.try_exists()? {
        serde_json::from_slice::<Value>(&fs::read(&path)?).map_err(|_| invalid())?
    } else {
        json!({})
    };
    let prior = state.clone();

    if reset {
        state = json!({"brief":{},"organizer":{},"_recent":state["_recent"]});
    }
    let result = if let Some(r) = request {
        if !matches!(r.section.as_str(), "brief" | "organizer") {
            return Err(invalid());
        }
        check(&r.section, &r.after)?;
        if r.section == "organizer" {
            moves::register(ctx, dir, principal)?;
        }
        let replay = if let Some(token) = r.mutation {
            if token.len() != 32 || !token.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(invalid());
            }
            let mut ids = state["_recent"].as_array().cloned().unwrap_or_default();
            let found = ids.contains(&json!(token));
            if !found {
                ids.push(json!(token));
                if ids.len() > 1024 {
                    ids.remove(0);
                }
                state["_recent"] = Value::Array(ids);
            }
            found
        } else {
            false
        };
        let current = &mut state[&r.section];
        if current.is_null() {
            *current = r.after;
        } else if let Some(before) = r.before.filter(|_| !replay) {
            check(&r.section, &before)?;
            merge(current, &before, &r.after, "");
        }
        check(&r.section, current)?;
        current.clone()
    } else {
        let mut export = state.clone();
        export.as_object_mut().unwrap().remove("_recent");

        export
    };
    if prior != state {
        publish(&path, &state)?;
        drop(lock);
        ctx.emit("personal://changed", ());
    }
    Ok(result)
}
pub fn owner(ctx: &AppCtx, dir: &Path, reset: bool) -> Result<Value> {
    access(ctx, dir, "owner", None, reset)
}
pub fn sync(ctx: &AppCtx, principal: &str, r: Request) -> Result<Value> {
    let dir = ctx.vault_path()?;
    if dir != Path::new(&r.vault) {
        return Err(AppError::NoVault);
    }
    access(ctx, &dir, principal, Some(r), false)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_merges_and_budget() {
        let t = tempfile::tempdir().unwrap();
        let ctx = AppCtx::new(crate::ctx::AppDirs {
            config: Some(t.path().join("cfg")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(t.path().to_owned());
        let push = |who: &str, before, after| {
            sync(
                &ctx,
                who,
                Request {
                    vault: t.path().display().to_string(),
                    section: "brief".into(),
                    before,
                    mutation: None,
                    after,
                },
            )
        };
        let empty = json!({"hidden":{},"seen":{}});
        push("owner", None, empty.clone()).unwrap();
        push(
            "owner",
            Some(empty.clone()),
            json!({"hidden":{"a":"dismissed"},"seen":{"today":["a","b"]}}),
        )
        .unwrap();
        let both = push(
            "owner",
            Some(empty.clone()),
            json!({"hidden":{"b":"dismissed"},"seen":{"today":["c","d"]}}),
        )
        .unwrap();
        assert_eq!(both["hidden"]["a"], "dismissed");
        assert_eq!(both["seen"]["today"], json!(["a", "b", "c"]));
        assert_eq!(push("member", None, empty.clone()).unwrap(), empty);
        assert!(push("owner", None, json!({"mode":"automatic"})).is_err());
        let row = json!({"feedback":{"task":{"accepted":1,"edited":0,"dismissed":0}}});
        for _ in 0..2 {
            let result = sync(
                &ctx,
                "owner",
                Request {
                    vault: t.path().display().to_string(),
                    section: "organizer".into(),
                    before: Some(json!({"feedback":{}})),
                    after: row.clone(),
                    mutation: Some("a".repeat(32)),
                },
            )
            .unwrap();
            assert_eq!(result, row);
        }
        let mut reset = json!({});
        merge(
            &mut reset,
            &row,
            &json!({"feedback":{"task":{"accepted":2,"edited":0,"dismissed":0}}}),
            "",
        );
        assert_eq!(reset, row);
        let mut counts = json!({"task":{"accepted":1}});
        merge(
            &mut counts,
            &json!({}),
            &json!({"task":{"accepted":1}}),
            "feedback",
        );
        assert_eq!(counts["task"]["accepted"], 2);
    }
}

#[cfg(test)]
mod daily_tests {
    use super::*;
    #[test]
    fn offline_decision_edit_keeps_the_outcome_and_one_alternate() {
        let old = json!({"decision/item/a":"first"});
        let edit = json!({"decision/item/a":"renamed"});
        let mut live = json!({"decision/item/a":"helped"});
        for _ in 0..2 {
            merge(&mut live, &old, &edit, "decisions");
        }
        assert_eq!(live["decision/item/a"], "helped");
        assert_eq!(live.as_object().unwrap().len(), 2);
        assert!(live
            .as_object()
            .unwrap()
            .iter()
            .any(|(k, v)| k.starts_with("decision/conflict/a/") && v == "renamed"));
        let mut deleted = json!({});
        merge(&mut deleted, &old, &edit, "decisions");
        assert_eq!(deleted, json!({}));
    }
    #[test]
    fn concurrent_organizer_clients_keep_private_decisions_separate_from_hides() {
        let temp = tempfile::tempdir().unwrap();
        let ctx = AppCtx::new(crate::ctx::AppDirs {
            config: Some(temp.path().join("cfg")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(temp.path().to_owned());
        let push = |principal: &str, before, after| {
            sync(
                &ctx,
                principal,
                Request {
                    vault: temp.path().display().to_string(),
                    section: "organizer".to_string(),
                    before,
                    after,
                    mutation: None,
                },
            )
            .unwrap()
        };
        let empty = json!({"hidden":{},"learning":{},"decisions":{}});
        push("one", None, empty.clone());
        let first = push(
            "one",
            Some(empty.clone()),
            json!({"hidden":{"item":"dismissed"},"learning":{"evt":"1"},"decisions":{"decision/a":"draft"}}),
        );
        push(
            "one",
            Some(empty.clone()),
            json!({"hidden":{},"learning":{},"decisions":{"decision/b":"later"}}),
        );
        let cleared = push(
            "one",
            Some(first),
            json!({"hidden":{},"learning":{},"decisions":{"decision/a":"draft"}}),
        );
        assert_eq!(
            cleared["decisions"],
            json!({"decision/a":"draft","decision/b":"later"})
        );
        assert_eq!(cleared["learning"], json!({}));
        assert_eq!(push("two", None, empty.clone()), empty);
    }
}
