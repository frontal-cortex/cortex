//! One person marking one task done, and taking that back. This is a direct
//! edit by its author, so the organizer's AI modes do not gate it. It still
//! goes through a validated, receipted commit, so a stale view of the task can
//! never overwrite newer work. Dispatch holds the organizer lock throughout.
use crate::{ctx::AppCtx, personal};
use cortex_core::{
    error::{AppError, Result},
    git,
    intelligence::{
        self,
        actions::{self, Action},
        proposals::{self, Author, Receipt},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Recovery after a lost response or on another device. Re-read the scoped
/// Git history on demand. No task text needs to be cached in personal data.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Recent {
    vault: String,
}
pub fn recent(ctx: &AppCtx, principal: &str, request: Recent) -> Result<Value> {
    if principal != "owner" && !principal.starts_with("login:") {
        return refuse(NOT_YOURS);
    }
    let dir = ctx.vault_path()?;
    if dir != Path::new(&request.vault) {
        return Err(AppError::NoVault);
    }
    let repo = git::open(&dir)?;
    let history = proposals::history(&repo)?;
    let mut result = Vec::new();
    for r in &history {
        if r.inverse_of.is_some()
            || history
                .iter()
                .any(|other| other.inverse_of.as_ref() == Some(&r.tip))
        {
            continue;
        }
        if git2::Oid::from_str(&r.tip).map_or(true, |id| id.to_string() != r.tip) {
            continue;
        }
        if !record(ctx, &dir, principal, &r.tip)?.try_exists()? {
            continue;
        }
        result.push(json!({"tip":r.tip,"at":r.time*1000,"title":r.message.strip_prefix("Complete · ").unwrap_or(&r.message)}));
        if result.len() == 20 {
            break;
        }
    }
    Ok(Value::Array(result))
}

/// Every refusal that `checkpoint: true` would resolve starts with this.
pub const CHECKPOINT_REQUIRED: &str = "Checkpoint required:";
const STALE: &str = "Task changed. Refresh and try again.";
const NOT_YOURS: &str = "Only a task you completed here can be undone.";

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Request {
    Done(Done),
    Undo(Undo),
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Done {
    vault: String,
    date: chrono::NaiveDate,
    id: String,
    revision: String,
    /// Consent to first commit the note's uncommitted text as it stands.
    #[serde(default)]
    checkpoint: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Undo {
    vault: String,
    undo: String,
    #[serde(rename = "checkpointRevision")]
    checkpoint_revision: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct Finished {
    tip: String,
    title: String,
    paths: Vec<String>,
}

fn refuse<T>(message: impl Into<String>) -> Result<T> {
    Err(AppError::Other(message.into()))
}

/// `principal` and `author` are bound by the transport, never by the request.
pub fn finish(ctx: &AppCtx, principal: &str, author: Author, r: Request) -> Result<Finished> {
    if principal != "owner" && !principal.starts_with("login:") {
        return refuse("Completing a task requires a signed-in identity.");
    }
    let dir = ctx.vault_path()?;
    let (Request::Done(Done { vault, .. }) | Request::Undo(Undo { vault, .. })) = &r;
    if dir != Path::new(vault) {
        return Err(AppError::NoVault);
    }
    let finished = match r {
        Request::Done(d) => done(ctx, &dir, principal, author, d),
        Request::Undo(u) => undo(ctx, &dir, principal, author, u),
    }?;
    if let Some(db) = ctx.db.0.lock().unwrap().as_ref() {
        for path in &finished.paths {
            let abs = dir.join(path);
            let _ = if abs.is_file() {
                cortex_core::index::index_file(&dir, &abs, db)
            } else {
                db.remove_note(path)
            };
        }
    }
    Ok(finished)
}

/// Who completed what. Kept with this machine's settings, outside the vault:
/// the shared receipts are readable by every served device.
fn record(ctx: &AppCtx, dir: &Path, principal: &str, tip: &str) -> Result<PathBuf> {
    let folder = ctx.config_dir()?.join("completions");
    fs::create_dir_all(&folder)?;
    Ok(folder.join(format!("{}-{tip}.json", personal::id(dir, principal)?)))
}

fn done(ctx: &AppCtx, dir: &Path, principal: &str, author: Author, d: Done) -> Result<Finished> {
    let brief = intelligence::brief(dir, d.date)?;
    let Some(item) = [&brief.queue, &brief.remaining, &brief.upcoming]
        .into_iter()
        .flatten()
        .find(|i| i.id == d.id && i.revision == d.revision)
    else {
        return refuse(STALE);
    };
    if !item.actionable {
        return refuse("Open this task's note to complete it.");
    }
    let action = Action {
        kind: "complete".into(),
        source: item.path.clone(),
        revision: d.revision,
        target: d.id,
        date: Some(d.date),
        ..Default::default()
    };
    let repo = git::open(dir)?;
    let source = Path::new(&item.path);
    // An ignored note can never be checkpointed, so do not ask for consent.
    if !repo.status_should_ignore(source)? && !repo.status_file(source)?.is_empty() {
        if repo.state() != git2::RepositoryState::Clean || repo.index()?.has_conflicts() {
            return refuse("Resolve the vault's sync conflicts first.");
        }
        if d.checkpoint {
            actions::checkpoint_as(dir, std::slice::from_ref(&action), author)?;
        } else if !super::capture::task_edits(ctx, principal, &action.source)
            .map(|edits| actions::checkpoint_captured(dir, &action, author, edits))
            .transpose()?
            .unwrap_or(false)
        {
            return refuse(format!(
                "{CHECKPOINT_REQUIRED} {} has uncommitted changes. Save them to history first?",
                item.path
            ));
        }
    }
    let mut saved = None;
    let applied = actions::complete_now(dir, &action, author, |r| {
        let file = record(ctx, dir, principal, &r.tip)?;
        personal::publish(&file, &json!({"tip": r.tip}))?;
        saved = Some(file);
        Ok(())
    });
    match applied {
        Ok(r) => Ok(finished(r, item.title.clone())),
        Err(e) => {
            if let Some(file) = saved {
                let _ = fs::remove_file(file);
            }
            Err(e)
        }
    }
}

fn undo(ctx: &AppCtx, dir: &Path, principal: &str, author: Author, u: Undo) -> Result<Finished> {
    let tip = u.undo.as_str();
    // Only a full commit ID may become part of a file name.
    if git2::Oid::from_str(tip).map_or(true, |id| id.to_string() != tip) {
        return refuse(NOT_YOURS);
    }
    let file = record(ctx, dir, principal, tip)?;
    if !file.try_exists()? {
        return refuse(NOT_YOURS);
    }
    let _saved: Value = serde_json::from_slice(&fs::read(file)?)
        .map_err(|_| AppError::Other("Unreadable completion record".into()))?;
    let repo = git::open(dir)?;
    let r = proposals::undo_completion_as(&repo, tip, author, u.checkpoint_revision.as_deref())?;
    proposals::apply_now(&repo, &r)?;
    let title = r
        .message
        .strip_prefix("Undo Complete · ")
        .unwrap_or(&r.message)
        .to_owned();
    Ok(finished(r, title))
}

fn finished(r: Receipt, title: String) -> Finished {
    Finished {
        tip: r.tip,
        title,
        paths: r.paths,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ctx::AppDirs, dispatch::dispatch_as};
    use std::sync::Arc;

    const DAY: &str = "notes/journal/2026-12-14.md";
    const LIST: &str = "- [ ] Call @due(2026-12-14)\n- [ ] Write @due(2026-12-14)\n";
    const ANA: &str = "login:ana@example.com";

    struct Vault {
        _tmp: tempfile::TempDir,
        dir: PathBuf,
        ctx: Arc<AppCtx>,
        repo: git2::Repository,
    }
    impl Vault {
        fn new(files: &[(&str, &str)]) -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path().join("vault");
            fs::create_dir(&dir).unwrap();
            let repo = git::open_or_init(&dir).unwrap();
            let ctx = AppCtx::new(AppDirs {
                config: Some(tmp.path().join("config")),
                cache: None,
            });
            *ctx.vault.0.lock().unwrap() = Some(dir.clone());
            let v = Vault {
                _tmp: tmp,
                dir,
                ctx,
                repo,
            };
            for (path, text) in files {
                v.put(path, text);
            }
            if !files.is_empty() {
                git::stage_all_and_commit(&v.repo, "Seed").unwrap();
            }
            v
        }
        fn put(&self, path: &str, text: &str) {
            let abs = self.dir.join(path);
            fs::create_dir_all(abs.parent().unwrap()).unwrap();
            fs::write(abs, text).unwrap();
        }
        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.dir.join(path)).unwrap()
        }
        fn head(&self) -> String {
            self.repo.head().unwrap().target().unwrap().to_string()
        }
        fn run(&self, who: &str, args: Value) -> std::result::Result<Value, String> {
            let author = (who == ANA).then_some(("Ana", "ana@example.com"));
            dispatch_as(&self.ctx, "finish_commitment", args, who, author)
                .unwrap()
                .map_err(|e| e.to_string())
        }
        fn task(&self, title: &str) -> Value {
            let at = "2026-12-14";
            let b = intelligence::brief(&self.dir, at.parse().unwrap()).unwrap();
            let i = b.queue.iter().find(|i| i.title == title).unwrap();
            json!({"vault": self.dir, "date": at, "id": i.id, "revision": i.revision})
        }
        fn undo(&self, who: &str, tip: &Value) -> std::result::Result<Value, String> {
            self.run(who, json!({"vault": self.dir, "undo": tip}))
        }
        /// No proposal branch, receipt marker or ownership record left over.
        fn assert_no_leftovers(&self) {
            assert!(git::list_agent_branches(&self.repo).unwrap().is_empty());
            let count = |p: PathBuf| fs::read_dir(p).map_or(0, |d| d.count());
            assert_eq!(count(self.repo.path().join("cortex-reviews")), 0);
            assert_eq!(count(self.ctx.config_dir().unwrap().join("completions")), 0);
        }
    }

    #[test]
    fn only_own_unmodified_task_appends_skip_confirmation() {
        let v = Vault::new(&[]);
        let append = |text: &str, id: &str| {
            let request = json!({"vault":v.dir,"id":id.repeat(32),"user":"","date":"2026-12-14","time":"17:12","text":text,"folder":false,"due":"2026-12-14"});
            dispatch_as(
                &v.ctx,
                "append_capture",
                request,
                ANA,
                Some(("Ana", "ana@example.com")),
            )
            .unwrap()
            .unwrap();
        };
        append("Call", "a");
        append("Write", "b");
        let before = v.read(DAY);
        let task = v.task("Call");
        assert!(v
            .run("owner", task.clone())
            .unwrap_err()
            .starts_with(CHECKPOINT_REQUIRED));
        let done = v.run(ANA, task).unwrap();
        v.undo(ANA, &done["tip"]).unwrap();
        assert_eq!(v.read(DAY), before);
        v.put(DAY, &format!("{before}another editor\n"));
        assert!(v
            .run(ANA, v.task("Write"))
            .unwrap_err()
            .starts_with(CHECKPOINT_REQUIRED));
        append("Book", "c");
        assert!(v
            .run(ANA, v.task("Book"))
            .unwrap_err()
            .starts_with(CHECKPOINT_REQUIRED));
    }

    #[test]
    fn first_task_in_a_folder_without_history_can_be_finished_and_undone() {
        let v = Vault::new(&[]);
        v.put(DAY, LIST);
        v.put("notes/draft.md", "Never included");
        let mut task = v.task("Call");
        assert!(v
            .run(ANA, task.clone())
            .unwrap_err()
            .starts_with(CHECKPOINT_REQUIRED));
        assert!(v.repo.head().is_err());
        task["checkpoint"] = json!(true);
        let done = v.run(ANA, task).unwrap();
        let checkpoint = v
            .repo
            .head()
            .unwrap()
            .peel_to_commit()
            .unwrap()
            .parent(0)
            .unwrap();
        assert_eq!(checkpoint.parent_count(), 0);
        assert!(checkpoint
            .tree()
            .unwrap()
            .get_path(Path::new("notes/draft.md"))
            .is_err());
        v.undo(ANA, &done["tip"]).unwrap();
        assert_eq!(v.read(DAY), LIST);
    }

    #[test]
    fn done_and_undo_belong_to_one_person_and_need_no_ai_mode() {
        let v = Vault::new(&[(DAY, LIST), ("notes/other.md", "Before")]);
        v.put("notes/other.md", "Still editing");
        let task = v.task("Call");
        let done = v.run(ANA, task.clone()).unwrap();
        assert_eq!(done["title"], "Call");
        assert_eq!(done["paths"], json!([DAY]));
        assert_eq!(done["tip"], v.head());
        assert!(v
            .read(DAY)
            .starts_with("- [x] Call @due(2026-12-14) @completed(2026-12-14)\n- [ ] Write"));
        let commit = v.repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(commit.author().email(), Some("ana@example.com"));
        assert_ne!(commit.committer().email(), Some("ana@example.com"));
        assert_eq!(commit.message(), Some("Complete · Call"));
        assert_eq!(v.run(ANA, task).unwrap_err(), STALE);

        for who in ["owner", "login:bo@example.com"] {
            assert_eq!(v.undo(who, &done["tip"]).unwrap_err(), NOT_YOURS);
        }
        let back = v.undo(ANA, &done["tip"]).unwrap();
        assert_eq!(back["title"], "Call");
        assert_eq!(back["tip"], v.head());
        assert_eq!(v.read(DAY), LIST);
        assert!(v.undo(ANA, &done["tip"]).is_err(), "already reversed");
        assert_eq!(v.undo(ANA, &back["tip"]).unwrap_err(), NOT_YOURS);
        assert_eq!(v.read("notes/other.md"), "Still editing");
        assert!(git::list_agent_branches(&v.repo).unwrap().is_empty());
        v.run("owner", v.task("Call")).unwrap();
    }

    #[test]
    fn undo_refuses_anything_but_a_recorded_completion() {
        let v = Vault::new(&[(DAY, LIST)]);
        let seed = v.head();
        for tip in [seed.as_str(), &seed[..8], "", "../../x", "HEAD"] {
            assert_eq!(v.undo("owner", &json!(tip)).unwrap_err(), NOT_YOURS);
        }
        // A change reviewed on the desktop is not a direct completion.
        let t = v.task("Call");
        let text = |k: &str| t[k].as_str().unwrap().to_owned();
        let action = Action {
            kind: "complete".into(),
            source: DAY.into(),
            revision: text("revision"),
            target: text("id"),
            date: "2026-12-14".parse().ok(),
            ..Default::default()
        };
        let reviewed = actions::propose(&v.dir, &[action]).unwrap();
        proposals::apply(&v.repo, &reviewed.branch).unwrap();
        assert_eq!(
            v.undo("owner", &json!(reviewed.tip)).unwrap_err(),
            NOT_YOURS
        );
        assert_eq!(v.head(), reviewed.tip);
    }

    #[test]
    fn a_pending_review_is_never_adopted_or_discarded() {
        let v = Vault::new(&[(DAY, LIST)]);
        let t = v.task("Call");
        let action = Action {
            kind: "complete".into(),
            source: DAY.into(),
            revision: t["revision"].as_str().unwrap().into(),
            target: t["id"].as_str().unwrap().into(),
            date: "2026-12-14".parse().ok(),
            ..Default::default()
        };
        let pending = actions::propose(&v.dir, &[action]).unwrap();
        let done = v.run(ANA, t).unwrap();
        assert_ne!(done["tip"], pending.tip);
        let branches = git::list_agent_branches(&v.repo).unwrap();
        assert_eq!(branches.len(), 1);
        assert!(v
            .repo
            .find_branch(&pending.branch, git2::BranchType::Local)
            .is_ok());
    }

    #[test]
    fn only_a_later_append_can_survive_undo() {
        let v = Vault::new(&[(DAY, LIST)]);
        let stale = v.task("Call");
        let edited = format!("{LIST}- 10:00 Later\n");
        v.put(DAY, &edited);
        assert_eq!(v.run("owner", stale).unwrap_err(), STALE);
        git::stage_all_and_commit(&v.repo, "Edited").unwrap();

        let done = v.run("owner", v.task("Call")).unwrap();
        let later = format!("{}- 11:00 More\n", v.read(DAY));
        v.put(DAY, &later);
        git::stage_all_and_commit(&v.repo, "More").unwrap();
        // Generic review undo remains strict.
        assert!(proposals::undo(&v.repo, done["tip"].as_str().unwrap()).is_err());
        v.undo("owner", &done["tip"]).unwrap();
        assert_eq!(v.read(DAY), format!("{edited}- 11:00 More\n"));
        assert!(v.undo("owner", &done["tip"]).is_err());
    }

    #[test]
    fn undo_checkpoint_only_commits_the_confirmed_journal_revision() {
        let original = "---\ntitle: Journal\n---\n\n- [ ] Call @due(2026-12-14)";
        let v = Vault::new(&[(DAY, original), ("other.md", "Original")]);
        let done = v.run(ANA, v.task("Call")).unwrap();
        let completed = v.read(DAY);
        let first = "\n- 11:00 Café\n";
        v.put(DAY, &format!("{completed}{first}"));
        git::stage_all_and_commit(&v.repo, "Capture").unwrap();
        let head = v.head();
        v.put("other.md", "Still editing");
        let confirm = || {
            let refusal = v.undo(ANA, &done["tip"]).unwrap_err();
            let revision = refusal
                .strip_prefix("Checkpoint required: ")
                .unwrap()
                .split_once(' ')
                .unwrap()
                .0;
            assert_eq!(revision.len(), 64);
            assert!(revision.bytes().all(|b| b.is_ascii_hexdigit()));
            json!({"vault":v.dir,"undo":done["tip"],"checkpointRevision":revision})
        };
        let suffix = format!("{first}- 12:00 Another capture\n");
        v.put(DAY, &format!("{completed}{suffix}"));
        let stale = confirm();
        let suffix = format!("{suffix}- [ ] Meet @due(2026-12-15)\n");
        let current = format!("{completed}{suffix}");
        v.put(DAY, &current);
        assert_eq!(
            v.run(ANA, stale).unwrap_err(),
            "Journal changed. Refresh and try again."
        );
        assert!(v
            .run(
                ANA,
                json!({"vault":v.dir,"undo":done["tip"],"checkpoint":true})
            )
            .is_err());
        let approved = confirm();
        assert_eq!(v.run("owner", approved.clone()).unwrap_err(), NOT_YOURS);
        assert_eq!(v.head(), head);
        assert_eq!(v.read(DAY), current);

        v.run(ANA, approved).unwrap();
        let undo = v.repo.head().unwrap().peel_to_commit().unwrap();
        let saved = undo.parent(0).unwrap();
        assert_eq!(saved.parent_id(0).unwrap().to_string(), head);
        assert_eq!(saved.author().email(), Some("ana@example.com"));
        let contents = |path: &str| {
            let entry = saved.tree().unwrap().get_path(Path::new(path)).unwrap();
            String::from_utf8(v.repo.find_blob(entry.id()).unwrap().content().to_vec()).unwrap()
        };
        assert_eq!(contents(DAY), current);
        assert_eq!(contents("other.md"), "Original");
        assert_eq!(v.read("other.md"), "Still editing");
        assert_eq!(v.read(DAY), format!("{original}{suffix}"));
    }

    #[test]
    fn undo_checkpoint_refuses_partial_staging_during_confirmation() {
        let v = Vault::new(&[(DAY, LIST)]);
        let done = v.run(ANA, v.task("Call")).unwrap();
        let staged = format!("{}- 10:00 First\n", v.read(DAY));
        let current = format!("{staged}- 11:00 Second\n");
        v.put(DAY, &current);
        let refusal = v.undo(ANA, &done["tip"]).unwrap_err();
        let revision = refusal
            .strip_prefix("Checkpoint required: ")
            .unwrap()
            .split_once(' ')
            .unwrap()
            .0;
        v.put(DAY, &staged);
        let mut index = v.repo.index().unwrap();
        index.add_path(Path::new(DAY)).unwrap();
        index.write().unwrap();
        v.put(DAY, &current);
        let staged_id = index.get_path(Path::new(DAY), 0).unwrap().id;
        let err = v
            .run(
                ANA,
                json!({"vault":v.dir,"undo":done["tip"],"checkpointRevision":revision}),
            )
            .unwrap_err();
        assert!(err.contains("partially staged"), "{err}");
        index.read(true).unwrap();
        assert_eq!(index.get_path(Path::new(DAY), 0).unwrap().id, staged_id);
        assert_eq!(v.head(), done["tip"]);
        assert_eq!(v.read(DAY), current);
    }

    #[test]
    fn undo_rejects_task_edits_duplicates_and_scope_changes_before_checkpoint() {
        let v = Vault::new(&[(DAY, LIST)]);
        let done = v.run(ANA, v.task("Call")).unwrap();
        let completed = v.read(DAY);
        let refuse = |text: &str| {
            v.put(DAY, text);
            let result = v.undo(ANA, &done["tip"]).unwrap_err();
            assert!(!result.starts_with(CHECKPOINT_REQUIRED), "{result}");
            assert_eq!(v.read(DAY), text);
            assert_eq!(v.head(), done["tip"]);
        };
        refuse(&completed.replace("Call", "Call Tom"));
        refuse(&completed.replace("Write", "Draft"));
        refuse(&format!("{completed}- [ ] Call @due(2026-12-14)\n"));
        refuse(&format!(
            "{completed}- [x] Call  @due(2026-12-14) @completed(2026-12-15)\n"
        ));
        v.put(".cortex/intelligence.yaml", "excluded: [notes/journal]\n");
        refuse(&format!("{completed}- 11:00 More\n"));
        fs::remove_file(v.dir.join(".cortex/intelligence.yaml")).unwrap();
        let later = completed.replace("Call", "Call Tom");
        v.put(DAY, &later);
        git::stage_all_and_commit(&v.repo, "Changed task").unwrap();
        assert!(v.undo(ANA, &done["tip"]).is_err());
        assert_eq!(v.read(DAY), later);
    }

    #[test]
    fn non_journal_tasks_reject_even_committed_appends() {
        for (path, raw) in [
            ("notes/list.md", LIST),
            (
                "collections/tasks/call.md",
                "---\ntitle: Call\nstatus: active\ndue: 2026-12-14\n---\n",
            ),
        ] {
            let v = Vault::new(&[(path, raw)]);
            let done = v.run(ANA, v.task("Call")).unwrap();
            let later = format!("{}\nExtra\n", v.read(path));
            v.put(path, &later);
            git::stage_all_and_commit(&v.repo, "Append").unwrap();
            assert!(v.undo(ANA, &done["tip"]).is_err());
            assert_eq!(v.read(path), later);
        }
    }

    #[test]
    fn uncommitted_text_needs_consent_and_is_kept_in_history() {
        let v = Vault::new(&[("notes/other.md", "Before")]);
        v.put(DAY, LIST);
        v.put("notes/other.md", "Still editing");
        let head = v.head();
        let mut task = v.task("Call");
        let refusal = v.run(ANA, task.clone()).unwrap_err();
        assert!(refusal.starts_with(CHECKPOINT_REQUIRED), "{refusal}");
        assert_eq!((v.head(), v.read(DAY)), (head.clone(), LIST.into()));

        task["checkpoint"] = json!(true);
        let done = v.run(ANA, task).unwrap();
        let commit = v.repo.head().unwrap().peel_to_commit().unwrap();
        let saved = commit.parent(0).unwrap();
        assert_eq!(saved.author().email(), Some("ana@example.com"));
        assert_eq!(saved.parent_id(0).unwrap().to_string(), head);
        assert_eq!(v.read("notes/other.md"), "Still editing");
        v.undo(ANA, &done["tip"]).unwrap();
        assert_eq!(v.read(DAY), LIST, "undo keeps the checkpointed note");

        // Consent cannot help an ignored note, so it must not be asked for.
        v.put(".gitignore", "notes/private.md\n");
        v.put("notes/private.md", "- [ ] Secret @due(2026-12-14)\n");
        let refusal = v.run(ANA, v.task("Secret")).unwrap_err();
        assert!(!refusal.starts_with(CHECKPOINT_REQUIRED), "{refusal}");
    }

    #[test]
    fn identity_vault_and_shape_are_strict() {
        let v = Vault::new(&[(DAY, LIST)]);
        let task = v.task("Call");
        assert!(v.run("paired", task.clone()).is_err());
        let with = |key: &str, value: Value| {
            let mut t = task.clone();
            t[key] = value;
            v.run("owner", t)
        };
        assert!(with("vault", json!("/elsewhere")).is_err());
        assert!(with("undo", json!(v.head())).is_err(), "not both at once");
        assert!(with("principal", json!("owner")).is_err());
        assert!(with("date", json!("tomorrow")).is_err());
        assert!(with("revision", json!("")).is_err());
        assert_eq!(v.read(DAY), LIST);
        v.assert_no_leftovers();
    }

    #[test]
    fn a_failed_write_rolls_back_a_repeating_task() {
        let row = "---\ntitle: Report\nstatus: active\ndue: 2026-12-14\nrepeat: weekly\n---\n";
        let (path, next) = (
            "collections/tasks/report.md",
            "collections/tasks/report-2026-12-21.md",
        );
        let v = Vault::new(&[(path, row)]);
        let (head, task) = (v.head(), v.task("Report"));
        // Another Git process holding the index fails the checkout after it
        // has already written both notes.
        let busy = v.repo.path().join("index.lock");
        fs::write(&busy, "").unwrap();
        assert!(v.run("owner", task.clone()).is_err());
        assert_eq!((v.head(), v.read(path)), (head, row.into()));
        assert!(!v.dir.join(next).exists());
        v.assert_no_leftovers();

        fs::remove_file(&busy).unwrap();
        let done = v.run("owner", task).unwrap();
        assert!(v.dir.join(next).exists());
        assert_eq!(done["paths"].as_array().unwrap().len(), 2);

        let (head, finished) = (v.head(), v.read(path));
        fs::write(&busy, "").unwrap();
        assert!(v.undo("owner", &done["tip"]).is_err());
        assert_eq!((v.head(), v.read(path)), (head, finished));
        assert!(v.dir.join(next).exists(), "the next occurrence is restored");
        fs::remove_file(busy).unwrap();
        v.undo("owner", &done["tip"]).unwrap();
        assert_eq!(v.read(path), row);
        assert!(!v.dir.join(next).exists());
        assert!(v
            .repo
            .statuses(None)
            .unwrap()
            .iter()
            .all(|s| s.status().is_ignored()));
    }
}
