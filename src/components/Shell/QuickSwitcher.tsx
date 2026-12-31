import { useState, useEffect, useRef, KeyboardEvent, useCallback, Fragment } from "react";
import { NoteEntry, SearchHit, commands } from "../../lib/commands";
import { Snippet } from "./Snippet";
import { shortcutFor } from "../../lib/keymap";
import { capabilities } from "../../lib/host";
import {
  SearchIcon, TemplateIcon, TodayIcon, GraphIcon, LocalGraphIcon, FilePlusIcon, SyncIcon, GearIcon, ThemeIcon, PanelLeftIcon,
  FocusIcon, TerminalIcon, MonkIcon, TagsListIcon, GlobeIcon, LockIcon, WidthIcon, SparkleIcon, PointerIcon, PackageIcon,
  TrackerIcon, TextLinesIcon, DatabaseIcon, ImportIcon, ClockIcon, KeyboardIcon, CommentIcon, CommentPlusIcon, DownloadIcon, FileIcon,
  CloseIcon, CalendarIcon,
} from "./icons";
import styles from "./QuickSwitcher.module.css";
import { Modal } from "./Modal";
import { Kbd, Keys } from "./Kbd";
import { ResultRow, ResultKeys } from "./ResultRow";
import { rankNotes, rankByLabel, withoutTemplates, isTemplatePath, noteName, mergeResults, groupHeading, sharedTag, folderHints, commandGroup, byCommandGroup, templateName, GroupedResult } from "../../lib/results";
import { getNoteButtons, subscribeNoteButtons, describeButton } from "../../lib/buttons";
import { pressButton } from "./ButtonBlock";

interface Action {
  id: string;
  label: string;
  /** The row's name under its section heading, where the heading already
   *  says the rest ("Daily with habits" under Templates); a query lists
   *  rows unheaded, so they show `label`, which is also what search ranks. */
  short?: string;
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
  onOpenCalendar: () => void;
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
  /** Open the guide for agents of the collection the open note is in
   *  (`collections/<name>/_agents.md`), starting one if it has none. Absent
   *  outside a collection. */
  onOpenGuide?: () => void;
  hasRemote: boolean;
}

type Mode = "notes" | "actions";

export function QuickSwitcher({
  notes, recent, initialQuery = "", onSelect, onClose,
  onNewNote, onToday, onOpenGraph, onOpenCalendar, onOpenLocalGraph, onNewFromTemplate,
  onNewCollection, onSync, onToggleTheme, onOpenSettings, onOpenMarketplace, onShortcutHelp, onLogToday, onQuickCapture,
  onToggleSidebar, onToggleTerminal, onToggleMonk, onFocusSidebar, onToggleProperties, onFindInNote, onToggleOutline,
  onToggleComments, onComment, onPublish, onImport, onCheckForUpdates, onTogglePublic, isPublic, onToggleFullWidth, isFullWidth, onOpenGuide, hasRemote,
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
  // One ordered list: title matches, then tag, then path (lib/results.ts) —
  // instant, and what you want for a note you know by name; within a tier,
  // the notes you opened last come first — then notes with the words in
  // their body, from the full-text index, under their own heading. With
  // nothing typed: the notes you opened last, then the rest by modified.
  // Templates stay out unless the query names templates/ (lib/results.ts).
  const pool = withoutTemplates(recentFirst(notes, recent), rawQuery);
  const ranked = isActionMode === "notes" && rawQuery ? rankNotes(pool, rawQuery) : [];
  // A single letter searches bodies only when no name matches it.
  const needsFts = isActionMode === "notes" && !!rawQuery.trim() && (rawQuery.trim().length >= 2 || ranked.length === 0);
  // Hits remember the query they answer, so a reply to an older keystroke
  // is never listed under a newer one.
  const [fts, setFts] = useState<{ q: string; hits: SearchHit[] }>({ q: "", hits: [] });
  useEffect(() => {
    if (!needsFts) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      commands.searchNotes(rawQuery)
        .then((hits) => { if (!cancelled) setFts({ q: rawQuery, hits: hits.filter((h) => !isTemplatePath(h.path)).slice(0, 20) }); })
        .catch(() => {});
    }, 120);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [needsFts, rawQuery]);
  const noteRows: GroupedResult<NoteResult>[] = isActionMode !== "notes" ? []
    : rawQuery
      ? mergeResults<NoteResult>(ranked, needsFts && fts.q === rawQuery ? fts.hits : [], 20)
      : pool.slice(0, 12).map((item) => ({ item, group: "title" as const }));

  // ── Action results ──────────────────────────────────────────────────────────
  // The open note's buttons, by label — re-read whenever the editor registers a new set.
  const [noteButtons, setNoteButtonsState] = useState(getNoteButtons());
  useEffect(() => subscribeNoteButtons(() => setNoteButtonsState(getNoteButtons())), []);
  const buildActions = useCallback((): Action[] => {
    const buttonActions: Action[] = noteButtons.buttons.map((b, i) => ({
      id: `button:${i}:${b.label}`,
      label: b.label,
      description: `Button on this page · ${describeButton(b)}`,
      icon: <PointerIcon size={14} />,
      run: () => { void pressButton(b, noteButtons.path); onClose(); },
    }));
    const base: Action[] = [
      {
        id: "new-note",
        label: "New note",
        shortcut: shortcutFor("new-note"),
        description: "a blank page in notes/, titled as you type",
        icon: <FilePlusIcon size={14} />,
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
        icon: <SparkleIcon size={14} />,
        run: () => { onQuickCapture(); onClose(); },
      },
      {
        id: "graph",
        label: "Graph view",
        shortcut: shortcutFor("graph"),
        description: "every note and the links between them",
        icon: <GraphIcon size={14} />,
        run: () => { onOpenGraph(); onClose(); },
      },
      ...(onOpenLocalGraph ? [{
        id: "local-graph",
        label: "Local graph",
        shortcut: shortcutFor("local-graph"),
        description: "this note and its neighbours",
        icon: <LocalGraphIcon size={14} />,
        run: () => { onOpenLocalGraph(); onClose(); },
      }] : []),
      {
        id: "calendar",
        label: "Calendar",
        shortcut: shortcutFor("calendar"),
        description: "everything in the vault with a date, day by day",
        icon: <CalendarIcon size={14} />,
        run: () => { onOpenCalendar(); onClose(); },
      },
      {
        id: "new-database",
        label: "New collection",
        description: "A folder of notes with table / board / calendar / tracker views — and prose around them",
        icon: <DatabaseIcon size={14} />,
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
        icon: <PackageIcon size={14} />,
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
        label: "Quick switcher",
        shortcut: shortcutFor("quick-switcher"),
        description: "jump to a note by name; with nothing typed, the notes you opened last",
        icon: <ClockIcon size={14} />,
        run: () => setQuery(""),
      },
      {
        id: "toggle-sidebar",
        label: "Toggle sidebar",
        shortcut: shortcutFor("toggle-sidebar"),
        description: "show or hide the notes, databases and search on the left",
        icon: <PanelLeftIcon size={14} />,
        run: () => { onToggleSidebar(); onClose(); },
      },
      {
        id: "focus-sidebar",
        label: "Focus sidebar",
        shortcut: shortcutFor("focus-sidebar"),
        description: "then arrows / j k, Enter to open, n for a new note",
        icon: <FocusIcon size={14} />,
        run: () => { onFocusSidebar(); onClose(); },
      },
      {
        id: "import",
        label: "Import…",
        description: "A CSV file into a collection, a folder of Markdown (an Obsidian vault) into notes/, or a Notion export zip",
        icon: <ImportIcon size={14} />,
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
        icon: <LockIcon size={14} />,
        run: () => { onTogglePublic(); onClose(); },
      }] : []),
      ...(onToggleFullWidth ? [{
        id: "toggle-full-width",
        label: isFullWidth ? "Full width: on" : "Full width: off",
        description: isFullWidth
          ? "Remove width: full — the page returns to the reading column"
          : "Set width: full — the page stretches to the pane (dashboards, wide tables)",
        icon: <WidthIcon size={14} />,
        run: () => { onToggleFullWidth(); onClose(); },
      }] : []),
      ...(onOpenGuide ? [{
        id: "agent-guide",
        label: "Agent guide",
        description: "what agents are told about this collection — how its rows are filled in; kept off its page",
        icon: <TerminalIcon size={14} />,
        run: () => { onOpenGuide(); onClose(); },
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
        icon: <CommentPlusIcon size={14} />,
        run: () => { onClose(); onComment(); },
      }] : []),
      ...(capabilities().terminal ? [{
        id: "toggle-terminal",
        label: "Toggle terminal",
        shortcut: shortcutFor("toggle-terminal"),
        description: "a shell in the vault, opening into your agent CLI if one is set",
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
        description: "switch for now; Settings → Appearance sets it for good",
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
        description: "every key of .cortex/settings.yaml, by section",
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
      label: `New from template: ${templateName(t, notes)}`,
      short: templateName(t, notes),
      description: `a new note from templates/${t}, placeholders filled in`,
      icon: <TemplateIcon size={14} />,
      run: () => { onNewFromTemplate(t); onClose(); },
    }));
    const more: Action[] = [{
      id: "tpl:more",
      label: "Get more templates…",
      description: "Open the marketplace",
      icon: <PackageIcon size={14} />,
      run: () => { onOpenMarketplace(); onClose(); },
    }];
    return [...buttonActions, ...base, ...tplActions, ...more];
  }, [templates, notes, hasRemote, onNewNote, onToday, onOpenGraph, onOpenCalendar, onOpenLocalGraph, onNewFromTemplate,
      onNewCollection, onSync, onToggleTheme, onOpenSettings, onOpenMarketplace, onShortcutHelp, onLogToday, onQuickCapture,
      onToggleSidebar, onToggleTerminal, onToggleMonk, onFocusSidebar, onToggleProperties, onFindInNote, onToggleOutline,
      onToggleComments, onComment, onPublish, onCheckForUpdates, onTogglePublic, isPublic, onToggleFullWidth, isFullWidth, onOpenGuide, noteButtons, onClose]);

  // With nothing typed, commands list by section (Create, Go to, View…);
  // a query ranks them across sections, unlabelled.
  const actionResults = isActionMode !== "actions" ? []
    : rawQuery ? rankByLabel(buildActions(), rawQuery, (a) => a.label, (a) => a.description)
    : byCommandGroup(buildActions());

  const items = isActionMode === "notes"
    ? noteRows.map((r, i) => ({ id: r.item.path, type: "note" as const, note: r.item, index: i }))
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

  const rowTag = sharedTag(noteRows);
  const hints = folderHints(noteRows);

  const placeholder = isActionMode === "actions"
    ? "Run a command…"
    : "Jump to note… (type > for commands)";
  const activeAction = isActionMode === "actions" ? actionResults[clamped] : undefined;

  // Whether rows run on below the list's edge: then the list's edge fades the last
  // one out instead of the description band slicing it. Re-measured as the
  // rows change and as the band under the list grows or shrinks.
  const [moreBelow, setMoreBelow] = useState(false);
  const measureMore = useCallback(() => {
    const el = listRef.current;
    setMoreBelow(!!el && el.scrollHeight - el.clientHeight - el.scrollTop > 2);
  }, []);
  useEffect(() => {
    measureMore();
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measureMore);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureMore, items.length > 0]);
  useEffect(measureMore, [measureMore, items.length, query]);

  return (
    <Modal label={isActionMode === "actions" ? "Command palette" : "Quick switcher"} onClose={onClose} width={600} className={styles.panel}>
      <div className={styles.inputRow}>
        {/* The field — glyph, input and its clear button — is one group;
            Cancel (phones) stands outside it, so clearing and leaving are
            never side by side. */}
        <div className={styles.field}>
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
          {rawQuery && (
            <button className={styles.clear} onClick={() => { setQuery(isActionMode === "actions" ? ">" : ""); inputRef.current?.focus(); }}
              title="Clear" aria-label="Clear the search"><CloseIcon size={13} /></button>
          )}
        </div>
        {/* Leaving is its own button, apart from the field's clear: on a
            desktop a × beside the row, on touch a labelled Cancel. */}
        <button className={styles.close} onClick={onClose} title="Close (Esc)" aria-label="Close"><CloseIcon size={15} /></button>
        <button className={styles.cancel} onClick={onClose}>Cancel</button>
      </div>

      {items.length > 0 && (
        <div ref={listRef} id="switcher-list" className={styles.list} role="listbox"
          data-more={moreBelow || undefined} onScroll={measureMore}>
          {isActionMode === "notes"
            ? noteRows.map(({ item: note, group, tag }, i) => {
                const heading = groupHeading(noteRows, i);
                // The heading names a shared tag; only mixed tags need one per row.
                const tagHint = group === "tag" && tag && !rowTag ? `#${tag}` : undefined;
                return (
                  <Fragment key={note.path}>
                    {heading && <div className={styles.group} role="presentation">{heading}</div>}
                    <ResultRow
                      index={i}
                      active={i === clamped}
                      icon={note.icon ?? <FileIcon size={14} />}
                      title={noteName(note)}
                      query={group === "title" ? rawQuery : undefined}
                      // A body hit says where the words are; every other row
                      // is one line, its reason (the tag) or its folder at the end.
                      detail={group === "body" && note.snippet ? <Snippet text={note.snippet} /> : undefined}
                      meta={tagHint ?? (hints[i] || undefined)}
                      tooltip={note.path}
                      onActivate={() => setActiveIndex(i)}
                      onPick={() => { onSelect(note.path); onClose(); }}
                    />
                  </Fragment>
                );
              })
            : actionResults.map((action, i) => (
                <Fragment key={action.id}>
                {!rawQuery && (i === 0 || commandGroup(actionResults[i - 1].id) !== commandGroup(action.id)) && (
                  <div className={styles.group} role="presentation">{commandGroup(action.id)}</div>
                )}
                <ResultRow
                  index={i}
                  active={i === clamped}
                  icon={action.icon}
                  title={!rawQuery && action.short ? action.short : action.label}
                  query={rawQuery}
                  trail={action.shortcut && <Keys combo={action.shortcut} />}
                  tooltip={action.description}
                  onActivate={() => setActiveIndex(i)}
                  onPick={action.run}
                />
                </Fragment>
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

      {/* The selected command's explanation, in full: a band here rather
          than a clipped tail on every row, led by the command's name so it
          reads as belonging to the highlighted row. Never drawn empty. */}
      {activeAction?.description && (
        <p className={styles.about}>
          <span className={styles.aboutName}>{activeAction.label}</span>
          {sentenceCase(activeAction.description)}
        </p>
      )}

      <ResultKeys>
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
        <span><Kbd>↵</Kbd> {isActionMode === "actions" ? "run" : "open"}</span>
        <span><Kbd>Esc</Kbd> close</span>
        {isActionMode === "notes" && (
          // The input's placeholder already says "type > for commands".
          <span className={styles.keysEnd}><Keys combo={shortcutFor("command-palette")} /> commands</span>
        )}
      </ResultKeys>
    </Modal>
  );
}

type NoteResult = (NoteEntry | SearchHit) & { snippet?: string };

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Recently opened notes (that still exist) first, then everything else in list order. */
function recentFirst(notes: NoteEntry[], recent: string[]): NoteEntry[] {
  const byPath = new Map(notes.map((n) => [n.path, n]));
  const head = recent.map((p) => byPath.get(p)).filter((n): n is NoteEntry => !!n);
  const seen = new Set(head.map((n) => n.path));
  return [...head, ...notes.filter((n) => !seen.has(n.path))];
}
