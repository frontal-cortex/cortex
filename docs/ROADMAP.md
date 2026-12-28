# Cortex Roadmap — toward Notion parity, the local-first way

This document tracks what Cortex set out to build to be a credible Notion
alternative **without ever betraying the project's ethos**, what of that is
built, and what is left. It is plain text, committed to the repo, and versioned
like everything else: the plan is as portable as the data.

**Last checked against the code: 2026-12-28, at `e11c910`.** Every status below
was read from the source at that commit, not from running each feature, so a
`[x]` means the code is there, not that it was clicked through that day. The
audits in [`docs/parity/`](parity/) date from 2026-09-09 and are older than
this page: all sixteen rows of `parity/proposed-backlog.md` are built, and
several gaps `parity/notion-parity.md` records (columns, buttons, bulk edit,
reminders, a phone app) have since closed.

See also the [Organizer guide](organizer.md), the
[proactive Cortex plan](intelligence.md), [serving a vault](SERVE.md),
[voice and the assistant](voice.md) and the [iPhone app](../ios/README.md).

## Guiding principles (every feature must satisfy these)

1. **Files are truth. `.brain/` is a throwaway cache.** Every feature must
   survive `rm -rf .brain/` with no data loss — only a rebuild.
2. **Never write derived or volatile data into notes.** Rollups, link-preview
   metadata, tab/session state, search rank — all computed and cached in
   `.brain/`, never serialized into a `.md` file (it goes stale and pollutes
   diffs).
3. **Markdown-first and degradable.** Every block must render acceptably in
   GitHub / Obsidian / a plain text editor without Cortex. Prefer established
   conventions: GFM, `> [!note]` admonitions, `<details>`, `$$…$$` math.
4. **Config is committed, human-readable YAML.** Schemas, views, and settings
   live as plain files in the repo (`.cortex/`), not as opaque DB rows.
5. **Diffs stay clean.** Frontmatter keys stay sorted; an edit to one field
   should touch one line in one file.

## Storage layout

As built. It differs from the first plan: a database is a folder under
`collections/`, its schema is in `.cortex/schemas/`, and its saved views are in
the frontmatter of its own page.

```
my-vault/
├── notes/                      ← ordinary notes, in any folders
│   ├── journal/YYYY-MM-DD.md       daily notes (a convention)
│   ├── projects/
│   │   ├── _index.md           ← optional page for the folder
│   │   └── alpha.md
│   └── alpha.comments.yaml     ← comment threads, a sidecar beside the note
├── collections/                ← databases, one folder each
│   └── tasks/
│       ├── _index.md           ← the database's page: `type: database`,
│       │                          saved `views:` in frontmatter, free prose below
│       ├── _template-<slug>.md ← row templates (not rows)
│       └── <row>.md            ← one note per row; columns are frontmatter keys
├── data/<name>.csv             ← optional CSV tables a view can read
├── templates/                  ← note templates ({{date}}, {{time}}, {{title}}, {{uuid}})
├── assets/                     ← images & files (referenced by relative path)
├── .trash/                     ← COMMITTED soft-deletes: the note plus a
│                                  .meta.yaml (original path, title, deleted_at)
├── .cortex/                    ← COMMITTED user config (portable, readable)
│   ├── settings.yaml
│   ├── favorites.yaml
│   ├── schemas/<key>.yaml      ← typed properties, per collection or note `type`
│   ├── members.yaml            ← the people a `person` property can name
│   ├── packs.yaml              ← installed template packs
│   └── intelligence.yaml       ← optional: exclusions, per-collection mapping
├── .brain/                     ← GITIGNORED cache (safe to delete, rebuilt on open)
│   ├── index.db                ← notes, full-text search, links and relations
│   ├── ui-state.json           ← recently opened notes (disposable)
│   ├── previews/               ← cached bookmark previews
│   └── assistant/              ← the assistant's record of requests
├── VAULT.md
└── AGENTS.md
```

`.cortex/` vs `.brain/` is the load-bearing distinction: **`.cortex/` is
authored config you'd want on another machine; `.brain/` is a rebuildable
cache.** Opening a vault makes sure `.gitignore` contains `.brain/`.

---

## Status legend

`[ ]` not built · `[~]` partly built · `[x]` built · effort of what is left: S / M / L

---

## What is left, in order

The short list. Each line is explained in the section it belongs to.

1. **A request can be carried out twice.** A capture is written once however
   often it arrives; an assistant request and an uploaded picture or file are
   not protected that way, so a lost answer followed by a re-send repeats the
   work. · S–M
2. **The desktop editor can overwrite a newer edit.** The iPhone saves a note
   only if it has not changed underneath it. The desktop editor and the served
   web app do not yet, and need a way to show a refused save first. · M
3. **Shipping.** The iPhone app is signed with a free personal team, so it
   lasts seven days per install: a paid developer account gives year-long
   signing and TestFlight. The desktop updater has no signing key, and the
   release is not notarized. · S, plus accounts
4. **The assistant on the desktop.** The record of what Claude did, with undo
   per request, has a screen only on the iPhone. · S–M
5. **#8 tabs**, **#4 sub-pages**: the two original items still half built. · M each
6. **Small leftovers** from items otherwise done: a template picker, an icon
   upload, a sidebar tag list, PDF export, a Commit action in the palette,
   `confirm()` on deleting a database row. · S each
7. **A property index** for databases past a few thousand rows. · M–L
8. **Hosted publishing** (`cortex.site`). Not started. · L

---

## Tier 1 — the features that *define* Notion

### #1 Databases / collections with views  · `[x]`, except scale
A **collection is a folder**; each note is a **row**; **columns are frontmatter
keys**. Nothing new is stored per row.

Built: nine view kinds (table, board, calendar, gallery, list, chart, stats,
tracker, timeline); filter, sort, group, date buckets and summaries, all done
in `cortex-core` so the app, CLI and MCP agree; cell editing that writes one
frontmatter line; board drag; bulk edit; row templates; a row opens as a note
or to the side. A view can be embedded in any note, and can read a CSV.

Left:
- **No property index.** Every view reads the row files again (helped only by
  an in-memory cache of parsed files). Add a `props` column to the index when a
  collection gets large. · M–L
- Dragging to reorder cards within a board column, and to reschedule on the
  calendar or timeline. · M
- Table sub-groups, dragging columns into a new order, a wrap toggle. · S–M

### #2 Typed properties  · `[x]`
Seventeen types, declared in `.cortex/schemas/<key>.yaml`: text, number, date,
date range, checkbox, select, multi-select, status, url, person, files,
relation, rollup, formula, and four read from git (created and edited, time and
by). Colours live in the schema, never in the note, and the value in the file
stays canonical: an unknown value is shown, never rejected. Typed editors
exist for each. There is no vault-wide registry; schemas are per collection or
per note `type`.

Left: email, phone and unique-id types. · S

### #3 Relations & rollups  · `[x]`, with one difference
Relations, reverse relations, rollups and formulas are built. Rollups and
formulas are computed on every read and never written.

Differences from the plan, and what is left:
- A relation is stored as the related rows' **titles** in a frontmatter list,
  not as `[[wiki-links]]`. Renaming a row rewrites the values that point at it.
- Relations are indexed and drawn in the graph, but they do not show under
  Backlinks, and `[[…]]` inside other frontmatter values is still not indexed. · S
- A rollup or formula cannot be edited once made, only renamed, reformatted or
  deleted. · S

### #4 Nested / sub-pages  · `[~]` · M
Built: a folder can have a page (`<folder>/_index.md`; Obsidian's
`<folder>/<folder>.md` is read too), the sidebar and breadcrumb nest by it, and
a database can sit under another page with `parent:`.

Left: a `/page` command that makes a child note and inserts its link, and a
list of children shown in the page itself (derived from the folder, nothing
stored). Today children appear only in the sidebar.

### #5 Richer blocks  · `[x]`

| Block    | On disk                                                    |
|----------|-----------------------------------------------------------|
| Toggle   | `<details><summary>…</summary>…</details>`                 |
| Callout  | `> [!note]` and four other kinds (GFM / Obsidian)          |
| Divider  | a rule (see below)                                         |
| Bookmark | plain `[title](url)`; preview card cached in `.brain/`     |
| Math     | `$…$` / `$$…$$` (KaTeX)                                    |
| Columns  | `::: columns` … `:::` … `::: end` lines; degrades to stacked |

Also built, beyond the plan: database view and chart blocks, note embeds
(`![[note]]`), web embeds, buttons, a file block, highlighted code with a
language picker, `==highlight==`, underline, image width and alignment.

Left: the divider appears to be written as `***`, where the plan said `---`
(read from the exporter, not run). A table-of-contents block and synced blocks
do not exist. Text colour is not saved, by choice. · S

---

## Tier 2 — git-native wins (where we can *beat* Notion)

### #6 Per-note history + restore  · `[x]`
A version rail, a line diff against the current note, and Restore. History
follows a note across renames. Restoring first commits the note as it stands,
so a restore can itself be undone.

### #7 Trash / soft-delete  · `[x]`
Deleting moves a note to `.trash/` with its original path, committed, so it
restores on any clone. A Trash section in the sidebar restores or deletes for
good; old entries are pruned after `trash_retention_days` (30 by default). The
iPhone app lists and restores the trash too.

Left: deleting a database row still asks with a `confirm()` although the row
goes to the trash; Empty trash asks nothing at all. · S

### #8 Tabs + back/forward  · `[~]` · M
Built: back and forward (⌘[ / ⌘], buttons in the top bar, the browser's own
history when served). The last note is reopened on launch.

Left: tabs. A tab bar was built and taken out again because it corrupted the
history, so this needs a design first, together with split panes. The mouse's
back and forward buttons do nothing on the desktop, and the history is lost on
restart.

### #9 New-from-template + variables + daily notes  · `[~]` · S
Built: `create_note_from_template` with `{{date}}`, `{{time}}`, `{{title}}`,
`{{uuid}}`; Today (top bar, Home, ⌘⇧T) from `journal_template`, which may also
name a collection so that today is a row. A template with `{{placeholders}}`
in its frontmatter no longer breaks the note list.

Left: a picker. A template is reached only as one palette action each. The
richer date words (`{{today+7}}`, `{{monday}}`) work in row templates only.
Previous and next day, and weekly or monthly notes, do not exist.

### #10 Cover images + custom icons  · `[~]` · S
Built: `cover` in frontmatter with add, change, remove and drag-and-drop; an
image `icon` is drawn in the note.

Left: no control to upload an icon (only the emoji picker), and the sidebar
and breadcrumb print an image icon as its path.

### #11 Command palette  · `[x]`
⌘K finds notes; `>` or ⌘⇧P lists actions, about thirty of them, including one
per template and the open note's own buttons.

Left: a Commit action. · S

---

## Tier 3 — nice-to-have

- **Outline / TOC** · `[x]` — headings in a side pane (⌘⇧O).
- **Tag browser** · `[~]` — nested tags with counts and a page per tag exist,
  and `#` completes in the editor. There is no list of all tags: a tag page is
  reached only from a tag on a note. · S
- **Daily notes** · `[x]`, as something larger — a calendar of everything
  dated (journal, rows, tasks), on the desktop and the iPhone. It opens what
  exists; it cannot make a journal note for a day. · S
- **@-mentions** · `[x]` — people, today / tomorrow / yesterday, and notes. A
  mention of a person is plain text: nobody is told. · M
- **Comments** · `[x]` — a committed sidecar beside the note.
- **Export** · `[~]` — a note to HTML, a collection to CSV or HTML. No PDF and
  no print stylesheet. · S
- **Theme toggle** · `[x]` — light / dark / system in `.cortex/settings.yaml`,
  plus an accent and a palette file.

---

## Built since, and never on this list

What the product has grown beyond the original plan. Each has its own guide.

- **Capture, briefing and Home** — a daily queue of tasks due and commitments,
  with done, snooze and undo; a weekly review. [briefings.md](briefings.md)
- **Organizer** — an inbox over captures, open loops, duplicates and broken
  links, proposals shown as a diff with undo. [organizer.md](organizer.md)
- **Voice** — local speech-to-text, spoken commands with confirm and undo.
  The engine is in Linux builds only. [voice.md](voice.md)
- **The assistant** — a spoken or typed request carried out by Claude inside
  the vault, with a record and undo per request. [voice.md](voice.md)
- **`cortex serve`** — the open vault served to your own devices over
  Tailscale, as a web app; can run as a login service. [SERVE.md](SERVE.md)
- **The iPhone app** — native: Home, reading and editing, capture by voice,
  photo, file or typing, the calendar, database views, reminders, an offline
  copy and a queue for captures made while the computer is away, Home Screen
  and Lock Screen widgets, shortcuts and the share sheet.
  [ios/README.md](../ios/README.md)
- **Gmail and Google Calendar** — read-only triage and agenda on the desktop,
  with your own Google Cloud client. [google.md](google.md)
- **Marketplace** — template packs, installed and updated with per-file
  hashes. [marketplace.md](marketplace.md)
- **Trackers and dashboards** — habit grids, stats tiles, charts.
  [habit-tracker.md](habit-tracker.md), [finance-tracker.md](finance-tracker.md)
- **Importers** — CSV, a folder of Markdown, a Notion export.
- **CLI and MCP server** — the same core from a terminal or an agent; an
  agent's change lands on a branch and is reviewed as a diff.
  [agent-integration.md](agent-integration.md)
- **Also** — search with operators and snippets, links rewritten when a note
  is renamed, backlinks with unlinked mentions, the graph, git sync with a
  conflict screen, live co-editing over a relay you host, a terminal pane,
  CI, releases and an in-app updater.

### What is left in these

- **Sending twice.** Give an assistant request and an upload a name the host
  writes once, as a capture already has. · S–M
- **Safe saving on the desktop** and in the served web app. · M
- **The assistant's record on the desktop.** The commands exist; no screen
  calls them. · S–M
- **Voice outside Linux.** The speech engine is not in the macOS package. · M
- **The iPhone app**: views are arranged on the desktop only, with no cell
  editing or card dragging on the phone; the offline copy is read-only and
  leaves out the calendar and the assistant's record; the weekly review and
  briefing settings are not on the phone; reminders are local, with no push. · M
- **Signing and distribution**: a paid Apple developer account for the phone;
  an updater key, notarization and Windows signing for the desktop. · S
- **Serve**: several vaults at once, starting `tailscale serve` by itself; the
  Linux service unit has not been run. · M
- **Google**: one-click sign-in is in progress on a branch, not in `main`. A
  distributed app would need Google's verification. · M
- **Marketplace**: the official index is not live, so the app shows the
  bundled packs. · S
- **Android**: nothing built. [MOBILE.md](MOBILE.md) · L

---

## Publishing (decided 2026-09-08)

Notes can be put on the internet for others to read. Private by default: a
note is published only with `publish: true` in its frontmatter (or a `public`
tag); site-level settings are the `site_title` / `site_home` keys in
`.cortex/settings.yaml`, so agents can mark notes through files too — but only
a person builds or pushes the site.

**Static site generator · `[x]`.** `cortex publish --out DIR`, and a Publish
dialog in the app. One page per published note, assets, an index, a search
JSON. A link to an unpublished note degrades to plain text so nothing leaks.
Database views render as static tables; callouts, columns, highlights and
buttons render. It can push a `gh-pages` branch or write a GitHub Action.

Left: embeds are not inlined (`![[note]]` becomes a link), math is shown as
its source, there is no file for a custom domain. · S–M

**Hosted service (`cortex.site`), a separate repo · `[ ]`.** Because the vault
is git, the interface is a git remote: add it, push, the server runs the same
`cortex publish` and serves `name.cortex.site`. Payment gates the remote (no
active subscription → push rejected with a link to pay); Stripe Checkout for
cards, Lightning if true micropayments are wanted. Server state is just repo,
build output, paid-until. Not started. · L

---

## Further out

Gaps a Notion or Obsidian user would notice that were never on this list, none
of them started: block references (`^id`), a canvas, a raw Markdown source
mode, vault-wide search and replace, a permissions and sharing model,
notifications for mentions, custom CSS and community themes, `cortex://` links
and a global hotkey on the desktop.
