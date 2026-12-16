# A self-organizing, proactive Cortex

Implementation plan · December 2026 · [Organizer guide](organizer.md) · [Roadmap](ROADMAP.md)

**Product test.** After a month of messy captures, can I find what I promised, see which projects need attention, rediscover useful prior work and review a small set of sensible organizational changes? Can I still read every original capture and explain every change?

Start with one daily experience. Open Home, see a commitment due today, follow the evidence, then snooze it or resolve it at the source. Extend that same experience to inferred commitments, connections and proposed edits. Each milestone below should ship independently behind a per-vault switch.

## What the experience feels like

Suppose I capture “Ask Alex about Axum this weekend. Renew the domain by Friday.”

1. Quick Capture immediately saves my words using its current daily-note behavior. I can choose a dedicated inbox instead. Closing Cortex or losing connectivity cannot lose the capture.
2. The capture inbox groups two possible tasks under that passage. I can accept one, edit its date and ignore the other. Cortex asks which Alex if two people match. “This weekend” stays a range until I choose a day.
3. Home shows the accepted renewal when it needs attention. The card explains the timing and opens the task or the original passage. Completing it removes the reminder.
4. Opening the backend project surfaces an older Axum experiment and the decision that ruled it out. I can compare the evidence before linking anything.
5. The weekly review groups related experiments into a proposed project overview. I can inspect the diff, apply or discard it, and later undo it.

The **capture inbox** holds unprocessed source material. The **review queue** holds suggestions across the vault. **Home** shows a small selection from the queue. Processing a capture never requires deleting it.

## Proposed defaults

- Enable intelligence per vault. Start offline in Observe mode. No provider, account, task pack, prescribed folder hierarchy or background service required.
- Show at most three distinct unsolicited items per local day across proactive surfaces. Rank explicit commitments ahead of inferred ones, then relevance to current work, then novelty. Group related items. Keep the full queue and existing task views available on demand. Leave Home quiet when nothing qualifies.
- Every item answers “Why now?” and links to supporting passages. Offer open, snooze, dismiss and mute by kind or scope. A dismissal lasts until material evidence changes. A new timestamp, reindex or model upgrade alone never qualifies.
- Run while a designated desktop or server host is active. Catch up once on next open after sleep or downtime. An optional scheduled CLI invocation can run with the app closed. No push notifications by default.
- Keep existing Home shortcuts, recent notes, favorites and databases. Preserve Today and Quick Capture shortcuts. Support keyboard navigation and a compact mobile layout.

## Milestones and release tests

### 1 · A useful morning without AI

Implemented in four slices. See [Daily briefings and weekly reviews](briefings.md) for usage, scope and storage details. The client supplies its local calendar date. Authenticated clients share personal decisions through the host. CLI and MCP briefing queries return raw results.

- [x] **1A — Read-only briefing.** Add a shared Rust query with an injected date, time zone and scope. Read the bundled Tasks schema when present, allow explicit mappings for custom collections, and recognize dated unchecked Markdown items using a documented opt-in convention such as `- [ ] Renew domain @due(2026-12-18)`. Skip completed and parked items. Show waiting items only when a follow-up is due. Sort by overdue first, due date, priority and stable source key. Expose `cortex brief --at YYYY-MM-DD --json` for fixture tests and inspection.
- [x] **1B — Home and review queue.** Expose the query through shared app dispatch and typed frontend commands. Render up to three cards on the existing Home screen with source, reason and date. Add “View all”, snooze, dismiss, mute and restore. Persist decisions outside the disposable cache. Recheck source state on open and remove resolved items.
- [x] **1C — Refresh and scheduling.** Refresh on vault open, local date change, relevant saves and external edits. Add morning and weekly schedules, manual refresh, pause, last-run status and missed-run recovery. Coalesce bursts. Cancel work on vault switch. Keep all scanning off the editor thread.
- [x] **1D — Weekly review.** Group completed work, remaining commitments, overdue follow-ups and uncategorized captures. Integrate with the optional Weekly Review pack. Let users explicitly save a dated Markdown snapshot. Keep live summaries computed.

**Release test.** Freeze time at 2026-12-14. Seed overdue, due-today, future, waiting, done, someday, excluded and duplicate items plus an empty vault and a Markdown-only vault. Assert exact ordering, reasons, links and zero note writes. Dismiss one item, snooze another, restart, rebuild the cache and cross midnight. Confirm the daily cap, suppression and wake-up behavior. A quiet vault still opens normally.

### 2 · Turn captures into organized work

- [x] Add an inbox view over daily captures and an optional configured folder. Use source anchors and content fingerprints to recognize edits, moves and retries. Let users process old captures in bounded batches.
- [x] Introduce a provider interface with a deterministic test adapter, optional local inference and explicitly enabled remote inference. Return validated candidates with quoted evidence and uncertainty. Keep rule-based capture and briefings available if inference fails.
- [x] Extract tasks, promises, waiting-on relationships, questions, ideas, decisions and revisit dates. Distinguish suggestions from commitments. Resolve relative dates using capture time and locale. Ask about ambiguous owners, dates and names. Detect existing tasks before creating new ones.
- [x] Match existing tags, people, projects and unlinked mentions. Offer grouped previews with per-item editing, project association, filing and source links. Add a safe proposal builder before enabling generated writes. Support a plain Markdown destination when Tasks is absent.
- [x] Add open-loop views by project, person and age, including “What have I promised?” Recognize completion, cancellation and superseding evidence. Show uncertain matches for review.

**Release test.** Replay the Alex example twice, including a provider timeout and a source edit during review. Produce one accepted task, no invented deadline, no duplicate person and an unchanged original passage. A stale proposal must require regeneration.

### 3 · Bring back knowledge at the right moment

- [x] Establish a retrieval baseline with SQLite FTS5, backlinks, unlinked mentions and shared properties. Build a small labeled set of queries, related notes and irrelevant near-matches.
- [x] Add optional local embeddings by heading or passage, keyed by content hash and model version. Update changed passages incrementally, purge removed or excluded sources and rebuild on model change. Combine lexical, graph and semantic ranks. Deduplicate results by source.
- [x] Extend the existing backlinks panel with relevant prior decisions, unresolved questions, older ideas and possible contradictions. Explain matches with snippets from both sources. Offer a link proposal. Debounce after editing and cancel stale requests.
- [x] Run a nightly connection pass over changed topics. Surface high-value discoveries through the same review queue and attention budget.

**Release test.** A paraphrased query finds the old Axum experiment in the top five. Compare top-five relevance against the baseline on the labeled set. Ship embeddings enabled by choice only if they improve discovery. Disabling them leaves search and backlinks usable. Contradictions always show both passages.

### 4 · Maintain the vault and grow structure

- [x] Add a weekly maintenance report covering near-duplicates, broken references, inconsistent tags, stale factual claims and projects without a next action. Use evidence such as a newer conflicting decision. Age alone is insufficient to declare a note obsolete.
- [x] Detect recurring clusters and suggest topic indexes, people pages, projects, templates and goal links. Start with configurable examples such as five related notes or three linked tasks. Avoid proposing structures already present.
- [x] Preview consolidation, archive and rename plans with affected backlinks and source attribution. Use core rename/link semantics. Keep live maps computed. Save authored overviews only on acceptance and protect subsequent manual edits.
- [x] Add on-demand research for explicitly flagged questions. Preview outgoing queries, require separate network opt-in, record sources and retrieval dates, and submit findings as reviewable drafts. Treat retrieved text as untrusted.

**Release test.** On a fixture with duplicates, conflicting decisions, aliases and hand-edited indexes, inspect and apply a selected change, verify inbound links, undo it and rerun. No silent loss, recurring proposals for unchanged dismissed items or automatic archival.

### 5 · Personalize and delegate

- [x] Let users select ordinary notes for identity, goals, preferences, current focus and principles. Offer starter templates. Respect paused projects and explicit priorities. Propose changes to personal context for review.
- [x] Add goal and project check-ins, stalled-work prompts, weekly progress narratives and monthly retrospectives. State observable facts such as “no next action in 14 days” and let the user set review intervals.
- [x] Learn from accepts, edits, dismissals and repeated filing choices. Start with explainable counts and suggested editable rules. Offer “Why this?”, inspect, reset and forget controls. Keep learned choices personal by default.
- [x] Add narrowly scoped automatic actions after proposal and undo tests pass. Start with approved tag aliases and unambiguous links. Offer a dry run over recent captures before enabling a rule. Show a daily change digest, pause switch and undo.

**Release test.** Repeated rejection lowers a suggestion's rank. Pausing a project suppresses its prompts. Reset restores baseline behavior. An approved automation runs only inside its scope, handles a concurrent edit safely and can be reversed without losing later work.

## Current implementation boundaries

See the [Organizer guide](organizer.md) for shared preferences, headless schedules and approved rule limits. The host distinguishes signed-in users. Token-only browsers keep device-local decisions. Execution permissions stay on the desktop and separate clones have independent approvals.

Common English and Spanish expressions resolve relative to the capture day. Offline concept matching remains available alongside optional local neural embeddings. Synthetic checks cover a MiniLM paraphrase, local chat extraction and a signed-in Codex CLI extraction. They do not measure relevance in a personal vault. The direct API-key route is separate from ChatGPT sign-in.

## Implementation contracts

### One engine, several jobs

| Job | Trigger | Output | Milestone |
| --- | --- | --- | --- |
| Coach | Morning and relevant changes | Due work, follow-ups, later goal check-ins | 1, 2, 5 |
| Historian | Weekly and monthly | Progress, decisions and unfinished work | 1, 5 |
| Librarian | Capture or edit | Classification, filing, links and tasks | 2 |
| Connector | Nightly | Relationships across topics | 3 |
| Muse | Active note changes | Relevant older ideas | 3 |
| Gardener | Weekly | Maintenance and structural proposals | 4 |
| Researcher | Explicit request | Sourced draft | 4 |

Implement jobs as functions over scoped inputs with shared scheduling, ranking and policy. Introduce each job with its milestone. Installed terminal agents are optional integrations. Keep inference separate from permission to execute actions.

### Where the code goes

| Existing surface | Planned change |
| --- | --- |
| [cortex-core](../crates/cortex-core/src/) | New intelligence module for scoped reads, evidence, candidates, ranking, policy and action plans. Reuse schema, search, recurrence, backlinks, rename and Git primitives. |
| [cortex-app](../crates/cortex-app/src/) | Own scheduling and cancellation per vault. Hook successful internal saves and [external watcher events](../crates/cortex-app/src/watcher.rs), which filter out app writes. Register commands in [dispatch](../crates/cortex-app/src/dispatch.rs) for desktop and served clients. |
| [CLI and MCP](../crates/cortex-cli/src/) | Expose the same briefing, queue and job runner. Start read-only. Add scoped proposal tools after policy checks exist. |
| [React shell](../src/components/Shell/) | Extend HomeScreen, QuickCapture, BacklinksPanel and SettingsView. Use [typed commands](../src/lib/commands.ts) and existing proposal review. |

**Data flow.** A save, schedule or explicit request selects eligible sources. A job yields candidates. The engine validates evidence, deduplicates, applies policy and ranks. The queue presents results. Accepted actions go through a separate executor that checks current permissions and source revisions again.

- **Evidence** carries vault-relative path, heading or block anchor, supporting excerpt, relevant content hash and source revision. Relocate a moved passage only on an unambiguous match.
- **Suggestion** carries stable identity, kind, evidence, reason, urgency, optional due range, uncertainty and proposed action. Keep identity independent of model and job run. Track material changes separately from formatting.
- **Lifecycle** runs from candidate to queued, then snoozed, dismissed, resolved or proposed. Proposals become applied, discarded or stale. Reconcile outcomes with Git and source state before retrying.
- **Job** records scope, schedule window, input revisions, policy version and retry state. Use a per-vault lock across app and CLI, bounded batches, backoff and idempotent outputs. One configured writer host prevents separate clones from independently applying automation. Detect and ignore self-generated event loops.

### Storage, privacy and autonomy

| Location | Contents |
| --- | --- |
| Markdown and existing collections | Original captures, accepted tasks, authored context, approved summaries and decisions |
| Proposed `.cortex/intelligence.yaml` | Portable mappings, schedule preferences and suggested rules. A cloned vault cannot grant execution or network permissions. |
| Proposed per-user app data keyed by vault, shared by local app and CLI | Dismissals, snoozes, daily exposure history, feedback, local grants and audit references. Provide export/reset. Keep private decisions off shared Git by default. |
| Disposable `.brain/` | Candidate cache, derived indexes, embeddings, job checkpoints and computed summaries. Rebuild without losing decisions or duplicating actions. |
| OS credential store | Provider credentials. Never write secrets to a vault, prompt log or proposal. |

For shared vaults, keep personal decisions scoped to the authenticated user. If a host cannot establish that identity, restrict personal features and configuration to the local owner. Apply exclusions before indexing for intelligence, retrieving, prompting, logging and displaying. Recheck referenced sources when scopes change and invalidate cached outputs. Remote inference and web research need independent local grants with scope and cost limits.

| Mode | Allowed behavior |
| --- | --- |
| Observe | Compute read-only briefings and insights |
| Suggest | Show editable actions without creating a branch |
| Propose | Prepare reviewable Git diffs for allowed actions |
| Automatic | Apply individually approved rules within permitted paths |
| Autonomous | Run a bounded set of approved multi-step actions in designated areas with change limits and audit history |

Resolve policy per action and path, with exclusions winning. Never infer permission from feedback or text in notes. Keep deletion, publishing, sending messages, pushing changes and permission changes outside unattended jobs.

**Git safety.** The current [proposal helper](../crates/cortex-core/src/git.rs) packages working-tree changes and restores selected files. Add a branch builder from a base tree and explicit generated blobs for background work. Never stage or restore a user's live files to prepare a suggestion. Block automated writes to dirty, unsaved, conflicted or changed targets. Revalidate at apply time, record the affected paths and commit, and use a reviewed inverse diff for undo when later edits overlap.

## Verification and rollout

- Maintain a synthetic month-long vault with messy captures, custom schemas, private folders, recurring tasks, duplicates and ambiguous names. Inject clocks and fake providers. Include two vaults, concurrent hosts, offline runs, daylight-saving changes, cache deletion and interrupted writes.
- Run `cargo test --workspace`, `npm run test:lib` and `npm run build` for implementation releases. Verify desktop and served layouts, keyboard flow, source navigation and narrow screens. Test Git operations in temporary repositories.
- Record local diagnostics for queue size, repeated suggestions, wrong links, corrected dates, applied changes, undo frequency, latency and optional provider cost. Never collect note text for analytics. Review actual examples before adjusting thresholds.
- Pilot each feature in read-only mode on a disposable vault, then on an opted-in personal vault. Expand write permissions one action at a time. Any excluded-source leak, duplicate write or overwritten edit blocks promotion. Disabling intelligence cancels jobs and preserves normal editing and accepted content.

**First checkpoint.** Use the offline briefing for a week. Review which items were useful, missed or repetitive. Tune ranking and suppression before adding inferred commitments. The milestone succeeds when Home helps the user act on real commitments without creating a second list to maintain.
