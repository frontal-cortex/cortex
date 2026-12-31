# Cortex

A local-first second brain: a Notion-style knowledge base where your data is a plain git repository. It has a desktop app, a CLI and MCP server for AI agents, and a native app optimized for the iPhone Duo.

![A task board in Cortex: the Tasks collection grouped by status, with Today, This week, Upcoming, Inbox, Board and chart views](docs/screenshots/hero-board.png)

## What makes this different

- **Your data is a git repo.** Every note is a Markdown file. Open the vault in any text editor and it makes sense. Push it to GitHub, a self-hosted Gitea instance, or a bare repo on a NAS — your choice.
- **Always human-readable.** YAML frontmatter, standard Markdown. No proprietary formats or binary databases. The app is a lens; the files are the truth.
- **AI agents are first-class.** The `cortex` CLI and `cortex mcp` server give agents the same semantics the app has; anything that deserves a look goes through `cortex propose`, which lands as a proposal you review — diff first — and apply or discard, the same way you'd review a pull request.
- **Local-first.** Works fully offline. Sync is explicit, not a background assumption.
- **Bring your own everything.** Storage, git host, AI provider. No required cloud services.

## Status

Usable daily. Notes, wiki links, backlinks, graph, a calendar of everything dated in the vault (see [docs/calendar.md](docs/calendar.md)), databases with typed properties and views, templates, history and restore, trash, git sync with conflict resolution, team members, live collaboration over an optional relay, a filesystem watcher, desktop-palette theming, a CLI, an MCP server, publishing chosen notes as a static site (see [docs/publishing.md](docs/publishing.md)), and a template marketplace — note templates and databases installed as plain files, from the app, the CLI or an agent (see [docs/marketplace.md](docs/marketplace.md)).

Open [Organizer](docs/organizer.md) on Home to turn captures into tasks, review open promises, rediscover related notes and preview reversible changes. Use your existing Claude Code or Codex sign-in for optional capture analysis, or stay offline. [Run scheduled passes](docs/organizer.md#run-without-an-open-app) with the app closed. Automatic rules require a desktop dry run and explicit approval.

Connect [Gmail and Google Calendar](docs/google.md) from Home → More on desktop for local triage, follow-ups and private time planning. Start read-only and approve changes separately.

[Talk to Cortex](docs/voice.md): say a thought, finish or move a task, or ask what is due and answer the briefing out loud. Switch the assistant on and anything else you say goes to Claude on your own computer: it researches, answers, logs what you show it in a picture, and writes the result into the vault. Speech is transcribed on your own computer, changes are confirmed until trusted, and each change can be undone while what it wrote is still as it was written.

Enable [daily briefings and weekly reviews](docs/briefings.md) from Home for offline reminders from Tasks and dated Markdown checkboxes. Use Done and Undo on desktop or in a signed-in browser. Choose optional [Linux background reminders](docs/background-reminders.md) or a private [30-day check](docs/pilot.md). Run `cortex brief` for the same source data in a terminal.

## Optimized for the iPhone Duo

![Cortex on an unfolded iPhone Duo: the list of the vault beside Home, where what is due is one list](docs/screenshots/duo/open-home.png)

The [native SwiftUI app](ios/README.md) is designed for the Duo's two displays, not stretched from a phone layout. Unfolded, the list of the vault sits beside the page you are reading. Folded, the outer display is for checking what is due and capturing a thought. The controls are one rail on the right in both poses, so no button moves when you open the phone.

| | | |
|---|---|---|
| ![Folded: Home, with what is late, due today and due tomorrow as one list](docs/screenshots/duo/closed-home.png) | ![Folded: a conversation with Claude that logged a meal and answered a follow-up](docs/screenshots/duo/closed-claude.png) | ![Folded, light theme: the calendar, with a dot for each thing on a day](docs/screenshots/duo/closed-calendar.png) |
| **Home.** What is late, due today and due tomorrow as one list. Tick a task, move it to another day, or add one. | **Claude, on your own computer.** Say, type or photograph something. Claude files it in the vault and answers, and each change can be taken back. | **Calendar.** Everything dated in the vault, by day: journal, tasks and the rows of every collection. |

| | |
|---|---|
| ![Unfolded: the month beside the picked day's journal note and what was logged that day](docs/screenshots/duo/open-calendar.png) | ![Unfolded: a note with a quote, a checklist and due dates, beside the list of notes](docs/screenshots/duo/open-note.png) |
| **Room for two columns.** Unfolded, the calendar puts the month beside the day you picked. | **Read and edit.** Tap a page twice to edit it in place. A task's day is chosen on a calendar, not typed. |

- **Capture without stopping.** Hold the capture button to talk, or slide to the camera, a file or the keyboard. Captures made while the computer is out of reach are kept on the phone and sent later.
- **Works away from the desk.** The phone keeps a copy of what it last showed, and reminds you of tasks due with local notifications.
- **Outside the app.** Home Screen and Lock Screen widgets, shortcuts and the share sheet. A request Claude is still working on shows in the Dynamic Island.

The app opens on a sample notebook. To use your own vault, connect it to the desktop over Tailscale with [Cortex Serve](docs/SERVE.md); the vault and its git history stay on your computer.

## A look around

| | |
|---|---|
| ![The editor: a callout, highlighted Rust, KaTeX maths, a highlight and dated checkboxes](docs/screenshots/editor.png) | ![Search with operators and snippets: borrow tag:rust](docs/screenshots/search.png) |
| **The editor.** Blocks, code with highlighting, math, callouts, toggles, `==highlights==`; everything round-trips to plain Markdown. | **Search.** `"phrases"`, `-word`, `OR`, `tag:` / `type:` / `path:`, with a snippet per hit. |
| ![The marketplace: featured template packs, each listing the views it adds](docs/screenshots/marketplace.png) | ![The calendar: a month with a dot for each thing on a day, and the picked day's list beside it](docs/screenshots/calendar.png) |
| **The marketplace.** Template packs are plain Markdown and YAML; install, update and remove never touch a file you edited. | **The calendar.** Everything dated in the vault on one month: journal notes, tasks and collection rows, grouped by where they are filed. |

The web app that Cortex Serve hands to a browser folds to phone width too: drawer sidebar, card tables, week strips.

## Tech stack

- [Tauri 2.0](https://tauri.app) — native app (macOS, Windows, Android)
- SwiftUI — the native iPhone Duo app in [`ios/`](ios/README.md), with its widgets, shortcuts and share extension
- React + TypeScript + Vite — frontend
- [BlockNote](https://blocknote.dev) — Notion-style block editor
- `git2` (libgit2) — cross-platform git operations
- SQLite (bundled) + FTS5 — local full-text search index
- A Cargo workspace: `crates/cortex-core` (the vault model, shared), `crates/cortex-cli` (the `cortex` binary + MCP server), `src-tauri` (the app)

## Development

**Prerequisites:** Rust, Node 18+, and [Tauri system dependencies](https://tauri.app/start/prerequisites/) for your platform.

```bash
# Install JS dependencies
npm install

# Run in development mode (hot reload)
npm run tauri dev

# Build for production
npm run tauri build

# The CLI / MCP server
cargo install --path crates/cortex-cli
```

## Vault structure

```
my-vault/
├── notes/           # Your notes, in any folders you like (starter: welcome.md, a tour/ of the features, ideas/, journal/, work/)
├── templates/       # Note templates; daily.md seeds the Today note
├── .cortex/         # Settings, favourites — committed YAML, so config travels with the vault
├── .brain/          # Cache (gitignored, always safe to delete): the SQLite index
├── VAULT.md         # Conventions, for people      ┐ written by the app on first open
└── AGENTS.md        # Conventions, for agents      ┘ and by `cortex init`
```

"New vault" in the app and `cortex init` create this layout offline, as a git
repository with an initial commit.

Notes use standard Markdown with optional YAML frontmatter:

```markdown
---
title: My Note
type: note
tags: [ideas]
---

Your content here. [[Wiki links]] supported.
```

## Agent integration

```bash
cortex init ~/my-vault                       # a new vault, offline — the same one the app's "New vault" makes
cortex init ~/my-vault --template frontal-cortex/vault-template   # …or from a template: owner/repo, git URL, or folder
cortex search "weekly review"                # same search the app has
cortex new "Week 36" --tag summary --body -  # same naming, sorted frontmatter
cortex propose "Summarise week 36" notes/summaries/week-36-2026-09-07.md
cortex settings set terminal_command=claude  # every app setting lives in .cortex/settings.yaml
cortex packs install tasks                   # a template pack (Markdown + YAML) from the marketplace; never overwrites your files
cortex tracker habits --log Exercise         # tick a habit; streaks and scores are computed, never stored
cortex publish --out ./site                  # a static site from the notes marked publish: true — never automatic
claude mcp add cortex -- cortex mcp --vault ~/my-vault
```

Direct writes show up in the app live. `propose` moves changes onto an
`agent/<name>` branch that appears in the sidebar as a proposal — you read the
diff, then Apply or Discard. Every vault also carries an `AGENTS.md` with the
rules and the cheatsheet. See [docs/agent-integration.md](docs/agent-integration.md).

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full design.

## License

MIT
