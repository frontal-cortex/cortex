use super::{actions::*, organizer::*, proposals, *};
use crate::git;
use tempfile::TempDir;

fn fixture(entries: &[(&str, &str)]) -> TempDir {
    let t = tempfile::tempdir().unwrap();
    let repo = git::open_or_init(t.path()).unwrap();
    for (p, s) in entries {
        let path = t.path().join(p);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, s).unwrap();
    }
    git::stage_all_and_commit(&repo, "Seed").unwrap();
    t
}
const DAY: &str = "notes/journal/2026-12-14.md";
const TEXT: &str = "- 15:00 Ask Alex about Axum this weekend. Renew the domain by Friday.";
#[test]
fn capture_stale_replay_apply_and_undo() {
    let t = fixture(&[
        (DAY, TEXT),
        ("notes/people/a.md", "---\ntitle: Alex One\n---"),
        ("notes/people/b.md", "---\ntitle: Alex Two\n---"),
        ("notes/else.md", "Other"),
    ]);
    let root = t.path();
    let repo = git::open(root).unwrap();
    let page = inbox(root, 0, 10).unwrap();
    let cap = &page.captures[0];
    assert_eq!(cap.candidates.len(), 2);
    assert_eq!(cap.candidates[0].people.len(), 2);
    assert!(cap.candidates[0].due.is_none());
    let item = &cap.candidates[1];
    assert_eq!(item.due, date("2026-12-18"));
    let action = Action {
        kind: "task".into(),
        source: DAY.into(),
        revision: cap.revision.clone(),
        title: "Renew domain".into(),
        due: item.due,
        quote: item.evidence.clone(),
        capture_id: item.id.clone(),
        anchor: cap.id.clone(),
        ..Default::default()
    };
    assert!(propose(root, &[action.clone(), action.clone()]).is_err());
    let r = propose(root, std::slice::from_ref(&action)).unwrap();
    let path = root.join("notes/tasks/renew-domain.md");
    assert!(!path.exists());
    fs::write(root.join(DAY), "changed").unwrap();
    assert!(git::apply_agent_branch(&repo, &r.branch).is_err());
    assert!(propose(root, std::slice::from_ref(&action)).is_err());
    fs::write(root.join(DAY), TEXT).unwrap();
    fs::write(root.join("notes/else.md"), "Editing").unwrap();
    git::apply_agent_branch(&repo, &r.branch).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("notes/else.md")).unwrap(),
        "Editing"
    );
    assert!(path.exists());
    assert!(propose(root, &[action]).is_err());
    assert_eq!(fs::read_to_string(root.join(DAY)).unwrap(), TEXT);
    let inverse = proposals::undo(&repo, &r.tip).unwrap();
    git::apply_agent_branch(&repo, &inverse.branch).unwrap();
    assert!(!path.exists());
    assert!(proposals::undo(&repo, &r.tip).is_err());
}

#[test]
fn scope_dry_run_and_concurrent_edit() {
    let t = fixture(&[
        ("notes/a.md", "---\ntitle: Axum\n---"),
        ("notes/work/log.md", "Axum"),
        ("notes/out.md", "Axum"),
    ]);
    let root = t.path();
    let mut rule = Rule {
        folder: "notes/.".into(),
        kind: "link".into(),
        from: "Axum".into(),
        to: "notes/a.md".into(),
        limit: 3,
    };
    assert!(dry_run(root, &[rule.clone()]).is_err());
    rule.folder = "notes/work".into();
    let rules = [rule];
    let path = root.join("notes/work/log.md");
    let p = dry_run(root, &rules).unwrap();
    assert_eq!(p.samples.len(), 1);
    fs::write(&path, "Changed Axum").unwrap();
    assert!(automate(root, &rules, &p.fingerprint).is_err());
    fs::write(&path, "Axum").unwrap();
    let r = automate(root, &rules, &p.fingerprint).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "[[Axum]]");
    assert_eq!(
        fs::read_to_string(root.join("notes/out.md")).unwrap(),
        "Axum"
    );
    let repo = git::open(root).unwrap();
    assert_eq!(proposals::history(&repo).unwrap()[0].tip, r.tip);
    assert!(dry_run(root, &rules).unwrap().samples.is_empty());
    fs::write(root.join("notes/out.md"), "Later edits").unwrap();
    git::stage_all_and_commit(&repo, "Other work").unwrap();
    let undo = proposals::undo(&repo, &r.tip).unwrap();
    proposals::apply(&repo, &undo.branch).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("notes/out.md")).unwrap(),
        "Later edits"
    );
    assert_eq!(fs::read_to_string(path).unwrap(), "Axum");
}

#[test]
fn move_repairs_links_and_preserves_comments() {
    let t = fixture(&[
        ("notes/old.md", "---\ntitle: Old\n---\n\n## Section"),
        ("notes/old.comments.yaml", "[]"),
        ("notes/ref.md", "[[Old#Section|alias]]"),
        (
            "notes/property.md",
            "---\nproject: Old\nrefs: ['[[Old]]']\n---\n",
        ),
    ]);
    let root = t.path();
    let c = Corpus::load(root).unwrap();
    let action = Action {
        kind: "rename".into(),
        source: "notes/old.md".into(),
        revision: c.docs["notes/old.md"].info.revision.clone(),
        title: "New".into(),
        folder: "notes".into(),
        ..Default::default()
    };
    assert!(propose(
        root,
        &[
            action.clone(),
            Action {
                kind: "starter".into(),
                title: "Goals".into(),
                ..Default::default()
            }
        ]
    )
    .is_err());
    let r = propose(root, &[action]).unwrap();
    let repo = git::open(root).unwrap();
    git::apply_agent_branch(&repo, &r.branch).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("notes/ref.md")).unwrap(),
        "[[notes/new#Section|alias]]"
    );
    assert!(root.join("notes/new.comments.yaml").exists());
    let updated = Corpus::load(root).unwrap();
    let fm = &updated.docs["notes/property.md"].note.frontmatter;
    assert_eq!(fm["project"], "New");
    assert_eq!(fm["refs"][0], "[[notes/new]]");
    let inverse = proposals::undo(&repo, &r.tip).unwrap();
    git::apply_agent_branch(&repo, &inverse.branch).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("notes/ref.md")).unwrap(),
        "[[Old#Section|alias]]"
    );
}
#[test]
fn open_loops_include_older_promises_and_ignore_finished_tasks() {
    let t = fixture(&[
        (
            DAY,
            "- 09:00 I promise to send Alex an update.\n  - 10:00 Renew domain.\n* 11:00 Pay rent.",
        ),
        (
            "collections/tasks/a.md",
            "---\ntitle: Mail invoice\nstatus: waiting\n---",
        ),
        (
            "notes/tasks/finished.md",
            "---\ntitle: Closed\ntype: task\n---\n- [x] Closed",
        ),
    ]);
    let page = inbox(t.path(), 0, 1).unwrap();
    assert_eq!(page.total, 3);
    assert!(!page.captures[0].quote.contains("Renew"));
    let all = loops(t.path()).unwrap();
    assert!(all
        .iter()
        .any(|r| r.candidates.iter().any(|i| i.kind == "waiting")));
    assert!(!all.iter().any(|r| r.path.contains("finished")));
    assert!(all.iter().any(|r| r.quote.contains("Pay rent")));
}

#[test]
fn retry_after_checkout_before_head_update() {
    let t = fixture(&[("notes/a.md", "A")]);
    let root = t.path();
    let r = propose(
        root,
        &[Action {
            kind: "starter".into(),
            title: "Goals".into(),
            ..Default::default()
        }],
    )
    .unwrap();
    let repo = git::open(root).unwrap();
    let tip = repo
        .find_commit(git2::Oid::from_str(&r.tip).unwrap())
        .unwrap();
    let marker = repo
        .path()
        .join("cortex-reviews")
        .join(format!("{}.applying", r.tip));
    fs::write(&marker, "").unwrap();
    repo.checkout_tree(tip.as_object(), None).unwrap();
    let p = root.join(&r.paths[0]);
    let intended = fs::read(&p).unwrap();
    fs::write(&p, "user edit").unwrap();
    assert!(proposals::apply(&repo, &r.branch).is_err());
    assert_eq!(fs::read_to_string(&p).unwrap(), "user edit");
    fs::write(&p, intended).unwrap();
    proposals::apply(&repo, &r.branch).unwrap();
    assert_eq!(repo.head().unwrap().target(), Some(tip.id()));
    assert!(!marker.exists());
}

#[test]
fn labeled_connections_and_paused_projects() {
    let t = fixture(&[
        ("notes/axum.md", "Axum HTTP prototype latency benchmark"),
        ("notes/accounts.md", "Password database migration"),
        ("notes/book.md", "Fiction recommendation: The Raven"),
        (
            "notes/projects/novel.md",
            "---\ntitle: Novel\ncreated: 2026-09-11\n---\nNovel",
        ),
    ]);
    let r = t.path();
    let mut baseline = 0;
    let mut vectors = 0;
    for (text, label) in [
        ("server speed experiment", "notes/axum.md"),
        ("auth storage switching", "notes/accounts.md"),
        ("fiction raven", "notes/book.md"),
    ] {
        for enabled in [false, true] {
            let hits = retrieval::related(
                r,
                &retrieval::Query {
                    text: text.into(),
                    vectors: enabled,
                    ..Default::default()
                },
            )
            .unwrap();
            if hits.iter().take(5).any(|h| h.source == label) {
                if enabled {
                    vectors += 1;
                } else {
                    baseline += 1;
                }
            }
            if label != "notes/book.md" {
                assert!(!hits.iter().any(|h| h.source == "notes/book.md"));
            }
        }
    }
    assert_eq!((baseline, vectors), (1, 3));
    let mut q = retrieval::Query {
        at: date("2026-12-14"),
        ..Default::default()
    };
    let path = "notes/projects/novel.md";
    assert!(retrieval::maintain(r, &q)
        .unwrap()
        .findings
        .iter()
        .any(|f| f.source == path));
    q.paused.push(path.into());
    assert!(!retrieval::maintain(r, &q)
        .unwrap()
        .findings
        .iter()
        .any(|f| f.source == path));
}

fn commitment_action(item: &Item, kind: &str) -> Action {
    Action {
        kind: kind.into(),
        source: item.path.clone(),
        revision: item.revision.clone(),
        target: item.id.clone(),
        date: date("2026-12-14"),
        due: date("2026-12-24"),
        ..Default::default()
    }
}

#[test]
fn same_note_bulk_review_stale_and_undo() {
    let list = "- [ ] Same @due(2026-12-01)\n- [ ] Same @due(2026-12-01)\n- [X] Earlier\n";
    let t = fixture(&[
        (DAY, list),
        (
            "notes/tasks/next.md",
            "---\ntype: task\ntitle: Next\n---\n- [ ] Next",
        ),
    ]);
    let root = t.path();
    let repo = git::open(root).unwrap();
    let read = || brief(root, date("2026-12-14").unwrap()).unwrap();
    let b = read();
    assert_eq!(b.remaining.len(), 3);
    assert_eq!(b.unknown.len(), 1);
    let moves: Vec<_> = b
        .queue
        .iter()
        .map(|i| commitment_action(i, "reschedule"))
        .collect();
    let plan = propose(root, &moves).unwrap();
    assert_eq!(fs::read_to_string(root.join(DAY)).unwrap(), list);
    proposals::apply(&repo, &plan.branch).unwrap();
    assert_eq!(read().upcoming.len(), 2);
    assert!(propose(root, &moves).is_err());
    let undo = proposals::undo(&repo, &plan.tip).unwrap();
    proposals::apply(&repo, &undo.branch).unwrap();
    let actions: Vec<_> = b
        .remaining
        .iter()
        .map(|i| commitment_action(i, "complete"))
        .collect();
    let plan = propose(root, &actions).unwrap();
    proposals::apply(&repo, &plan.branch).unwrap();
    assert_eq!(read().completed.len(), 3);
    assert!(read().remaining.is_empty());
    assert!(propose(root, &actions).is_err());
    assert_eq!(
        fs::read_to_string(root.join(DAY))
            .unwrap()
            .matches("@due(2026-12-01) @completed(2026-12-14)")
            .count(),
        2
    );
    let report = retrieval::maintain(
        root,
        &retrieval::Query {
            at: date("2026-12-14"),
            ..Default::default()
        },
    )
    .unwrap();
    for summary in [report.weekly, report.monthly] {
        assert!(summary.contains("3 completions"));
        assert!(summary.contains("1 checked"));
    }
    let undo = proposals::undo(&repo, &plan.tip).unwrap();
    proposals::apply(&repo, &undo.branch).unwrap();
    assert_eq!(fs::read_to_string(root.join(DAY)).unwrap(), list);
}

#[test]
fn mapped_repeats_are_reviewed_together_and_later_edits_block_undo() {
    let t = fixture(&[
        (".cortex/intelligence.yaml", "collections:\n  work:\n    status: stage\n    due: deadline\n    done: shipped\n    completed: finished\n"),
        ("collections/work/job.md", "---\ntitle: Job\nstage: active\ndeadline: 2026-12-14\nrepeat: weekly\n---\n"),
        ("collections/work/bill.md", "---\ntitle: Bill\nstage: active\ndeadline: 2026-12-14\nrepeat: monthly\nrepeat_mode: advance\n---\n"),
    ]);
    let root = t.path();
    let repo = git::open(root).unwrap();
    let read = || brief(root, date("2026-12-14").unwrap()).unwrap();
    let actions: Vec<_> = read()
        .queue
        .iter()
        .map(|i| commitment_action(i, "complete"))
        .collect();
    let plan = propose(root, &actions).unwrap();
    let next = root.join("collections/work/job-2026-12-21.md");
    assert!(!next.exists());
    assert_eq!(plan.paths.len(), 3);
    proposals::apply(&repo, &plan.branch).unwrap();
    assert_eq!(read().completed.len(), 2);
    assert_eq!(read().upcoming.len(), 2);
    let job = fs::read_to_string(root.join("collections/work/job.md")).unwrap();
    assert!(
        job.contains("stage: shipped") && job.contains("finished:") && job.contains("2026-12-14")
    );
    assert!(!fs::read_to_string(&next).unwrap().contains("finished:"));
    assert!(propose(root, &actions).is_err());
    let undo = proposals::undo(&repo, &plan.tip).unwrap();
    proposals::apply(&repo, &undo.branch).unwrap();
    assert_eq!(read().queue.len(), 2);
    assert!(!next.exists());
    let plan = propose(root, &actions).unwrap();
    proposals::apply(&repo, &plan.branch).unwrap();
    fs::write(&next, "edited").unwrap();
    git::stage_all_and_commit(&repo, "Edited next").unwrap();
    assert!(proposals::undo(&repo, &plan.tip).is_err());
}

#[test]
fn pending_retry_mapping_and_stall_episode() {
    let t = fixture(&[
        (
            "notes/projects/plan.md",
            "---\ntitle: Plan\ncreated: 2026-10-01\n---\n",
        ),
        (
            "collections/tasks/x.md",
            "---\ntitle: Send\nproject: Plan\nstatus: waiting\ndue: 2026-12-01\n---\n",
        ),
    ]);
    let root = t.path();
    let repo = git::open(root).unwrap();
    let episode = |at| {
        retrieval::maintain(
            root,
            &retrieval::Query {
                at: date(at),
                ..Default::default()
            },
        )
        .unwrap()
        .findings
        .into_iter()
        .find(|f| f.kind == "Check-in")
        .map(|f| f.id)
    };
    let initial = episode("2026-12-14").unwrap();
    assert_eq!(episode("2026-12-15").unwrap(), initial);
    let b = brief(root, date("2026-12-14").unwrap()).unwrap();
    let batch = [commitment_action(&b.queue[0], "complete")];
    let plan = propose(root, &batch).unwrap();
    assert_eq!(plan.tip, propose(root, &batch).unwrap().tip);
    let config = root.join(".cortex/intelligence.yaml");
    fs::create_dir_all(config.parent().unwrap()).unwrap();
    fs::write(&config, "collections:\n  tasks:\n    done: shipped\n").unwrap();
    assert!(proposals::apply(&repo, &plan.branch).is_err());
    fs::remove_file(config).unwrap();
    proposals::apply(&repo, &plan.branch).unwrap();
    assert!(episode("2026-12-15").is_none());
    assert_ne!(episode("2026-12-31").unwrap(), initial);
}

#[test]
fn mapped_follow_up_reschedule_moves_both_range_edges_only() {
    let t = fixture(&[
        (".cortex/intelligence.yaml", "collections:\n  work:\n    waiting: pending\n    follow_up: chase\n"),
        ("collections/work/job.md", "---\ntitle: Job\nstatus: pending\ndue: 2026-12-01\nchase: {start: 2026-12-12, end: 2026-12-14}\n---\n"),
    ]);
    let root = t.path();
    let repo = git::open(root).unwrap();
    let b = brief(root, date("2026-12-14").unwrap()).unwrap();
    let batch = [commitment_action(&b.followups[0], "reschedule")];
    let plan = propose(root, &batch).unwrap();
    proposals::apply(&repo, &plan.branch).unwrap();
    let raw = fs::read_to_string(root.join("collections/work/job.md")).unwrap();
    let n = note::parse_note("job.md", &raw).unwrap();
    assert_eq!(field(&n, "due"), "2026-12-01");
    assert_eq!(field(&n, "chase"), "2026-12-24");
    assert_eq!(n.frontmatter["chase"]["end"], "2026-12-26");
    assert_eq!(
        loops(root).unwrap()[0].candidates[0].due,
        date("2026-12-24")
    );
}

#[test]
fn checkpoint_validates_revision_selection_staging_and_exclusions() {
    let t = fixture(&[(DAY, "Original"), ("notes/other.md", "Original")]);
    let root = t.path();
    let repo = git::open(root).unwrap();
    let before = repo.head().unwrap().target();
    let raw = "- [ ] Call @due(2026-12-01)";
    fs::write(root.join(DAY), raw).unwrap();
    let b = brief(root, date("2026-12-14").unwrap()).unwrap();
    let a = commitment_action(&b.queue[0], "reschedule");
    let save = |item: &Action| checkpoint(root, std::slice::from_ref(item));
    assert!(save(&Action {
        target: "wrong".into(),
        ..a.clone()
    })
    .is_err());
    assert!(save(&Action {
        kind: "archive".into(),
        ..a.clone()
    })
    .is_err());
    fs::write(root.join(DAY), format!("{raw}\nLater")).unwrap();
    assert!(save(&a).is_err());
    fs::write(root.join(DAY), raw).unwrap();
    fs::write(root.join("notes/other.md"), "Editing").unwrap();
    let mut index = repo.index().unwrap();
    index.add_path(Path::new("notes/other.md")).unwrap();
    index.write().unwrap();
    let staged = fs::read(repo.path().join("index")).unwrap();
    assert!(save(&a).is_err());
    assert_eq!(fs::read(repo.path().join("index")).unwrap(), staged);
    index
        .read_tree(&repo.head().unwrap().peel_to_tree().unwrap())
        .unwrap();
    index.write().unwrap();
    fs::write(root.join(".gitignore"), DAY).unwrap();
    assert!(save(&a).is_err());
    fs::remove_file(root.join(".gitignore")).unwrap();
    #[cfg(unix)]
    {
        fs::rename(root.join(DAY), root.join("real.md")).unwrap();
        std::os::unix::fs::symlink(root.join("real.md"), root.join(DAY)).unwrap();
        assert!(save(&a).is_err());
        fs::remove_file(root.join(DAY)).unwrap();
        fs::rename(root.join("real.md"), root.join(DAY)).unwrap();
    }
    fs::write(repo.path().join("MERGE_HEAD"), before.unwrap().to_string()).unwrap();
    assert!(save(&a).is_err());
    fs::remove_file(repo.path().join("MERGE_HEAD")).unwrap();
    assert_eq!(repo.head().unwrap().target(), before);
    save(&a).unwrap();
    assert_eq!(
        repo.status_file(Path::new("notes/other.md")).unwrap(),
        git2::Status::WT_MODIFIED
    );
    let review = propose(root, &[a]).unwrap();
    fs::write(root.join(DAY), format!("{raw}\nLater")).unwrap();
    assert!(proposals::apply(&repo, &review.branch).is_err());
}

#[test]
fn remove_journal_deadline_keeps_text_and_is_reversible() {
    let raw = "- [ ] Call @due(2026-12-01)\n";
    let t = fixture(&[(DAY, raw)]);
    let root = t.path();
    let repo = git::open(root).unwrap();
    let b = brief(root, date("2026-12-14").unwrap()).unwrap();
    let job = [commitment_action(&b.queue[0], "remove-deadline")];
    let plan = propose(root, &job).unwrap();
    proposals::apply(&repo, &plan.branch).unwrap();
    assert_eq!(fs::read_to_string(root.join(DAY)).unwrap(), "- [ ] Call\n");
    assert!(propose(root, &job).is_err());
    let undo = proposals::undo(&repo, &plan.tip).unwrap();
    proposals::apply(&repo, &undo.branch).unwrap();
    assert_eq!(fs::read_to_string(root.join(DAY)).unwrap(), raw);
}
