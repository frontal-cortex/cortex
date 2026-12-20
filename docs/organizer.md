# Organizing a vault

Choose **Home → More → Tools & settings → Organizer → Enable organizer** to start with local suggestions. Try Quick Capture with “Ask Alex about Axum this weekend. Renew the domain by Friday.” Open **Inbox**, expand either suggestion and check the evidence. If two people match Alex, choose one. Pick a date for the weekend or leave it blank.

On desktop, choose **Preferences → Propose**, select **Include in proposal**, then **Preview proposal**. Check the diff before applying. Cortex keeps the original capture and writes a linked task in the Tasks collection if available, or a checkbox in `notes/tasks/`. Open **History → Review undo** to inspect a reverse change. This requires a Git vault with a first commit. A changed source, conflicting edit or new commit can require a fresh proposal.

## Find work and connections

- **Inbox** shows 25 captures at a time. Timestamped journal list items and optional inbox notes are sources. Edit suggested types, titles, dates, links, tags and folders. Rules understand common English and Spanish dates relative to the journal day. Check suggestions, especially ambiguous dates, pronouns and repeated passages.
- **Open loops** includes older captures and task notes beyond the current batch. Filter promises, waiting items and questions by person, project or age. Hide removes a suggestion from your view. Use Done on a supported linked task to complete it directly on desktop or in a signed-in browser. When the briefing is active, matching tasks share their hide and snooze choices with Today.
- **Discover** combines related passages, possible conflicts, broken links, duplicate notes, inconsistent tags, projects without next actions, weekly and monthly progress, and suggested structures. A possible contradiction is a prompt to compare two passages. Read both before making a change.
- **Preferences** lets you select context notes, propose starter pages and additions, pause projects, set the review interval and export or reset learning. The Learning tab explains project-specific defaults and focus. Reviewed changes are reconciled against Git history after restart or undo.
- In the editor, look near backlinks for prior work. Offline concept vectors use a small English vocabulary of related concepts and hashed terms. For broader matches, enable [neural retrieval](#neural-retrieval). They work offline and have limited coverage. The lexical index rebuilds in memory. The vector cache in `.brain/connections.db` reuses unchanged passages and prunes stale entries on the next retrieval.
- Enable the [daily briefing](briefings.md) to include high-scoring findings within the three-suggestion daily budget. Opening Discover shows the wider list.

## Decisions and learning

Choose **Record decision** from Quick Capture or enable decisions in **Home → More → Tools & settings → Decisions**. Save the choice, why it matters, an expected result, optional starting point and review date. The weekly check-in lets you choose a due decision, inspect a stale commitment and try an adjustment. A revision links to the previous decision. Cortex follows note renames and moves made through the app, CLI, MCP and reviewed Organizer moves on the same host for the owner and signed-in profiles registered on that host. After a move outside Cortex or on another clone, check Browse → Unavailable and relink the decision. A tie shows related decisions without choosing one for you.

**Organizer → Learning** lets you set or expire project focus, inspect, pause or forget approved defaults, and opt into noticing repeated deferrals. Three matching corrections in one project can suggest a default. Two contrary edits or 90 unused days suspend it. **Less like this** changes ranking in that project with a 30-day half-life. Hiding one finding only hides that episode. Trial reviews show matching dated completions when available. A missing task or fewer postponements alone cannot establish that the work was done. Learning never grants write or provider access.

New dated decisions appear one at a time in Today. When several requested alerts are due together, an unsent review gets the next day’s slot during the seven-day catch-up window. Clear **Show in Today** to use Browse and weekly review alone. Private alerts need a separate check on the decision and notification permission on the device. Today shows the starting point and expected result. Enter an optional observation before choosing Helped or Did not help. Try a change starts from that observation. You can also schedule another check in 90 days. Drafts show up to three past outcomes with matching titles, notes, projects or tags. Stopped experiments remain visible as historical evidence. Trials keep dated reviews when extended.

Before moving the vault or switching hosts, export available decisions in decision settings. The JSON file includes personal text, so keep it private. After opening the new vault, enable decisions and use **Restore decision export** in an empty decision history. When linked paths are unavailable the records stay hidden until relinked. Restore leaves private alerts off for those records. The export excludes inaccessible records and does not migrate filing preferences or trials.

Saved decisions and trial text live in personal app data. A host administrator can read them. Token-only users rely on browser storage. Export linked decisions while their sources remain accessible. Reset learning preserves authored trials and decisions. Resetting the whole organizer clears its trials. The separate decision settings allow deletion of decision history. If two synced devices edit the same decision concurrently, compare both versions on Home and choose which to keep. Deleting a record takes precedence over a stale edit. A paused experiment still accepts outcomes on its scheduled review date.

## Scope and capture storage

Merge these settings into the vault’s optional `.cortex/intelligence.yaml`. See [source mappings](briefings.md#configure-sources) for custom task collections.

```yaml
inbox: notes/inbox
excluded:
  - notes/private
topic_threshold: 5
project_threshold: 3
```

Add local exclusions as one vault-relative path per line in `.git/info/cortex-exclusions`. Both lists apply to intelligence reads, including CLI and MCP. Ordinary vault access and search remain separate. A copy of sensitive text inside an included note is still visible. Rename, consolidation and archive previews repair recognized wiki links in included notes and frontmatter. Check external references, templates and excluded files separately. Review each move individually.

Quick Capture keeps drafts and pending entries in local browser or app storage. Entries retain their original local day and time. A journal open for editing delays delivery until it closes. Cortex retries on reconnect or reopening the vault. Open Quick Capture to recover queued text before removing a retry, changing inbox folders or clearing site data. A capture is limited to 64 KB. The host stores retry receipts outside the vault.

## Permissions and schedules

Observe shows raw captures. Suggest adds editable suggestions. Propose enables desktop review. Paired browsers can read reports and capture notes. Proposal creation, application, network jobs and rule approvals require the desktop owner.

In **Rules**, choose a folder and either a frontmatter tag alias or an unambiguous mention to link. Inspect a **Dry run** before approval. One approved rule enables Automatic. A sequence of up to five enables Autonomous. Both are limited to ten changes per run on clean, committed files. No rule archives, publishes or pushes. **Pause and clear approval** requires another dry run to restart. History shows the daily count and applied changes.

### Shared decisions

Signed-in clients on the same host share briefing schedules, snoozes, dismissals, daily exposure history, paused projects, context selections and feedback. The desktop and CLI use the host owner's profile. A verified Tailscale login matching the host owner uses that profile too. Other logins have separate profiles. A browser paired only by token keeps its own decisions locally. Separate clones and independent servers do not exchange these settings through Git.

The first connection imports existing preferences if the host has no record for the section. Changes queue locally while offline. The host merges changes by item, deduplicates retried updates and limits the daily exposure list to three IDs. Devices can show temporary differences while disconnected. Clearing site data removes pending changes and capture drafts. Execution modes, credentials, provider choices and neural permissions stay local.

Use `cortex preferences --json` to export the owner's decisions or `cortex preferences --reset` to clear them. Resetting preferences from the CLI leaves automation grants intact. Use **Pause and clear approval** or **Reset organizer** on desktop to stop approved rules. Keep one writer desktop per shared vault. The app binds automatic approval to the local clone and exclusions. Review receipts live under `.git/cortex-reviews`.

### Run without an open app

Desktop Home checks the latest 02:00 slot while the editors and Quick Capture are closed. To run read-only organizer passes on a host with no connected browser, use the following command.

```sh
cortex serve --organize-at 02:00 --brief-at 08:00 --review-day mon
```

With the desktop and server closed, a system timer can run the following command once a day. Substitute the absolute paths for your installation and vault.

```sh
/path/to/cortex --vault /path/to/vault schedule --at 02:00 --json
```

The command runs immediately for the latest due slot and exits. The time sets the slot boundary. For example, an hourly cron entry can catch up after sleep without duplicating a completed pass.

```cron
15 * * * * /path/to/cortex --vault /path/to/vault schedule --at 02:00 --json
```

Add `--apply-approved` only to allow previously approved rules to run headlessly. The command needs the same OS user, app configuration, vault and local Git clone as the approving desktop. A running host holds the writer lock and blocks the one-shot runner. The server schedule remains read-only. Slot records live in host app data. They include counts, input hashes and recent changed paths. The desktop rereads current sources to display results. Up to 40 changed sources enter a pass. A pending commit is reconciled on retry before another batch can be selected. No scheduler is installed by default.

## Optional model analysis

Open a capture in **Inbox → Optional model analysis**. Check the destination and choose **Send this passage once**. Cortex supplies extraction instructions and up to 6 KB from the selected passage. Only suggestions grounded in a matching quote are accepted. A failed request leaves local suggestions available.

- **Codex · ChatGPT sign-in** uses the installed [Codex CLI](https://developers.openai.com/codex/auth/) and its existing ChatGPT login. Run `codex login status` to check the account and `codex login` to sign in if needed. No API key or model name is required. The request goes to OpenAI and uses your Codex allowance. Cortex starts an ephemeral read-only session in a temporary directory, disables optional tools, and waits up to 90 seconds. It never imports account tokens. If your desktop launcher cannot find Codex, set `CORTEX_CODEX_PATH` to its absolute executable path.
- **Claude Code · Claude account** uses your existing Claude Code subscription login. Check it with `claude auth status` or sign in with `claude auth login`. No API key or model name is required. Each approved request sends the selected passage to Anthropic and counts toward your Claude plan limits. Cortex runs Claude Code in a temporary directory with safe mode, built-in tools disabled, strict MCP configuration and session persistence off. Managed organization policies can still apply. If the launcher cannot find the CLI, set `CORTEX_CLAUDE_PATH` to its absolute executable path.
- **Local** uses an OpenAI-compatible chat service on `127.0.0.1:11434`. Enter a model served by that endpoint.
- **Remote** uses the separate direct OpenAI API and requires `CORTEX_OPENAI_KEY` in the desktop environment. API charges may apply. The two HTTP chat paths request up to 800 output tokens.

Claude Code, Codex and direct API calls need confirmation for every passage. They never run on a schedule. Cortex remembers your provider choice on this device.

## Neural retrieval

**Preferences → Neural search on this desktop** enables a separate local embedding service. The service receives included titles, text passages and queries. Use a trusted local service that keeps inputs private. Cortex sends requests only to `http://127.0.0.1:11435/v1/embeddings`, with redirects and proxies disabled. Model configuration comes from the process environment. A signed-in browser or MCP client cannot request this operation.

For example, with a local MiniLM GGUF model and llama.cpp installed, start the service in one terminal.

```sh
llama-server -m /path/to/all-MiniLM-L6-v2.gguf --host 127.0.0.1 --port 11435 --embedding --pooling mean -a embed
```

Start Cortex in an environment with these settings. Use a revision or digest that changes whenever you replace the model. The same settings work for the CLI.

```sh
export CORTEX_EMBED_MODEL=embed
export CORTEX_EMBED_REVISION="$(sha256sum /path/to/all-MiniLM-L6-v2.gguf | cut -d' ' -f1)"
export CORTEX_EMBED_DIM=384
cortex organize related --neural --query "a cat sleeping on a couch" --json
```

The cache in `.brain/neural.db` stores model-specific vectors and hashes. Treat vectors as sensitive. The next retrieval prunes missing or excluded passages, even when using offline search. Changing exclusions requires renewed desktop permission. A failed model request falls back to offline ranking. Large first runs may take multiple passes. Each completed batch is cached. Use a symmetric embedding model that accepts the same input format for documents and queries.

## Research


For research, write a line such as `Research: How does SQLite rank search results?` or include `#research` before the final question mark. Review and confirm the outgoing search query in Discover. English Wikipedia provides up to four excerpts with links. Verify the dated draft before proposing it. Neither integration runs unattended.

## Read from a terminal

```sh
cortex organize inbox --offset 0 --json
cortex organize loops --json
cortex organize related --query "server speed experiment" --vectors --json
cortex organize related --path notes/experiment.md --json
cortex organize connections --json
cortex organize maintenance --at 2026-12-14 --json
cortex organize history --json
```

The MCP tool `organize` accepts the same six job names and optional `offset`, `path` and `query`. Neither interface grants automation or sends text to a model.

### Moving the vault or switching computers

The owner profile is identified by the vault’s absolute path. Close Cortex and stop any background timer before moving the folder. Run these commands from the old and new vaults respectively, before opening the new location in Cortex.

```sh
cortex preferences --backup "$HOME/cortex-owner.json"
cortex preferences --restore "$HOME/cortex-owner.json"
```

The backup contains private plaintext, including trials, learned defaults, snoozes, decisions and unavailable records. Keep it outside shared or synced folders. Use only a backup you trust for this same vault. The command refuses to overwrite a file or a populated destination profile. A folder already moved can be returned to its original location to make the backup.

Enable the briefing and review notification choices again after import. The backup excludes provider and automation permissions, background timers, other users’ profiles, completion ownership and the device-only pilot. It does not replace a backup of the vault itself.
