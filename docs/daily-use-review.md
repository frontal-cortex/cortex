# A daily routine that improves with use

Design review · December 15, 2026. See [Briefings](briefings.md) and [Organizer](organizer.md) for the implemented workflow and its limits. The personal pilot still needs real use.

## Release order

1. Ship Today, Done and reviewed undo for supported existing tasks. Keep unsupported tasks source-only until their completion and undo tests pass. Use existing sync. No new integrations.
2. Add explicit deadlines at capture and optional local reminders. Prototype one-line decisions separately.
3. At a 30-day check-in, offer one experiment tied to an observed problem. Defer the others. Never require continuous use to unlock a feature.

## First release — know what needs doing and finish it

**Morning.** Opening Today should answer “What should I do next?” even after a month away. Show up to three confirmed commitments and one expandable “Needs attention” line. If nothing is due, show the next upcoming deadline or a quiet empty state. No setup, review debt, model account or new permissions for existing briefing users.

- Reserve the first position for a chosen focus action, even an undated one. Pin it while scrolling. Let the user choose a short task for the time available without needing calendar access. Reserve a place for the nearest confirmed deadline today. Fill remaining places by urgency, chosen focus, then lateness. A personal choice of next action survives refresh. Show why each appeared.
- Only a new deadline within 24 hours interrupts the order. Keep the chosen action and show the arrival by name immediately. P1 without a date cannot interrupt. Use local calendar days for date-only values. After repeated deferral offer to adjust priority in the expanded list.
- Name every additional deadline due today or within 24 hours in compact rows. Keep the chosen action and newest imminent arrival visible during scrolling. Group older overdue work in a counted row with oldest date and urgent count. Offer one-tap access to bulk rescheduling with selection, preview and explicit approval. Never move a date automatically. Show remaining counts by urgency and due status in Needs attention. An imminent deadline hidden behind a click, missing after refresh or displaced by a suggestion fails the release test. Respect explicit snooze and hide. Mark stale or incomplete data visibly.
- Refill after Done, Snooze or Hide. Remove the daily exposure limit for confirmed work in both client and host. Limit unsolicited suggestions to three new ones per day per user across devices, inside Needs attention. Never cap voluntary browsing.

**During work.** Put Done beside each supported commitment on Home and Open loops. Hide affects only personal visibility. Done and editor ticks preserve the due date and stamp the local completion date. Apply existing write permissions, mapped fields and recurrence logic. Recheck the revision and unsaved state, deduplicate retries and offer reviewed undo. Block reversal when later edits affect the task or spawned occurrence. On read-only clients open the source and explain limits.

**At week's end.** Use one completion reader for weekly and monthly history. Count each occurrence once, include undated organizer tasks in remaining work and separate externally checked items with unknown dates. Never infer completion from modification time.

**Release tests.** Simulate 30 overdue commitments after a month away, five urgent deadlines, three spent suggestion slots and another deadline arriving at 14:00 on two devices. On a phone identify the next action and new deadline without opening a list in under ten seconds. Repeat after reconnect, restart and midnight. Test dated and undated checkboxes, mapped tasks, recurrence, simultaneous edits and undo. Stress-test 20 same-day deadlines and three arrivals in succession. Keep the chosen action and earliest deadline identifiable within ten seconds. Require zero hidden imminent deadlines, duplicate completions, unauthorized writes or lost edits. Roll back on any violation.

## Capture and reminders · second release

**At capture.** Keep plain text capture instant. Offer Add deadline and Record decision alongside it when available. A chosen date creates one linked commitment with undo under existing write policy. On restricted devices show whether it is pending or confirmed. If local extraction is enabled, include a count of unconfirmed dates on Home immediately. If disabled, label the view “Confirmed dates only” with a one-time invitation. Never imply everything was scanned.

Offer optional system reminders for confirmed deadlines at a chosen lead time, with quiet hours, private lock-screen text and deduplication by occurrence. Cancel scheduled reminders on completion, snooze or revocation. Test sleep, time-zone changes and app closure. State clearly when background delivery is unavailable. Never promise delivery on an offline device.

## Growing with the user

Start with a user-authored decision and one follow-up at the chosen date. Offer the other capabilities independently. After four weeks, if private local pattern detection is enabled, three deferrals of the same commitment or three matching corrections can trigger one dismissible experiment in the weekly review. Ask once why it was deferred. For blocked work offer a follow-up, for oversized work a smaller first step and for low-value work a chance to drop it. Allow skip. Show the evidence and let the user disagree or disable it. No further offer for that pattern after rejection. A user can always start earlier.

The primary measure of growth is a decision whose observed result informs a later action and improves the outcome the user cares about. Follow the chain beyond the initial change. For example, after meetings repeatedly displace writing, try protecting Tuesday morning. On Friday record drafts finished and whether the schedule felt sustainable. If it failed, choose a smaller block or stop. On the next review compare results before keeping the change. Never equate fewer clicks with personal growth.

### When commitments get lost in captures

Offer local extraction once with a synthetic example before consent. Scan all eligible sources independently of Inbox pagination. Show one “Possible deadlines” line with count and earliest date inside Needs attention, visible in its collapsed summary when imminent. Include the quote, source, interpreted date and quick correction, rejection or snooze on expansion. Ambiguity stays in Inbox. Never invent times. Revalidate edits and exclusions. Keep unresolved dates across weeks and remove filed duplicates.

Capture “Renew the domain by Friday” on Monday. Show it by Tuesday, raise its priority Wednesday and keep it through the following week if unresolved. For two deadlines tonight show both in one expansion. “This weekend” gets no invented date. Confirm a single task with a readable preview, optional diff and undo under desktop proposal policy. Repeated confirmation creates exactly one task. Confirmation stays mandatory regardless of accuracy.

### When the same choice keeps coming back

Prototype one-line decision capture before building a review system. From a note or completed or deferred task, offer an editable local draft with the decision, reason, expected outcome and optional review date. Example — “Write before meetings to finish two drafts by Friday.” Save only on confirmation. Record a baseline if known. Prefill evidence from linked work and offer Helped, Did not help or Unknown, with optional text even without linked work. Compare later actions to that baseline.

Match only through explicit decision links or shared user-chosen project and decision tags. Abstain on ties. Track incorrect matches and let users unlink them. When a similar choice arises, offer the current decision with its original reason beside the relevant note. Ask whether it helped change an action or avoid repeated work. Allow uphold, revise, supersede, defer or stop. Link a revision to the previous note. Withhold recommendations on inaccessible, excluded or conflicting successors. Test reversal, unchanged advice and revoked access.

One optional weekly review covers everything in two minutes and at most three prompts. Show the count of due decisions and let the user choose one. Keep the others available without extra reminders. Include the chosen decision, one deferred or stale undated commitment and one possible adjustment only when relevant. Skip without accumulating prompts. Ask about the chosen adjustment next time. Let users switch or expire a project focus immediately. Never infer progress from task volume. At the chosen review date, even months later, ask whether the outcome is known and useful. Let the user postpone or end follow-up. Count unanswered prompts and review time as costs.

### When the same corrections recur

Offer “Remember here” after a correction or suggest a default after three consistent changes to one field in one project. Require approval and explain the next prefill. Abstain on ambiguous names. Suspend after two contrary edits or 90 unused days. Make every preference inspectable, reversible and forgettable. A focus switch retires old suggestions immediately.

Record applied outcomes once per host user, vault, operation and item across restart. Reverse on undo. Retain only necessary scoped identifiers and field changes. Purge revoked references, support export and reset. Home and Discover share suppression. Snooze is neutral, dismissal hides one episode, and explicit “less like this” affects only similar findings in that project with a 30-day half-life. New progress can start a new episode. Never infer permissions or import old global counters as project evidence.

## Evidence and limits

Run a 90-day local synthetic replay before enabling each experiment. Include two users and projects, conflicting names, private folders, restarts, offline retries and a focus change on day 45. Compare identical held-out inputs with learning disabled. Require better prefill accuracy at equal coverage, immediate focus change, unchanged unrelated projects and clean reset. Privacy leaks or unsafe writes halt rollout.

Use voluntary local trials to decide what to keep. Compare corrections per eligible suggestion, time to next action, missed work and interruptions with the prior routine. Record counts without note text. Report sample sizes and uncertainty. Sparse evidence stays inconclusive. Keep defaults only with explicit approval and fewer corrections without added triage time. For a personal pilot inspect the first ten predictions and a handful of missed examples locally. Pause on recurring mistakes. For wider release use a separate developer-maintained labelled benchmark across languages with precision and recall by language. No individual has to supply a dataset. These checks cannot establish personal value or guarantee future accuracy.

## Conditional mobile handoff

Only if users report interrupted phone reviews, test an authenticated private bookmark on the same host. Sync the source reference and revision only. Recompute on desktop and require fresh confirmation. Without identity, offer source navigation only. Check revoked access, offline retry and unresolved handoffs before enabling this option.

## Final council feedback · unscored amendments

The seven rounds covered one working build (6.1/10) and six designs. The last design above received 8.4/10 from each reviewer. These recommendations address their remaining objections and supersede the release order above where indicated.

- Include Add deadline and one optional local reminder in the first release. Test a new vault with no dated work. Keep advanced extraction and mobile handoff separate.
- Pin at most two rows on mobile. Show the chosen focus and nearest deadline, flag changed dates in place and provide a jump to the earliest unseen change. Test a change halfway down 20 items.
- In week one offer one prefilled decision and a dated follow-up without requiring tags. Let the user record an outcome in one tap or skip. Include people who rarely review or tag notes in testing.
- After 30 days keep an optional experiment active only if the user can name a useful change and wants it retained. Pause unused prompts. Preserve authored notes and future review dates. Evaluate longer-term outcomes when due. Count missed opportunities, completed follow-ups and later actions that improved a chosen outcome. A private trial still requires consent.

## Verification on December 15

These checks used disposable notes and synthetic decisions. The optional [personal pilot](pilot.md) has not established a change in anyone’s routine.

- On the Linux desktop build, mark a journal checkbox Done, append a capture and undo the completion. Check that the added line survives. In a separate HTTP test, complete on one signed-in client and recover the shortcut on the host. A different login cannot undo it.
- Schedule a decision months ahead. Move its linked project with the CLI, then check Today and the background reminder worker. Five deadlines and the review produced one count-only message across two worker runs against an isolated D-Bus receiver. No actual user timer was installed.
- Record two drafts against a starting point of zero. Selecting Try a change populated the next starting point with two drafts. The native Save dialog produced a private JSON file. Automated tests cover restoration without alert grants, history after repeated use, and simultaneous reviews.
- Restore a version from before a rename with uncommitted text present. The checkpoint preserved the displaced writing while excluding another staged file. Further checks cover untracked notes, stale previews, conflicts and nested folder recovery from Trash.

Remaining field checks include a physical phone, a live systemd session and the time and effort needed to keep up the routine.
