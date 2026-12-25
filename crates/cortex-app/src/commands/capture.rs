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
    /// Append to this existing note instead of today's journal ("add to
    /// Project Atlas: …").
    #[serde(default)]
    note: Option<String>,
}

/// A note named by a capture must be an ordinary Markdown file inside the
/// vault: no absolute paths, no climbing out, nothing hidden.
fn named(note: &str) -> Result<&str> {
    let plain = note.ends_with(".md")
        && !note.contains('\\')
        && note.split('/').all(|part| !part.is_empty() && !part.starts_with('.'));
    plain.then_some(note).ok_or_else(|| AppError::Other("That note cannot take a capture.".into()))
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

/// The exact text a capture adds, so taking it back can find it again.
fn line(a: &Capture, time: chrono::NaiveTime) -> Result<String> {
    Ok(if let Some(due) = a.due {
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
    } else if a.note.is_some() {
        if a.folder || a.text.contains(['\r', '\n']) {
            return Err(AppError::Other("A line added to a note must be one line".into()));
        }
        format!("- {}", a.text.trim())
    } else if a.folder {
        a.text.trim().to_owned()
    } else {
        format!("- {} {}", time.format("%H:%M"), a.text.trim())
    })
}

/// Take back a capture this device just made: the one-word undo for something
/// misheard. Only the exact line is removed, and only while it is still there
/// unedited; anything else is left for the user to fix by hand. The
/// delivery ticket stays, so a late retry of the capture cannot bring it back.
pub fn retract(ctx: &AppCtx, a: Capture) -> Result<String> {
    use std::io::{Seek, SeekFrom};
    let root = ctx.vault_path()?;
    if root != PathBuf::from(&a.vault)
        || a.id.len() != 32
        || !a.id.chars().all(|c| c.is_ascii_hexdigit())
    {
        return Err(AppError::NoVault);
    }
    let time = chrono::NaiveTime::parse_from_str(&a.time, "%H:%M")
        .map_err(|_| AppError::Other("Invalid capture time".into()))?;
    let dir = ctx.config_dir()?.join("capture-receipts");
    let ticket = dir.join(
        git2::Oid::hash_object(
            git2::ObjectType::Blob,
            format!("{}:{}", a.vault, a.id).as_bytes(),
        )?
        .to_string(),
    );
    let gone = ticket.with_extension("retracted");
    let Ok(path) = fs::read_to_string(&ticket) else {
        return Err(AppError::Other("That capture was not saved from this device.".into()));
    };
    if gone.try_exists()? {
        return Ok(path);
    }
    let changed = || AppError::Other("The note changed since. Open it to edit the capture.".into());
    let mut abs = root.clone();
    for part in path.split('/') {
        abs.push(part);
        if abs.is_symlink() {
            return Err(changed());
        }
    }
    let wanted = line(&a, time)?;
    // Only the line this ticket wrote. A ticket from before this check has no
    // record and is taken at its word, as it always was.
    if let Ok(written) = fs::read_to_string(ticket.with_extension("line")) {
        let asked = git2::Oid::hash_object(git2::ObjectType::Blob, wanted.as_bytes())?.to_string();
        if written.trim() != asked {
            return Err(AppError::Other("That capture was not saved from this device.".into()));
        }
    }
    let mut file = fs::OpenOptions::new().read(true).write(true).open(&abs).map_err(|_| changed())?;
    file.lock()?;
    let mut raw = String::new();
    file.read_to_string(&mut raw)?;
    if a.folder {
        // A capture saved as its own note is removed only while the note is
        // still nothing but that capture.
        if note::parse_note(&path, &raw)?.body.trim() != wanted {
            return Err(changed());
        }
        drop(file);
        // To the trash, like any deleted note, so even this can be restored.
        crate::commands::trash::move_to_trash(&root, &path)?;
    } else {
        let mut spans = Vec::new();
        let mut at = 0;
        for piece in raw.split_inclusive('\n') {
            if piece.trim_end_matches(['\r', '\n']) == wanted {
                spans.push(at..at + piece.len());
            }
            at += piece.len();
        }
        // The same words captured twice leave identical lines; taking the
        // later one back is what "undo" means, and the note reads the same
        // whichever goes.
        let Some(span) = spans.last() else { return Err(changed()) };
        let mut next = raw.clone();
        next.replace_range(span.clone(), "");
        note::parse_note(&path, &next)?;
        // In place, under the lock: an appender waiting on this file must
        // find the same file when its turn comes. The rest of the note is
        // moved up over the line and only then is the file shortened, so a
        // crash part-way leaves repeated text at the end, never a lost note.
        file.seek(SeekFrom::Start(span.start as u64))?;
        file.write_all(&raw.as_bytes()[span.end..])?;
        file.set_len(next.len() as u64)?;
        file.sync_all()?;
        drop(file);
    }
    let mut mark = tempfile::NamedTempFile::new_in(&dir)?;
    mark.write_all(b"1")?;
    let _ = mark.persist(&gone);
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        if a.folder {
            let _ = db.remove_note(&path);
        } else {
            let _ = cortex_core::index::index_file(&root, &abs, db);
        }
    }
    Ok(path)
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
    let path = if let Some(note) = a.note.as_deref() {
        // A paired device captures to the journal only.
        if principal == "paired" || a.due.is_some() {
            return Err(AppError::Other("That note cannot take a capture.".into()));
        }
        named(note)?.to_owned()
    } else if a.folder {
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
    if a.note.is_some() && !abs.is_file() {
        return Err(AppError::Other("That note is not there any more.".into()));
    }
    fs::create_dir_all(abs.parent().unwrap())?;
    let line = line(&a, time)?;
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
    // What this ticket may later take back: the hash of the line it wrote, so
    // a retraction cannot name some other line of the note.
    let mark = ticket.with_extension("line");
    if !mark.try_exists()? {
        fs::write(&mark, digest(line.as_bytes())?)?;
    }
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
    let payload = if raw.is_empty() && a.note.is_some() {
        return Err(AppError::Other("That note is empty. Open it to write in it.".into()));
    } else if raw.is_empty() {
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

    #[test]
    fn a_capture_is_taken_back_only_while_it_is_untouched() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("vault");
        std::fs::create_dir(&root).unwrap();
        let ctx = AppCtx::new(AppDirs {
            config: Some(t.path().join("profile")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(root.clone());
        let capture = |id: &str, text: &str, due: Option<&str>| json!({"vault":root,"id":id,"user":"","date":"2026-12-14","time":"09:30","text":text,"folder":false,"due":due});
        let run = |name: &str, args: &serde_json::Value| dispatch(&ctx, name, args.clone()).unwrap();
        let journal = root.join("notes/journal/2026-12-14.md");
        let first = capture("00000000000000000000000000000001", "Call the dentist", None);
        let task = capture("00000000000000000000000000000002", "Send the draft", Some("2026-12-15"));
        let later = capture("00000000000000000000000000000003", "A later thought", None);
        for c in [&first, &task, &later] {
            run("append_capture", c).unwrap();
        }
        // Undo the middle one: its neighbours are untouched, byte for byte.
        run("retract_capture", &task).unwrap();
        let body = std::fs::read_to_string(&journal).unwrap();
        assert!(body.ends_with("- 09:30 Call the dentist\n- 09:30 A later thought\n"), "{body}");
        // Undo twice, or a late retry of the capture, changes nothing more.
        run("retract_capture", &task).unwrap();
        run("append_capture", &task).unwrap();
        assert_eq!(std::fs::read_to_string(&journal).unwrap(), body);
        // An edited line is no longer ours to remove.
        std::fs::write(&journal, body.replace("Call the dentist", "Call the dentist at 4")).unwrap();
        assert!(run("retract_capture", &first).unwrap_err().to_string().contains("changed"));
        // The same words captured twice at the same minute: undo takes one back, once.
        let twin = capture("00000000000000000000000000000004", "A later thought", None);
        run("append_capture", &twin).unwrap();
        run("retract_capture", &twin).unwrap();
        run("retract_capture", &twin).unwrap();
        assert_eq!(std::fs::read_to_string(&journal).unwrap().matches("A later thought").count(), 1);
        // Something never captured here cannot be removed by guessing an id.
        let stranger = capture("00000000000000000000000000000009", "Call the dentist at 4", None);
        assert!(run("retract_capture", &stranger).is_err());
        assert!(std::fs::read_to_string(&journal).unwrap().contains("Call the dentist at 4"));
    }

    #[test]
    fn a_line_is_added_to_a_named_note_and_taken_back() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("vault");
        std::fs::create_dir_all(root.join("notes")).unwrap();
        let ctx = AppCtx::new(AppDirs {
            config: Some(t.path().join("profile")),
            cache: None,
        });
        *ctx.vault.0.lock().unwrap() = Some(root.clone());
        let atlas = root.join("notes/atlas.md");
        let before = "---\ntitle: Project Atlas\n---\nKick-off went well.\n";
        std::fs::write(&atlas, before).unwrap();
        let to = |id: &str, note: &str, text: &str| json!({"vault":root,"id":id,"user":"","date":"2026-12-14","time":"09:30","text":text,"folder":false,"due":null,"note":note});
        let run = |name: &str, args: &serde_json::Value| dispatch(&ctx, name, args.clone()).unwrap();
        let line = to("00000000000000000000000000000011", "notes/atlas.md", "Call the supplier");
        run("append_capture", &line).unwrap();
        assert_eq!(std::fs::read_to_string(&atlas).unwrap(), format!("{before}- Call the supplier\n"));
        // A retry adds nothing; undo restores the note byte for byte.
        run("append_capture", &line).unwrap();
        // The id alone takes nothing back: the words must be the ones it wrote.
        let other = to("00000000000000000000000000000011", "notes/atlas.md", "Kick-off went well.");
        assert!(run("retract_capture", &other).is_err());
        assert_eq!(std::fs::read_to_string(&atlas).unwrap(), format!("{before}- Call the supplier\n"));
        run("retract_capture", &line).unwrap();
        assert_eq!(std::fs::read_to_string(&atlas).unwrap(), before);
        // Only an existing Markdown note inside the vault can be named.
        std::fs::write(t.path().join("outside.md"), "x").unwrap();
        for (id, note) in [
            ("00000000000000000000000000000012", "../outside.md"),
            ("00000000000000000000000000000013", "notes/missing.md"),
            ("00000000000000000000000000000014", "/etc/hosts.md"),
            ("00000000000000000000000000000015", ".cortex/settings.yaml"),
            ("00000000000000000000000000000016", "notes/.hidden.md"),
        ] {
            assert!(run("append_capture", &to(id, note, "x")).is_err(), "{note}");
        }
        assert_eq!(std::fs::read_to_string(t.path().join("outside.md")).unwrap(), "x");
        assert!(!root.join("notes/missing.md").exists());
    }
}
