//! Explicit owner transfer between vault locations. Device and execution
//! permissions, pilot data and ownership receipts stay on the original device.
use super::*;

pub fn save(ctx: &AppCtx, dir: &Path, file: &Path) -> Result<()> {
    let path = std::env::current_dir()?.join(file);
    let parent = path.parent().ok_or_else(invalid)?.canonicalize()?;
    if parent.starts_with(dir.canonicalize()?) {
        return Err(AppError::Other(
            "Choose a private location outside the vault.".into(),
        ));
    }
    let profile = owner(ctx, dir, false)?;
    let mut out = tempfile::NamedTempFile::new_in(&parent)?;
    serde_json::to_writer(
        &mut out,
        &json!({"format":"cortex-owner-v1","profile":profile}),
    )
    .map_err(|_| invalid())?;
    out.as_file().sync_all()?;
    out.persist_noclobber(path).map_err(|e| e.error)?;
    Ok(())
}

pub fn restore(ctx: &AppCtx, dir: &Path, file: &Path) -> Result<()> {
    if !file.is_file() || file.metadata()?.len() > 4_100_000 {
        return Err(invalid());
    }
    let mut data: Value = serde_json::from_slice(&fs::read(file)?).map_err(|_| invalid())?;
    if data["format"] != "cortex-owner-v1" {
        return Err(invalid());
    }
    let profile = &mut data["profile"];
    for (key, value) in profile.as_object().ok_or_else(invalid)? {
        if !matches!(key.as_str(), "brief" | "organizer") {
            return Err(invalid());
        }
        check(key, value)?;
    }
    if let Some(brief) = profile.get_mut("brief") {
        brief["enabled"] = json!(false);
        brief["paused"] = json!(true);
    }
    if let Some(rows) = profile
        .get_mut("organizer")
        .and_then(|o| o.get_mut("decisions"))
        .and_then(Value::as_object_mut)
    {
        for (key, value) in rows {
            if key.starts_with("decision/item/") || key.starts_with("decision/conflict/") {
                let mut d: Value = serde_json::from_str(value.as_str().ok_or_else(invalid)?)
                    .map_err(|_| invalid())?;
                if !d.is_object() {
                    return Err(invalid());
                }
                if d["remind"] == true {
                    d["remind"] = json!(false);
                    *value = json!(d.to_string())
                }
            }
        }
    }
    let path = ctx
        .config_dir()?
        .join(format!("personal-{}.json", id(dir, "owner")?));
    let lock = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.with_extension("lock"))?;
    lock.lock()?;
    if path.try_exists()? {
        let existing: Value = serde_json::from_slice(&fs::read(&path)?).map_err(|_| invalid())?;
        if existing
            .as_object()
            .ok_or_else(invalid)?
            .iter()
            .any(|(key, v)| key != "_recent" && v != &json!({}))
        {
            return Err(AppError::Other(
                "The destination already has preferences. Nothing was replaced.".into(),
            ));
        }
        if let Some(tokens) = existing.get("_recent") {
            profile["_recent"] = tokens.clone()
        }
    }
    publish(&path, profile)?;
    Ok(())
}

#[test]
fn transfer_preserves_trials_without_granting_alerts_or_overwriting() -> Result<()> {
    let t = tempfile::tempdir()?;
    let ctx = AppCtx::new(crate::ctx::AppDirs {
        config: Some(t.path().join("cfg")),
        cache: None,
    });
    let vault = t.path().join("v1");
    fs::create_dir(&vault)?;
    let file = t.path().join("prefs.json");
    let profile = json!({"brief":{"enabled":true,"paused":false,"hidden":{"task":"2026-12-17"}},"organizer":{"learning":{"trial":"one"},"decisions":{"decision/item/1":"{\"remind\":true}"}}});
    publish(
        &ctx.config_dir()?
            .join(format!("personal-{}.json", id(&vault, "owner")?)),
        &profile,
    )?;
    assert!(save(&ctx, &vault, &vault.join("bad.json")).is_err());
    save(&ctx, &vault, &file)?;
    assert!(save(&ctx, &vault, &file).is_err());
    let moved = t.path().join("v2");
    fs::rename(&vault, &moved)?;
    restore(&ctx, &moved, &file)?;
    let recovered = owner(&ctx, &moved, false)?;
    assert_eq!(
        recovered["organizer"]["learning"],
        profile["organizer"]["learning"]
    );
    assert_eq!(recovered["brief"]["hidden"], profile["brief"]["hidden"]);
    assert_eq!(recovered["brief"]["enabled"], false);
    assert_eq!(
        recovered["organizer"]["decisions"]["decision/item/1"],
        "{\"remind\":false}"
    );
    assert!(restore(&ctx, &moved, &file).is_err());
    Ok(())
}
