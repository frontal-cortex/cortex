import { GooglePanel } from "./GooglePanel";
import { VoicePanel } from "./VoicePanel";
import { useVoice } from "../../hooks/useVoice";
import { voice as voiceHost } from "../../lib/voiceHost";
import { CannotUndo } from "../../lib/voiceTalk";
import { spokenBrief } from "../../lib/voiceBrief";
import { commitments, exposure, suppressed } from "../../lib/brief";
import { noteName } from "../../lib/results";
import { useGoogle } from "../../hooks/useGoogle";
import { confirmAction } from "../../lib/confirmAction";
import { useState, useCallback, useEffect, useRef, CSSProperties, PointerEvent as ReactPointerEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { isDesktop, listen } from "../../lib/transport";
import { commands, NoteEntry, VaultInfo, VaultStatus, AgentBranch, SyncOutcome, VaultChanged, Settings } from "../../lib/commands";
import { parseWikiLink } from "../../lib/wikiLink";
import { findShortcut, applyKeymapOverrides, shortcutFor, ShortcutId } from "../../lib/keymap";
import { useNotes, useNote } from "../../hooks/useNotes";
import { useFavorites } from "../../hooks/useFavorites";
import { useTrash } from "../../hooks/useTrash";
import { useNavHistory, CALENDAR_PLACE } from "../../hooks/useNavHistory";
import { useLayout } from "../../hooks/useLayout";
import { useTypingFocus } from "../../hooks/useTypingFocus";
import { useViewport } from "../../hooks/useViewport";
import { useEdgeSwipe } from "../../hooks/useEdgeSwipe";
import { useSidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX } from "../../hooks/useSidebarWidth";
import { useRecentNotes } from "../../hooks/useRecentNotes";
import { ExplorerSort, DEFAULT_SORT, parseExplorerSort, formatExplorerSort, displayTitle } from "../../lib/fileTree";
import { useComments } from "../../hooks/useComments";
import { ChevronRightIcon, CloseIcon, OpenIcon, HistoryIcon } from "./icons";
import { capabilities } from "../../lib/host";
import { LeftPanel, LeftPanelHandle } from "./LeftPanel";
import { Editor, EditorHandle } from "./Editor";
import { defaultViews, viewToFrontmatter, migrateLegacyIndex } from "../../lib/database";
import { GUIDE_STARTER, collectionOf, guidePath } from "../../lib/guide";
import { CollabConfig, loadCollabConfig, startVaultRoom, stopVaultRoom } from "../../lib/collab";
import { QuickSwitcher } from "./QuickSwitcher";
import { QuickCapture } from "./QuickCapture";
import { OrganizerContext, useOrganizer } from "../../hooks/useOrganizer";
import {Pilot} from "./Pilot";
import { Organizer } from "./Organizer";
import { CommitDiffModal } from "./CommitDiffModal";
import { Briefing } from "./Briefing";
import { useBrief } from "../../hooks/useBrief";
import { day, type BriefItem } from "../../lib/brief";
import { HomeScreen } from "./HomeScreen";
import { ConflictModal } from "./ConflictModal";
import { NoteHistoryModal } from "./NoteHistoryModal";
import { GraphView } from "./GraphView";
import { TagView } from "./TagView";
import { TopBar } from "./TopBar";
import { Breadcrumb } from "./Breadcrumb";
import { TerminalPane, TerminalPaneHandle } from "./TerminalPane";
import { SettingsView } from "./SettingsView";
import { MarketplaceView } from "./MarketplaceView";
import { VaultCalendarView, type CalendarAt } from "./VaultCalendarView";
import { LogTodayModal } from "./LogTodayModal";
import { PublishModal } from "./PublishModal";
import { ImportModal } from "./ImportModal";
import { ShortcutOverlay } from "./ShortcutOverlay";
import { UpdateModal } from "./UpdateModal";
import { syncTheme } from "../../lib/theme";
import styles from "./Shell.module.css";

interface Props {
  vault: VaultInfo;
  status: VaultStatus | null;
  agentBranches: AgentBranch[];
  syncing: boolean;
  onSync: () => Promise<SyncOutcome | null>;
  onCommit: (message: string) => Promise<void>;
  onApplyBranch: (name: string) => void;
  onDiscardBranch: (name: string) => void;
  onLeaveVault: () => void;
  onRefreshStatus: () => Promise<void>;
}

// The row peek pane: its width, remembered across launches.
const PEEK_WIDTH_KEY = "cortex.peekWidth";
const PEEK_DEFAULT = 560;
const PEEK_MIN = 360;
const PEEK_MAX = 1100;

/** The first crumb of the pane's header — where its row lives: the
 *  collection's own title and icon when its page is in the note list, else
 *  the folder name. */
function peekCollection(path: string, notes: NoteEntry[]): { label: string; icon: string | null; page: string } | null {
  const m = path.match(/^collections\/([^/]+)\//);
  if (!m) return null;
  const pagePath = `collections/${m[1]}/_index.md`;
  const page = notes.find((n) => n.path === pagePath);
  return { label: page?.title || m[1], icon: page?.icon ?? null, page: pagePath };
}

export function Shell({
  vault, status, agentBranches, syncing, onSync,
  onCommit, onApplyBranch, onDiscardBranch, onLeaveVault, onRefreshStatus,
}: Props) {
  // Quick switcher: null = closed; "actions" opens it straight into `>` mode.
  const [switcher, setSwitcher] = useState<null | "notes" | "actions">(null);
  // At phone widths the sidebar is an overlay drawer (see useLayout).
  const { isPhone: drawer } = useViewport();
  const {
    currentPath: selectedPath, place, canBack, canForward,
    navigate: navTo, back, forward,
  } = useNavHistory();
  // The calendar of the whole vault: a page in the place of Home or a note,
  // and an entry in the same history, so Back from a note opened off a day
  // returns to it. Its month, chosen day and hidden groups are kept here, so
  // coming back finds it as it was left.
  const showCalendar = place === "calendar";
  const showCalendarRef = useRef(showCalendar);
  showCalendarRef.current = showCalendar;
  const [calendarAt, setCalendarAt] = useState<CalendarAt | null>(null);
  const google = useGoogle(vault.path);
  const { leftVisible: paneVisible, rightVisible, monk, typingHidden, toggleLeft: togglePane, openLeft: openPane, closeLeft: closePane, toggleRight, toggleMonk, hideForTyping, showAfterTyping } = useLayout(drawer);
  // Keep the editor layout intact. On Home the note tree opens on demand.
  const [homeTree,setHomeTree]=useState(false);
  const homeLayout = !selectedPath && !showCalendar && !drawer && !monk;
  const leftVisible = homeLayout ? homeTree : paneVisible;
  const toggleLeft = useCallback(()=>homeLayout ? setHomeTree(v=>!v) : togglePane(),[homeLayout,togglePane]);
  const openLeft = useCallback(()=>homeLayout ? setHomeTree(true) : openPane(),[homeLayout,openPane]);
  const closeLeft = useCallback(()=>homeLayout ? setHomeTree(false) : closePane(),[homeLayout,closePane]);
  // The terminal mounts the first time its pane opens and then stays mounted
  // (hidden) so the session survives toggling.
  const [terminalMounted, setTerminalMounted] = useState(false);
  useEffect(() => { if (rightVisible) setTerminalMounted(true); }, [rightVisible]);
  // Opening the terminal puts the cursor in it — that's what Ctrl+L is for.
  const termRef = useRef<TerminalPaneHandle>(null);
  const handleToggleTerminal = useCallback(() => {
    // A served device only gets the terminal when the serving machine allows it.
    if (!capabilities().terminal) return;
    const opening = monk || !rightVisible;
    toggleRight();
    if (opening) requestAnimationFrame(() => termRef.current?.focus());
  }, [monk, rightVisible, toggleRight]);
  // The graph modal: closed, or open globally / locally around the open note.
  const [showGraph, setShowGraph] = useState<false | "global" | "local">(false);
  // A tag page: the notes carrying this tag, as a view over the index (nothing written).
  const [openTag, setOpenTag] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  // The template marketplace — a full-window page like Settings.
  const [showMarketplace, setShowMarketplace] = useState(false);
  // Today's checklist — every tracker view in the vault, compact.
  const [showLogToday, setShowLogToday] = useState(false);
  // The Publish dialog — the only path to a published site, always by hand.
  const [showPublish, setShowPublish] = useState(false);
  // The Import dialog — CSV into a collection, or a Markdown folder into notes/.
  const [showImport, setShowImport] = useState(false);
  // Check for updates — asks the release channel, installs only on confirm.
  const [showUpdate, setShowUpdate] = useState(false);
  const [showCapture, setShowCapture] = useState<boolean | "task">(false);
  // The `?` overlay — every shortcut, read from the keymap registry.
  const [showShortcuts, setShowShortcuts] = useState(false);
  // Sidebar width: dragged on its edge, remembered per vault (localStorage).
  const { width: sidebarWidth, setWidth: setSidebarWidth, reset: resetSidebarWidth } = useSidebarWidth(vault.path);
  const sidebarDrag = useRef<{ startX: number; startW: number } | null>(null);
  // Order of notes in the sidebar tree — `explorer_sort` in settings.yaml, so
  // it travels with the vault; the sort menu writes it back through settings.
  const [explorerSort, setExplorerSortState] = useState<ExplorerSort>(DEFAULT_SORT);
  const handleSetExplorerSort = useCallback(async (sort: ExplorerSort) => {
    setExplorerSortState(sort);
    try {
      const s = await commands.getSettings();
      await commands.setSettings({ ...s, explorer_sort: formatExplorerSort(sort) });
    } catch (e) { console.warn("explorer_sort not saved", e); }
  }, []);
  // Conflicted files from a sync that hit a merge conflict; non-null shows the
  // resolution modal. Null = no merge in progress (or user dismissed it).
  const [conflicts, setConflicts] = useState<string[] | null>(null);
  // Bumped to force the editor to re-read a note whose file changed under it
  // (a sync pulled teammate edits, a merge was completed/aborted, …).
  const [reloadToken, setReloadToken] = useState(0);
  const [autoSyncMinutes, setAutoSyncMinutes] = useState(0);
  // Seconds of typing after which the sidebar steps aside; 0 = never.
  const [typingFocusSeconds, setTypingFocusSeconds] = useState(0);
  const [autoCommit, setAutoCommit] = useState(false);
  // Agent CLI the terminal pane launches on open (Settings → Terminal agent).
  const [terminalCommand, setTerminalCommand] = useState("");
  // Slug of the current git user, used to nest per-person daily notes.
  const [userSlug, setUserSlug] = useState("");
  useEffect(() => {
    commands.currentUser()
      .then((u) => setUserSlug(u.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")))
      .catch(() => {});
  }, []);

  // Collaboration relay config (presence + co-editing); null = off.
  const [collab, setCollab] = useState<CollabConfig | null>(null);

  // Apply the saved theme and cache the sync-loop settings when the vault
  // opens; re-read when the settings modal closes (it may have changed them).
  // What Today opens: a note template under templates/, or `collections/<name>`.
  const [journalTemplate, setJournalTemplate] = useState("daily.md");
  const loadSettings = useCallback(() => {
    commands.getSettings().then((s) => {
      syncTheme(s);
      setJournalTemplate(s.journal_template?.trim() || "daily.md");
      applyKeymapOverrides(s.keybindings);
      setExplorerSortState(parseExplorerSort(s.explorer_sort));
      setTerminalCommand(s.terminal_command ?? "");
      setAutoSyncMinutes(s.auto_sync_minutes);
      setAutoCommit(s.auto_commit);
      setTypingFocusSeconds(s.typing_focus_seconds ?? 0);
    }).catch(() => {});
    loadCollabConfig(vault.name).then(setCollab).catch(() => setCollab(null));
  }, [vault.name]);
  useEffect(() => { loadSettings(); }, [loadSettings]);

  // Vault-wide collab room: presence + "something changed" nudges from teammates.
  useEffect(() => {
    if (!collab) return;
    startVaultRoom(collab);
    return () => stopVaultRoom();
  }, [collab]);

  const briefing = useBrief(vault.path, !selectedPath && !showCalendar && !showGraph && !showSettings && !showMarketplace && !openTag);
  const passage = useRef<BriefItem | undefined>(undefined);
  const selectedPathRefForFocus = useRef(selectedPath);
  selectedPathRefForFocus.current = selectedPath;

  const setSelectedPath = useCallback((path: string) => navTo(path), [navTo]);

  // ── Focus choreography ──────────────────────────────────────────────────────
  // Keyboard-first means the cursor is always somewhere useful: a new note
  // puts you in its title, opening a note puts you in its body, closing a
  // dialog or the sidebar hands focus back to the page. Because notes load
  // asynchronously, the intent is parked here and applied once the note is in.
  const editorRef = useRef<EditorHandle>(null);
  const leftRef = useRef<LeftPanelHandle>(null);
  const pendingFocus = useRef<"title" | "body" | null>(null);
  /** Heading to scroll to once a `[[Note#Section]]` target has opened. */
  const pendingSection = useRef<string | null>(null);
  const focusEditor = useCallback(() => { editorRef.current?.focusBody(); }, []);
  const closeSettings = useCallback(() => { setShowSettings(false); loadSettings(); focusEditor(); }, [loadSettings, focusEditor]);
  /** Go to the calendar, from wherever: whatever is laid over the page steps aside. */
  const openCalendar = useCallback(() => {
    if (showSettings) closeSettings();
    setShowMarketplace(false);
    setOpenTag(null);
    setShowGraph(false);
    navTo(CALENDAR_PLACE);
  }, [showSettings, closeSettings, navTo]);

  // While you write, the sidebar steps aside (Settings → Appearance). The
  // pointer at the left edge, Escape, the toggle or moving on brings it back.
  useTypingFocus({
    seconds: typingFocusSeconds,
    enabled: !drawer && !monk,
    hidden: typingHidden,
    onHide: hideForTyping,
    onShow: showAfterTyping,
  });

  // The drawer gets out of the way once you have picked something — a note, a
  // tag page, a full-window page — and Escape (or a tap on the backdrop)
  // closes it by hand. The desktop pane never auto-closes.
  const drawerOpen = drawer && leftVisible;
  // …and a swipe in from the left edge pulls it out, a swipe left pushes it away.
  const drawerSlotRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  useEdgeSwipe({ enabled: drawer && !monk, open: drawerOpen, drawer: drawerSlotRef, backdrop: backdropRef, onOpen: openLeft, onClose: closeLeft });
  useEffect(() => { if (drawer) closeLeft(); }, [drawer, closeLeft, selectedPath, showCalendar, openTag, showSettings, showMarketplace, showGraph]);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { closeLeft(); focusEditor(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen, closeLeft, focusEditor]);
  // Keyboard-first start: with no note open, the first arrow (or j/k) lands in
  // the sidebar. Focusing the tree on load instead painted a focus ring on its
  // first row — the Collections header — before anyone had touched a key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The calendar has arrows of its own: they move the chosen day.
      if (selectedPathRefForFocus.current || showCalendarRef.current || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.activeElement && document.activeElement !== document.body) return;
      if (!["ArrowDown", "ArrowUp", "j", "k"].includes(e.key)) return;
      e.preventDefault();
      if (!leftVisible) openLeft();
      requestAnimationFrame(() => leftRef.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openLeft,leftVisible]);
  /** Open a note and land in its body (or title, for a fresh one). */
  const openNote = useCallback((path: string, where: "title" | "body" = "body") => {
    if (path === selectedPathRefForFocus.current) {
      requestAnimationFrame(() => where === "title" ? editorRef.current?.focusTitle() : editorRef.current?.focusBody());
    } else {
      pendingFocus.current = where;
    }
    setSelectedPath(path);
  }, [setSelectedPath]);

  const { notes, dirs, tags, refresh, createNote, createNoteFromTemplate, openOrCreateDaily, deleteNote } = useNotes(!!vault);
  const { note, saving, save, applyNote } = useNote(selectedPath);
  // The collection whose guide the palette offers: the open note's, unless the
  // open note is that guide.
  const guideCollection = selectedPath && selectedPath !== guidePath(collectionOf(selectedPath) ?? "") ? collectionOf(selectedPath) : null;


  // ── Row peek ────────────────────────────────────────────────────────────────
  // A collection row opened to the side of the page it was clicked on: the
  // database stays where it is and the row's own page — title, properties,
  // body, backlinks — edits in a pane beside it, a second editor over a second
  // note. Session-only: moving to another page closes it. The pane's width is
  // remembered. On a phone there is no "beside", so the row opens as the page.
  const [peekPath, setPeekPath] = useState<string | null>(null);
  const { note: peekNote, saving: peekSaving, save: peekSave, applyNote: applyPeekNote } = useNote(peekPath);
  const organizerReady = !selectedPath && !showCalendar && !peekPath && !saving && !peekSaving && !showCapture && !showGraph && !showMarketplace && !showSettings && !openTag;
  const organizer = useOrganizer(vault.path, organizerReady, refresh, onRefreshStatus, briefing);
  const peekComments = useComments(peekPath ?? "");
  const [peekCommentsOpen, setPeekCommentsOpen] = useState(false);
  const [peekReloadToken, setPeekReloadToken] = useState(0);
  const peekEditorRef = useRef<EditorHandle>(null);
  const peekPaneRef = useRef<HTMLElement>(null);
  const peekPathRef = useRef(peekPath);
  peekPathRef.current = peekPath;
  const peekNoteRef = useRef(peekNote);
  peekNoteRef.current = peekNote;
  const closePeek = useCallback(() => setPeekPath(null), []);
  const [peekHistory, setPeekHistory] = useState(false);
  useEffect(() => { setPeekHistory(false); }, [peekPath]);
  // Tell the views which row is open beside them, so its row or card can
  // carry the open-record cue (null once the pane closes).
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("cortex:peek", { detail: { path: peekPath } }));
  }, [peekPath]);
  const [peekWidth, setPeekWidthState] = useState<number>(() => {
    try { const n = Number(localStorage.getItem(PEEK_WIDTH_KEY)); return n >= PEEK_MIN ? n : PEEK_DEFAULT; } catch { return PEEK_DEFAULT; }
  });
  const setPeekWidth = useCallback((w: number) => {
    const next = Math.round(Math.min(PEEK_MAX, Math.max(PEEK_MIN, w)));
    setPeekWidthState(next);
    try { localStorage.setItem(PEEK_WIDTH_KEY, String(next)); } catch { /* fine */ }
  }, []);
  const peekDrag = useRef<{ startX: number; startW: number } | null>(null);
  // The editor whose page has the keyboard: the peek's while focus is in its
  // pane, otherwise the main one — so find, properties and comments land
  // where you are typing.
  const activeEditor = useCallback(() =>
    (peekPaneRef.current?.contains(document.activeElement) ? peekEditorRef.current : editorRef.current), []);
  // A view's "Open to the side", its `p` key, or a row menu.
  useEffect(() => {
    function onPeek(e: Event) {
      const path = (e as CustomEvent<{ path?: string }>).detail?.path;
      if (typeof path !== "string") return;
      if (drawer) { openNote(path); return; }
      if (path === selectedPathRefForFocus.current) { focusEditor(); return; }
      setPeekPath(path);
    }
    window.addEventListener("cortex:peek-note", onPeek);
    return () => window.removeEventListener("cortex:peek-note", onPeek);
  }, [drawer, openNote, focusEditor]);
  // Moving on — to the row as a page, or anywhere else — closes the pane; so
  // does the window narrowing to a phone, and the row being trashed from the view.
  useEffect(() => { setPeekPath(null); }, [selectedPath, showCalendar]);
  useEffect(() => { if (drawer) setPeekPath(null); }, [drawer]);
  useEffect(() => {
    function onGone(e: Event) {
      const path = (e as CustomEvent<{ path?: string }>).detail?.path;
      if (path && path === peekPathRef.current) setPeekPath(null);
    }
    window.addEventListener("cortex:row-deleted", onGone);
    return () => window.removeEventListener("cortex:row-deleted", onGone);
  }, []);
  // The pane opens with the cursor in the row's body, as a page would.
  const peekNotePath = peekNote?.path;
  useEffect(() => {
    if (!peekNotePath || peekNotePath !== peekPath) return;
    requestAnimationFrame(() => peekEditorRef.current?.focusBody());
  }, [peekPath, peekNotePath]);
  // The database beside the pane shows the row's edits as they are saved; the
  // body save is already debounced, this only coalesces a burst of them.
  const peekSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announcePeekSave = useCallback(() => {
    if (peekSyncTimer.current) clearTimeout(peekSyncTimer.current);
    peekSyncTimer.current = setTimeout(() => window.dispatchEvent(new CustomEvent("cortex:data-changed")), 300);
  }, []);
  useEffect(() => () => { if (peekSyncTimer.current) clearTimeout(peekSyncTimer.current); }, []);
  // The open note's comment threads (its `.comments.yaml` sidecar) and the
  // margin that shows them. Open/closed is a way of reading, so it lives in
  // localStorage like the outline.
  const commentsApi = useComments(selectedPath ?? "");
  const [commentsOpen, setCommentsOpen] = useState<boolean>(() => {
    try { return localStorage.getItem("cortex.commentsOpen") === "1"; } catch { return false; }
  });
  const toggleComments = useCallback(() => {
    setCommentsOpen((v) => {
      try { localStorage.setItem("cortex.commentsOpen", v ? "0" : "1"); } catch { /* fine */ }
      return !v;
    });
  }, []);
  useEffect(() => {
    const where = pendingFocus.current;
    if (!where || !note || note.path !== selectedPath) return;
    pendingFocus.current = null;
    const source = passage.current;
    passage.current = undefined;
    const section = pendingSection.current;
    pendingSection.current = null;
    // Next frame: the editor mounts on this render and registers its handle.
    requestAnimationFrame(() => {
      if (where === "title") editorRef.current?.focusTitle(); else editorRef.current?.focusBody();
      if (section) editorRef.current?.scrollToHeading(section);
      if (source?.path === note.path && (source.kind === "checkbox" || source.kind === "capture")) {
        const anchor = source.kind === "capture" ? source.reason + " " + source.title :
          source.date ? source.title + (source.reason === "Completed" ? " @completed(" : " @due(") + source.date + ")" : source.title;
        editorRef.current?.scrollToPassage(anchor, source.occurrence);
      }
    });
  }, [note, selectedPath]);
  const { favorites, toggleFavorite, isFavorite } = useFavorites(!!vault);
  const { trash, refreshTrash, restore, deleteForever, emptyTrash } = useTrash(!!vault);
  // Whatever is on screen is the most recently opened note.
  const { recent: recentNotes, record: recordRecent } = useRecentNotes(!!vault);
  useEffect(() => { if (selectedPath) recordRecent(selectedPath); }, [selectedPath, recordRecent]);

  // …and whatever was on screen last time is what you come back to. A phone
  // reloads a tab it has backgrounded, which used to land you on an empty page
  // with nothing to tap; the note you were reading is a better answer than a
  // blank one. An address that names a note wins over it, and this runs once,
  // so it never pulls you back out of what you opened since.
  const restoredLast = useRef(new URLSearchParams(location.search).has("today"));
  useEffect(() => {
    // Reading something already — by address, or because you opened it — means
    // the moment for restoring has passed. Without this, closing a note or
    // walking back to the home screen would throw you straight back into it.
    if (selectedPath || showCalendar || (briefing.prefs.enabled && !briefing.prefs.paused)) { restoredLast.current = true; return; }
    if (restoredLast.current || !recentNotes.length) return;
    restoredLast.current = true;
    openNote(recentNotes[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentNotes, selectedPath, showCalendar]);

  // ── Sync loop ────────────────────────────────────────────────────────────────

  // Re-read the open note from disk and remount its editor — used whenever a
  // sync/merge changed files under the app.
  const selectedPathRef = useRef(selectedPath);
  selectedPathRef.current = selectedPath;
  const reloadOpenNote = useCallback(async () => {
    const path = selectedPathRef.current;
    if (path) {
      try {
        applyNote(await commands.readNote(path));
        setReloadToken((t) => t + 1);
      } catch { /* note may have been deleted by the merge */ }
    }
    const peek = peekPathRef.current;
    if (peek) {
      try {
        applyPeekNote(await commands.readNote(peek));
        setPeekReloadToken((t) => t + 1);
      } catch { setPeekPath(null); }
    }
  }, [applyNote, applyPeekNote]);

  // ── Follow the filesystem ───────────────────────────────────────────────────
  // The Rust watcher emits one event per burst of external changes (an agent
  // writing on a branch, an editor, a git checkout); echoes of our own writes
  // are filtered out on that side. Refresh what changed, and only remount the
  // editor when the open note's content actually differs from what's on screen.
  const noteRef = useRef(note);
  noteRef.current = note;
  const watchDeps = useRef({ refresh, loadSettings, onRefreshStatus, applyNote, applyPeekNote });
  watchDeps.current = { refresh, loadSettings, onRefreshStatus, applyNote, applyPeekNote };
  useEffect(() => {
    const unlisten = listen<VaultChanged>("vault://changed", async ({ payload }) => {
      const { refresh, loadSettings, onRefreshStatus, applyNote, applyPeekNote } = watchDeps.current;
      if (payload.notes.length || payload.removed.length || payload.dirs) {
        await refresh();
        window.dispatchEvent(new CustomEvent("cortex:data-changed"));
        const open = selectedPathRef.current;
        if (open && payload.notes.includes(open)) {
          try {
            const fresh = await commands.readNote(open);
            const cur = noteRef.current;
            const same = !!cur && fresh.body === cur.body &&
              JSON.stringify(fresh.frontmatter) === JSON.stringify(cur.frontmatter);
            if (!same) { applyNote(fresh); setReloadToken((t) => t + 1); }
          } catch { /* vanished between the event and the read */ }
        }
        const peek = peekPathRef.current;
        if (peek && payload.notes.includes(peek)) {
          try {
            const fresh = await commands.readNote(peek);
            const cur = peekNoteRef.current;
            const same = !!cur && fresh.body === cur.body &&
              JSON.stringify(fresh.frontmatter) === JSON.stringify(cur.frontmatter);
            if (!same) { applyPeekNote(fresh); setPeekReloadToken((t) => t + 1); }
          } catch { setPeekPath(null); }
        }
        if (peek && payload.removed.includes(peek)) setPeekPath(null);
      }
      if (payload.config) loadSettings();
      // A comment sidecar changed under us (an agent, a teammate's sync): the
      // panel for that note reloads.
      for (const path of payload.comments ?? []) {
        window.dispatchEvent(new CustomEvent("cortex:comments-changed", { detail: { path } }));
      }
      // Any write dirties the working tree; refs moving changes branches/commits.
      onRefreshStatus();
    });
    return () => { unlisten.then((f) => f()); };
  }, []);

  const handleSync = useCallback(async () => {
    const outcome = await onSync();
    if (!outcome) return;
    if (outcome.status === "conflicts") {
      setConflicts(outcome.files);
    } else if (outcome.pulled) {
      await refresh();
      await reloadOpenNote();
      // Tell open data views (tables/boards in the editor or a database tab)
      // to re-run their queries against the freshly pulled files.
      window.dispatchEvent(new CustomEvent("cortex:data-changed"));
    }
  }, [onSync, refresh, reloadOpenNote]);

  // Auto-sync: on open, on window focus, and every N minutes. The busy flag
  // stops ticks from stacking; an open conflict modal pauses the loop.
  const handleSyncRef = useRef(handleSync);
  handleSyncRef.current = handleSync;
  const conflictsRef = useRef(conflicts);
  conflictsRef.current = conflicts;
  useEffect(() => {
    if (!vault.has_remote || autoSyncMinutes <= 0) return;
    let busy = false;
    const tick = () => {
      if (busy || conflictsRef.current) return;
      busy = true;
      handleSyncRef.current().finally(() => { busy = false; });
    };
    tick();
    const id = setInterval(tick, autoSyncMinutes * 60_000);
    window.addEventListener("focus", tick);
    return () => { clearInterval(id); window.removeEventListener("focus", tick); };
  }, [vault.has_remote, autoSyncMinutes]);

  // A teammate's edit arrived over the relay: pull it soon (debounced — bursts
  // of edits become one sync). The sync itself then refreshes views.
  useEffect(() => {
    if (!collab) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onRemote = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!conflictsRef.current) handleSyncRef.current();
      }, 1500);
    };
    window.addEventListener("cortex:remote-data-changed", onRemote);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("cortex:remote-data-changed", onRemote);
    };
  }, [collab]);

  // Recover a merge that was left half-resolved (e.g. the app was closed
  // mid-conflict): surface it again on open.
  useEffect(() => {
    commands.gitConflicts()
      .then((files) => { if (files.length) setConflicts(files); })
      .catch(() => {});
  }, []);

  // Auto-commit: debounced commit a little after the last save, so edit bursts
  // become one commit. (Sync also commits dirty work, so this is belt-and-
  // braces for fine-grained history between syncs.)
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleAutoCommit = useCallback(() => {
    if (!autoCommit) return;
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      onCommit("Auto-commit").catch(() => {});
    }, 30_000);
  }, [autoCommit, onCommit]);
  useEffect(() => () => { if (commitTimer.current) clearTimeout(commitTimer.current); }, []);

  // App shortcuts come from the keymap registry (lib/keymap.ts). The handlers
  // live in a ref (assigned below, once they exist) so the listener is
  // registered once yet always calls the latest closures. Capture phase: an
  // app shortcut wins over whatever the focused editor or terminal would do
  // with the same keys; Escape is left for them to see too.
  const actionsRef = useRef<Record<ShortcutId, () => void> | null>(null);
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") { setSwitcher(null); setShowGraph(false); setOpenTag(null); setShowCapture(false); setShowShortcuts(false); return; }
      // A bare `?` (outside a text field, where it is just typing) is the
      // shortcut overlay too — the Obsidian / GitHub habit. `mod+/` always works.
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        setShowShortcuts((v) => !v);
        return;
      }
      const id = findShortcut(e);
      if (!id) return;
      // A widget with a find of its own (a data view's search box) keeps mod+f
      // while it has focus; the editor's find-in-note is untouched elsewhere.
      if (id === "find-in-note" && (e.target as HTMLElement | null)?.closest?.("[data-find-scope]")) return;
      e.preventDefault();
      e.stopPropagation();
      actionsRef.current?.[id]();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Embedded data views (collection rows) dispatch this to open a row as a note.
  useEffect(() => {
    function onOpenNote(e: Event) {
      const detail = (e as CustomEvent<{ path?: string; focus?: "title" | "body" }>).detail;
      if (typeof detail?.path === "string") openNote(detail.path, detail.focus === "title" ? "title" : "body");
    }
    window.addEventListener("cortex:open-note", onOpenNote);
    return () => window.removeEventListener("cortex:open-note", onOpenNote);
  }, [openNote]);

  // Settings → Templates (and anything else outside the shell) opens the marketplace this way.
  useEffect(() => {
    const onOpen = () => { setShowSettings(false); setShowMarketplace(true); };
    window.addEventListener("cortex:open-marketplace", onOpen);
    return () => window.removeEventListener("cortex:open-marketplace", onOpen);
  }, []);

  // Wiki links inside transclusion embeds dispatch this to navigate by ref.
  useEffect(() => {
    function onNavigate(e: Event) {
      const target = (e as CustomEvent<{ target?: string }>).detail?.target;
      if (typeof target === "string") handleNavigate(target);
    }
    window.addEventListener("cortex:navigate", onNavigate);
    return () => window.removeEventListener("cortex:navigate", onNavigate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes]);

  const handleNewNote = useCallback(async (parentFolder?: string) => {
    const created = await createNote("", parentFolder);
    openNote(created.path, "title");
  }, [createNote, openNote]);

  const handleToday = useCallback(async () => {
    const note = await openOrCreateDaily(journalTemplate, userSlug);
    openNote(note.path);
  }, [openOrCreateDaily, journalTemplate, userSlug, openNote]);

  const handleNewFromTemplate = useCallback(async (templateName: string) => {
    const note = await createNoteFromTemplate(templateName, "", "notes");
    openNote(note.path, "title");
  }, [createNoteFromTemplate, openNote]);

  // Flip between light and dark, persisting the choice. An explicit pick is
  // a deliberate override, so it also stops following a desktop palette.
  const handleToggleTheme = useCallback(async () => {
    const settings = await commands.getSettings();
    const current = document.documentElement.getAttribute("data-theme");
    const next = current === "dark" ? "light" : "dark";
    const updated: Settings = { ...settings, theme: next, theme_file: "" };
    await commands.setSettings(updated);
    await syncTheme(updated);
  }, []);

  // Persist before sending. A retry uses the original time, destination and
  // id, including after a lost response or a restart on a different day.
  const captureKey = JSON.stringify(["cortex.outbox", vault.path, capabilities().login]);
  /** Captures that ended up somewhere other than where they were sent, by outbox key. */
  const redirected = useRef(new Map<string, Record<string, unknown>>());
  const deliverCapture = useCallback(async (key: string) => {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const pending = JSON.parse(raw);
    const journal = pending.note ?? `notes/journal/${pending.user ? pending.user + "/" : ""}${pending.date}.md`;
    // A buffered full-document editor save can replace an append. Leave the
    // outbox intact until both editors have closed and their saves settle.
    if (!pending.folder && (selectedPathRef.current === journal || peekPathRef.current === journal)) {
      throw new Error(pending.note ? "Close the note to finish adding to it." : "Close the journal to finish capture.");
    }
    try {
      await commands.appendCapture(pending);
    } catch (e) {
      // The note it was meant for has been renamed or deleted since: no retry
      // can succeed. The words go to today's note instead, and that is said.
      if (!pending.note || !/not there any more/i.test(String(e))) throw e;
      const { note, ...rest } = pending;
      localStorage.setItem(key, JSON.stringify(rest));
      // An undo made for the first destination must take back what was really written.
      redirected.current.set(key, rest);
      // Today's note is open in an editor: the next retry adds it, as for any capture.
      const fallback = `notes/journal/${rest.user ? rest.user + "/" : ""}${rest.date}.md`;
      if (selectedPathRef.current === fallback || peekPathRef.current === fallback) throw new Error("Close the journal to finish capture.");
      await commands.appendCapture(rest);
      organizer.setError(`The note “${String(note).replace(/^.*\//, "").replace(/\.md$/, "")}” is not there any more, so the line was added to today’s note.`);
    }
    scheduleAutoCommit();
    localStorage.removeItem(key);
    await refresh();
  }, [refresh,scheduleAutoCommit]);
  useEffect(() => {
    const retry = () => {
      let keys: string[];
      try { keys = Object.keys(localStorage); } catch { return; }
      for (const key of keys.filter(k => k.startsWith(captureKey + "/"))) {
        void deliverCapture(key).catch(() => organizer.setError("A capture is queued locally. Retry when the vault is available."));
      }
    };
    const timer = !saving && !peekSaving ? window.setTimeout(retry, 750) : undefined;
    window.addEventListener("online", retry);
    return () => { window.clearTimeout(timer); window.removeEventListener("online", retry); };
  }, [captureKey, deliverCapture, selectedPath, peekPath, saving, peekSaving]);
  const queueCapture = useCallback(async (text: string, folder: boolean, due?: string, note?: string) => {
    const now = new Date();
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
    const key = captureKey + "/" + id;
    const pending = { vault: vault.path, id, user: userSlug, date: day(now), time: now.toTimeString().slice(0, 5), text, due, folder, destination: folder ? organizer.inbox?.inbox : null, ...(note ? { note } : {}) };
    localStorage.setItem(key, JSON.stringify(pending));
    try { await deliverCapture(key); return { key, pending, delivered: true }; }
    catch (e) { return { key, pending, delivered: false, why: String(e).replace(/^Error:\s*/, "") }; }
  }, [captureKey, deliverCapture, vault.path, userSlug, organizer.inbox?.inbox]);
  const handleQuickCapture = useCallback(async (text: string, folder: boolean, due?: string) =>
    (await queueCapture(text, folder, due)).delivered, [queueCapture]);

  // ── Voice ───────────────────────────────────────────────────────────────────
  // What a spoken sentence may do: exactly what these buttons already do by
  // hand, through the same code. See hooks/useVoice.ts.
  const dictationTarget = useRef<HTMLElement | null>(null);
  // An undo runs long after the render that made it: it reads these, not that render's values.
  const savingRef = useRef(false);
  savingRef.current = saving || peekSaving;
  const finishRef = useRef(organizer.finish);
  finishRef.current = organizer.finish;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const liveNoteRef = useRef(note);
  liveNoteRef.current = note;
  const [switcherQuery, setSwitcherQuery] = useState("");
  /** A spoken line into today's note or a named one, with the way to take it back. */
  const voiceCapture = async (text: string, due?: string, note?: string) => {
      const sent = await queueCapture(text, false, due, note);
      // A line for a named note waits only for one reason: that note is open
      // here. Anything else (the server refuses this device, the note is
      // empty or gone, no connection) is said as it is, and nothing is left
      // behind to be retried for ever under a promise that was never true.
      if (note && !sent.delivered && !/^Close the note/.test(sent.why ?? "")) {
        localStorage.removeItem(sent.key);
        throw new Error(sent.why || "That could not be added to the note.");
      }
      // A dated task is only useful if the briefing that shows it is on.
      const switchedOn = !!due && !briefing.prefs.enabled && !briefing.prefs.paused;
      if (switchedOn) briefing.update((p) => ({ ...p, enabled: true }));
      if (due) briefing.refresh();
      return {
        delivered: sent.delivered,
        also: switchedOn ? "The daily briefing was switched on to show it." : undefined,
        undo: async () => {
          // The briefing was switched on for this task alone: off again, but
          // only once the task is really gone.
          const restore = () => { if (switchedOn) briefing.update((p) => ({ ...p, enabled: false })); };
          // Still waiting in the outbox: it never reached the note.
          if (localStorage.getItem(sent.key)) { localStorage.removeItem(sent.key); restore(); return; }
          // An open editor's next save would put the line back.
          const moved = redirected.current.get(sent.key);
          const written = moved ?? sent.pending;
          const target = (moved ? undefined : note) ?? `notes/journal/${sent.pending.user ? sent.pending.user + "/" : ""}${sent.pending.date}.md`;
          if (savingRef.current || selectedPathRef.current === target || peekPathRef.current === target)
            throw new Error("That note is open. Remove the line there, or close the note and undo again.");
          try {
            await voiceHost.retractCapture(written as typeof sent.pending);
          } catch (e) {
            // Edited, moved or already taken back: no later try can succeed.
            if (/changed since|already|not there any more|not saved from this device/i.test(String(e))) throw new CannotUndo(String(e).replace(/^Error:\s*/, ""));
            throw e;
          }
          restore();
          scheduleAutoCommit();
          await refresh();
          briefing.refresh();
        },
      };
  };
  const voice = useVoice({
    today: () => day(new Date()),
    notes: () => notes.map((n) => ({ path: n.path, title: noteName(n) })),
    // What the briefing shows, and no more: a task dismissed or muted there is
    // not offered by voice either. Snoozed ones stay, so they can be finished.
    tasks: async () => {
      const today = await commands.readBrief(vault.path, day(new Date()));
      const p = briefing.prefs;
      const dismissed = Object.fromEntries(Object.entries(p.hidden).filter(([, until]) => until === "dismissed"));
      return commitments(today).filter((i) => !suppressed(i, { ...p, hidden: dismissed }, today.date));
    },
    capture: async (text, due) => voiceCapture(text, due),
    append: async (note, text) => voiceCapture(text, undefined, note.path),
    create: async (title, body) => {
      const created = await createNote(title);
      // The first words go in through the same append as any capture.
      if (body) await queueCapture(body, false, undefined, created.path);
      const made = (await commands.readNote(created.path).catch(() => null))?.body ?? null;
      openNote(created.path);
      return {
        path: created.path,
        undo: async () => {
          if (savingRef.current) throw new Error("Wait for the note to save, then undo again.");
          // Written in since: it is no longer just what voice made.
          if (!notesRef.current.some((n) => n.path === created.path)) throw new CannotUndo("That note is not there any more.");
          // A failed read may pass: it is not proof of anything.
          const now = await commands.readNote(created.path);
          const typed = selectedPathRef.current === created.path ? liveNoteRef.current?.body : undefined;
          if (made === null) throw new CannotUndo("Cortex could not check that the note is still as it made it. Delete it yourself if you no longer want it.");
          if (now.body !== made || (typed !== undefined && typed !== made))
            throw new CannotUndo("You have written in that note since. Delete it yourself if you no longer want it.");
          const showing = selectedPathRef.current === created.path;
          await deleteNote(created.path);
          await refreshTrash();
          if (showing) setSelectedPath("");
        },
      };
    },
    finish: async (item, approved) => {
      if (!organizer.finish.available) throw new Error("Sign in on this device to complete tasks by voice, or open the note.");
      // A full-document save from an open editor would overwrite the change.
      if (savingRef.current || item.path === selectedPathRef.current || item.path === peekPathRef.current)
        throw new Error("That task’s note is open. Tick it there, or close the note and say it again.");
      // The note has changes that are not in a saved version yet. By hand a
      // dialog asks; by voice the question is handed back to be asked aloud.
      let needs = false;
      const entry = await organizer.finish.run(item, undefined, true, async () => approved || ((needs = true), false));
      if (!entry && needs)
        return { needs: "This first saves a version of that note, with everyone’s edits under your name. Go ahead?" };
      if (!entry) {
        const why = organizer.finish.failure();
        if (/pending edits/.test(why)) throw new Error("Open the note to complete this one.");
        if (why) throw new Error(why);
        return false;
      }
      briefing.refresh();
      return { undo: async (approved?: boolean) => {
        let asked = false;
        if (!(await finishRef.current.run(undefined, entry, true, async () => approved || ((asked = true), false)))) {
          if (asked) return { needs: "Reopening it first saves a version of that note, with everyone’s edits under your name. Go ahead?" };
          const why = finishRef.current.failure();
          if (/Already reversed|Only a task you completed here/.test(why)) throw new CannotUndo(why.replace(/^Error:\s*/, ""));
          throw new Error(why || "That could not be undone. Open the note to change it.");
        }
        briefing.refresh();
      } };
    },
    snooze: (item, until) => {
      // Read where it is written, so two snoozes in a row each see the other.
      let before: string | undefined = briefing.prefs.hidden[item.id];
      briefing.update((p) => {
        before = p.hidden[item.id];
        return { ...p, hidden: { ...p.hidden, [item.id]: until } };
      });
      return { undo: () => briefing.update((p) => {
        // Only while it is still the day voice set: a later choice stays.
        if (p.hidden[item.id] !== until) return p;
        const hidden = { ...p.hidden };
        if (before) hidden[item.id] = before; else delete hidden[item.id];
        return { ...p, hidden };
      }) };
    },
    focus: (item) => {
      const before = briefing.prefs.focus;
      briefing.update((p) => ({ ...p, focus: item.thread ?? item.id }));
      const mine = item.thread ?? item.id;
      // Only while it is still the focus voice set: a newer choice stays.
      return { undo: () => briefing.update((p) => (p.focus === mine ? { ...p, focus: before } : p)) };
    },
    open: (path) => openNote(path),
    search: (query) => { setSwitcherQuery(query); setSwitcher("notes"); },
    navigate: (to) => {
      if (to === "today-note") { void handleToday(); return true; }
      if (to === "settings") { setShowSettings(true); return true; }
      if (to === "mail" && !isDesktop()) return false;
      if (showSettings) closeSettings();
      setShowMarketplace(false); setOpenTag(null); setShowGraph(false);
      navTo(null);
      const page = to === "tasks" ? "All tasks" : to === "weekly-review" ? "Weekly review" : to === "mail" ? "Google" : "Home";
      // Home mounts after this render; its pages listen for the event.
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("cortex:home", { detail: page })), 0);
      return true;
    },
    decision: (title) => {
      const event = new CustomEvent("cortex:decision", { cancelable: true, detail: { title, onSaved: () => {} } });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    },
    brief: async (scope) => {
      const now = new Date();
      const today = await commands.readBrief(vault.path, day(now));
      const shown = exposure(today, briefing.prefs);
      const horizon = day(now, 7);
      return spokenBrief({
        today: today.date, hour: now.getHours(), scope,
        cards: shown.cards.filter((i) => i.kind !== "insight"),
        imminent: shown.imminent, overdue: shown.overdue,
        upcoming: shown.work.filter((i) => i.date && i.date > day(now, 1) && i.date < horizon)
          .sort((a, b) => a.date!.localeCompare(b.date!)),
      });
    },
    insert: (text) => {
      const target = dictationTarget.current;
      dictationTarget.current = null;
      if (!target?.isConnected) return false;
      target.focus();
      // One undoable edit, through the same path as typing, so the editor's
      // own handling (lists, links, autosave) applies.
      return document.execCommand("insertText", false, text + " ");
    },
    notify: (title, body) => {
      if (!isDesktop()) return;
      void import("@tauri-apps/plugin-notification").then(async (n) => {
        if (await n.isPermissionGranted()) n.sendNotification({ title, body });
      }).catch(() => {});
    },
  });
  const openVoiceSettings = () => {
    try { localStorage.setItem("cortex.settingsSection", "voice"); } catch { /* opens on the last section */ }
    voice.cancel();
    setShowSettings(true);
  };
  const startDictation = () => {
    const el = document.activeElement;
    dictationTarget.current = el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA)$/.test(el.tagName)) ? el : null;
    voice.toggle({ dictate: true });
  };
  // Settings may have just installed a model.
  useEffect(() => { if (!showSettings) voice.refreshStatus(); }, [showSettings]);

  // Open a database's `_index.md`, creating it on demand and migrating any legacy
  // index (views embedded as body code-blocks) into the frontmatter-views model.
  const handleOpenCollection = useCallback(async (name: string) => {
    const dir = `collections/${name}`;
    const indexPath = `${dir}/_index.md`;
    const date = new Date().toISOString().split("T")[0];
    try {
      const existing = await commands.readNote(indexPath);
      if (existing.frontmatter["type"] !== "database") {
        // Legacy index → upgrade. Extract any cortex-view fences as views; keep
        // the rest of the body as the database description.
        const { views, body } = migrateLegacyIndex(existing.body);
        const frontmatter = {
          ...existing.frontmatter,
          type: "database",
          title: existing.frontmatter["title"] ?? name,
          views: (views.length ? views : defaultViews()).map(viewToFrontmatter),
        };
        await commands.writeNote(indexPath, { ...existing, frontmatter, body });
        await refresh();
      }
    } catch {
      // No index yet — create a fresh database with the default views.
      const index = await commands.createNote(indexPath, name, date);
      const frontmatter = {
        ...index.frontmatter,
        type: "database",
        views: defaultViews().map(viewToFrontmatter),
      };
      await commands.writeNote(indexPath, { ...index, frontmatter, body: "" });
      await refresh();
    }
    setSelectedPath(indexPath);
  }, [refresh, setSelectedPath]);

  // Open a collection's guide for agents (`_agents.md`), starting one with
  // the three headings worth filling in when the collection has none.
  const handleOpenGuide = useCallback(async (name: string) => {
    const path = guidePath(name);
    let guide;
    try {
      guide = await commands.readNote(path);
    } catch (e) {
      // Only a guide that is not there is started. One that is there but does
      // not read (frontmatter with a typo, say) is reported, never replaced.
      if (notes.some((n) => n.path === path)) throw e;
      const title = notes.find((n) => n.path === `collections/${name}/_index.md`)?.title || name;
      await commands.createNote(path, `${title} agent guide`, new Date().toISOString().split("T")[0]);
      guide = await commands.readNote(path);
    }
    // Also a guide left empty, by a start that was cut short before its
    // headings were written. The headings go in only if the guide is still as
    // it was read: one an agent filled in meanwhile stands as it is.
    if (!guide.body.trim()) {
      try {
        await commands.writeNoteFrom(path, { ...guide, body: GUIDE_STARTER }, guide.version);
      } catch (e) {
        if (!(await commands.readNote(path)).body.trim()) throw e;
      }
      await refresh();
    }
    setSelectedPath(path);
  }, [notes, refresh, setSelectedPath]);

  // Create a new database: a `collections/<slug>/` folder, then open its
  // freshly created index (starts empty — rows are added with "+ New").
  const handleNewCollection = useCallback(async () => {
    const name = window.prompt("New collection name")?.trim();
    if (!name) return;
    const slug = name.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "") || "database";
    await commands.createFolder(`collections/${slug}`).catch(() => {});
    await handleOpenCollection(slug);
  }, [handleOpenCollection]);

  // Turn a checklist note into a database, then trash the original (recoverable).
  const handleTurnIntoDatabase = useCallback(async (path: string) => {
    try {
      const date = new Date().toISOString().slice(0, 10);
      const indexPath = await commands.convertNoteToDatabase(path, date);
      await deleteNote(path);
      await refreshTrash();
      await refresh();
      setSelectedPath(indexPath);
    } catch (e) { window.alert(String(e)); }
  }, [deleteNote, refreshTrash, refresh, setSelectedPath]);

  // Turn a database back into a checklist note, then delete the collection.
  const handleConvertToNote = useCallback(async (name: string) => {
    if (!await confirmAction(
      "Convert this collection to a checklist note? Each row becomes a checkbox and the original rows move to Trash.",
    )) return;
    try {
      const notePath = await commands.convertDatabaseToNote(name);
      await commands.trashCollection(name);
      await refreshTrash();
      await refresh();
      setSelectedPath(notePath);
    } catch (e) { window.alert(String(e)); }
  }, [refresh, refreshTrash, setSelectedPath]);

  const handleDelete = useCallback(async (path: string) => {
    // Soft-delete: the note moves to Trash and can be restored, so no scary
    // confirmation is needed.
    await deleteNote(path);
    await refreshTrash();
    if (selectedPath === path) setSelectedPath("");
  }, [deleteNote, refreshTrash, selectedPath]);

  const handleRestoreTrashed = useCallback(async (id: string) => {
    const restoredPath = await restore(id);
    await refresh();
    setSelectedPath(restoredPath);
  }, [restore, refresh]);

  // Follow a wiki link in any written form: `Note`, `Note|alias`, `Note#Section`,
  // `![[Note#Section]]`. The note is picked by cortex-core `vault::resolve`
  // (path, then title, then exact filename stem) — the same resolver the CLI,
  // embeds and the publisher use; a section scrolls to that heading once the
  // note is open. `[[#Section]]` stays in the current note.
  const handleNavigate = useCallback((raw: string) => {
    const link = parseWikiLink(raw);
    if (!link.target) {
      if (link.section) editorRef.current?.scrollToHeading(link.section);
      return;
    }
    void (async () => {
      const found = await commands.resolveNote(link.target).catch(() => null);
      if (!found) {
        // A link to a note that does not exist yet creates it, as in
        // Obsidian: titled as the link was written, in `notes/`. A path-like
        // target (`folder/x`, `x.md`) is left alone rather than guessed at.
        if (/[\/]|\.md$/i.test(link.target)) return;
        const created = await createNote(link.target).catch(() => null);
        if (created) openNote(created.path);
        return;
      }
      if (found.path === selectedPathRefForFocus.current) {
        openNote(found.path);
        if (link.section) editorRef.current?.scrollToHeading(link.section);
        return;
      }
      pendingSection.current = link.section ?? null;
      openNote(found.path);
    })();
  }, [openNote, createNote]);

  actionsRef.current = {
    "quick-switcher":  () => setSwitcher("notes"),
    "command-palette": () => setSwitcher("actions"),
    "quick-capture":   () => setShowCapture(true),
    "voice":           () => voice.toggle(),
    "dictate":         startDictation,
    "new-note":        () => { handleNewNote(undefined); },
    "today":           () => { handleToday(); },
    "graph":           () => setShowGraph((x) => (x ? false : "global")),
    "local-graph":     () => setShowGraph((x) => (x === "local" ? false : "local")),
    "calendar":        openCalendar,
    "back":            back,
    "forward":         forward,
    "settings":        () => setShowSettings((v) => !v),
    "toggle-sidebar":  () => { if (leftVisible) focusEditor(); toggleLeft(); },
    "toggle-terminal": handleToggleTerminal,
    "monk-mode":       () => { toggleMonk(); requestAnimationFrame(focusEditor); },
    "focus-sidebar":   () => { if (!leftVisible) toggleLeft(); requestAnimationFrame(() => leftRef.current?.focus()); },
    "focus-editor":    focusEditor,
    "toggle-properties": () => activeEditor()?.toggleProperties(),
    "marketplace":     () => setShowMarketplace((v) => !v),
    "log-today":       () => setShowLogToday((v) => !v),
    "find-in-note":    () => activeEditor()?.openFind(),
    "toggle-outline":  () => activeEditor()?.toggleOutline(),
    "toggle-comments": () => { if (activeEditor() === peekEditorRef.current) setPeekCommentsOpen((v) => !v); else if (note) toggleComments(); },
    "comment":         () => activeEditor()?.commentOnSelection(),
    "shortcut-help":   () => setShowShortcuts((v) => !v),
  };

  // ── Sidebar resize handle ──────────────────────────────────────────────────
  // Pointer capture keeps the drag alive when the cursor outruns the 6px
  // handle; double-click restores the default; arrows nudge it from the keyboard.
  const onHandleDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    sidebarDrag.current = { startX: e.clientX, startW: sidebarWidth };
  };
  const onHandleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = sidebarDrag.current;
    if (d) setSidebarWidth(d.startW + e.clientX - d.startX);
  };
  const onHandleUp = () => { sidebarDrag.current = null; };
  // The peek pane's edge works the same way, growing to the left.
  const onPeekHandleDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    peekDrag.current = { startX: e.clientX, startW: peekWidth };
  };
  const onPeekHandleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = peekDrag.current;
    if (d) setPeekWidth(d.startW - (e.clientX - d.startX));
  };
  const onPeekHandleUp = () => { peekDrag.current = null; };
  const onPeekHandleKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setPeekWidth(peekWidth + 16); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setPeekWidth(peekWidth - 16); }
    else if (e.key === "Home" || e.key === "Enter") { e.preventDefault(); setPeekWidth(PEEK_DEFAULT); }
  };
  const onHandleKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setSidebarWidth(sidebarWidth - 16); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setSidebarWidth(sidebarWidth + 16); }
    else if (e.key === "Home" || e.key === "Enter") { e.preventDefault(); resetSidebarWidth(); }
  };

  return (
    <OrganizerContext.Provider value={organizer}>
    <div className={`${styles.root} ${monk ? styles.monk : ""}`}>
      {!monk && <TopBar
        home={!selectedPath && !showCalendar && !showSettings && !showMarketplace}
        vaultName={vault.name}
        breadcrumb={selectedPath && !showSettings && !showMarketplace ? (
          <Breadcrumb
            vaultName={vault.name}
            path={selectedPath}
            notes={notes}
            dirs={dirs}
            explorerSort={explorerSort}
            onOpenNote={(p) => openNote(p)}
            onOpenCollection={handleOpenCollection}
          />
        ) : undefined}
        pageTitle={
          showSettings ? "Settings"
          : showMarketplace ? "Templates"
          : showCalendar ? "Calendar"
          : selectedPath ? (() => { const n = notes.find((x) => x.path === selectedPath); return n ? displayTitle(n) : ""; })()
          : vault.name
        }
        status={status}
        syncing={syncing}
        hasRemote={vault.has_remote}
        canBack={canBack}
        canForward={canForward}
        onHome={() => {
          window.dispatchEvent(new Event("cortex:home"));
          restoredLast.current = true;
          if (showSettings) closeSettings();
          setShowMarketplace(false);
          setOpenTag(null);
          setShowGraph(false);
          navTo(null);
        }}
        onBack={back}
        onForward={forward}
        onSync={handleSync}
        onOpenGraph={() => setShowGraph("global")}
        onOpenCalendar={openCalendar}
        onOpenSwitcher={() => setSwitcher("notes")}
        onToday={handleToday}
        onQuickCapture={() => setShowCapture(true)}
        onVoice={voice.available ? () => voice.toggle() : undefined}
        voiceOn={voice.view.phase === "listening"}
        leftOpen={leftVisible}
        rightOpen={rightVisible}
        onToggleLeft={toggleLeft}
        onToggleRight={handleToggleTerminal}
        onToggleMonk={toggleMonk}
        commentsOpen={commentsOpen}
        unresolvedComments={commentsApi.unresolved}
        hasNote={!!note && !showSettings && !showMarketplace}
        onToggleComments={toggleComments}
        appPage={showSettings || showMarketplace}
        onDone={showSettings ? closeSettings : undefined}
      />}

      <div className={styles.body} style={{ "--left-panel-width": `${sidebarWidth}px` } as CSSProperties}>
        {drawerOpen && <div ref={backdropRef} className={styles.backdrop} onClick={() => { closeLeft(); focusEditor(); }} aria-hidden />}
        {/* The way back to a sidebar that is away, whether you closed it or
            typing did: a sliver at the edge that widens under the pointer. */}
        {!drawer && !monk && !leftVisible && !homeLayout && (
          <button
            className={styles.sidebarTab}
            onClick={openLeft}
            aria-label="Show the sidebar"
            title={`Show the sidebar (${shortcutFor("toggle-sidebar")})`}
          >
            <ChevronRightIcon size={14} />
          </button>
        )}
        <div ref={drawerSlotRef} className={`${styles.leftSlot} ${drawer ? styles.drawer : ""} ${leftVisible ? "" : styles.leftHidden}`}>
        <LeftPanel
          ref={leftRef}
          onEscape={focusEditor}
          onOpenCommandPalette={() => setSwitcher("actions")}
          notes={notes}
          dirs={dirs}
          recent={recentNotes}
          explorerSort={explorerSort}
          onSetExplorerSort={handleSetExplorerSort}
          selectedPath={selectedPath}
          agentBranches={agentBranches}
          favorites={favorites}
          onSelect={(p) => { openNote(p); if (drawer) closeLeft(); }}
          onNewNote={handleNewNote}
          onDeleteNote={handleDelete}
          onTurnIntoDatabase={handleTurnIntoDatabase}
          onToggleFavorite={toggleFavorite}
          isFavorite={isFavorite}
          onOpenGraph={() => setShowGraph("global")}
          onOpenCalendar={openCalendar}
          calendarOpen={showCalendar}
          onNewFromTemplate={handleNewFromTemplate}
          onNewCollection={handleNewCollection}
          onOpenCollection={handleOpenCollection}
          onOpenSettings={() => setShowSettings(true)}
          onOpenMarketplace={() => setShowMarketplace(true)}
          onApplyBranch={async name => {
            if (name.startsWith("agent/cortex-ai-") && !organizerReady) throw new Error("Return Home before applying an organizer change.");
            await onApplyBranch(name);
            organizer.settle(name,true);
            await refresh();
            organizer.reload();
          }}
          onDiscardBranch={async name => {await onDiscardBranch(name); organizer.settle(name,false);}}
          onRefresh={() => { void refresh(); void refreshTrash(); }}
          trash={trash}
          onRestoreTrashed={handleRestoreTrashed}
          onDeleteTrashed={deleteForever}
          onEmptyTrash={emptyTrash}
        />
        <div
          className={styles.resizeHandle}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuenow={sidebarWidth}
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          tabIndex={0}
          title="Drag to resize the sidebar · double-click resets"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={onHandleUp}
          onDoubleClick={resetSidebarWidth}
          onKeyDown={onHandleKey}
        />
        </div>

        {showCalendar ? (
          <VaultCalendarView
            at={calendarAt}
            onAt={setCalendarAt}
            notes={notes}
            onOpen={(p) => openNote(p)}
          />
        ) : !selectedPath ? (
          <HomeScreen
            google={isDesktop() ? <GooglePanel model={google} tasks={briefing.brief?.queue ?? []} /> : null}
            briefing={<Briefing model={briefing} reload={refresh} open={(path, item) => {
              passage.current = item;
              openNote(path);
            }} />}
            organizer={<Organizer open={openNote}/>}
            pilot={<Pilot vault={vault.path} onPause={briefing.prefs.enabled && !briefing.prefs.paused ? () => briefing.update(p=>({...p, paused:true})) : undefined}/>}
            notes={notes}
            favorites={favorites}
            recent={recentNotes}
            onOpen={(p) => openNote(p)}
            onToday={handleToday}
            onNew={handleNewNote}
            onTask={() => setShowCapture("task")}
            tools={<>
              <button title={shortcutFor("calendar")} onClick={openCalendar}>Calendar of the vault</button>
              <button onClick={()=>setShowGraph("global")}>Graph view</button>
              {capabilities().terminal && <button onClick={handleToggleTerminal}>Terminal</button>}
              <button onClick={toggleMonk}>Focus mode</button>
            </>}
            onCapture={() => setShowCapture(true)}
            onReadAloud={voice.ready ? () => voice.brief("today") : undefined}
          />
        ) : (
        <Editor
          ref={editorRef}
          note={note}
          saving={saving}
          allNotes={notes}
          tags={tags}
          vaultPath={vault.path}
          reloadToken={reloadToken}
          collab={collab}
          monk={monk}
          onOpenTag={setOpenTag}
          onSave={async (updated) => { await save(updated); refresh(); scheduleAutoCommit(); }}
          onDelete={handleDelete}
          onNavigate={handleNavigate}
          onApplyNote={applyNote}
          onConvertToNote={handleConvertToNote}
          comments={commentsApi.threads}
          commentsOpen={commentsOpen}
          onToggleComments={toggleComments}
          onAddComment={async (text, anchor) => { await commentsApi.add(text, anchor); scheduleAutoCommit(); }}
          onReplyComment={async (id, text) => { await commentsApi.reply(id, text); scheduleAutoCommit(); }}
          onResolveComment={async (id, resolved) => { await commentsApi.resolve(id, resolved); scheduleAutoCommit(); }}
          onDeleteComment={async (id) => { await commentsApi.remove(id); scheduleAutoCommit(); }}
        />
        )}

        {peekPath && !drawer && (
          <aside
            ref={peekPaneRef}
            className={styles.peekPane}
            style={{ width: peekWidth }}
            aria-label="Row opened to the side"
            onKeyDown={(e) => {
              // Escape hands the keyboard back to the page the row came from.
              if (e.key !== "Escape" || e.defaultPrevented) return;
              e.stopPropagation();
              closePeek();
              focusEditor();
            }}
          >
            <div
              className={styles.peekHandle}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the side pane"
              aria-valuenow={peekWidth}
              aria-valuemin={PEEK_MIN}
              aria-valuemax={PEEK_MAX}
              tabIndex={0}
              title="Drag to resize · double-click resets"
              onPointerDown={onPeekHandleDown}
              onPointerMove={onPeekHandleMove}
              onPointerUp={onPeekHandleUp}
              onPointerCancel={onPeekHandleUp}
              onDoubleClick={() => setPeekWidth(PEEK_DEFAULT)}
              onKeyDown={onPeekHandleKey}
            />
            <div className={styles.peekHeader}>
              {(() => {
                const from = peekCollection(peekPath, notes);
                const entry = notes.find((n) => n.path === peekPath);
                const title = entry ? displayTitle(entry) : peekPath.split("/").pop()?.replace(/\.md$/, "") ?? "";
                return (
                  <nav className={styles.peekCrumbs} aria-label="Where this row lives">
                    {from && (
                      <>
                        <button
                          type="button"
                          className={styles.peekCrumb}
                          // The database is usually the page behind the pane:
                          // then its crumb just puts the pane away.
                          onClick={() => { if (from.page === selectedPath) { closePeek(); focusEditor(); } else openNote(from.page); }}
                          title={`Open ${from.label}`}
                        >
                          {from.icon && <span className={styles.peekEmoji}>{from.icon}</span>}
                          <span className={styles.peekCrumbText}>{from.label}</span>
                        </button>
                        <span className={styles.peekSep} aria-hidden><ChevronRightIcon size={12} /></span>
                      </>
                    )}
                    <span className={styles.peekTitle} title={peekPath} aria-current="page">
                      {entry?.icon && <span className={styles.peekEmoji}>{entry.icon}</span>}
                      <span className={styles.peekCrumbText}>{title}</span>
                    </span>
                  </nav>
                );
              })()}
              <div className={styles.peekActions}>
                <button type="button" className={styles.peekBtn} onClick={() => setPeekHistory(true)} disabled={peekNote?.path !== peekPath} title="Version history" aria-label="Version history">
                  <HistoryIcon size={14} />
                </button>
                <button type="button" className={styles.peekBtn} onClick={() => openNote(peekPath)} title="Open as page">
                  <OpenIcon size={14} />
                  <span>Open as page</span>
                </button>
                <button type="button" className={styles.peekBtn} onClick={() => { closePeek(); focusEditor(); }} title="Close (Escape)" aria-label="Close the side pane">
                  <CloseIcon size={12} />
                </button>
              </div>
            </div>
            {peekHistory && peekNote?.path === peekPath && (
              <NoteHistoryModal
                path={peekPath}
                current={peekNote}
                onClose={() => setPeekHistory(false)}
                onRestored={(restored) => { applyPeekNote(restored); setPeekReloadToken((t) => t + 1); announcePeekSave(); }}
              />
            )}
            <div className={styles.peekBody}>
              {peekNote?.path === peekPath && <Editor
                ref={peekEditorRef}
                inPeek
                note={peekNote}
                saving={peekSaving}
                allNotes={notes}
                tags={tags}
                vaultPath={vault.path}
                reloadToken={peekReloadToken}
                collab={null}
                onOpenTag={setOpenTag}
                onSave={async (updated) => { await peekSave(updated); refresh(); scheduleAutoCommit(); announcePeekSave(); }}
                onDelete={async (p) => { await handleDelete(p); closePeek(); announcePeekSave(); }}
                onNavigate={handleNavigate}
                onApplyNote={applyPeekNote}
                comments={peekComments.threads}
                commentsOpen={peekCommentsOpen}
                onToggleComments={() => setPeekCommentsOpen((v) => !v)}
                onAddComment={async (text, anchor) => { await peekComments.add(text, anchor); scheduleAutoCommit(); }}
                onReplyComment={async (id, text) => { await peekComments.reply(id, text); scheduleAutoCommit(); }}
                onResolveComment={async (id, resolved) => { await peekComments.resolve(id, resolved); scheduleAutoCommit(); }}
                onDeleteComment={async (id) => { await peekComments.remove(id); scheduleAutoCommit(); }}
              />}
            </div>
          </aside>
        )}

        {terminalMounted && (
          <aside className={styles.rightPane} style={rightVisible ? undefined : { display: "none" }}>
            <TerminalPane ref={termRef} cwd={vault.path} visible={rightVisible} command={terminalCommand} />
          </aside>
        )}

        {showSettings && (
          <SettingsView
            vault={vault}
            onCommit={onCommit}
            onClose={closeSettings}
            onLeaveVault={onLeaveVault}
          />
        )}

        {showMarketplace && (
          <MarketplaceView
            onClose={() => { setShowMarketplace(false); focusEditor(); }}
            onChanged={() => { refresh(); scheduleAutoCommit(); }}
          />
        )}
      </div>

      {switcher && (
        <QuickSwitcher
          notes={notes}
          recent={recentNotes}
          initialQuery={switcher === "actions" ? ">" : switcherQuery}
          onSelect={(p) => openNote(p)}
          onClose={() => { setSwitcher(null); setSwitcherQuery(""); focusEditor(); }}
          onNewNote={() => handleNewNote()}
          onToday={handleToday}
          onOpenGraph={() => setShowGraph("global")}
          onOpenCalendar={openCalendar}
          onNewFromTemplate={handleNewFromTemplate}
          onNewCollection={handleNewCollection}
          onSync={handleSync}
          onToggleTheme={handleToggleTheme}
          onOpenSettings={() => setShowSettings(true)}
          onOpenMarketplace={() => setShowMarketplace(true)}
          onShortcutHelp={() => setShowShortcuts(true)}
          onLogToday={() => setShowLogToday(true)}
          onQuickCapture={() => setShowCapture(true)}
          onToggleSidebar={toggleLeft}
          onToggleTerminal={handleToggleTerminal}
          onToggleMonk={toggleMonk}
          onFocusSidebar={() => actionsRef.current?.["focus-sidebar"]()}
          onToggleProperties={() => editorRef.current?.toggleProperties()}
          onFindInNote={note ? () => editorRef.current?.openFind() : undefined}
          onToggleOutline={() => editorRef.current?.toggleOutline()}
          onToggleComments={note ? toggleComments : undefined}
          onComment={note ? () => editorRef.current?.commentOnSelection() : undefined}
          onPublish={() => setShowPublish(true)}
          onImport={() => setShowImport(true)}
          onCheckForUpdates={() => setShowUpdate(true)}
          onTogglePublic={note ? () => editorRef.current?.togglePublic() : undefined}
          isPublic={note?.frontmatter["publish"] === true}
          onToggleFullWidth={note ? () => editorRef.current?.toggleFullWidth() : undefined}
          isFullWidth={note?.frontmatter["width"] === "full"}
          onOpenGuide={guideCollection ? () => { handleOpenGuide(guideCollection).catch((e) => window.alert(`The agent guide could not be opened: ${e}`)); } : undefined}
          hasRemote={vault.has_remote}
        />
      )}

      {showLogToday && (
        <LogTodayModal onClose={() => { setShowLogToday(false); focusEditor(); }} onChanged={() => { refresh(); scheduleAutoCommit(); }} />
      )}

      {showPublish && !capabilities().served && (
        <PublishModal
          vault={vault}
          onClose={() => { setShowPublish(false); focusEditor(); }}
          onOpenNote={(p) => openNote(p)}
        />
      )}

      {showImport && (
        <ImportModal
          onClose={() => { setShowImport(false); focusEditor(); }}
          onChanged={() => { refresh(); scheduleAutoCommit(); }}
          onOpenNote={(p) => openNote(p)}
        />
      )}

      {showUpdate && (
        <UpdateModal onClose={() => { setShowUpdate(false); focusEditor(); }} />
      )}

      <VoicePanel voice={voice} onSetup={openVoiceSettings} />

      {showCapture && (
        <QuickCapture
          key={String(showCapture)}
          task={showCapture==="task"}
          showTasks={briefing.prefs.enabled}
          paused={briefing.prefs.paused}
          draftKey={captureKey + (showCapture==="task"?".task-draft":".draft")}
          inbox={organizer.inbox?.inbox}
          onCapture={async (text,folder,due)=>{
            const saved=await handleQuickCapture(text,folder,due);
            if(showCapture==="task" && saved) {
              if(!briefing.prefs.enabled&&!briefing.prefs.paused)briefing.update(p=>({...p,enabled:true}));
              briefing.refresh();
            }
            return saved;
          }}
          onDictate={voice.ready ? startDictation : undefined}
          dictating={voice.view.phase === "listening"}
          onClose={() => setShowCapture(false)}
        />
      )}

      {showShortcuts && (
        <ShortcutOverlay
          onClose={() => { setShowShortcuts(false); focusEditor(); }}
          onOpenSettings={() => setShowSettings(true)}
        />
      )}

      {openTag && (
        <TagView
          tag={openTag}
          tags={tags}
          notes={notes}
          onOpenTag={setOpenTag}
          onNavigate={(path) => { setOpenTag(null); openNote(path); }}
          onClose={() => { setOpenTag(null); focusEditor(); }}
        />
      )}

      {showGraph && (
        <GraphView
          notes={notes}
          currentPath={note?.path ?? null}
          initialMode={showGraph}
          onNavigate={(path) => { setSelectedPath(path); setShowGraph(false); }}
          onClose={() => setShowGraph(false)}
        />
      )}


      {organizer.proposal && <CommitDiffModal
        branch={{ name: organizer.proposal.branch, description: organizer.proposal.message, commit_count: 1, remote: false }}
        onClose={() => organizer.setProposal(undefined)}
        onApply={async () => {
          if (!organizerReady) throw new Error("Return Home and apply from the proposals sidebar after saving.");
          await onApplyBranch(organizer.proposal!.branch);
          organizer.settle(organizer.proposal!.branch,true);
          await refresh();
          organizer.reload();
        }}
        onDiscard={async () => { await onDiscardBranch(organizer.proposal!.branch); organizer.settle(organizer.proposal!.branch,false); organizer.reload(); }}
      />}
      {conflicts && (
        <ConflictModal
          files={conflicts}
          onOpenFile={(path) => setSelectedPath(path)}
          onCompleted={async () => {
            setConflicts(null);
            await refresh();
            await reloadOpenNote();
          }}
          onAborted={async () => {
            setConflicts(null);
            await refresh();
            await reloadOpenNote();
          }}
          onClose={() => setConflicts(null)}
        />
      )}
    </div>
    </OrganizerContext.Provider>
  );
}

/** Is the key event aimed at a text field, where a bare letter is just typing? */
function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}
