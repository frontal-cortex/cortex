//! An append-only capture with an idempotency record outside the vault.
//! A retry after a lost response must never replace a newer journal body.
use crate::ctx::AppCtx;
use cortex_core::{
    error::{AppError, Result},
    note,
};
use serde::Deserialize;
use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
};
#[derive(Deserialize)]
pub struct Capture {
    vault: String,
    id: String,
    user: String,
    date: chrono::NaiveDate,
    time: String,
    text: String,
    folder: bool,
    due: Option<chrono::NaiveDate>,
    destination: Option<String>,
}
// Only journal appends attributable to this login can bypass the prompt
// when finishing a task. Keep hashes, never the text or a client-supplied user.
fn receipt(ctx: &AppCtx, principal: &str, path: &str) -> Result<PathBuf> {
    let id = crate::personal::id(&ctx.vault_path()?, &format!("{principal}\0{path}"))?;
    Ok(ctx
        .config_dir()?
        .join("capture-receipts")
        .join(format!("{id}.tasks")))
}
pub(super) fn task_edits(ctx: &AppCtx, principal: &str, path: &str) -> Option<(String, String)> {
    serde_json::from_slice(&fs::read(receipt(ctx, principal, path).ok()?).ok()?).ok()
}

pub fn append(ctx: &AppCtx, principal: &str, a: Capture) -> Result<String> {
    let root = ctx.vault_path()?;
    if root != PathBuf::from(&a.vault) {
        return Err(AppError::NoVault);
    }
    if a.id.len() != 32
        || !a.id.chars().all(|c| c.is_ascii_hexdigit())
        || !a
            .user
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
        || a.text.trim().is_empty()
        || a.text.len() > 65536
    {
        return Err(AppError::Other(
            "Invalid capture or capture over 64 KB".into(),
        ));
    }
    let time = chrono::NaiveTime::parse_from_str(&a.time, "%H:%M")
        .map_err(|_| AppError::Other("Invalid capture time".into()))?;
    let dir = ctx.config_dir()?.join("capture-receipts");
    fs::create_dir_all(&dir)?;
    let ticket = dir.join(
        git2::Oid::hash_object(
            git2::ObjectType::Blob,
            format!("{}:{}", a.vault, a.id).as_bytes(),
        )?
        .to_string(),
    );
    if ticket.try_exists()? {
        return Ok(fs::read_to_string(ticket)?);
    }
    let path = if a.folder {
        let folder = cortex_core::intelligence::capture_folder(&root)?;
        if a.destination.as_deref() != Some(&folder) {
            return Err(AppError::Other(
                "Inbox moved. Restore the original folder before retrying.".into(),
            ));
        }
        format!("{folder}/{}-{}.md", a.date, a.id)
    } else {
        let sub = if a.user.is_empty() {
            String::new()
        } else {
            format!("{}/", a.user)
        };
        format!("notes/journal/{sub}{}.md", a.date)
    };
    let mut abs = root.clone();
    for part in path.split('/') {
        abs.push(part);
        if abs.is_symlink() {
            return Err(AppError::Other(
                "Choose a capture folder without symlinks".into(),
            ));
        }
    }
    fs::create_dir_all(abs.parent().unwrap())?;
    let line = if let Some(due) = a.due {
        if a.folder
            || a.text.contains(['\r', '\n'])
            || a.text.contains("@due(")
            || a.text.contains("@completed(")
        {
            return Err(AppError::Other(
                "A deadline must be one journal line without date markers".into(),
            ));
        }
        format!("- [ ] {} @due({due})", a.text.trim())
    } else if a.folder {
        a.text.trim().to_owned()
    } else {
        format!("- {} {}", time.format("%H:%M"), a.text.trim())
    };
    let mut file = fs::OpenOptions::new()
        .read(true)
        .append(true)
        .create(true)
        .open(&abs)?;
    file.lock()?;
    if ticket.try_exists()? {
        return Ok(fs::read_to_string(ticket)?);
    }
    let mut raw = String::new();
    file.read_to_string(&mut raw)?;
    let intent = ticket.with_extension("pending");
    let digest =
        |data: &[u8]| git2::Oid::hash_object(git2::ObjectType::Blob, data).map(|id| id.to_string());
    let publish = |path: &std::path::Path, data: &[u8]| -> Result<()> {
        let mut f = tempfile::NamedTempFile::new_in(&dir)?;
        f.write_all(data)?;
        f.as_file().sync_all()?;
        f.persist_noclobber(path).map_err(|e| e.error)?;
        Ok(())
    };
    if intent.try_exists()? {
        let (offset, len, before, after): (usize, usize, String, String) =
            serde_json::from_slice(&fs::read(&intent)?)
                .map_err(|_| AppError::Other("Unreadable pending capture".into()))?;
        if let Some(bytes) = raw.as_bytes().get(offset..offset.saturating_add(len)) {
            if digest(bytes)? == after {
                publish(&ticket, path.as_bytes())?;
                let _ = fs::remove_file(intent);
                return Ok(path);
            }
        }
        if raw.len() != offset || digest(raw.as_bytes())? != before {
            return Err(AppError::Other(
                "Journal changed during an interrupted capture. Review the queued text.".into(),
            ));
        }
    }
    let payload = if raw.is_empty() {
        let title = if a.folder {
            a.text
                .lines()
                .next()
                .unwrap_or("")
                .chars()
                .take(80)
                .collect()
        } else {
            a.date.to_string()
        };
        let mut n = note::parse_note(&path, "")?;
        n.frontmatter.insert("title".into(), title.into());
        n.frontmatter
            .insert("created".into(), a.date.to_string().into());
        n.frontmatter.insert("type".into(), "note".into());
        n.body = format!("{line}\n");
        note::serialize_note(&n)?
    } else if a.folder {
        if note::parse_note(&path, &raw)?.body.trim() != line {
            return Err(AppError::Other("Inbox note already exists".into()));
        }
        String::new()
    } else {
        note::parse_note(&path, &raw)?;
        let prefix = if raw.ends_with('\n') { "" } else { "\n" };
        format!("{prefix}{line}\n")
    };
    if !intent.try_exists()? {
        let record = serde_json::json!([
            raw.len(),
            payload.len(),
            digest(raw.as_bytes())?,
            digest(payload.as_bytes())?
        ]);
        publish(&intent, record.to_string().as_bytes())?;
    }
    file.write_all(payload.as_bytes())?;
    file.sync_all()?;
    publish(&ticket, path.as_bytes())?;
    let _ = fs::remove_file(intent);
    if a.due.is_some() && principal != "paired" {
        // A missing receipt just falls back to the normal confirmation.
        let _ = (|| -> Result<()> {
            let before = digest(raw.as_bytes())?;
            // Start a new chain if the preceding capture has since been saved.
            let committed = git2::Repository::open(&root).ok().and_then(|repo| {
                repo.head()
                    .ok()?
                    .peel_to_tree()
                    .ok()?
                    .get_path(std::path::Path::new(&path))
                    .ok()
                    .map(|e| e.id().to_string())
            });
            let base = match task_edits(ctx, principal, &path) {
                Some((base, end)) if end == before && committed.as_ref() != Some(&before) => base,
                _ => before,
            };
            raw.push_str(&payload);
            crate::personal::publish(
                &receipt(ctx, principal, &path)?,
                &serde_json::json!([base, digest(raw.as_bytes())?]),
            )
        })();
    }
    drop(file);
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &abs, db);
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use crate::{
        ctx::{AppCtx, AppDirs},
        dispatch::dispatch,
    };
    use serde_json::json;

    #[test]
    fn dated_capture_is_a_single_commitment_even_after_a_lost_reply() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("vault");
        std::fs::create_dir(&root).unwrap();
        let ctx = AppCtx::new(AppDirs {
            config: Some(t.path().join("profile")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(root.clone());
        let request = json!({"vault":root,"id":"1234567890abcdef1234567890abcdef","user":"demo","date":"2026-12-14","time":"17:12","text":"Send the draft","folder":false,"due":"2026-12-15"});
        for _ in 0..2 {
            dispatch(&ctx, "append_capture", request.clone())
                .unwrap()
                .unwrap();
        }
        let brief = |at: &str| {
            dispatch(&ctx, "read_brief", json!({"at":at,"vault":root}))
                .unwrap()
                .unwrap()
        };
        assert_eq!(
            brief("2026-12-14")["upcoming"][0]["title"],
            "Send the draft"
        );
        let today = brief("2026-12-15");
        assert_eq!(today["queue"].as_array().unwrap().len(), 1);
        assert_eq!(today["queue"][0]["actionable"], true);
        assert_eq!(
            today["queue"][0]["path"],
            "notes/journal/demo/2026-12-14.md"
        );
        assert!(today["captures"].as_array().unwrap().is_empty());
    }
}
