# Daily briefings and weekly reviews

Open **Home** using the house button in the toolbar or the phone’s **…** menu. Choose **Add a task** to put a dated task in today’s note, or **Write a note** to start a new page. To use tasks you already have, choose **Show my due tasks here** or **More → All tasks → Show tasks**. Cortex opens Home on subsequent launches while the briefing is active. A direct link to a note still opens that note.

Briefings work offline on desktop. A served browser needs its Cortex host. Neither requires an AI provider. Viewing or refreshing the briefing leaves your Markdown files alone.

Home highlights your chosen focus first. Otherwise, priority decides between late tasks and today’s work, with older deadlines winning ties. Tap a title to see the source. Regular notes have an Open button. A journal task offers **Done** and **Not today**. The latter hides the task until tomorrow without changing its deadline. Expand **back tomorrow** to bring it back early. **All tasks** shows the full list and lets you choose a different focus from a task’s menu.

**More** holds today’s note, all tasks, weekly review and any due decision check-in. Choose **More → Tools & settings** for Quick capture, Decisions, Organizer and briefing settings. Adding a task shows dated tasks on Home unless you have paused them. The desktop **Notes** button opens the sidebar without changing your editing layout.

## Try it in a note

Write a Markdown checklist with a date at the end of each line.

```markdown
- [ ] Renew the domain @due(2026-12-18)
- [x] Send the draft @completed(2026-12-14)
```

You do not have to type the date. In the editor a task's date shows as a chip beside its words: "Today", "Tomorrow", or the day, in red once it has passed. Click the chip to choose another day on a calendar, with Today, Tomorrow and No date under it. To give a task its first date, type `@due` in a checklist item or pick **Due date** from the `/` menu or the `@` list; in a plain paragraph the same turns the line into a task. From the keyboard, → at the end of a task's words steps onto the chip, Enter opens the calendar and Escape returns to the text. A finished task reads "Done" with the day it was ticked. The file still holds the text above, unchanged.

Unchecked items appear as their due date approaches and stay until checked or hidden. Checking a box in Cortex preserves its due marker and appends a completion date. For an external edit, write `- [x] Send the draft @due(2026-12-13) @completed(2026-12-14)`. Checked boxes without completion dates appear in a collapsed all-time list and stay out of saved weekly summaries. Undated open checkboxes in any included note are available in All tasks. Use a space before the marker and a bare ISO date. Fenced examples are ignored.

Without the Tasks pack, Organizer creates a task note with one top-level checkbox. In these notes a closed or parked status keeps the task out of Today. A checked box also counts as finished. For an open task the due property takes precedence over the inline date when present. Reviewing a reschedule updates both.

The Tasks pack works out of the box. A waiting task’s due date is its follow-up date. Done, someday, parked, cancelled, archived and dropped rows stay out of the queue. Pack examples count like other tasks. Remove them when you're finished exploring the pack.

## Manage attention

- **All tasks → Task review** opens the detailed briefing. Its **Today** tab gives three commitments room to show their details. Choose **Focus** on any entry in **View all**, including an undated task. Today reserves space for the nearest deadline. After the first visit, new imminent deadlines stay flagged on this device across restarts until you open them or use the jump button. Additional deadlines for today and tomorrow appear by name. **Needs attention** gives backlog counts and a selection for bulk rescheduling. Up to three new unsolicited Organizer findings can appear per day. Confirmed work always refills. On desktop, **View all → Remove deadline** lets you undo a journal deadline while keeping the original text as an undated checkbox. Review the change before applying it.
- **Snooze** lasts until tomorrow. **Hide** suppresses the occurrence until its evidence changes. Restore a hidden commitment in **Hidden**. The Organizer shares finding dismissals across views.
- **Done** on desktop and in a signed-in Tailscale browser immediately records one supported task and its completion date. You can use it with Organizer off. **View all → Preview Done** on desktop gives you a diff first. A pairing code alone identifies no individual, so those clients open the source for edits.
- **Undo** reverses your own completion. This device keeps up to 20 shortcuts, with a time and commit ID. Dismissing a shortcut leaves the note alone. Later journal appends are preserved when the completed checkbox is unambiguous. Editing that checkbox, changing a recurring task or altering its next occurrence can block reversal.
- If the only pending changes are dated tasks Cortex can verify you added, Done saves that version for undo. For other saved edits outside Git, confirm whether to commit **all saved edits in that note** under your name before continuing. Undo leaves this checkpoint intact. Partial staging or conflicts may block the action. Close the side editor before changing a task. After a connection loss, check **View all → My recent completions on this host**. You can undo from another device signed in as the same person, even if the original reply never arrived.
- **Quick Capture → Add deadline** writes a single-line dated checkbox directly into the journal. Queued captures retry with their original date and ID. **Find possible deadlines** is an independent opt-in for local suggestions across readable captures. Correct a date before proposing a linked task. Rejected dates can be restored in Hidden.
- **Private reminders** are opt-in per device. Get a count of deadlines and requested decision reviews at the morning time outside quiet hours. Select one or two days ahead for an extra early notice. You can get another notification when a snooze ends. Catch-up covers the last seven days. Older overdue items stay in Today. [Linux background reminders](background-reminders.md) work after closing Cortex with an optional systemd user timer. Other desktops and browser tabs need the app running. Supported secure mobile browsers use the service worker for delivery. Tapping its notification opens Today. A sleeping device, suspended tab or disabled notifications can delay or prevent delivery.
- **More → Tools & settings → 30-day check** starts a voluntary [30-day check](pilot.md). Pick one goal and compare your usual routine to using Today. Answers stay on this device.
- **More → Tools & settings → Briefing settings** lets you mute kinds or folders, choose a local morning time and weekly day, see the last refresh, pause, disable, export or reset. Mutes affect reminders. Weekly summaries still include muted work. To omit content entirely from briefings, configure exclusions below.
- [Shared decisions](organizer.md#shared-decisions) follow your authenticated login across clients on the same host. Token-only clients use device storage. CLI and MCP briefing queries still report the underlying queue independently. The owner's settings are available through `cortex preferences --json`.
- Changing a title, path, date, kind or the number of identical checkbox occurrences can make a reminder eligible again. Unrelated prose, timestamps and cache rebuilds do not.

## Review a week

Open **More → Weekly review** for Monday through today. A pending scheduled review shows the most recent Monday–Sunday period ending on or before its scheduled date. A Monday schedule therefore reviews the preceding week. **Mark reviewed** clears the local reminder and returns to the current week.

Completed work needs a completion date within the period. Remaining work includes open, undated commitments and those due through that week's Sunday. Follow-ups include waiting rows due by the cutoff. The report uses current files and does not reconstruct past task states from Git.

Uncategorized captures are timestamped bullets such as `- 14:35 Look into Axum` without a tag or wiki link, in dated journal notes or Daily Note pack rows. This is a filing heuristic. Matching Weekly Review pack rows appear by their Monday `week` field, regardless of filename.

**Save dated note** creates `notes/weekly-summary-YYYY-MM-DD.md` using the period end date. It refuses to overwrite a file or save a partial scan. The summary is an ordinary note in the vault, visible to people who can read the vault. Existing weekly plans are left intact.

## Configure sources

Optionally create `.cortex/intelligence.yaml` in the vault. The following example skips two paths, maps a custom collection and gives waiting tasks a dedicated follow-up property.

```yaml
excluded:
  - notes/private/
  - collections/work/confidential.md
collections:
  tasks:
    follow_up: chase_on
  work:
    status: stage
    due: deadline
    priority: urgency
    completed: finished_on
    done: shipped
    waiting: blocked
    parked: deferred
```

Mappings use the Tasks field names and status values by default. Without a follow-up mapping Cortex uses the mapped due field. Priorities are `p1`, `p2`, `p3` or `high`, `medium`, `low`. Exclusions match whole vault-relative paths or directory prefixes, case-insensitively. Use forward slashes without wildcards. Invalid settings stop the briefing. Hidden directories, templates, assets, collection indexes and symlinks are skipped.

Exclusions govern these reports across the app, CLI and MCP. They do not restrict general vault access, search or previously saved copies.

## Run without Home

```sh
cortex brief
cortex brief --at 2026-12-14 --json
cortex brief --weekly
cortex serve --brief-at 08:00 --review-day mon
```

The MCP tool `brief` accepts an optional `at` date. JSON includes both the queue and review. Dates default to the calling machine's local calendar date.

An enabled client refreshes on open, date rollover, return to Home and the selected schedules. Changes while Home is visible are batched. During editing, ordinary saves wait for the next Home visit or scheduled refresh. Missed runs collapse to the latest slot. Personal schedules stop with the client.

The optional server flags run independently on the host's clock, including when no browser is open. The host checks the latest slots at startup, logs counts only and signals connected clients to refresh. Restart without the flags to stop the host schedule. No process runs after both the app and server exit. A system scheduler can invoke the read-only CLI separately.

## Recover writing

Open a note and choose **Version history** to compare earlier text. History follows detected moves through both sides of a merge. If a heavily rewritten file cannot be matched, the list may stop at the move. Confirming **Restore this version** checkpoints saved changes to that note in Git even with auto-commit off. To recover the displaced writing, reopen history and choose **Checkpoint note before restore**. Staged changes to the note, conflicts or an edit after the preview can block restoration.

Deleting a folder moves its Markdown notes into Trash individually. Move attachments or links out first. Converting a collection to a checklist also puts the original rows in Trash. Empty folders have no separate Trash entry.
