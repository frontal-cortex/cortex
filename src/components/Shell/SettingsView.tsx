// Settings — a full-window page with a section nav, search, and one row per
// key of `.cortex/settings.yaml`. The file is the source of truth: every row
// knows its key (shown on hover, focus or a search that matches it), edits are written straight to it, and edits made elsewhere
// (a terminal, an agent, `cortex settings set`) show up here live because the
// vault watcher reports `.cortex/` changes. Nothing on this page is only
// reachable from the UI.

import { useCallback, useEffect, useMemo, useRef, useState, ReactNode, KeyboardEvent as ReactKeyboardEvent } from "react";
import { listen } from "../../lib/transport";
import { commands, Settings, VaultInfo, Member, CurrentUser, AgentCli, VaultChanged } from "../../lib/commands";
import { TAG_COLORS, swatchStyle, autoColor } from "../../lib/colors";
import { syncTheme } from "../../lib/theme";
import { splitHint } from "../../lib/settingsHint";
import { PROSE_FONTS, PROSE_SLANTS, DEFAULT_PROSE_FONT, isPreset } from "../../lib/fonts";
import { SORT_FIELDS, SortDir, SortField, parseExplorerSort, formatExplorerSort } from "../../lib/fileTree";
import {
  SHORTCUTS, ShortcutId, keysFor, formatKeys, isOverridden, comboFromEvent, conflictFor, shortcutFor, isMac,
} from "../../lib/keymap";
import { Dropdown } from "./Dropdown";
import { AgentIcon } from "./agentIcons";
import { UpdateChecker } from "./UpdateModal";
import { ServeSettings } from "./ServeSettings";
import { VoiceSettings } from "./VoiceSettings";
import { MicIcon } from "./MicIcon";
import { capabilities } from "../../lib/host";
import { GitSummary } from "./GitSummary";
import {
  CloseIcon, SearchIcon, FolderIcon, ThemeIcon, FileIcon, SyncIcon, TerminalIcon, KeyboardIcon,
  PersonIcon, LinkIcon, OpenIcon, GlobeIcon, TemplateIcon, PackageIcon, DownloadIcon, CheckIcon, ChevronRightIcon, ChevronDownIcon,
} from "./icons";
import { Kbd, Keys } from "./Kbd";
import styles from "./SettingsView.module.css";

interface Props {
  vault: VaultInfo;
  onCommit: (message: string) => Promise<void>;
  onClose: () => void;
  onLeaveVault: () => void;
}

// ── Row model ─────────────────────────────────────────────────────────────────
//
// Sections and rows are data so search can see every row, whichever section
// is open. `key` is the YAML key (or `keybindings.<id>`, or a file for things
// that live elsewhere in .cortex/); it is shown on the row and searchable.

interface Ctx {
  vault: VaultInfo;
  /** Commit the working tree — the repository row's button, and auto-commit. */
  onCommit: (message: string) => Promise<void>;
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  desktopTheme: string | null;
  agents: AgentCli[];
  customCommand: boolean;
  setCustomCommand: (on: boolean) => void;
  onLeaveVault: () => void;
  onClose: () => void;
}

interface RowDef {
  /** Only meaningful in the desktop app (hidden when the app is itself served). */
  desktopOnly?: boolean;
  /** Key in settings.yaml (`keybindings.<id>` for shortcuts), or a path under
   *  .cortex/ for things that live in another file. Omitted on info rows. */
  key?: string;
  label: string;
  hint?: ReactNode;
  /** Extra words search should match (synonyms, values). */
  keywords?: string;
  /** Control spans the full width (lists, rosters). */
  wide?: boolean;
  /** A short value or a switch: stays beside its label at every width. */
  inline?: boolean;
  /** Why the row does nothing right now (a palette file under a stock
   *  theme), or null when it is in effect. The row dims and says so. */
  inactive?: (ctx: Ctx) => string | null;
  /** A state read beside the label ("origin", "Not set"), not a control. */
  status?: (ctx: Ctx) => ReactNode;
  /** The control; null when the row is only its label, hint and status. */
  render: (ctx: Ctx) => ReactNode;
}

interface SectionDef {
  id: string;
  /** Only meaningful in the desktop app (hidden when the app is itself served). */
  desktopOnly?: boolean;
  title: string;
  blurb?: string;
  icon: ReactNode;
  rows: RowDef[];
}

const SETTINGS_FILE = ".cortex/settings.yaml";
/** The section Settings last showed, so it reopens there. */
const SECTION_KEY = "cortex.settingsSection";

// Appearance first: it is what most people open Settings for. Vault — the
// folder, its remote and its config files — is reference, so it comes last.
const SECTIONS: SectionDef[] = [
  {
    id: "appearance",
    title: "Appearance",
    blurb: "Colours and the page's typeface.",
    icon: <ThemeIcon size={14} />,
    rows: [
      {
        key: "theme", label: "Theme", keywords: "light dark system colour color scheme desktop omarchy palette",
        hint: "System follows the OS. Desktop follows the palette your desktop publishes and retints live when it changes.",
        render: ({ settings, desktopTheme, update }) => (
          <Dropdown
            fullWidth
            value={settings.theme_file ? "desktop" : settings.theme}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
              ...(desktopTheme || settings.theme_file
                ? [{ value: "desktop", label: desktopTheme ? "Desktop (Omarchy)" : "Palette file" }]
                : []),
            ]}
            onChange={(v) =>
              v === "desktop"
                ? update({ theme_file: settings.theme_file || desktopTheme || "" })
                : update({ theme: v as Settings["theme"], theme_file: "" })
            }
          />
        ),
      },
      {
        key: "theme_file", label: "Palette file", keywords: "colors.toml omarchy desktop theme path",
        hint: "A colors.toml in Omarchy's shape (~ expands). Empty = use Theme.",
        inactive: ({ settings }) => settings.theme_file
          ? null
          : `Not in use: Theme is ${settings.theme[0].toUpperCase()}${settings.theme.slice(1)}. A file here replaces it.`,
        render: ({ settings, update }) => (
          <PathInput
            value={settings.theme_file}
            placeholder="~/.local/state/omarchy/current/theme/colors.toml"
            onChange={(v) => update({ theme_file: v })}
          />
        ),
      },
      {
        key: "accent", label: "Accent", keywords: "action colour color button link highlight blue yellow palette",
        hint: "The colour of buttons, links and selection. Theme uses what the theme or desktop palette publishes; pick another palette colour when that one fights the rest.",
        render: ({ settings, update }) => {
          const palette = !!settings.theme_file;
          const swatch = (c: string) => (
            <span className={styles.swatch} style={{ background: palette ? `var(--palette-${c}, var(--tag-${c === "magenta" ? "purple" : c === "cyan" ? "blue" : c}-fg))` : `var(--tag-${c === "magenta" ? "purple" : c === "cyan" ? "blue" : c}-fg)` }} />
          );
          const names = ["blue", "cyan", "green", "yellow", "orange", "red", "magenta", "brown"];
          const custom = !!settings.accent && !names.includes(settings.accent);
          return (
            <Dropdown
              fullWidth
              value={custom ? "custom" : settings.accent || ""}
              options={[
                { value: "", label: "Theme", hint: palette ? "the palette's accent" : "default" },
                ...names.map((c) => ({ value: c, label: c[0].toUpperCase() + c.slice(1), icon: swatch(c) })),
                ...(custom ? [{ value: "custom", label: settings.accent }] : []),
              ]}
              onChange={(v) => { if (v !== "custom") update({ accent: v }); }}
            />
          );
        },
      },
      {
        key: "prose_font", label: "Page font", keywords: "typeface family serif sans mono ysabeau quattro recursive",
        hint: "The editor's typeface. Pick a bundled face or name any font installed on this machine.",
        render: ({ settings, update }) => {
          const custom = !!settings.prose_font && !isPreset(settings.prose_font);
          return (
            <div className={styles.stack}>
              <Dropdown
                fullWidth
                value={!settings.prose_font ? DEFAULT_PROSE_FONT : custom ? "custom" : settings.prose_font}
                options={[
                  // The closed select names the family alone; its character
                  // note rides along in the open list.
                  ...PROSE_FONTS.map((f) => {
                    const [family, note] = f.label.split(" — ");
                    return { value: f.id, label: family, hint: note };
                  }),
                  { value: "custom", label: "Custom — any installed font…" },
                ]}
                onChange={(v) => update({ prose_font: v === "custom" ? (custom ? settings.prose_font : "Literata") : v })}
              />
              {custom && (
                <input
                  className={styles.input}
                  value={settings.prose_font}
                  spellCheck={false}
                  placeholder="e.g. Literata, or Atkinson Hyperlegible Next"
                  onChange={(e) => update({ prose_font: e.target.value })}
                />
              )}
            </div>
          );
        },
      },
      {
        key: "prose_slant", label: "Page tilt", keywords: "italic oblique slant upright degrees",
        hint: "Lean the page a little, or set it in italic.",
        render: ({ settings, update }) => (
          <Dropdown
            fullWidth
            value={PROSE_SLANTS.some((s) => s.id === settings.prose_slant) ? settings.prose_slant : ""}
            options={PROSE_SLANTS.map((s) => ({ value: s.id, label: s.label }))}
            onChange={(v) => update({ prose_slant: v })}
          />
        ),
      },
      {
        key: "animations", label: "Animations", inline: true, keywords: "motion transition animate reduced accessibility jarring",
        hint: "Panels slide and controls fade in. Off = instant. A system set to reduced motion is honoured either way.",
        render: ({ settings, update }) => (
          <input type="checkbox" className={styles.toggle} checked={settings.animations !== false}
            onChange={(e) => update({ animations: e.target.checked })} />
        ),
      },
      {
        key: "typing_focus_seconds", label: "Sidebar while writing", keywords: "focus typing distraction hide sidebar zen monk",
        hint: "Once you have been typing this long the sidebar steps aside. It comes back on the toggle, on Escape, when the pointer reaches the left edge, or when you click away.",
        render: ({ settings, update }) => {
          const n = settings.typing_focus_seconds ?? 0;
          const presets = [0, 3, 5, 10, 20];
          return (
            <Dropdown
              fullWidth
              value={String(n)}
              options={[
                { value: "0", label: "Always shown" },
                { value: "3", label: "Hide after 3 seconds" },
                { value: "5", label: "Hide after 5 seconds" },
                { value: "10", label: "Hide after 10 seconds" },
                { value: "20", label: "Hide after 20 seconds" },
                ...(presets.includes(n) ? [] : [{ value: String(n), label: `Hide after ${n} seconds` }]),
              ]}
              onChange={(v) => update({ typing_focus_seconds: Number(v) })}
            />
          );
        },
      },
    ],
  },
  {
    id: "notes",
    title: "Notes",
    blurb: "Defaults for new notes, and what happens to deleted ones.",
    icon: <FileIcon size={14} />,
    rows: [
      {
        key: "default_note_type", label: "Default note type", keywords: "frontmatter type new note schema",
        hint: "The frontmatter type pre-filled on a new note. Types with a schema get typed properties.",
        render: ({ settings, update }) => (
          <input className={styles.input} value={settings.default_note_type} spellCheck={false}
            onChange={(e) => update({ default_note_type: e.target.value })} />
        ),
      },
      {
        key: "journal_template", label: "Journal template", keywords: "daily today template journal",
        hint: "What Today opens: a file under templates/, or collections/<name> to make Today that collection's row for the day (a journal database).",
        render: ({ settings, update }) => (
          <PathInput value={settings.journal_template} placeholder="daily.md · collections/journal"
            onChange={(v) => update({ journal_template: v })} />
        ),
      },
      {
        key: "explorer_sort", label: "Sidebar order", keywords: "sort order explorer tree sidebar name modified created type ascending descending",
        hint: "How notes are ordered in the sidebar tree; folders stay alphabetical. The Notes section's sort button sets the same key.",
        render: ({ settings, update }) => {
          const sort = parseExplorerSort(settings.explorer_sort);
          return (
            <div className={styles.pair}>
              <Dropdown
                fullWidth
                value={sort.field}
                options={SORT_FIELDS}
                onChange={(v) => update({ explorer_sort: formatExplorerSort({ ...sort, field: v as SortField }) })}
              />
              <Dropdown
                fullWidth
                value={sort.dir}
                options={[{ value: "asc", label: "Ascending" }, { value: "desc", label: "Descending" }]}
                onChange={(v) => update({ explorer_sort: formatExplorerSort({ ...sort, dir: v as SortDir }) })}
              />
            </div>
          );
        },
      },
      {
        key: "trash_retention_days", label: "Trash retention", keywords: "delete purge prune days trash forever",
        hint: "Days a trashed note is kept before it is removed for good. 0 keeps trash forever.",
        render: ({ settings, update }) => (
          <NumberField value={settings.trash_retention_days} unit="days" min={0}
            onChange={(n) => update({ trash_retention_days: n })} />
        ),
      },
    ],
  },
  {
    id: "templates",
    title: "Templates",
    blurb: "The template marketplace: note templates and collections installed as plain files. Nothing is fetched or installed until you ask.",
    icon: <TemplateIcon size={14} />,
    rows: [
      {
        label: "Browse", keywords: "marketplace packs install template database browse get more",
        hint: (
          <>
            Official packs are bundled with the app; the online index adds community ones. From a terminal:{" "}
            <code>cortex packs list</code>, <code>cortex packs install tasks</code>.
          </>
        ),
        render: () => (
          <button className={styles.btn} onClick={() => window.dispatchEvent(new CustomEvent("cortex:open-marketplace"))}>
            <PackageIcon size={12} /> Browse templates
          </button>
        ),
      },
      {
        key: "marketplace_url", label: "Index URL", keywords: "marketplace registry company index url private",
        hint: "Where the catalog comes from. Empty = the official index. A company points this at its own registry (any static host serving an index.json).",
        render: ({ settings, update }) => (
          <input className={`${styles.input} ${styles.inputMono}`} value={settings.marketplace_url} spellCheck={false}
            placeholder="https://frontal-cortex.github.io/marketplace/index.json"
            onChange={(e) => update({ marketplace_url: e.target.value.trim() })} />
        ),
      },
      {
        key: "marketplace_extra", label: "Extra indexes", keywords: "marketplace team registry additional merge urls",
        hint: "More index URLs, comma-separated, merged with the first — a team registry alongside the official one. Packs from these show a “Third-party index” badge: the hash check proves the files match that index, not that the index is honest, and their preview images are not loaded.",
        render: ({ settings, update }) => (
          <input className={`${styles.input} ${styles.inputMono}`} value={settings.marketplace_extra} spellCheck={false}
            placeholder="https://notes.example.com/packs/index.json"
            onChange={(e) => update({ marketplace_extra: e.target.value })} />
        ),
      },
      {
        key: "marketplace_tiers", label: "Tiers shown", keywords: "official verified community trust tier hide",
        hint: "Official packs are the team's; verified ones a maintainer reviewed; community ones only passed lint.",
        render: ({ settings, update }) => {
          const raw = settings.marketplace_tiers.split(/[,\s]+/).filter(Boolean).sort().join(",");
          const value = !raw || raw === "community,official,verified" ? "all" : raw === "official" ? "official" : raw === "official,verified" ? "official,verified" : "custom";
          return (
            <Dropdown
              fullWidth
              value={value}
              options={[
                { value: "all", label: "All three" },
                { value: "official,verified", label: "Official and verified" },
                { value: "official", label: "Official only" },
                ...(value === "custom" ? [{ value: "custom", label: settings.marketplace_tiers }] : []),
              ]}
              onChange={(v) => update({ marketplace_tiers: v === "all" ? "" : v === "custom" ? settings.marketplace_tiers : v })}
            />
          );
        },
      },
      {
        key: ".cortex/packs.yaml", label: "Installed packs", wide: true,
        keywords: "installed record packs.yaml hashes update remove",
        hint: "Which packs are installed, at which version, with a hash per file — so update and remove can tell your edits from the pack's originals. Committed with the vault, so a teammate sees the same Installed state.",
        render: () => (
          <div className={styles.stack}>
            <ConfigFile path=".cortex/packs.yaml" what="the install record (absent until the first install)" />
          </div>
        ),
      },
    ],
  },
  {
    id: "git",
    title: "Git & sync",
    blurb: "Every vault is a git repository. Commits are history; sync is origin.",
    icon: <SyncIcon size={14} />,
    rows: [
      {
        label: "Repository", wide: true, keywords: "git status commit history log changes push pull ahead behind diff",
        hint: "What has changed since the last commit, and the commits behind you. This used to sit at the foot of the sidebar.",
        render: ({ onCommit }) => <GitSummary onCommit={onCommit} />,
      },
      {
        key: "auto_commit", label: "Auto-commit on save", inline: true, keywords: "git commit history automatic",
        hint: "Commit a little after the last save, so a burst of edits becomes one commit. Off = commit by hand or when syncing.",
        render: ({ settings, update }) => (
          <input type="checkbox" className={styles.toggle} checked={settings.auto_commit}
            onChange={(e) => update({ auto_commit: e.target.checked })} />
        ),
      },
      {
        key: "auto_sync_minutes", label: "Auto-sync", keywords: "push pull interval minutes origin remote background",
        hint: "Pull and push on a timer, plus on launch and when the window regains focus. Needs a remote.",
        render: ({ settings, update }) => {
          const n = settings.auto_sync_minutes;
          const presets = [0, 1, 5, 15, 60];
          return (
            <Dropdown
              fullWidth
              value={String(n)}
              options={[
                { value: "0", label: "Off" },
                { value: "1", label: "Every minute" },
                { value: "5", label: "Every 5 minutes" },
                { value: "15", label: "Every 15 minutes" },
                { value: "60", label: "Every hour" },
                ...(presets.includes(n) ? [] : [{ value: String(n), label: `Every ${n} minutes` }]),
              ]}
              onChange={(v) => update({ auto_sync_minutes: Number(v) })}
            />
          );
        },
      },
    ],
  },
  {
    id: "voice",
    title: "Voice",
    blurb: "Talk to Cortex instead of typing. Speech is recognised on your own computer.",
    icon: <MicIcon size={14} />,
    rows: [
      {
        label: "Speech", wide: true, keywords: "voice speech microphone dictate dictation talk speak whisper transcribe listen hands-free briefing aloud",
        render: () => <VoiceSettings />,
      },
    ],
  },
  {
    id: "serve",
    title: "Serve to my devices",
    blurb: "Open this vault from your phone or another computer on your Tailscale network. It stays on this machine.",
    icon: <GlobeIcon size={14} />,
    desktopOnly: true,
    rows: [
      {
        label: "Serving", wide: true, keywords: "phone mobile tailscale pwa install home screen serve server devices remote",
        render: () => <ServeSettings />,
      },
    ],
  },
  {
    id: "terminal",
    desktopOnly: true,
    title: "Terminal & agents",
    blurb: "The terminal pane, and the agent it opens into.",
    icon: <TerminalIcon size={14} />,
    rows: [
      {
        key: "terminal_command", label: "Terminal agent",
        keywords: "claude hermes codex gemini opencode aider goose amp copilot pi shell command cli ai",
        hint: (
          <>
            What the terminal pane ({shortcutFor("toggle-terminal")}) runs when it opens. Only agents found on your PATH are
            listed; the shell stays underneath for when the agent exits.
          </>
        ),
        render: (ctx) => <TerminalAgentControl {...ctx} />,
      },
      {
        label: "Agent conventions", keywords: "agents.md agents mcp cli instructions conventions",
        hint: (
          <>
            Every vault carries an AGENTS.md telling an agent how notes are shaped and how to propose changes for review.
            Give an agent the vault over MCP with <code>claude mcp add cortex -- cortex mcp --vault {"<dir>"}</code>.
          </>
        ),
        render: () => (
          <button className={styles.btn} onClick={() => window.dispatchEvent(new CustomEvent("cortex:open-note", { detail: { path: "AGENTS.md" } }))}>
            <FileIcon size={12} /> Open AGENTS.md
          </button>
        ),
      },
    ],
  },
  {
    id: "keyboard",
    title: "Keyboard",
    blurb: `Click a shortcut and press the new keys. ${isMac ? "⌘" : "Ctrl"} is written as mod in the file, so bindings work on any machine.`,
    icon: <KeyboardIcon size={14} />,
    rows: (Object.keys(SHORTCUTS) as ShortcutId[]).map((id) => ({
      key: `keybindings.${id}`,
      inline: true,
      label: SHORTCUTS[id].label,
      keywords: `shortcut hotkey binding ${SHORTCUTS[id].keys} ${formatKeys(SHORTCUTS[id].keys)}`,
      render: (ctx: Ctx) => <ShortcutControl id={id} {...ctx} />,
    })),
  },
  {
    id: "members",
    title: "Members",
    blurb: "People who can be assigned in a Person property. You are whoever git says you are.",
    icon: <PersonIcon size={14} />,
    rows: [
      {
        key: ".cortex/members.yaml", label: "Team roster", wide: true,
        keywords: "team people person assign roster user identity email colour",
        render: () => <MembersEditor />,
      },
    ],
  },
  {
    id: "publishing",
    title: "Publishing",
    blurb: "A static site from the notes you mark public. Nothing is published until you run Publish.",
    icon: <GlobeIcon size={14} />,
    rows: [
      {
        key: "site_title", label: "Site title", keywords: "publish site name website",
        hint: "Shown in the site's header and browser tab. Empty = the vault folder's name.",
        render: ({ settings, vault, update }) => (
          <input className={styles.input} value={settings.site_title} spellCheck={false} placeholder={vault.name}
            onChange={(e) => update({ site_title: e.target.value })} />
        ),
      },
      {
        key: "site_home", label: "Front page note", keywords: "publish home index landing about",
        hint: "A published note shown above the list on the site's front page, e.g. notes/about.md. Empty = the list only.",
        render: ({ settings, update }) => (
          <PathInput value={settings.site_home} placeholder="notes/about.md"
            onChange={(v) => update({ site_home: v })} />
        ),
      },
      {
        label: "How it works", keywords: "publish gh-pages github pages folder static host cortex publish",
        hint: (
          <>
            Mark a note with <code>publish: true</code> (command palette → Make this note public). Then run{" "}
            <strong>Publish site…</strong> from the palette to build into a folder or push a gh-pages branch, or{" "}
            <code>cortex publish --out DIR</code> from a terminal. Links to unpublished notes become plain text.
          </>
        ),
        render: () => (
          <button className={styles.btn} onClick={() => window.dispatchEvent(new CustomEvent("cortex:open-note", { detail: { path: "VAULT.md" } }))}>
            <FileIcon size={12} /> Read VAULT.md
          </button>
        ),
      },
    ],
  },
  {
    id: "collab",
    title: "Collaboration",
    blurb: "Live co-editing and presence over a relay. Git sync works without it.",
    icon: <LinkIcon size={14} />,
    rows: [
      {
        key: "collab_url", label: "Relay server", keywords: "yjs websocket presence realtime live cursors",
        hint: "A Yjs websocket relay, e.g. ws://host:1234. Empty = off.",
        render: ({ settings, update }) => (
          <input className={`${styles.input} ${styles.inputMono}`} value={settings.collab_url} spellCheck={false}
            placeholder="ws://host:1234" onChange={(e) => update({ collab_url: e.target.value.trim() })} />
        ),
      },
    ],
  },
  {
    id: "updates",
    desktopOnly: true,
    title: "Updates",
    blurb: "New releases of the app. Checks only when you ask; installs only when you confirm.",
    icon: <DownloadIcon size={14} />,
    rows: [
      {
        label: "Check for updates", wide: true,
        keywords: "update upgrade version release latest download install about",
        hint: "Asks the release channel compiled into this build for a newer version. A build from source has no channel and says so.",
        render: () => <UpdateChecker />,
      },
    ],
  },
  {
    id: "vault",
    title: "Vault",
    blurb: "This vault, and the files its configuration lives in.",
    icon: <FolderIcon size={14} />,
    rows: [
      {
        // Name and place in one row: the name is the folder's, so it is read
        // here beside the path rather than shown as a value that looks
        // editable and is not.
        label: "Folder", keywords: "vault title name folder directory path reveal open finder location copy", wide: true,
        hint: "The vault is this folder; its name is the vault's name.",
        render: ({ vault }) => (
          <div className={styles.stack}>
            <span className={styles.vaultName}><FolderIcon size={13} /> {vault.name}</span>
            <div className={styles.pathRow}>
              <PathValue path={vault.path} />
              <div className={styles.pathActions}>
                <CopyButton text={vault.path} title="Copy the path" />
                {capabilities().reveal && (<button className={styles.btn} onClick={() => commands.revealPath(".").catch(() => {})} title="Show in the file manager">
                  <OpenIcon size={12} /> Reveal
                </button>)}
              </div>
            </div>
          </div>
        ),
      },
      {
        // The state beside the label; the way to change it, a command, under
        // the help with its Copy button beside it.
        label: "Git remote", keywords: "origin push pull sync remote git remote add origin url", wide: true,
        hint: "Sync pushes to and pulls from origin.",
        status: ({ vault }) => vault.has_remote
          ? <span className={styles.status}><span className={styles.statusDot} />origin</span>
          : <span className={`${styles.status} ${styles.statusNone}`}>Not set</span>,
        render: ({ vault }) => vault.has_remote ? null : (
          <div className={styles.stack}>
            <span className={styles.note}>To add one, run this in the vault folder:</span>
            <div className={styles.commandRow}>
              <code className={styles.command}>git remote add origin &lt;url&gt;</code>
              <CopyButton text="git remote add origin <url>" title="Copy git remote add origin <url>" />
            </div>
          </div>
        ),
      },
      {
        label: "Configuration files", wide: true,
        keywords: ".cortex/ yaml config settings members favorites schemas file edit terminal cli",
        hint: (
          <>
            Committed with the vault, so config travels with it. Every setting on this page is a key in{" "}
            <code>{SETTINGS_FILE}</code>; the app reloads the file whenever it changes.
          </>
        ),
        render: () => (
          <div className={styles.stack}>
            <div className={styles.fileList}>
              <ConfigFile path={SETTINGS_FILE} what="every app setting" />
              <ConfigFile path=".cortex/members.yaml" what="the team roster" />
              <ConfigFile path=".cortex/favorites.yaml" what="favourited notes" />
              <ConfigFile path=".cortex/schemas/" what="typed properties per note type" />
            </div>
            <details className={styles.more}>
              <summary><span className={styles.moreChevron}><ChevronRightIcon size={12} /></span>From a terminal</summary>
              <span className={styles.note}>
                <code>cortex settings</code> prints the file, <code>cortex settings describe</code> explains
                every key, <code>cortex settings set key=value</code> edits it.
              </span>
            </details>
          </div>
        ),
      },
      {
        label: "Leave vault", keywords: "close switch another sign out leave", desktopOnly: true, inline: true,
        hint: "Back to the vault picker. Nothing is deleted.",
        render: ({ onClose, onLeaveVault }) => (
          <button className={`${styles.btn} ${styles.btnDanger}`} onClick={() => { onClose(); onLeaveVault(); }}>Leave vault</button>
        ),
      },
    ],
  },
];

function rowMatches(section: SectionDef, row: RowDef, q: string): boolean {
  const hay = `${section.title} ${row.label} ${row.key ?? ""} ${row.keywords ?? ""} ${typeof row.hint === "string" ? row.hint : ""}`.toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((word) => hay.includes(word));
}

// ── The page ──────────────────────────────────────────────────────────────────

export function SettingsView({ vault, onCommit, onClose, onLeaveVault }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [desktopTheme, setDesktopTheme] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentCli[]>([]);
  const [customCommand, setCustomCommand] = useState(false);
  // Reopens where you left it; Appearance the first time.
  const [active, setActive] = useState(() => {
    try {
      const last = localStorage.getItem(SECTION_KEY);
      if (last && SECTIONS.some((s) => s.id === last)) return last;
    } catch { /* fine */ }
    return "appearance";
  });
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Our own writes come back as watcher events; skip reloading for a moment
  // after each so a fast typist's input is never overwritten mid-word.
  const lastWrite = useRef(0);

  const load = useCallback(() => { commands.getSettings().then(setSettings).catch(() => {}); }, []);

  useEffect(() => {
    load();
    commands.detectDesktopTheme().then(setDesktopTheme).catch(() => {});
    commands.detectAgents().then(setAgents).catch(() => {});
  }, [load]);

  // Edits made outside the app (terminal, agent, editor) appear live.
  useEffect(() => {
    const unlisten = listen<VaultChanged>("vault://changed", ({ payload }) => {
      if (payload.config && Date.now() - lastWrite.current > 800) load();
    });
    return () => { unlisten.then((f) => f()); };
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // A recorder in progress owns Escape (it stops propagation first).
        if (query && document.activeElement === searchRef.current) { setQuery(""); return; }
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, query]);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      if (!s) return s;
      const next = { ...s, ...patch };
      lastWrite.current = Date.now();
      commands.setSettings(next).catch(() => {});
      if (patch.theme !== undefined || patch.theme_file !== undefined || patch.prose_font !== undefined || patch.prose_slant !== undefined || patch.accent !== undefined || patch.animations !== undefined) syncTheme(next);
      return next;
    });
  }, []);

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const shown = (d: { desktopOnly?: boolean }) => !(d.desktopOnly && capabilities().served);
    const sections = SECTIONS.filter(shown);
    if (!q) return sections.map((s) => ({ section: s, rows: s.rows.filter(shown) }));
    return sections
      .map((s) => ({ section: s, rows: s.rows.filter((r) => shown(r) && rowMatches(s, r, q)) }))
      .filter((s) => s.rows.length > 0);
  }, [q]);
  const shown = q ? visible : visible.filter((v) => v.section.id === active);

  const selectSection = (id: string) => {
    setActive(id);
    try { localStorage.setItem(SECTION_KEY, id); } catch { /* fine */ }
    setQuery("");
    contentRef.current?.scrollTo({ top: 0 });
  };

  const onNavKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); items[Math.min(items.length - 1, i + 1)]?.focus(); }
    else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); items[Math.max(0, i - 1)]?.focus(); }
    else if (e.key === "/") { e.preventDefault(); searchRef.current?.focus(); }
  };

  const ctx: Ctx | null = settings
    ? { vault, onCommit, settings, update, desktopTheme, agents, customCommand, setCustomCommand, onLeaveVault, onClose }
    : null;

  return (
    <div className={styles.page} role="dialog" aria-label="Settings">
      <nav className={styles.nav}>
        <div className={styles.navHead}>
          <span className={styles.navTitle}>Settings</span>
          {/* A phone closes from the top bar's Done instead (TopBar onDone). */}
          <button className={styles.closeBtn} onClick={onClose} title="Close (Esc)">
            <CloseIcon size={16} />
          </button>
        </div>
        <label className={styles.search}>
          <SearchIcon size={13} />
          <input
            ref={searchRef}
            className={styles.searchInput}
            value={query}
            autoFocus
            placeholder="Search settings"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                (e.currentTarget.closest("nav")?.querySelector(`.${styles.navList} button`) as HTMLButtonElement | null)?.focus();
              }
            }}
          />
          {!query && <Kbd className={styles.searchKey}>/</Kbd>}
        </label>
        <div className={styles.navList} role="list" onKeyDown={onNavKey}>
          {SECTIONS.map((s) => {
            const hits = q ? visible.find((v) => v.section.id === s.id)?.rows.length ?? 0 : null;
            const isActive = q ? hits! > 0 : s.id === active;
            return (
              <button
                key={s.id}
                className={`${styles.navItem} ${isActive ? styles.navItemActive : ""} ${q && !hits ? styles.navItemMuted : ""}`}
                onClick={() => selectSection(s.id)}
              >
                <span className={styles.navIcon}>{s.icon}</span>
                <span className={styles.navLabel}>{s.title}</span>
                {hits !== null && hits > 0 && <span className={styles.navCount}>{hits}</span>}
              </button>
            );
          })}
        </div>
        {/* Phone: twelve sections don't fit a strip, so the nav is one picker
            that always names where you are. */}
        <label className={styles.sectionPicker}>
          <span className={styles.navIcon}>{SECTIONS.find((s) => s.id === active)?.icon}</span>
          <select value={active} onChange={(e) => selectSection(e.target.value)} aria-label="Settings section">
            {SECTIONS.filter((s) => !(s.desktopOnly && capabilities().served)).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
          <span className={styles.pickerChevron} aria-hidden><ChevronDownIcon size={14} /></span>
        </label>
      </nav>

      <div className={styles.content} ref={contentRef}>
        <div className={styles.inner}>
          {!ctx ? null : shown.length === 0 ? (
            <div className={styles.empty}>No settings match “{query}”.</div>
          ) : shown.map(({ section, rows }) => (
            <section key={section.id} className={`${styles.section} ${q ? "" : styles.sectionSingle}`} aria-label={section.title}>
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>{section.title}</h2>
                {section.blurb && <p className={styles.sectionBlurb}>{section.blurb}</p>}
              </div>
              {rows.map((row) => (
                <Row key={row.key ?? row.label} row={row} ctx={ctx} query={q} />
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The key is reference, not content: it waits beside the label until the
 *  row is hovered or focused, or the search is looking for it. */
function Row({ row, ctx, query }: { row: RowDef; ctx: Ctx; query: string }) {
  const key = row.key;
  const overridden = !!key && key.startsWith("keybindings.") && isOverridden(key.slice("keybindings.".length) as ShortcutId);
  const isFile = !!key && (key.includes("/") || key.endsWith(".md"));
  const keyHit = !!key && !!query && query.split(/\s+/).some((w) => w && key.toLowerCase().includes(w));
  const control = row.render(ctx);
  const reason = row.inactive?.(ctx) ?? null;
  // A search shows help whole: the words it matched may be in the fold.
  const split = typeof row.hint === "string" && !query ? splitHint(row.hint) : null;
  const [more, setMore] = useState(false);
  return (
    <div className={`${styles.row} ${row.wide ? styles.rowWide : ""} ${row.inline ? styles.rowInline : ""} ${reason ? styles.rowInactive : ""}`}>
      <div className={styles.labelCol}>
        <span className={styles.labelLine}>
          <span className={styles.label}>{row.label}</span>
          {row.status?.(ctx)}
          {key && (
            <code
              className={`${styles.key} ${keyHit ? styles.keyShown : ""} ${overridden ? styles.keyOverridden : ""}`}
              title={isFile ? "Where this lives in the vault" : overridden ? `Overridden in ${SETTINGS_FILE}` : `Key in ${SETTINGS_FILE}`}
            >
              {key}
            </code>
          )}
        </span>
        {split?.rest ? (
          <span className={styles.hint}>
            {split.lead}{more && <> {split.rest}</>}{" "}
            <button type="button" className={styles.hintMore} aria-expanded={more} onClick={() => setMore((m) => !m)}>
              {more ? "Less" : "More"}
            </button>
          </span>
        ) : row.hint && <span className={styles.hint}>{row.hint}</span>}
        {reason && <span className={styles.inactiveNote}>{reason}</span>}
      </div>
      {control != null && <div className={styles.control}>{control}</div>}
    </div>
  );
}

/** A long path, left-aligned, that breaks after a separator rather than in
 *  the middle of a folder name. On a phone it keeps to one line, eliding
 *  the middle: the folder's own name, at the end, always shows. */
function PathValue({ path }: { path: string }) {
  const parts = (path.match(/[^/\\]*[/\\]?/g) ?? [path]).filter(Boolean);
  const head = parts.slice(0, -1);
  // A tap shows the elided middle (and another folds it again).
  const [whole, setWhole] = useState(false);
  return (
    <code className={`${styles.path} ${whole ? styles.pathWhole : ""}`} title={path} onClick={() => setWhole((w) => !w)}>
      <span className={styles.pathHead}>{head.map((p, i) => <span key={i}>{p}<wbr /></span>)}</span>
      <span className={styles.pathTail}>{parts[parts.length - 1]}</span>
    </code>
  );
}

/** A path field that, at rest, keeps the file's end in view and elides the
 *  middle of the folders instead; focus shows (and edits) the whole value. */
function PathInput({ value, placeholder, onChange }: { value: string; placeholder?: string; onChange: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  const cut = value.search(/[/\\][^/\\]*$/);
  const elide = !focused && cut > 0;
  return (
    <span className={styles.pathInput} title={value || undefined}>
      <input
        className={`${styles.input} ${styles.inputMono} ${elide ? styles.pathInputHidden : ""}`}
        value={value}
        spellCheck={false}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value)}
      />
      {elide && (
        <span className={styles.pathInputShown} aria-hidden>
          <span className={styles.pathInputHead}>{value.slice(0, cut)}</span>
          <span className={styles.pathInputTail}>{value.slice(cut)}</span>
        </span>
      )}
    </span>
  );
}

function CopyButton({ text, label = "Copy", title = "Copy" }: { text: string; label?: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      className={styles.btn}
      onClick={() => { navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {}); }}
      title={title}
    >
      {copied ? <><CheckIcon size={12} /> Copied</> : label}
    </button>
  );
}

/** A config file as a link row: the path (the part you click) in the link
 *  colour, what it holds beside it in quiet text, the whole row the target. */
function ConfigFile({ path, what }: { path: string; what: string }) {
  return (
    <button className={styles.fileLink} onClick={() => { if (capabilities().reveal) commands.revealPath(path).catch(() => {}); }} title="Reveal in the file manager">
      <span className={styles.filePath}>{path}<OpenIcon size={11} /></span>
      <span className={styles.fileWhat}>{what}</span>
    </button>
  );
}

/** A number in the same control column as every other field, its unit inside the box. */
function NumberField({ value, unit, min, onChange }: { value: number; unit: string; min: number; onChange: (n: number) => void }) {
  return (
    <label className={styles.numberField}>
      <input
        className={styles.numberInput}
        type="number"
        min={min}
        value={value}
        onChange={(e) => onChange(Math.max(min, Number(e.target.value) || 0))}
      />
      <span className={styles.numberUnit}>{unit}</span>
    </label>
  );
}

/** Which command the terminal pane opens with: a plain shell, one of the
 *  agent CLIs, or anything the user types. Installed agents come first with
 *  a "detected" badge; the rest are listed, dimmed, so the user can see what
 *  the app knows about — picking one would only print "command not found",
 *  so they are not selectable. Custom command is the escape hatch. */
function TerminalAgentControl({ agents, settings, update, customCommand, setCustomCommand }: Ctx) {
  const value = settings.terminal_command;
  const found = agents.filter((a) => a.found);
  const missing = agents.filter((a) => !a.found);
  const match = found.find((a) => a.command === value.trim());
  const selected = customCommand ? "custom" : !value.trim() ? "shell" : match ? match.id : "custom";
  return (
    <div className={styles.stack}>
      <Dropdown
        fullWidth
        value={selected}
        options={[
          { value: "shell", label: "Shell only", icon: <TerminalIcon size={14} /> },
          ...found.map((a) => ({
            value: a.id, label: a.label, badge: "detected", hint: a.path ?? undefined,
            icon: <AgentIcon id={a.id} label={a.label} />,
          })),
          ...missing.map((a, i) => ({
            value: a.id, label: a.label, disabled: true, separator: i === 0,
            hint: `not installed (${a.command})`, icon: <AgentIcon id={a.id} label={a.label} />,
          })),
          { value: "custom", label: "Custom command…", separator: true },
        ]}
        onChange={(v) => {
          if (v === "custom") { setCustomCommand(true); return; }
          setCustomCommand(false);
          update({ terminal_command: v === "shell" ? "" : found.find((a) => a.id === v)?.command ?? "" });
        }}
      />
      {selected === "custom" && (
        <input
          className={`${styles.input} ${styles.inputMono}`}
          value={value}
          spellCheck={false}
          placeholder="e.g. claude --continue (empty = shell)"
          onChange={(e) => update({ terminal_command: e.target.value })}
        />
      )}
      {match?.path && <span className={`${styles.note} ${styles.valueMono}`} title={match.path}>{match.path}</span>}
      {agents.length > 0 && found.length === 0 && (
        <span className={styles.note}>No agent CLIs found on PATH. Install one (claude, codex, gemini, …) and reopen Settings.</span>
      )}
    </div>
  );
}

/** One shortcut: click, press the new keys, done. Delete clears the override;
 *  Escape cancels. Writes `keybindings.<id>` in the settings file. */
function ShortcutControl({ id, settings, update }: { id: ShortcutId } & Ctx) {
  const [recording, setRecording] = useState(false);
  const current = keysFor(id);
  const overridden = isOverridden(id);
  const clash = conflictFor(current, id);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { setRecording(false); return; }
      if (e.key === "Backspace" || e.key === "Delete") {
        const next = { ...settings.keybindings };
        delete next[id];
        update({ keybindings: next });
        setRecording(false);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      const next = { ...settings.keybindings };
      if (combo === SHORTCUTS[id].keys) delete next[id]; else next[id] = combo;
      update({ keybindings: next });
      setRecording(false);
    };
    // Capture phase, before Shell's global shortcut handler sees the keys.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, id, settings.keybindings, update]);

  return (
    <>
      {clash && !recording && (
        <span className={`${styles.note} ${styles.warn}`} title={`Both run on ${formatKeys(current)}; the first in the table wins.`}>
          also {SHORTCUTS[clash].label}
        </span>
      )}
      {overridden && !recording && (
        <button className={`${styles.btn} ${styles.btnQuiet}`} title={`Back to ${formatKeys(SHORTCUTS[id].keys)}`}
          onClick={() => { const next = { ...settings.keybindings }; delete next[id]; update({ keybindings: next }); }}>
          Reset
        </button>
      )}
      <button
        className={`${styles.keys} ${recording ? styles.keysRecording : ""}`}
        onClick={() => setRecording(true)}
        title={recording ? "Press the new keys · Esc cancels · Delete clears" : "Click to change"}
      >
        {recording ? "Press keys…" : <Keys hint={false} combo={formatKeys(current)} />}
      </button>
    </>
  );
}

/** Team roster — people who can be assigned to `person` properties. Identity
 *  ("you") comes from git config, the same name that authors commits. */
function MembersEditor() {
  const [members, setMembers] = useState<Member[]>([]);
  const [me, setMe] = useState<CurrentUser | null>(null);
  const lastWrite = useRef(0);

  const load = useCallback(() => {
    commands.getMembers().then(setMembers).catch(() => {});
    commands.currentUser().then(setMe).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const unlisten = listen<VaultChanged>("vault://changed", ({ payload }) => {
      if (payload.config && Date.now() - lastWrite.current > 800) load();
    });
    return () => { unlisten.then((f) => f()); };
  }, [load]);

  const write = (next: Member[]) => { lastWrite.current = Date.now(); commands.setMembers(next).catch(() => {}); };
  const persist = (next: Member[]) => { setMembers(next); write(next); };
  const editLocal = (i: number, patch: Partial<Member>) =>
    setMembers((ms) => ms.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const commit = () => write(members);

  const cycleColor = (i: number) => {
    const idx = TAG_COLORS.indexOf(members[i].color as (typeof TAG_COLORS)[number]);
    const next = TAG_COLORS[(idx + 1) % TAG_COLORS.length];
    persist(members.map((m, j) => (j === i ? { ...m, color: next } : m)));
  };
  const add = () => persist([...members, { name: "", email: "", color: autoColor(String(members.length)) }]);
  const remove = (i: number) => persist(members.filter((_, j) => j !== i));
  const isMe = (m: Member) =>
    !!me && ((!!m.email && m.email === me.email) || (!!m.name && m.name === me.name));

  return (
    <div className={styles.members}>
      {me?.name ? (
        <span className={styles.note}>You: {me.name}{me.email ? ` · ${me.email}` : ""} (from git config user.name / user.email)</span>
      ) : (
        <span className={`${styles.note} ${styles.warn}`}>
          Git has no identity on this machine, so commits are signed with your login and hostname. Set one with{" "}
          <code>git config --global user.name "Your Name"</code> and <code>user.email</code>.
        </span>
      )}
      {members.length === 0 && (
        <span className={styles.note}>No members yet. Add teammates so you can assign them with a Person property.</span>
      )}
      {members.map((m, i) => (
        <div key={i} className={styles.memberRow}>
          <button className={styles.swatch} style={swatchStyle(m.color)} onClick={() => cycleColor(i)} title="Colour — click to cycle" />
          <input className={styles.memberInput} value={m.name} placeholder="Name"
            onChange={(e) => editLocal(i, { name: e.target.value })} onBlur={commit} />
          <input className={styles.memberInput} value={m.email} placeholder="email (optional)" spellCheck={false}
            onChange={(e) => editLocal(i, { email: e.target.value })} onBlur={commit} />
          {isMe(m) && <span className={styles.youTag}>you</span>}
          <button className={styles.removeBtn} onClick={() => remove(i)} title="Remove member"><CloseIcon size={12} /></button>
        </div>
      ))}
      <button className={styles.addMember} onClick={add}>+ Add member</button>
    </div>
  );
}
