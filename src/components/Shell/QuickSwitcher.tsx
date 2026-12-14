import { useState, useEffect, useRef, KeyboardEvent, useCallback, ReactNode } from "react";
import { NoteEntry, SearchHit, commands } from "../../lib/commands";
import { Snippet } from "./Snippet";
import { shortcutFor } from "../../lib/keymap";
import { capabilities } from "../../lib/host";
import { SearchIcon, TemplateIcon, TodayIcon, GraphIcon, PlusIcon, SyncIcon, GearIcon, ThemeIcon, BrainIcon, PanelLeftIcon, TerminalIcon, MonkIcon, TagsListIcon, GlobeIcon, SparkleIcon, TrackerIcon, TextLinesIcon, DatabaseIcon, ClockIcon, KeyboardIcon, CommentIcon, DownloadIcon, FileIcon } from "./icons";
import styles from "./QuickSwitcher.module.css";
import { Modal, Kbd } from "./Modal";
import { ResultRow, ResultKeys } from "./ResultRow";
import { rankNotes, rankByLabel, folderLabel } from "../../lib/results";
import { getNoteButtons, subscribeNoteButtons, describeButton } from "../../lib/buttons";
import { pressButton } from "./ButtonBlock";

interface Action {
  id: string;
  label: string;
  /** Display keys, shown as keycaps at the row's end. */
  shortcut?: string;
  description?: string;
  icon: React.ReactNode;
  run: () => void;
}

interface Props {
  notes: NoteEntry[];
  /** Recently opened note paths, most recent first — the empty-query list. */
  recent: string[];
  /** Seed the input — ">" opens straight into command mode. */
  initialQuery?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  // Actions wired from Shell
  onNewNote: () => void;
  onToday: () => void;
  onOpenGraph: () => void;
  /** Absent when no note is open. */
  onOpenLocalGraph?: () => void;
  onNewFromTemplate: (tplName: string) => void;
  onNewCollection: () => void;
  onSync: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenMarketplace: () => void;
  /** The `?` overlay listing every shortcut. */
  onShortcutHelp: () => void;
  onLogToday: () => void;
  onQuickCapture: () => void;
  onToggleSidebar: () => void;
  onToggleTerminal: () => void;
  onToggleMonk: () => void;
  onFocusSidebar: () => void;
  onToggleProperties: () => void;
  /** Absent when no note is open. */
  onFindInNote?: () => void;
  onToggleOutline: () => void;
  /** Absent when no note is open. */
  onToggleComments?: () => void;
  /** Absent when no note is open. */
  onComment?: () => void;
  onPublish: () => void;
  onImport: () => void;
  onCheckForUpdates: () => void;
  /** Absent when no note is open. */
  onTogglePublic?: () => void;
  isPublic: boolean;
  /** Absent when no note is open. */
  onToggleFullWidth?: () => void;
  isFullWidth: boolean;
  hasRemote: boolean;
}

type Mode = "notes" | "actions";

export function QuickSwitcher({
  notes, recent, initialQuery = "", onSelect, onClose,
  onNewNote, onToday, onOpenGraph, onOpenLocalGraph, onNewFromTemplate,
  onNewCollection, onSync, onToggleTheme, onOpenSettings, onOpenMarketplace, onShortcutHelp, onLogToday, onQuickCapture,
  onToggleSidebar, onToggleTerminal, onToggleMonk, onFocusSidebar, onToggleProperties, onFindInNote, onToggleOutline,
  onToggleComments, onComment, onPublish, onImport, onCheckForUpdates, onTogglePublic, isPublic, onToggleFullWidth, isFullWidth, hasRemote,
}: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const [templates, setTemplates] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    commands.listTemplates().then(setTemplates).catch(() => {});
  }, []);

  const isActionMode: Mode = query.startsWith(">") ? "actions" : "notes";
  const rawQuery = isActionMode === "actions" ? query.slice(1).trimStart() : query;

  // ── Note results ────────────────────────────────────────────────────────────
  // Title, then tag, then path matches (lib/results.ts) — instant, and what
  // you want for a note you know by name; within a tier, the notes you opened
  // last come first. When that finds nothing, fall back to the full-text
  // index so a note is reachable by a word in its body. With nothing typed:
  // the notes you opened last, then the rest by modified.
  const substringResults: NoteResult[] = isActionMode === "notes"
    ? (rawQuery
        ? rankNotes(recentFirst(notes, recent), rawQuery).map((r) => ({ ...r.item, matchedTag: r.tag }))
        : recentFirst(notes, recent).slice(0, 12))
    : [];
  const needsFts = isActionMode === "notes" && !!rawQuery && substringResults.length === 0;
  const [ftsResults, setFtsResults] = useState<SearchHit[]>([]);
  useEffect(() => {
    if (!needsFts) { setFtsResults([]); return; }
    let cancelled = false;
    const timer = setTimeout(() => {
      commands.searchNotes(rawQuery)
        .then((hits) => { if (!cancelled) setFtsResults(hits.slice(0, 20)); })
        .catch(() => {});
    }, 120);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [needsFts, rawQuery]);
  const noteResults = needsFts ? ftsResults : substringResults;

  // ── Action results ──────────────────────────────────────────────────────────
  // The open note's buttons, by label — re-read whenever the editor registers a new set.
  const [noteButtons, setNoteButtonsState] = useState(getNoteButtons());
  useEffect(() => subscribeNoteButtons(() => setNoteButtonsState(getNoteButtons())), []);
  const buildActions = useCallback((): Action[] => {
    const buttonActions: Action[] = noteButtons.buttons.map((b, i) => ({
      id: `button:${i}:${b.label}`,
      label: b.label,
      description: `Button on this page · ${describeButton(b)}`,
      icon: <SparkleIcon size={14} />,
      run: () => { void pressButton(b, noteButtons.path); onClose(); },
    }));
    const base: Action[] = [
      {
        id: "new-note",
        label: "New note",
        shortcut: shortcutFor("new-note"),
        icon: <PlusIcon size={14} />,
        run: () => { onNewNote(); onClose(); },
      },
      {
        id: "today",
        label: "Today's note",
        shortcut: shortcutFor("today"),
        description: "open or create today's journal entry",
        icon: <TodayIcon size={14} />,
        run: () => { onToday(); onClose(); },
      },
      {
        id: "capture",
        label: "Quick capture",
        shortcut: shortcutFor("quick-capture"),
        description: "append a line to today's note",
        icon: <PlusIcon size={14} />,
        run: () => { onQuickCapture(); onClose(); },
      },
      {
        id: "graph",
        label: "Graph view",
        shortcut: shortcutFor("graph"),
        icon: <GraphIcon size={14} />,
        run: () => { onOpenGraph(); onClose(); },
      },
      ...(onOpenLocalGraph ? [{
        id: "local-graph",
        label: "Local graph",
        shortcut: shortcutFor("local-graph"),
        description: "this note and its neighbours",
        icon: <GraphIcon size={14} />,
        run: () => { onOpenLocalGraph(); onClose(); },
      }] : []),
      {
        id: "new-database",
        label: "New collection",
        description: "A folder of notes with table / board / calendar / tracker views — and prose around them",
        icon: <BrainIcon size={14} />,
        run: () => { onNewCollection(); onClose(); },
      },
      {
        id: "log-today",
        label: "Log today…",
        shortcut: shortcutFor("log-today"),
        description: "every tracker's checklist for today; 1–9 ticks, streaks update",
        icon: <TrackerIcon size={14} />,
        run: () => { onLogToday(); onClose(); },
      },
      {
        id: "marketplace",
        label: "Browse templates…",
        shortcut: shortcutFor("marketplace"),
        description: "note templates and databases from the marketplace, installed as plain files",
        icon: <SparkleIcon size={14} />,
        run: () => { onOpenMarketplace(); onClose(); },
      },
      ...(hasRemote ? [{
        id: "sync",
        label: "Sync vault",
        description: "Pull, merge, and push to the remote",
        icon: <SyncIcon size={14} />,
        run: () => { onSync(); onClose(); },
      }] : []),
      {
        id: "recent-notes",
        label: "Recent notes",
        shortcut: shortcutFor("quick-switcher"),
        description: "the notes you opened last, most recent first",
        icon: <ClockIcon size={14} />,
        run: () => setQuery(""),
      },
      {
        id: "toggle-sidebar",
        label: "Toggle sidebar",
        shortcut: shortcutFor("toggle-sidebar"),
        icon: <PanelLeftIcon size={14} />,
        run: () => { onToggleSidebar(); onClose(); },
      },
      {
        id: "focus-sidebar",
        label: "Focus sidebar",
        shortcut: shortcutFor("focus-sidebar"),
        description: "then arrows / j k, Enter to open, n for a new note",
        icon: <PanelLeftIcon size={14} />,
        run: () => { onFocusSidebar(); onClose(); },
      },
      {
        id: "import",
        label: "Import…",
        description: "A CSV file into a collection, a folder of Markdown (an Obsidian vault) into notes/, or a Notion export zip",
        icon: <DatabaseIcon size={14} />,
        run: () => { onImport(); onClose(); },
      },
      // Publishing writes into a folder or pushes from the serving machine —
      // not something a served device starts.
      ...(capabilities().served ? [] : [{
        id: "publish",
        label: "Publish site…",
        description: "Build a static site from the notes marked public — nothing is published until you confirm",
        icon: <GlobeIcon size={14} />,
        run: () => { onPublish(); onClose(); },
      }]),
      ...(onTogglePublic ? [{
        id: "toggle-public",
        label: isPublic ? "Make this note private" : "Make this note public",
        description: isPublic
          ? "Remove publish: true — the note leaves the site on the next publish"
          : "Set publish: true — the note joins the site on the next publish; nothing is published now",
        icon: <GlobeIcon size={14} />,
        run: () => { onTogglePublic(); onClose(); },
      }] : []),
      ...(onToggleFullWidth ? [{
        id: "toggle-full-width",
        label: isFullWidth ? "Full width: on" : "Full width: off",
        description: isFullWidth
          ? "Remove width: full — the page returns to the reading column"
          : "Set width: full — the page stretches to the pane (dashboards, wide tables)",
        icon: <PanelLeftIcon size={14} />,
        run: () => { onToggleFullWidth(); onClose(); },
      }] : []),
      {
        id: "toggle-properties",
        label: "Toggle properties",
        shortcut: shortcutFor("toggle-properties"),
        description: "show or hide the note's property panel",
        icon: <TagsListIcon size={14} />,
        run: () => { onToggleProperties(); onClose(); },
      },
      ...(onFindInNote ? [{
        id: "find-in-note",
        label: "Find in note",
        shortcut: shortcutFor("find-in-note"),
        description: "highlight matches in the open note; Enter steps through them",
        icon: <SearchIcon size={14} />,
        run: () => { onClose(); onFindInNote(); },
      }] : []),
      {
        id: "toggle-outline",
        label: "Toggle outline",
        shortcut: shortcutFor("toggle-outline"),
        description: "the note's headings beside the page; click to jump",
        icon: <TextLinesIcon size={14} />,
        run: () => { onToggleOutline(); onClose(); },
      },
      ...(onToggleComments ? [{
        id: "toggle-comments",
        label: "Toggle comments",
        shortcut: shortcutFor("toggle-comments"),
        description: "the note's comment threads beside the page (stored in <note>.comments.yaml)",
        icon: <CommentIcon size={14} />,
        run: () => { onToggleComments(); onClose(); },
      }] : []),
      ...(onComment ? [{
        id: "comment",
        label: "Comment on selection",
        shortcut: shortcutFor("comment"),
        description: "start a thread on the selected text, or on the whole note",
        icon: <CommentIcon size={14} />,
        run: () => { onClose(); onComment(); },
      }] : []),
      ...(capabilities().terminal ? [{
        id: "toggle-terminal",
        label: "Toggle terminal",
        shortcut: shortcutFor("toggle-terminal"),
        icon: <TerminalIcon size={14} />,
        run: () => { onToggleTerminal(); onClose(); },
      }] : []),
      {
        id: "monk-mode",
        label: "Monk mode",
        shortcut: shortcutFor("monk-mode"),
        description: "just the page, nothing else",
        icon: <MonkIcon size={14} />,
        run: () => { onToggleMonk(); onClose(); },
      },
      {
        id: "toggle-theme",
        label: "Toggle light / dark theme",
        icon: <ThemeIcon size={14} />,
        run: () => { onToggleTheme(); onClose(); },
      },
      {
        id: "shortcut-help",
        label: "Keyboard shortcuts",
        shortcut: shortcutFor("shortcut-help"),
        description: "every shortcut, grouped by area (or press ?)",
        icon: <KeyboardIcon size={14} />,
        run: () => { onClose(); onShortcutHelp(); },
      },
      {
        id: "settings",
        label: "Settings",
        shortcut: shortcutFor("settings"),
        icon: <GearIcon size={14} />,
        run: () => { onOpenSettings(); onClose(); },
      },
      {
        id: "check-updates",
        label: "Check for updates…",
        description: "Ask the release channel for a newer Cortex; nothing is installed until you confirm",
        icon: <DownloadIcon size={14} />,
        run: () => { onCheckForUpdates(); onClose(); },
      },
    ];
    const tplActions: Action[] = templates.map((t) => ({
      id: `tpl:${t}`,
      label: `New from template: ${t.replace(/\.md$/, "")}`,
      icon: <TemplateIcon size={14} />,
      run: () => { onNewFromTemplate(t); onClose(); },
    }));
    const more: Action[] = [{
      id: "tpl:more",
      label: "Get more templates…",
      description: "Open the marketplace",
      icon: <SparkleIcon size={14} />,
      run: () => { onOpenMarketplace(); onClose(); },
    }];
    return [...buttonActions, ...base, ...tplActions, ...more];
  }, [templates, hasRemote, onNewNote, onToday, onOpenGraph, onOpenLocalGraph, onNewFromTemplate,
      onNewCollection, onSync, onToggleTheme, onOpenSettings, onOpenMarketplace, onShortcutHelp, onLogToday, onQuickCapture,
      onToggleSidebar, onToggleTerminal, onToggleMonk, onFocusSidebar, onToggleProperties, onFindInNote, onToggleOutline,
      onToggleComments, onComment, onPublish, onCheckForUpdates, onTogglePublic, isPublic, onToggleFullWidth, isFullWidth, noteButtons, onClose]);

  const actionResults = isActionMode === "actions"
    ? rankByLabel(buildActions(), rawQuery, (a) => a.label, (a) => a.description)
    : [];

  const items = isActionMode === "notes"
    ? noteResults.map((n, i) => ({ id: n.path, type: "note" as const, note: n, index: i }))
    : actionResults.map((a, i) => ({ id: a.id, type: "action" as const, action: a, index: i }));

  const clamped = Math.min(activeIndex, Math.max(0, items.length - 1));
  useEffect(() => { setActiveIndex(0); }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${clamped}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [clamped]);

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") { onClose(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, items.length - 1)); }
    if (e.key === "ArrowUp")   { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)); }
    if (e.key === "Enter") {
      e.preventDefault();
      const active = items[clamped];
      if (!active) return;
      if (active.type === "note") { onSelect(active.note.path); onClose(); }
      else active.action.run();
    }
  }

  const placeholder = isActionMode === "actions"
    ? "Run a command…"
    : "Jump to note… (type > for commands)";
  const activeAction = isActionMode === "actions" ? actionResults[clamped] : undefined;

  return (
    <Modal label={isActionMode === "actions" ? "Command palette" : "Quick switcher"} onClose={onClose} width={600} className={styles.panel}>
      <div className={styles.inputRow}>
        {/* The mode glyph stands in for the typed ">", which the input hides. */}
        {isActionMode === "actions"
          ? <span className={styles.cmdPrefix} aria-hidden>&gt;</span>
          : <SearchIcon size={15} />}
        <input
          ref={inputRef}
          className={styles.input}
          placeholder={placeholder}
          value={isActionMode === "actions" ? query.slice(1) : query}
          onChange={(e) => setQuery(isActionMode === "actions" ? `>${e.target.value}` : e.target.value)}
          onKeyDown={(e) => {
            // Backspace on an empty command line leaves command mode.
            if (isActionMode === "actions" && e.key === "Backspace" && query === ">") { e.preventDefault(); setQuery(""); return; }
            handleKeyDown(e);
          }}
          aria-label={placeholder}
          aria-controls="switcher-list"
        />
        <button className={styles.cancel} onClick={onClose}>Cancel</button>
      </div>

      {items.length > 0 && (
        <div ref={listRef} id="switcher-list" className={styles.list} role="listbox">
          {isActionMode === "notes"
            ? noteResults.map((note, i) => (
                <ResultRow
                  key={note.path}
                  index={i}
                  active={i === clamped}
                  icon={note.icon ?? <FileIcon size={14} />}
                  title={note.title || "Untitled"}
                  query={rawQuery}
                  detail={noteDetail(note)}
                  tooltip={note.path}
                  onActivate={() => setActiveIndex(i)}
                  onPick={() => { onSelect(note.path); onClose(); }}
                />
              ))
            : actionResults.map((action, i) => (
                <ResultRow
                  key={action.id}
                  index={i}
                  active={i === clamped}
                  icon={action.icon}
                  title={action.label}
                  query={rawQuery}
                  trail={action.shortcut && <Keys combo={action.shortcut} />}
                  tooltip={action.description}
                  onActivate={() => setActiveIndex(i)}
                  onPick={action.run}
                />
              ))}
        </div>
      )}

      {query && items.length === 0 && (
        <p className={styles.empty}>
          {isActionMode === "actions"
            ? `No commands match "${rawQuery}"`
            : `No notes match "${rawQuery}"`}
        </p>
      )}

      {/* The selected command's explanation, in full: a fixed band here
          rather than a clipped tail on every row. Always there in command
          mode, so the list doesn't jump as the selection moves. */}
      {isActionMode === "actions" && items.length > 0 && <p className={styles.about}>{activeAction?.description}</p>}

      <ResultKeys>
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
        <span><Kbd>↵</Kbd> {isActionMode === "actions" ? "run" : "open"}</span>
        <span><Kbd>Esc</Kbd> close</span>
        {isActionMode === "notes" && (
          <span className={styles.keysEnd}><Kbd>&gt;</Kbd> or <Kbd>{shortcutFor("command-palette")}</Kbd> commands</span>
        )}
      </ResultKeys>
    </Modal>
  );
}

type NoteResult = (NoteEntry | SearchHit) & { snippet?: string; matchedTag?: string };

/** A note row's second line: the body excerpt for a full-text hit, else the
 *  folder — and the tag, when that is what matched. */
function noteDetail(note: NoteResult): ReactNode {
  if (note.snippet) return <Snippet text={note.snippet} />;
  const folder = folderLabel(note.path);
  if (note.matchedTag) return <>{folder && `${folder} · `}<mark>#{note.matchedTag}</mark></>;
  return folder || undefined;
}

/** "Ctrl+Shift+T" → one keycap per key. */
function Keys({ combo }: { combo: string }) {
  const parts = combo.split(/\+(?!$)/);
  return <>{parts.map((k, i) => <Kbd key={i}>{k}</Kbd>)}</>;
}

/** Recently opened notes (that still exist) first, then everything else in list order. */
function recentFirst(notes: NoteEntry[], recent: string[]): NoteEntry[] {
  const byPath = new Map(notes.map((n) => [n.path, n]));
  const head = recent.map((p) => byPath.get(p)).filter((n): n is NoteEntry => !!n);
  const seen = new Set(head.map((n) => n.path));
  return [...head, ...notes.filter((n) => !seen.has(n.path))];
}
