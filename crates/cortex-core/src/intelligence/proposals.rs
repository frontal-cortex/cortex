//! Generated proposals are detached trees. A machine-local receipt binds
//! the reviewed tip, its evidence and its changed paths. No remote writes.
use super::{
    organizer::{err, hash},
    Scope,
};
use crate::{error::Result, git};
use git2::{
    build::{CheckoutBuilder, TreeUpdateBuilder},
    BranchType, FileMode, Oid, Repository,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub const PREFIX: &str = "agent/cortex-ai-";
/// Name and email of the vault member a change is made for. `None` means this
/// machine, which is always the committer.
pub type Author<'a> = Option<(&'a str, &'a str)>;
pub(super) type Edits = BTreeMap<String, Option<String>>;
#[derive(Serialize, Deserialize, Debug)]
pub struct Receipt {
    pub branch: String,
    pub base: String,
    pub tip: String,
    pub message: String,
    pub sources: BTreeMap<String, String>,
    pub paths: Vec<String>,
    pub time: i64,
    pub inverse_of: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mapping_revision: Option<String>,
}
fn root(repo: &Repository) -> Result<&Path> {
    repo.workdir()
        .ok_or_else(|| err("Expected a working vault"))
}
fn receipt_path(repo: &Repository, id: Oid) -> PathBuf {
    repo.path().join("cortex-reviews").join(id.to_string())
}
fn receipt(repo: &Repository, id: Oid) -> Result<Receipt> {
    let data = fs::read(receipt_path(repo, id))
        .map_err(|_| err("Missing local approval record. Regenerate the proposal here."))?;
    let r: Receipt =
        serde_json::from_slice(&data).map_err(|_| err("Invalid local approval record"))?;
    if r.tip != id.to_string() || r.branch != format!("{PREFIX}{id}") {
        return Err(err("Proposal identity changed"));
    }
    Ok(r)
}
pub(super) fn allowed(dir: &Path, scope: &Scope, path: &str) -> Result<()> {
    if path.is_empty()
        || path.contains(['*', '?', '[', ']', '\\', ':', '\0', '\n', '\r'])
        || path
            .split('/')
            .any(|s| s.is_empty() || s.starts_with('.') || s.trim() != s)
        || !(path.ends_with(".md") || path.ends_with(".comments.yaml"))
        || !scope.allows(Path::new(path))
    {
        return Err(err("Path outside allowed proposal scope"));
    }
    let mut p = dir.to_owned();
    for part in path.split('/') {
        p.push(part);
        match p.symlink_metadata() {
            Ok(meta) if meta.is_symlink() => {
                return Err(err("Symlinks cannot be proposal targets"))
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => (),
        }
    }
    Ok(())
}
fn check(repo: &Repository, r: &Receipt) -> Result<Vec<String>> {
    let mut remaining = Vec::new();
    let interrupted = if !r.tip.is_empty()
        && repo
            .path()
            .join("cortex-reviews")
            .join(format!("{}.applying", r.tip))
            .try_exists()?
    {
        Some(repo.find_commit(Oid::from_str(&r.tip)?)?.tree()?)
    } else {
        None
    };
    let dir = root(repo)?;
    let scope = Scope::read(dir)?;
    if let Some(revision) = &r.mapping_revision {
        if scope.mapping_revision()? != *revision {
            return Err(err("Task field mappings changed. Regenerate the proposal."));
        }
    }
    let head = repo.head()?.peel_to_commit()?;
    if repo.state() != git2::RepositoryState::Clean
        || repo.head_detached()?
        || head.id().to_string() != r.base
        || repo.index()?.has_conflicts()
    {
        return Err(err(
            "Vault history changed or conflicted. Regenerate after resolving changes.",
        ));
    }
    for (path, revision) in &r.sources {
        allowed(dir, &scope, path)?;
        if interrupted.is_some() && r.paths.contains(path) {
            continue;
        }
        if hash(&fs::read_to_string(dir.join(path))?) != *revision {
            return Err(err("Source changed. Refresh and regenerate the proposal."));
        }
    }
    let tree = head.tree()?;
    for path in &r.paths {
        allowed(dir, &scope, path)?;
        let p = Path::new(path);
        if repo.status_should_ignore(p)? {
            return Err(err("Cannot edit an ignored path"));
        }
        let entry = tree.get_path(p).ok();
        let same = match entry {
            Some(e) => {
                e.filemode() == 0o100644
                    && repo.status_file(p)?.is_empty()
                    && fs::read(dir.join(p))? == repo.find_blob(e.id())?.content()
            }
            None => !dir.join(p).try_exists()? && repo.index()?.get_path(p, 0).is_none(),
        };
        if !same {
            // Resume only paths already staged AND written exactly as reviewed.
            // Treat any other contents as user work and refuse to overwrite.
            if let Some(tree) = &interrupted {
                let staged = repo.index()?.get_path(p, 0);
                let complete = match tree.get_path(p).ok() {
                    Some(e) => {
                        staged.is_some_and(|s| s.id == e.id() && s.mode == 0o100644)
                            && fs::read(dir.join(p))? == repo.find_blob(e.id())?.content()
                    }
                    None => staged.is_none() && !dir.join(p).try_exists()?,
                };
                if complete {
                    continue;
                }
            }
            return Err(err(
                "A target is dirty, staged or already exists. Save and commit it first.",
            ));
        }
        remaining.push(path.clone());
    }
    Ok(remaining)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build(
    repo: &Repository,
    expected: Oid,
    message: &str,
    sources: BTreeMap<String, String>,
    edits: Edits,
    inverse_of: Option<String>,
    mapping_revision: Option<String>,
    author: Author,
) -> Result<Receipt> {
    if edits.is_empty() {
        return Err(err("Nothing to propose"));
    }
    let head = repo.head()?.peel_to_commit()?;
    if head.id() != expected {
        return Err(err("History changed during planning"));
    }
    let mut r = Receipt {
        branch: String::new(),
        tip: String::new(),
        base: head.id().to_string(),
        message: message.into(),
        sources,
        paths: edits.keys().cloned().collect(),
        time: chrono::Utc::now().timestamp(),
        inverse_of,
        mapping_revision,
    };
    check(repo, &r)?;
    let mut builder = TreeUpdateBuilder::new();
    for (path, content) in edits {
        match content {
            Some(s) => {
                builder.upsert(path, repo.blob(s.as_bytes())?, FileMode::Blob);
            }
            None => {
                builder.remove(path);
            }
        }
    }
    let tree = repo.find_tree(builder.create_updated(repo, &head.tree()?)?)?;
    if tree.id() == head.tree_id() {
        return Err(err("Already up to date"));
    }
    let delta = repo.diff_tree_to_tree(Some(&head.tree()?), Some(&tree), None)?;
    r.paths = delta
        .deltas()
        .map(|d| d.new_file().path().unwrap().to_string_lossy().into_owned())
        .collect();
    // A retry can cross a wall-clock second, changing Git's commit ID.
    // Reuse a still-pending proposal for the exact same base and tree.
    if r.mapping_revision.is_some() {
        for branch in repo.branches(Some(BranchType::Local))? {
            let (branch, _) = branch?;
            let Some(name) = branch.name()?.filter(|n| n.starts_with(PREFIX)) else {
                continue;
            };
            let tip = branch.get().peel_to_commit()?;
            if tip.tree_id() == tree.id() && tip.parent_id(0).ok() == Some(expected) {
                if let Ok(saved) = review(repo, name) {
                    if saved.mapping_revision == r.mapping_revision
                        && saved.sources == r.sources
                        && saved.message == r.message
                        && author.is_none_or(|(_, email)| tip.author().email() == Some(email))
                    {
                        return Ok(saved);
                    }
                }
            }
        }
    }
    let sig = git::signature(repo)?;
    let by = match author {
        Some((name, email)) => git2::Signature::now(name, email)?,
        None => sig.clone(),
    };
    let id = repo.commit(None, &by, &sig, message, &tree, &[&head])?;
    r.tip = id.to_string();
    r.branch = format!("{PREFIX}{id}");
    let file = receipt_path(repo, id);
    fs::create_dir_all(file.parent().unwrap())?;
    if file.try_exists()? {
        let saved = receipt(repo, id)?;
        if saved.sources != r.sources
            || saved.paths != r.paths
            || saved.inverse_of != r.inverse_of
            || saved.mapping_revision != r.mapping_revision
        {
            return Err(err("Conflicting review receipt"));
        }
        if repo.find_branch(&r.branch, BranchType::Local).is_err() {
            repo.branch(&r.branch, &repo.find_commit(id)?, false)?;
        }
        return review(repo, &r.branch);
    }
    let mut out = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
    out.write_all(&serde_json::to_vec(&r).map_err(|_| err("Could not encode review"))?)?;
    out.as_file().sync_all()?;
    out.persist_noclobber(file).map_err(|e| e.error)?;
    repo.branch(&r.branch, &repo.find_commit(id)?, false)?;
    Ok(r)
}

pub fn review(repo: &Repository, name: &str) -> Result<Receipt> {
    let tip = repo
        .find_branch(name, BranchType::Local)?
        .get()
        .peel_to_commit()?;
    let r = receipt(repo, tip.id())?;
    let diff = repo.diff_tree_to_tree(Some(&tip.parent(0)?.tree()?), Some(&tip.tree()?), None)?;
    let actual = diff
        .deltas()
        .map(|d| {
            d.new_file()
                .path()
                .and_then(Path::to_str)
                .unwrap_or_default()
                .to_owned()
        })
        .collect::<std::collections::BTreeSet<_>>();
    if tip.parent_count() != 1
        || actual != r.paths.iter().cloned().collect()
        || name != r.branch
        || tip.parent_id(0)?.to_string() != r.base
    {
        return Err(err("Proposal changed. Regenerate it."));
    }
    let scope = Scope::read(root(repo)?)?;
    for path in r.paths.iter().chain(r.sources.keys()) {
        allowed(root(repo)?, &scope, path)?
    }
    Ok(r)
}
pub fn apply(repo: &Repository, name: &str) -> Result<()> {
    let mut tx = repo.transaction()?;
    let head = repo.head()?;
    let reference = head.name().ok_or_else(|| err("Missing branch name"))?;
    let branch = format!("refs/heads/{name}");
    tx.lock_ref(reference)?;
    tx.lock_ref(&branch)?;
    let r = review(repo, name)?;
    let remaining = check(repo, &r)?;
    let tip = repo.find_commit(Oid::from_str(&r.tip)?)?;
    if repo.head()?.name() != Some(reference) {
        return Err(err("Active branch changed"));
    }
    tx.set_target(
        reference,
        tip.id(),
        Some(&git::signature(repo)?),
        "Apply reviewed Cortex proposal",
    )?;
    let marker = receipt_path(repo, tip.id()).with_extension("applying");
    let file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&marker)?;
    file.sync_all()?;
    drop(file);
    let mut checkout = CheckoutBuilder::new();
    checkout.safe().overwrite_ignored(false);
    for path in &remaining {
        checkout.path(path);
    }
    if !remaining.is_empty() {
        repo.checkout_tree(tip.as_object(), Some(&mut checkout))?;
    }
    tx.commit()?;
    let _ = fs::remove_file(marker);
    // Cleanup is optional and only runs after the active ref was advanced.
    if let Ok(mut proposal) = repo.find_branch(name, BranchType::Local) {
        if proposal.get().target() == Some(tip.id()) {
            let _ = proposal.delete();
        }
    }
    Ok(())
}
/// Apply a change its author asked for directly, with no separate review step.
/// A failure leaves neither a pending proposal nor a half-written note behind.
pub fn apply_now(repo: &Repository, r: &Receipt) -> Result<()> {
    let Err(cause) = apply(repo, &r.branch) else {
        return Ok(());
    };
    let dir = root(repo)?;
    // A fresh handle: the failed checkout may have left `repo`'s index dirty.
    let fresh = git::open(dir)?;
    if fresh.head()?.target() == Some(Oid::from_str(&r.tip)?) {
        return Ok(()); // The change landed; only a later step failed.
    }
    withdraw(&fresh, dir, r).map_err(|e| {
        err(&format!(
            "{cause}. The change could not be fully rolled back: {e}"
        ))
    })?;
    Err(cause)
}

/// Remove an unapplied change. A path is put back only when it now holds
/// exactly what this change wrote, so a concurrent edit is never overwritten.
fn withdraw(repo: &Repository, dir: &Path, r: &Receipt) -> Result<()> {
    let id = Oid::from_str(&r.tip)?;
    let marker = receipt_path(repo, id).with_extension("applying");
    if marker.try_exists()? {
        let change = repo.find_commit(id)?;
        let (base, tip) = (change.parent(0)?, change.tree()?);
        let before = base.tree()?;
        let index = repo.index()?;
        let mut checkout = CheckoutBuilder::new();
        checkout.force().remove_untracked(true);
        let (mut written, mut staged) = (false, false);
        for path in &r.paths {
            let p = Path::new(path);
            let wanted = tip.get_path(p).ok().map(|e| e.id());
            let disk = match fs::read(dir.join(p)) {
                Ok(data) => Some(Oid::hash_object(git2::ObjectType::Blob, &data)?),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(e.into()),
            };
            if disk != wanted || wanted == before.get_path(p).ok().map(|e| e.id()) {
                continue;
            }
            written = true;
            staged |= index.get_path(p, 0).map(|e| e.id) == wanted;
            checkout.path(path);
        }
        if written {
            // Another Git process may hold the index lock, which is one way to
            // get here. Touch the index only if the change reached it.
            checkout.update_index(staged);
            repo.checkout_tree(base.as_object(), Some(&mut checkout))?;
        }
        fs::remove_file(marker)?;
    }
    if let Ok(mut branch) = repo.find_branch(&r.branch, BranchType::Local) {
        branch.delete()?;
    }
    match fs::remove_file(receipt_path(repo, id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

pub fn history(repo: &Repository) -> Result<Vec<Receipt>> {
    let mut walk = repo.revwalk()?;
    if walk.push_head().is_err() {
        return Ok(vec![]);
    }
    walk.set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::TIME)?;
    let scope = Scope::read(root(repo)?)?;
    let mut rows = vec![];
    for id in walk.take(3000).flatten() {
        if let Ok(r) = receipt(repo, id) {
            if r.paths
                .iter()
                .chain(r.sources.keys())
                .all(|p| scope.allows(Path::new(p)))
            {
                rows.push(r)
            }
        }
        if rows.len() == 100 {
            break;
        }
    }
    Ok(rows)
}
pub fn undo(repo: &Repository, id: &str) -> Result<Receipt> {
    undo_as(repo, id, None)
}
pub fn undo_as(repo: &Repository, id: &str, author: Author) -> Result<Receipt> {
    undo_receipt(repo, &applied_receipt(repo, id)?, author)
}
fn applied_receipt(repo: &Repository, id: &str) -> Result<Receipt> {
    let applied = history(repo)?;
    if applied.iter().any(|r| r.inverse_of.as_deref() == Some(id)) {
        return Err(err("Already reversed"));
    }
    applied
        .into_iter()
        .find(|r| r.tip == id)
        .ok_or_else(|| err("Unknown applied change"))
}

/// Only for the principal's own recorded, direct completion. Reviewed
/// proposals, collection rows and recurrence still require exact tree matches.
pub fn undo_completion_as(
    repo: &Repository,
    id: &str,
    author: Author,
    checkpoint_revision: Option<&str>,
) -> Result<Receipt> {
    let r = applied_receipt(repo, id)?;
    let path = match r.paths.as_slice() {
        [one]
            if one.starts_with("notes/journal/")
                && one.ends_with(".md")
                && r.message.starts_with("Complete · ")
                && r.mapping_revision.is_some()
                && r.sources.len() == 1
                && r.sources.contains_key(one) =>
        {
            one
        }
        _ if checkpoint_revision.is_none() => return undo_receipt(repo, &r, author),
        _ => return Err(err("Only a journal append can be checkpointed here.")),
    };
    let dir = root(repo)?;
    let scope = Scope::read(dir)?;
    allowed(dir, &scope, path)?;
    if r.mapping_revision.as_ref() != Some(&scope.mapping_revision()?) {
        return Err(err("Task field mappings changed. Review note history."));
    }
    let p = Path::new(path);
    if repo.state() != git2::RepositoryState::Clean
        || repo.head_detached()?
        || repo.index()?.has_conflicts()
        || repo.status_should_ignore(p)?
    {
        return Err(err(
            "Resolve vault conflicts or refresh changed history first",
        ));
    }
    let change = repo.find_commit(Oid::from_str(id)?)?;
    let head = repo.head()?.peel_to_commit()?;
    let read = |commit: &git2::Commit| -> Result<String> {
        let entry = commit.tree()?.get_path(p)?;
        if entry.filemode() != 0o100644 {
            return Err(err("Expected a regular journal note"));
        }
        String::from_utf8(repo.find_blob(entry.id())?.content().to_vec())
            .map_err(|_| err("Expected Markdown"))
    };
    let completed = read(&change)?;
    let committed = read(&head)?;
    let live = fs::read_to_string(dir.join(p))?;
    let revision = hash(&live);
    if checkpoint_revision.is_some_and(|expected| expected != revision) {
        return Err(err("Journal changed. Refresh and try again."));
    }
    // Require entire immutable prefixes, including the line boundary. Never
    // restore an older committed version over a later edit or truncation.
    let suffix = |before: &str, after: &str| {
        after.strip_prefix(before).is_some_and(|extra| {
            extra.is_empty() || before.ends_with('\n') || extra.starts_with('\n')
        })
    };
    if !suffix(&completed, &committed) || !suffix(&committed, &live) {
        return Err(err("Journal changed. Review note history before undoing."));
    }
    let original = read(&change.parent(0)?)?;
    if hash(&original) != r.sources[path] {
        return Err(err("Unexpected completion source"));
    }
    validate_checkbox(path, &original, &completed, &live)?;
    let sources = BTreeMap::from([(path.clone(), revision.clone())]);
    let expected = if live != committed {
        if checkpoint_revision.is_none() {
            return Err(err(&format!(
                "Checkpoint required: {revision} {path} has uncommitted changes. Save them to history first?"
            )));
        }
        let corpus = super::organizer::Corpus::load(dir)?;
        if corpus.scope != scope || corpus.get(path)?.info.revision != revision {
            return Err(err("Journal changed. Refresh and try again."));
        }
        let saved = super::actions::checkpoint_sources(
            dir,
            Some(head.id()),
            &corpus,
            sources.clone(),
            author,
        )?;
        repo.index()?.read(true)?;
        Oid::from_str(&saved)?
    } else {
        head.id()
    };
    let restored = original + &live[completed.len()..];
    build(
        repo,
        expected,
        &format!("Undo {}", r.message),
        sources,
        BTreeMap::from([(path.clone(), Some(restored))]),
        Some(id.into()),
        r.mapping_revision,
        author,
    )
}

// Prove that exactly one checkbox was completed, and that the current
// Markdown still contains one unambiguous instance, including its due date.
fn validate_checkbox(path: &str, original: &str, completed: &str, live: &str) -> Result<()> {
    use pulldown_cmark::{Event, Options, Parser};
    let ambiguous = || err("Journal task changed or ambiguous. Review note history.");
    let offset = original
        .bytes()
        .zip(completed.bytes())
        .position(|(a, b)| a != b)
        .and_then(|i| i.checked_sub(1))
        .ok_or_else(ambiguous)?;
    let tail = original
        .get(offset..)
        .and_then(|s| s.strip_prefix("[ ]"))
        .ok_or_else(ambiguous)?;
    let line = tail.lines().next().ok_or_else(ambiguous)?.trim_end();
    let mut expected = original.to_owned();
    let end = offset + 3 + line.len();
    let date = completed
        .get(end..)
        .and_then(|s| s.strip_prefix(" @completed("))
        .and_then(|s| s.split_once(')'))
        .and_then(|(d, _)| d.parse::<chrono::NaiveDate>().ok())
        .ok_or_else(ambiguous)?;
    expected.insert_str(end, &format!(" @completed({date})"));
    expected.replace_range(offset..offset + 3, "[x]");
    if completed != expected {
        return Err(ambiguous());
    }
    let note = crate::note::parse_note(path, live)?;
    let normalize = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let target = normalize(line);
    let mut matches = Parser::new_ext(&note.body, Options::ENABLE_TASKLISTS)
        .into_offset_iter()
        .filter_map(|(event, range)| {
            let Event::TaskListMarker(done) = event else {
                return None;
            };
            let text = note.body[range.end..].lines().next()?;
            let label = text.rsplit_once("@completed(").map_or(text, |(s, _)| s);
            (normalize(label) == target)
                .then_some((done, live.len() - note.body.len() + range.start))
        });
    if matches.next() != Some((true, offset)) || matches.next().is_some() {
        return Err(ambiguous());
    }
    Ok(())
}

fn undo_receipt(repo: &Repository, r: &Receipt, author: Author) -> Result<Receipt> {
    let id = r.tip.as_str();
    let change = repo.find_commit(Oid::from_str(id)?)?;
    let head = repo.head()?.peel_to_commit()?;
    if r.mapping_revision.is_some() {
        let original = change.tree()?;
        let current = head.tree()?;
        for path in &r.paths {
            let path = Path::new(path);
            if current.get_path(path).ok().map(|e| e.id())
                != original.get_path(path).ok().map(|e| e.id())
            {
                return Err(err("Task or next occurrence changed after review. Open its history before undoing."));
            }
        }
    }
    let mut index = repo.revert_commit(&change, &head, 0, None)?;
    if index.has_conflicts() {
        return Err(err(
            "Later edits overlap this change. Review note history before undoing.",
        ));
    }
    let inverse = repo.find_tree(index.write_tree_to(repo)?)?;
    let diff = repo.diff_tree_to_tree(Some(&head.tree()?), Some(&inverse), None)?;
    if diff.deltas().any(|d| {
        !r.paths
            .iter()
            .any(|p| d.new_file().path() == Some(Path::new(p)))
    }) {
        return Err(err("Later renames require manual review"));
    }
    let mut edits = Edits::new();
    for path in &r.paths {
        let text = index
            .get_path(Path::new(path), 0)
            .map(|e| -> Result<_> {
                Ok(String::from_utf8(repo.find_blob(e.id)?.content().to_vec())
                    .map_err(|_| err("Expected Markdown"))?)
            })
            .transpose()?;
        edits.insert(path.clone(), text);
    }
    build(
        repo,
        head.id(),
        &format!("Undo {}", r.message),
        BTreeMap::new(),
        edits,
        Some(id.into()),
        None,
        author,
    )
}
