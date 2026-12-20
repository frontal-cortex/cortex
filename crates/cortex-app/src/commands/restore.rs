//! Restores keep the exact saved bytes recoverable, even with auto-commit off.
use crate::ctx::AppCtx;
use cortex_core::{
    error::{AppError, Result},
    git,
    note::{self, Note},
};
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};

fn err(s: &str) -> AppError {
    AppError::Other(s.into())
}
fn target(root: &Path, path: &str) -> Result<PathBuf> {
    let mut p = root.to_owned();
    if !path.ends_with(".md") {
        return Err(err("Select a Markdown note."));
    }
    for c in Path::new(path).components() {
        let Component::Normal(name) = c else {
            return Err(err("Invalid note path"));
        };
        if name.to_string_lossy().starts_with('.') {
            return Err(err("Invalid note path"));
        }
        p.push(name);
        if p.symlink_metadata()?.is_symlink() {
            return Err(err("Cannot restore through a link."));
        }
    }
    Ok(p)
}
fn digest(data: &[u8]) -> Result<String> {
    Ok(git2::Oid::hash_object(git2::ObjectType::Blob, data)?.to_string())
}
pub fn revision(ctx: &AppCtx, path: &str) -> Result<String> {
    digest(&fs::read(target(&ctx.vault_path()?, path)?)?)
}

pub fn restore(
    ctx: &AppCtx,
    path: &str,
    hash: &str,
    expected: &str,
    author: Option<(&str, &str)>,
) -> Result<Note> {
    let root = ctx.vault_path()?;
    let file = target(&root, path)?;
    let bytes = fs::read(&file)?;
    let stale = || err("Note changed. Reopen version history before restoring.");
    if digest(&bytes)? != expected {
        return Err(stale());
    }
    let repo = git::open(&root)?;
    let p = Path::new(path);
    let mut index = repo.index()?;
    if repo.state() != git2::RepositoryState::Clean
        || index.has_conflicts()
        || repo.status_should_ignore(p)?
    {
        return Err(err(
            "Resolve conflicts and check that this note is tracked before restoring.",
        ));
    }
    let head = repo.head()?.peel_to_commit()?;
    let base = head.tree()?;
    let entry = base.get_path(p).ok();
    if entry.as_ref().map(|e| (e.id(), e.filemode() as u32))
        != index.get_path(p, 0).map(|e| (e.id, e.mode))
    {
        return Err(err("Commit or unstage this note before restoring it."));
    }
    let content = git::get_note_at(&repo, path, hash)?;
    let restored = note::parse_note(path, &content)?;
    let mut tmp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
    tmp.as_file()
        .set_permissions(file.metadata()?.permissions())?;
    tmp.write_all(content.as_bytes())?;
    tmp.as_file().sync_all()?;
    if entry.as_ref().map(|e| e.id().to_string()).as_deref() != Some(expected) {
        if repo.path().join("index.lock").try_exists()? {
            return Err(err(
                "Git is busy. Retry after the current operation finishes.",
            ));
        }
        index.add_path(p)?;
        let saved = index.get_path(p, 0).ok_or_else(stale)?;
        if saved.id.to_string() != expected || saved.mode != 0o100644 {
            return Err(stale());
        }
        let mut checkpoint = git2::Index::new()?;
        checkpoint.read_tree(&base)?;
        checkpoint.add(&saved)?;
        let tree = repo.find_tree(checkpoint.write_tree_to(&repo)?)?;
        let sig = git::signature(&repo)?;
        let by = match author {
            Some((n, e)) => git2::Signature::now(n, e)?,
            None => sig.clone(),
        };
        repo.commit(
            Some("HEAD"),
            &by,
            &sig,
            "Checkpoint note before restore",
            &tree,
            &[&head],
        )?;
        index.write()?;
    }
    if ctx.vault_path()? != root || fs::read(&file)? != bytes {
        return Err(stale());
    }
    tmp.persist(&file).map_err(|e| e.error)?;
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        let _ = cortex_core::index::index_file(&root, &file, db);
    }
    Ok(restored)
}

#[test]
fn dirty_rename_restore_and_recovery() -> Result<()> {
    let t = tempfile::tempdir()?;
    let root = t.path();
    let ctx = AppCtx::new(Default::default());
    *ctx.vault.0.lock().unwrap() = Some(root.into());
    let repo = git::open_or_init(root)?;
    fs::write(root.join("a.md"), "first version")?;
    fs::write(root.join("b.md"), "unrelated prior occupant")?;
    git::stage_all_and_commit(&repo, "first")?;
    let old = repo.head()?.target().unwrap().to_string();
    fs::remove_file(root.join("b.md"))?;
    git::stage_all_and_commit(&repo, "remove previous occupant")?;
    fs::rename(root.join("a.md"), root.join("b.md"))?;
    git::stage_all_and_commit(&repo, "move")?;
    assert_eq!(git::get_note_history(&repo, "b.md", 100)?.len(), 2);
    let file = root.join("b.md");
    let stable = revision(&ctx, "b.md")?;
    fs::write(&file, "reflection")?;
    let run = |id: &str| restore(&ctx, "b.md", id, &revision(&ctx, "b.md")?, None);
    assert!(restore(&ctx, "b.md", &old, &stable, None).is_err());
    fs::write(root.join("other.md"), "unrelated")?;
    let mut index = repo.index()?;
    index.add_path(Path::new("other.md"))?;
    index.write()?;
    run(&old)?;
    assert_eq!(fs::read_to_string(&file)?, "first version");
    let tip = repo.head()?.peel_to_commit()?;
    assert!(tip.tree()?.get_path(Path::new("other.md")).is_err());
    run(&tip.id().to_string())?;
    assert_eq!(fs::read_to_string(&file)?, "reflection");
    fs::write(repo.path().join("MERGE_HEAD"), format!("{old}\n"))?;
    assert!(run(&old).is_err());
    assert_eq!(fs::read_to_string(file)?, "reflection");
    Ok(())
}

#[test]
fn untracked_text_is_saved_and_staged_text_is_never_overwritten() -> Result<()> {
    let t = tempfile::tempdir()?;
    let root = t.path();
    let ctx = AppCtx::new(Default::default());
    *ctx.vault.0.lock().unwrap() = Some(root.into());
    let repo = git::open_or_init(root)?;
    let file = root.join("a.md");
    fs::write(&file, "first")?;
    git::stage_all_and_commit(&repo, "first")?;
    let old = repo.head()?.target().unwrap().to_string();
    fs::remove_file(&file)?;
    git::stage_all_and_commit(&repo, "delete")?;
    fs::write(&file, "new untracked note")?;
    let run = || restore(&ctx, "a.md", &old, &revision(&ctx, "a.md")?, None);
    run()?;
    assert_eq!(
        git::get_note_at(&repo, "a.md", &repo.head()?.target().unwrap().to_string())?,
        "new untracked note"
    );
    let mut index = repo.index()?;
    index.add_path(Path::new("a.md"))?;
    index.write()?;
    fs::write(&file, "later text")?;
    assert!(run().is_err());
    assert_eq!(fs::read_to_string(&file)?, "later text");
    Ok(())
}
