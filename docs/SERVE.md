# Serve mode: Cortex on a phone, over Tailscale

Status 2026-09-15: built. The desktop app behaves as before; serving is off
until you switch it on.

The desktop app serves itself to your own devices. A phone on the same
tailnet opens `https://<machine>.<tailnet>.ts.net`, adds it to the home
screen, and from then on opens Cortex like an app: the same notes,
collections, trackers, search and capture, on the vault that already lives on
the desktop. The phone is a window onto that vault, not a second copy of it —
there is nothing to sync, nothing to merge on a phone, and agents keep running
where they already run.

`docs/MOBILE.md` is the other path: a native Tauri build with its own clone of
the vault. The two are complementary. Serve mode needs no store or signing,
works on iOS and Android from one build, and keeps the agentic half of the app
on the host — but it needs a connection to that host. The native app works
offline and costs a platform port per target.

## Using it

### From the desktop app

1. Settings → **Serve to my devices** → switch on *Serve this vault to my
   devices*. The app starts a server on `127.0.0.1:4870` for whichever vault is
   open, and remembers to do so on the next launch.
2. Run the command the page shows, once, in a terminal:
   `tailscale serve --bg http://127.0.0.1:4870`. That puts the server on your
   tailnet at this machine's HTTPS name. The app never runs it for you: it
   changes what this machine offers on your network, so it stays your call.
3. On the phone, open the address shown (or scan the QR code), then add it to
   the home screen — on iPhone Share → Add to Home Screen, on Android the
   install prompt or ⋮ → Install app.

Installing needs HTTPS, so MagicDNS and HTTPS certificates must be on in the
Tailscale admin console; the page warns when they aren't.

### Without a desktop session

```sh
cd path/to/vault
cortex serve                       # Tailscale logins; this machine's own by default
cortex serve --allow you@example.com --allow partner@example.com
cortex serve --token               # sign devices in with a pairing code instead
cortex serve --port 5000 --dist path/to/dist --terminal
```

`cortex serve` opens the vault the way the desktop app does — index, watcher,
writer lock — prints the address, who can sign in and the `tailscale serve`
command, and serves until Ctrl-C. It needs the built frontend: `npm run build`
in a checkout, or `--dist` / `$CORTEX_DIST` pointing at one.

#### Keeping it up: a login service

Started from a terminal, the server ends with that terminal, with a restart of
the machine, or with a crash, and the phone then finds nothing. `--service`
hands the same serve to the system's own service manager, for your account
only and without root:

```sh
cd path/to/vault
cortex serve --service install --port 4871 --token   # the serve you would have typed, plus --service install
cortex serve --service status                        # installed? running? address, log
cortex serve --service remove                        # stop it and delete what install wrote
```

`--service` is a flag on `serve` rather than a command of its own because what
it installs *is* a serve: every flag given beside `install` (`--port`,
`--token`, `--allow`, `--terminal`, `--dist`, `--brief-at`, …) is what the
service runs with, and the vault is the one you are in (or `--vault`).

- **install** registers a LaunchAgent on macOS or a systemd user unit on Linux,
  and starts it. It starts again at every login and whenever it exits — a
  crash, a `kill`, a clean stop. Installing again for the same vault replaces
  the first: the old process is stopped, then the new one started. It checks
  for the app bundle first, and tells you if it did not come up, with the end
  of the log.
- **status** says whether it is installed and running (and its process ID), the
  command it runs, the names of the variables it carries, the address it
  serves and whether it answers there, and where the log is. Outside a vault it
  lists every Cortex service your account has. `--json` gives the same as data.
- **remove** stops it and deletes the service file and the log. Nothing else
  was written, so nothing else is left.

Windows has no equivalent yet; `--service` says so there.

**One service per vault.** The service is named after an opaque ID made from
the vault's path — the same ID the Linux reminders timer uses
(`docs/background-reminders.md`) — so two vaults get two services and never
collide. They still need a port each (`--port`), and a vault still has one
writer: if a `cortex serve` for it is running in a terminal, the service keeps
trying and takes over when that one stops.

| | macOS | Linux |
|---|---|---|
| Name | `com.cortex.app.serve.<id>` | `cortex-serve-<id>.service` |
| Service file | `~/Library/LaunchAgents/<name>.plist` | `~/.config/systemd/user/<name>` |
| Log | `~/Library/Logs/Cortex/serve-<id>.log` | `~/.local/state/cortex/serve-<id>.log` |

Both files are readable by you only. The log is appended to and not rotated;
serve writes a few lines per start and one per scheduled briefing.

**Environment.** A service does not start from your shell, so it has none of
what your shell exports. Install carries these into it when they are set at
install time: `PATH` (to find `tailscale`, `git` and the agent CLIs),
`CORTEX_DIST`, `CORTEX_CLAUDE_PATH`, `CORTEX_CODEX_PATH`, `CORTEX_EMBED_MODEL`,
`CORTEX_EMBED_REVISION`, `CORTEX_EMBED_DIM`, `CORTEX_GIT_TRANSPORT`,
`CORTEX_GIT_USERNAME`, the library paths a build with voice needs
(`DYLD_LIBRARY_PATH`, `DYLD_FALLBACK_LIBRARY_PATH`, `LD_LIBRARY_PATH`), on
Linux `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `XDG_DATA_HOME`, and `HOME` when
it is not your account's own home. Name anything else with `--env`:

```sh
cortex serve --service install --port 4871 --env TZ --env LANG=en_GB.UTF-8
```

`--env NAME` carries the value `NAME` has now, `--env NAME=VALUE` a value you
give, and either wins over what install would have carried by itself. The
service file always goes to your account's real home, whatever `HOME` says.

A setup that used to be a wrapper script — a vault, a port, a `HOME` of its
own for the settings and pairing code, a development build — becomes one
command:

```sh
/path/to/cortex/target/debug/cortex --vault ~/notes-for-phone \
  serve --service install --port 4871 --token --dist /path/to/cortex/dist \
  --env HOME="$HOME/notes-for-phone/.home" \
  --env DYLD_LIBRARY_PATH=/path/to/cortex/target/debug \
  --env CORTEX_CLAUDE_PATH="$(command -v claude)"
```

**No secrets in the file or the log.** A service file is plain text that
outlives the terminal, so install refuses a variable whose name says it is a
secret (`…_TOKEN`, `…_KEY`, `…_PASSWORD`, `…_SECRET`), and never carries
`CORTEX_GIT_TOKEN` or `CORTEX_OPENAI_KEY`; it tells you when one of those was
set and left out. The pairing code is not an argument and is never printed by
the service: the log and `status` name the file it is in (`serve.yaml` in the
config directory the service sees) instead, and the log says "this machine's
Tailscale login" rather than the address.

**Good to know.**

- The service runs the `cortex` you installed it with, at that path. After
  moving it, install again. After rebuilding a development build, restart the
  service (below) to run the new one.
- "At login" means your login session. A Mac that restarts unattended needs
  automatic login for the service to come back by itself; on Linux,
  `loginctl enable-linger "$USER"` starts your services at boot.
- `tailscale serve --bg` is remembered by Tailscale across restarts, so once
  both are set up the phone's address survives a restart too.
- macOS may ask once whether `cortex` may read a vault kept in Documents or
  Desktop; the service has no window to ask from, so allow it from a terminal
  `cortex serve` first.

**By hand.** Everything `status` and `remove` do can be done with the service
manager's own tools. `<name>` is in the `service` line of `status`; without
Cortex, look for it in the folder above.

```sh
# macOS
launchctl print gui/$(id -u)/<name>                  # state, pid, last exit code
launchctl kickstart -k gui/$(id -u)/<name>           # restart it
tail -f ~/Library/Logs/Cortex/serve-<id>.log
launchctl bootout gui/$(id -u)/<name>                # stop it, until the next login…
rm ~/Library/LaunchAgents/<name>.plist               # …and for good
rm ~/Library/Logs/Cortex/serve-<id>.log
```

```sh
# Linux
systemctl --user status <name>
systemctl --user restart <name>
tail -f ~/.local/state/cortex/serve-<id>.log
systemctl --user disable --now <name>                # stop it, and do not start it at login
rm ~/.config/systemd/user/<name> ~/.local/state/cortex/serve-<id>.log
systemctl --user daemon-reload
```

The LaunchAgent has been run on macOS. The systemd unit's text is covered by
tests, but it has not yet been run on a Linux machine.

### Who can sign in

- **Tailscale accounts** (the default). A request must come through
  `tailscale serve` from a tailnet user whose login is on the allow-list. An
  empty list means this machine's own login. Requests without Tailscale's
  identity headers — including anything from Funnel, and tagged devices — are
  refused.
- **Pairing code.** Devices enter a code once; the server trades it for an
  HttpOnly, SameSite=Strict cookie (Secure behind HTTPS). For a network without
  Tailscale, or trying it on this machine. With Tailscale accounts, a code can
  also be set as a second check.

Settings and the code live in this machine's app config directory
(`serve.yaml`, readable by you only), never in the vault: `.cortex/settings.yaml`
is committed, and a vault synced to two machines must not make both of them
serve.

### One writer per vault

The desktop app and `cortex serve` each index, watch and auto-commit the vault
they hold, so opening a vault takes `.brain/writer.lock`. A second host is
refused with a message naming the first; a lock left by a process that has gone
is taken over. One-shot writers — `cortex set`, an editor, an agent — never look
at it; the watcher is how the host sees what they did.

## What a served device can do

Everything in a vault: reading and editing notes, properties, every collection
view, trackers and Log today, search, the graph, comments, templates and packs,
settings that belong to the vault, git status and history. Edits it commits are
authored by the vault member whose email is the device's Tailscale login
(`.cortex/members.yaml`); otherwise they are this machine's, as always.

What it does differently or not at all:

| Feature | In the served app |
|---|---|
| Import a CSV or a Notion export zip | The browser's file chooser; the file waits in the vault's gitignored `.brain/uploads/` until imported |
| Import a folder (Markdown, unpacked Notion) | Desktop only |
| Export a note or a collection | A browser download |
| Open a link | A new tab, with the same http / https / mailto allow-list |
| Paste an image | The browser's own paste event |
| Terminal and agents | Off unless this machine switches *Let devices use the terminal* on — it is a shell here |
| Publish a site | Desktop only — it writes into a folder or pushes from this machine |
| Open or switch vaults, Leave vault | Desktop only — the server serves one vault |
| Reveal in the file manager, in-app updates, the terminal agent setting | Desktop only |

The server enforces these per request; the interface only leaves out what would
fail.

## How it fits together

```mermaid
flowchart LR
  phone["Phone — installed web app<br/>(the same React bundle)"]
  ts["tailscale serve<br/>HTTPS on ts.net, identity headers"]
  srv["cortex_app::server<br/>127.0.0.1 only"]
  desk["Desktop webview"]
  app["cortex_app::dispatch<br/>one command table"]
  core["cortex-core"]
  vault[("Vault on disk")]
  phone -- "POST /api/invoke/:command<br/>GET /api/events (SSE)" --> ts
  ts -- "http://127.0.0.1:4870" --> srv
  desk -- "invoke" --> app
  srv --> app
  app --> core --> vault
```

### One command table, two hosts

`crates/cortex-app` is the application layer both hosts share: the commands
(moved out of `src-tauri`, unchanged in behaviour), the vault watcher, the
palette follower, the terminal, the writer lock and the server. Every command
runs against one `AppCtx` holding what used to be seven Tauri states.

`cortex_app::dispatch` is the table: each command's name, its mode and its
exposure, and one `dispatch(ctx, name, args)` that turns the JSON the frontend
sends into a call. The desktop app's invoke handler (`src-tauri/src/host.rs`)
routes every call through it — a *sync* command inline, as Tauri always ran it,
a *blocking* one on the blocking pool — and falls back to the few commands it
still defines itself (the updater, the Wayland clipboard, serving). The server
routes HTTP through the same function. `crates/cortex-app/tests/parity.rs` reads
`src/lib/commands.ts` and the desktop handler list and fails when the frontend
calls a command no host defines, or when the two lists overlap.

Events go out through an `Emitter` trait: the desktop attaches one that forwards
to its webview, a running server one that feeds its event stream, and both can
be attached at once.

### The transport

`src/lib/transport.ts` is the one place the frontend reaches its backend. Inside
the desktop app `invoke` and `listen` are Tauri's; in a browser they are
`POST /api/invoke/<command>` and one shared `EventSource`. Two rules keep the
browser faithful to the desktop: *sync* commands go through a single queue, so
two quick saves arrive in the order they were made, as they did on the desktop's
main thread; and after every reconnect `vault://changed` fires once with
"everything may have changed", because events sent while a phone slept are gone.

### Saving a note only if it has not changed

Two devices can have the same note open. So that the second save does not
quietly replace the first, a writer can say which version of the note its edit
was made from, and the host writes only if the note is still at that version.

- `read_note` answers the note as it always did, with one more key beside
  `path`, `frontmatter` and `body`: `version`, an opaque token for the bytes of
  the file that was read. It changes whenever the file does.
- `write_note` takes an optional `baseVersion` next to `path` and `note`. When
  it is there, the host reads the file, compares and writes as one step, under
  the same lock every command that changes a note takes. If the file is still
  at that version it is written, and the answer is `{"version": "<new>"}`, the
  version to base the next save on.
- If the note has changed, been moved or deleted since, nothing is written and
  the answer is HTTP **409** with a sentence saying so, for example
  `"This note has changed since it was opened, so nothing was saved. Open it
  again and make the change there."` Every other failure is still 400. On the
  desktop, where there is no status, the same sentence is the error.
- The same save sent twice (the first answer was lost on the way back) is not
  a refusal: the file already holds what was asked for, so the answer is its
  version.
- `"baseVersion": "absent"` means "only if there is no note at this path yet",
  for a note made on a device.
- A writer that sends no `baseVersion` is written as before, whatever is
  there, and answered with `null`. A `version` left inside `note` (a client
  that sends back what it read) is ignored; only `baseVersion` counts.

```
POST /api/invoke/read_note   {"path": "notes/plan.md"}
→ 200 {"path": "notes/plan.md", "frontmatter": {"title": "Plan"}, "body": "…", "version": "3ddb7516…"}

POST /api/invoke/write_note  {"path": "notes/plan.md", "note": {…}, "baseVersion": "3ddb7516…"}
→ 200 {"version": "f32eb028…"}        written
→ 409 "This note has changed since it was opened, so nothing was saved. …"
```

The version goes beside the note in the read, not into the `Note` type and not
into a second command. A second command could not be trusted: a version asked
for after the read may belong to a newer file than the one the device is
showing. And the note itself is a shape every part of Cortex passes around
(the editor, the CLI, the MCP server, the phone), which now does not change.

What this covers is every writer that goes through the command table: the
desktop window, the served app, the iPhone. Something that writes the file
directly (an editor, an agent, `git`) takes no lock, so a write of its own in
the instant between the host's comparison and its write could still be
replaced; the host cannot close that from its side. An edit such a program made
any earlier is seen by the comparison and the save is refused.

The iPhone app saves this way. The desktop editor and the served web app do
not yet: they save as you type, from several places, and need a way to show a
refused save before they can ask for one.

`src/lib/host.ts` asks `/api/capabilities` whether the browser is signed in and
what this host allows; the front door (`PairScreen`) handles *not signed in*,
*can't reach the server* and *no vault open*.

## Security

- **Loopback only.** The server binds `127.0.0.1`. Tailscale terminates TLS and
  forwards.
- **Identity or code on every API request**, as above. Static files — the
  open-source app shell — are served without it; nothing under `/api` is.
- **Only the app's own requests.** A Tailscale login is proved by a header the
  proxy attaches to whatever the browser sends, so a page on another site could
  otherwise post to the vault in the background. Every `/api` request must come
  from this app's own origin (`Sec-Fetch-Site`, or `Origin` against the address
  asked for), and every body must be JSON — which a cross-site form or a
  no-questions-asked fetch cannot claim. Requests from a program rather than a
  browser (`curl`, scripts) carry no site and are unaffected.
- **Paths stay inside the vault.** Arguments that name a place (`path`,
  `source`, `into`, …) must be vault-relative with no `..`; absolute paths are
  refused. Commands that take host paths or drive the desktop answer 404, the
  terminal 403 unless switched on, and the palette command answers with the
  vault's own `theme_file` whatever path it is sent.
- **Uploads** are staged under the vault's `.brain/uploads/<random id>/` and
  addressed by that handle only; requests are capped at 96 MB.
- **Headers.** The app's CSP, `nosniff` and `no-referrer` on every file.

## The installed app

`public/manifest.webmanifest` and `public/icons/` (generated from
`src-tauri/app-icon.svg`) make it installable; `index.html` carries the iOS
metadata and `viewport-fit=cover`, and `#root` keeps to the safe area. A small
Vite plugin writes `sw.js` at build time with that build's file names: it caches
the app shell only — never `/api` — so the app opens instantly and, offline,
shows its own "can't reach" screen. It registers only outside the desktop app.

## Where this differs from the plan

- **A dispatch function, not a macro.** The plan had each command declared once
  in a macro expanding to both a Tauri command and an HTTP route. One function
  both hosts call does the same with less machinery, and parity holds by
  construction; the parity tests cover what's left.
- **A hand-written service worker** instead of `vite-plugin-pwa`: the shell
  cache is a few lines, and no dependency.
- **The terminal needs no WebSocket.** Its existing commands run over HTTP, its
  output arrives on the event stream, and the ordered queue keeps keystrokes in
  order.
- **Imports upload files** rather than gaining bytes variants of every import
  command, and folder imports stay on the desktop.

## Not in this build

Offline editing on the phone (the native path in `docs/MOBILE.md`), running
`tailscale serve` automatically, exposure to the public internet, serving
several vaults from one server, push notifications.
