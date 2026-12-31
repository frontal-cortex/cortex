# Vault Structure

Documents the conventions for what lives where in a Second Brain vault.

## Overview

A vault is a plain git repository. The app enforces minimal structure — it
creates three top-level directories and otherwise stays out of the way.

```
my-vault/
├── notes/           ← All user notes (see below)
├── collections/     ← Databases: one folder each, one note per row
├── templates/       ← Note templates
├── .brain/          ← App metadata (gitignored)
└── VAULT.md         ← Vault conventions, written on first open
```

## `notes/`

Every note the user creates lives here. The user controls the folder
structure entirely — create subdirectories freely via the `+` button in
the left panel.

**Convention** (not enforced):
- `notes/journal/YYYY-MM-DD.md` — daily notes (created by the Today button)
- `notes/work/`, `notes/personal/`, etc. — any grouping that suits the user

**Comments** on a note live beside it, never in it: `notes/foo.comments.yaml`
is a committed list of threads on `notes/foo.md`, each anchored to a quoted
passage (`quote` + which `occurrence`), with author (git identity), `created`,
`resolved` and `replies`. The sidecar is not a note — it is never indexed,
listed or published — and it moves with the note on rename.

Empty directories are tracked via `.gitkeep` files so git preserves them.

## `collections/`

A folder under `collections/` is a database. Every note in it is a row, its
frontmatter the row's properties, typed by `.cortex/schemas/<name>.yaml`.
Files whose name starts with `_` are the collection's own and never rows.

A collection speaks to two readers, the owner and the agents that fill it in,
and what is written for one is kept out of the other's way:

| What | Where | Who reads it |
|---|---|---|
| The dashboard: views, buttons, a line or two of orientation | `collections/<name>/_index.md` | The owner |
| What a row is, and what each property means and how to fill it | `description:` on the schema and on each property in `.cortex/schemas/<name>.yaml` | Agents (`cortex schema`, `cortex guide`, MCP `get_schema` / `collection_guide`); the owner as a column's tooltip |
| How to work there: the steps a status goes through, required properties, naming, what automation reads or writes | `collections/<name>/_agents.md`, the collection's **guide** | Agents; the owner through **Agent guide** in the command palette |
| The shape of a new row | `collections/<name>/_template-<name>.md` | The app's **+ New**, `cortex set` on a missing row |

Two rules follow, and `AGENTS.md` states both:

- **Nothing for agents goes on `_index.md`.** A paragraph explaining what a
  script does with `status`, or which properties an agent must set, belongs
  in the guide; a sentence on what `servings` means belongs in that
  property's `description`.
- **A description is a field, not a YAML comment.** The app and the CLI
  rewrite a schema when a property changes, and comments do not survive
  that; `description:` does.

```yaml
# .cortex/schemas/backlog.yaml
description: One row per task for the overnight runner.
properties:
  - name: status
    type: select
    description: Where the runner is with it. Only the runner sets in_progress.
    options: [...]
  - name: priority
    type: number
    description: Lower runs sooner; ties go to the smaller effort.
```

```markdown
<!-- collections/backlog/_agents.md -->
The runner takes `status == planned` rows, lowest `priority` first, and sets
each to `in_progress`, then `done` or back to `planned`. It writes the branch
name and the outcome into `notes`.

Add a row for anything to try unattended: the title is the task in one line,
the body is the brief handed to the worker.
```

The guide is the one file in a vault that an agent follows rather than only
reads, and only for how rows of its own collection are read and written. It
cannot authorise a command, a setting, a network request, a publish, or a
write anywhere else. A guide that a template pack installed carries `pack:
<id>` in its frontmatter and is reported as the pack author's words;
rewriting it with `cortex guide <name> --write` makes it the owner's.

## `templates/`

Template files are plain `.md` files. Any file here appears as a template
option when creating a new note. The user owns all templates; the app
never writes default templates.

**Special file**: `templates/daily.md` — used automatically by the Today
button if it exists. Supports `{{date}}` and `{{title}}` variable substitution.

## `.brain/`

App-managed metadata. Always gitignored. Safe to delete at any time —
the app rebuilds it by scanning the vault on next open.

| File | Description |
|------|-------------|
| `index.db` | SQLite database: full-text search (FTS5), note entries, link graph |
| `ui-state.json` | Disposable UI memory: the last 10 opened notes (the sidebar's Recent section). Settings live in `.cortex/settings.yaml`, which is committed. |
| `previews/<sha256>.json` | Bookmark cards: a page's title, description, favicon and image, fetched once per URL. Derived, so never in the note; delete and the cards refetch |

## `VAULT.md`

Written once on first vault open. Documents the vault structure and
conventions for the user. Edit freely — the app never overwrites it.

## Note format

Every note is a Markdown file with optional YAML frontmatter:

```markdown
---
title: My Note
type: note
tags: [ideas, project-x]
created: 2024-01-15
---

Body text. [[Link to another note]] works here.
```

Frontmatter keys are always sorted alphabetically (`created`, `tags`,
`title`, `type`) to keep git diffs clean.

The body is GitHub-flavoured Markdown. Formatting that GFM has no syntax
for uses the same conventions Obsidian and GitHub already render, so the
file stays legible without the app:

| In the editor | In the file |
|---|---|
| Callout | `> [!tip] text` |
| Toggle | `<details><summary>Title</summary>` … `</details>` |
| Toggle heading | `<details><summary><h2>Title</h2></summary>` … `</details>` |
| Highlight | `==text==` |
| Underline | `<u>text</u>` |
| Resized image | `<img src="assets/pic.png" alt="pic" width="480">` |
| Database view | a `cortex-view` fenced block |
| Bookmark card | `[Label](https://…)` alone in a paragraph — a paragraph that is exactly one web link |
| Web embed | `<https://…>` alone in a paragraph (a CommonMark autolink; a bare URL stays text) |

Text colour has no file form and is not saved.
