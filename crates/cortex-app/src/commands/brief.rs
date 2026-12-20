//! Recompute at the viewer's local date. Scope and source data never come
//! from the client. A snapshot is an explicit, create-only action.
use crate::ctx::AppCtx;
use cortex_core::{
    error::{AppError, Result},
    intelligence::{self, Brief},
};
use std::{fs, io::Write, path::PathBuf};

#[derive(serde::Deserialize)]
pub struct Request {
    vault: String,
    at: chrono::NaiveDate,
}

fn root(ctx: &AppCtx, request: &Request) -> Result<PathBuf> {
    let root = ctx.vault_path()?;
    if root != PathBuf::from(&request.vault) {
        return Err(AppError::Other("The open vault changed".into()));
    }
    Ok(root)
}

pub fn read(ctx: &AppCtx, request: Request) -> Result<Brief> {
    let dir = root(ctx, &request)?;
    let b = intelligence::brief_while(&dir, request.at, || {
        ctx.vault.0.lock().unwrap().as_ref() == Some(&dir)
    })?;
    root(ctx, &request)?;
    Ok(b)
}

pub fn save(ctx: &AppCtx, request: Request) -> Result<String> {
    let dir = root(ctx, &request)?;
    let b = read(ctx, request)?;
    if b.skipped != 0 {
        return Err(AppError::Other(
            "Resolve unreadable sources before saving a weekly summary".into(),
        ));
    }
    let path = format!("notes/weekly-summary-{}.md", b.date);
    let content = b.snapshot();
    let guard = ctx.vault.0.lock().unwrap();
    if guard.as_ref() != Some(&dir) {
        return Err(AppError::NoVault);
    }
    let notes = dir.join("notes");
    fs::create_dir_all(&notes)?;
    if !fs::symlink_metadata(&notes)?.is_dir() {
        return Err(AppError::Other("Expected a regular notes directory".into()));
    }
    let abs = dir.join(&path);
    let mut file = tempfile::NamedTempFile::new_in(&notes)?;
    file.write_all(content.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist_noclobber(&abs).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            AppError::Other(format!(
                "{path} already exists. Your saved summary is unchanged."
            ))
        } else {
            e.error.into()
        }
    })?;
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&dir, &abs, db);
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ctx::AppDirs, dispatch::dispatch};
    use serde_json::json;

    #[test]
    fn read_resolve_and_save_without_overwriting() {
        let tmp = tempfile::tempdir().unwrap();
        let ctx = AppCtx::new(AppDirs::default());
        *ctx.vault.0.lock().unwrap() = Some(tmp.path().to_owned());
        let args = json!({"at":"2026-12-14","vault":tmp.path()});
        let run = |cmd| dispatch(&ctx, cmd, args.clone()).unwrap();
        let source = tmp.path().join("commitments.md");
        fs::write(&source, "- [ ] Call @due(2026-12-14)").unwrap();
        assert_eq!(run("read_brief").unwrap()["queue"][0]["title"], "Call");
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
        fs::write(&source, "- [x] Call @completed(2026-12-14)").unwrap();
        assert_eq!(run("read_brief").unwrap()["queue"], json!([]));
        let path = tmp
            .path()
            .join(run("save_weekly_summary").unwrap().as_str().unwrap());
        assert!(fs::read_to_string(&path).unwrap().contains("Completed (1)"));
        fs::write(&path, "An authored note").unwrap();
        assert!(run("save_weekly_summary").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "An authored note");
        *ctx.vault.0.lock().unwrap() = None;
        assert!(run("read_brief").is_err());
    }
}
