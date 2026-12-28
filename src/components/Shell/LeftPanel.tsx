import { confirmAction } from "../../lib/confirmAction";
import {
  useState, useEffect, useRef, useMemo, useCallback, forwardRef, useImperativeHandle,
  KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode,
} from "react";
import { shortcutFor, SHORTCUTS, ShortcutId, isMac } from "../../lib/keymap";
import { NoteEntry, SearchHit, AgentBranch, TrashEntry } from "../../lib/commands";
import { commands } from "../../lib/commands";
import { capabilities } from "../../lib/host";
import {
  buildTree, buildCollectionNodes, attachCollections, flattenTree, displayTitle, folderNotePath, withoutJournalDays,
  ExplorerSort, SORT_FIELDS, TreeNode,
} from "../../lib/fileTree";
import { useDropTarget } from "../../hooks/usePointerDrag";
import { FileTree, LeafRow, ActionRow, TreeActions, A11yFor, NEW_NOTE_HINT, COLLECTION_DRAG } from "./FileTree";
import { CommitDiffModal } from "./CommitDiffModal";
import { Snippet } from "./Snippet";
import {
  GettingStarted, GettingStartedStep, loadGettingStartedDismissed, saveGettingStartedDismissed,
} from "./GettingStarted";
import { TreeRow, useRovingRows, useTypeAhead } from "./treeRows";
import { folderLabel, withoutTemplates, noteName } from "../../lib/results";
import { Kbd } from "./Kbd";
import {
  CloseIcon, StarFilledIcon, PlusIcon, SearchIcon, GraphIcon, GearIcon, ChevronRightIcon,
  FolderPlusIcon, FileIcon, DatabaseIcon, TrashIcon, PackageIcon, SortIcon, CalendarIcon,
} from "./icons";
import styles from "./LeftPanel.module.css";
// The sort menu borrows the context menu's look, so every popover in the tree matches.
import menuStyles from "./FileTree.module.css";

interface Props {
  notes: NoteEntry[];
  dirs: string[];

  /** Open the tag page — every note carrying the tag or one of its children. */
  /** Recently opened note paths, most recent first (the Recent section). */
  recent: string[];
  /** Order of notes in the tree — `explorer_sort` in settings, set from the Notes header. */
  explorerSort: ExplorerSort;
  onSetExplorerSort: (sort: ExplorerSort) => void;
  selectedPath: string | null;
  agentBranches: AgentBranch[];
  favorites: string[];
  onSelect: (path: string) => void;
  onNewNote: (parentFolder?: string) => void;
  onDeleteNote: (path: string) => void;
  onTurnIntoDatabase: (path: string) => void;
  onToggleFavorite: (path: string) => void;
  isFavorite: (path: string) => boolean;
  onOpenGraph: () => void;
  /** The calendar of the whole vault, and whether it is the page on show. */
  onOpenCalendar?: () => void;
  calendarOpen?: boolean;
  onNewFromTemplate: (templateName: string) => void;
  onNewCollection: () => void;
  onOpenCollection: (name: string) => void;
  onOpenSettings: () => void;
  /** Opens the template marketplace (the Templates section's "Get more" and the Getting-started step). */
  onOpenMarketplace?: () => void;
  onApplyBranch: (name: string) => void;
  onDiscardBranch: (name: string) => void;
  onRefresh: () => void;
  trash: TrashEntry[];
  onRestoreTrashed: (id: string) => void;
  onDeleteTrashed: (id: string) => void;
  onEmptyTrash: () => void;
  /** Escape on a focused tree row — Shell uses it to hand focus back to the editor. */
  onEscape?: () => void;
  /** Opens the command palette. Without it the panel replays the registered
   *  shortcut, which Shell's global handler already understands. */
  onOpenCommandPalette?: () => void;
}

/** What Shell can ask of the panel imperatively. */
export interface LeftPanelHandle {
  /** Focus the tree on the open note's row, or the first row. */
  focus(): void;
}

type SectionId = "favorites" | "databases" | "recent" | "notes" | "templates" | "trash";

const SECTION_DEFAULT_OPEN: Record<SectionId, boolean> = {
  favorites: true, databases: true, recent: false, notes: true, templates: false, trash: false,
};

export const LeftPanel = forwardRef<LeftPanelHandle, Props>(function LeftPanel({
  notes, dirs, recent, explorerSort, onSetExplorerSort,
  selectedPath, agentBranches, favorites,
  onSelect, onNewNote, onDeleteNote, onTurnIntoDatabase, onToggleFavorite, isFavorite, onOpenGraph, onOpenCalendar, calendarOpen,
  onNewFromTemplate, onNewCollection, onOpenCollection, onOpenSettings, onOpenMarketplace,
  onApplyBranch, onDiscardBranch, onRefresh,
  trash, onRestoreTrashed, onDeleteTrashed, onEmptyTrash,
  onEscape, onOpenCommandPalette,
}, ref) {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchHit[] | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const [newFolderIn, setNewFolderIn] = useState<string | null>(null);
  // Proposal under review — its diff is shown before Apply/Discard are offered.
  const [review, setReview] = useState<AgentBranch | null>(null);
  // The explorer sort menu, anchored where the header's sort button was clicked.
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null);

  // Open/closed state for sections and folders lives here rather than in the
  // rows, because the keyboard walks a flat list of *visible* rows and that
  // list has to be derived from the same state the renderer reads.
  const [sectionOpen, setSectionOpen] = useState<Record<SectionId, boolean>>(SECTION_DEFAULT_OPEN);
  const [dirOpen, setDirOpen] = useState<Record<string, boolean>>({});
  const [gettingStartedDismissed, setGettingStartedDismissed] = useState(loadGettingStartedDismissed);

  // Debounced backend search
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (!query.trim()) { setSearchResults(null); return; }
    searchTimer.current = setTimeout(async () => {
      try {
        // Templates are moulds, not notes: only a query for templates/ finds them.
        setSearchResults(withoutTemplates(await commands.searchNotes(query), query));
      } catch {
        const q = query.toLowerCase();
        setSearchResults(withoutTemplates(notes, query).filter((n) =>
          n.title.toLowerCase().includes(q) || n.tags.some((t) => t.toLowerCase().includes(q)),
        ).map((n) => ({ ...n, snippet: "" })));
      }
    }, 200);
    return () => { if (searchTimer.current) clearTimeout(searchTimer.current); };
  }, [query, notes]);

  // ── Folder open state ──────────────────────────────────────────────────
  // Top-level folders start open, nested ones closed; anything the user
  // touched keeps its state. Opening a note from elsewhere (quick switcher, a
  // wiki link) reveals it by opening every folder above it.
  const isDirOpen = useCallback(
    (path: string, depth: number) => dirOpen[path] ?? depth === 0,
    [dirOpen],
  );
  const toggleDir = useCallback((path: string, open?: boolean) => {
    setDirOpen((prev) => {
      const depth = path.split("/").filter(Boolean).length - 2;
      const current = prev[path] ?? depth === 0;
      const next = open ?? !current;
      return next === current ? prev : { ...prev, [path]: next };
    });
  }, []);
  const toggleSection = useCallback((id: SectionId, open?: boolean) => {
    setSectionOpen((prev) => {
      const next = open ?? !prev[id];
      return next === prev[id] ? prev : { ...prev, [id]: next };
    });
  }, []);

  useEffect(() => {
    if (!selectedPath) return;
    const parts = selectedPath.split("/");
    const ancestors: string[] = [];
    for (let i = 2; i < parts.length; i++) ancestors.push(parts.slice(0, i).join("/") + "/");
    if (ancestors.length === 0) return;
    setDirOpen((prev) => {
      if (ancestors.every((a) => prev[a])) return prev;
      const next = { ...prev };
      for (const a of ancestors) next[a] = true;
      return next;
    });
  }, [selectedPath]);

  // ── File operations ────────────────────────────────────────────────────

  const handleDeleteFolder = useCallback(async (path: string) => {
    const name = path.replace(/\/$/, "").split("/").pop() ?? path;
    if (!await confirmAction(`Move all notes in "${name}" to Trash and remove the folder? Each note can be restored separately.`)) return;
    try { await commands.deleteFolder(path); } catch (e) { window.alert(String(e)); }
    onRefresh();
  }, [onRefresh]);

  // A folder's own page: `<folder>/_index.md`, made on first use with the
  // folder's name as its title, then opened like any note.
  const handleFolderPage = useCallback(async (dirPath: string) => {
    const path = folderNotePath(dirPath);
    try {
      await commands.readNote(path);
    } catch {
      const name = dirPath.replace(/\/$/, "").split("/").pop() ?? "Untitled";
      try {
        await commands.createNote(path, name, new Date().toISOString().split("T")[0]);
      } catch (e) { window.alert(String(e)); return; }
      onRefresh();
    }
    toggleDir(dirPath, true);
    onSelect(path);
  }, [onRefresh, onSelect, toggleDir]);

  const handleMoveNote = useCallback(async (fromPath: string, toDir: string) => {
    try {
      const newPath = await commands.moveNote(fromPath, toDir);
      onRefresh();
      // Re-select the note at its new path
      onSelect(newPath);
    } catch (e) {
      window.alert(String(e));
    }
  }, [onRefresh, onSelect]);

  // Rename the file and set its title to match; inbound links follow (one
  // core call, one commit when auto-commit is on).
  const handleRenameFile = useCallback(async (path: string) => {
    const stem = path.split("/").pop()!.replace(/\.md$/, "");
    const current = notes.find((n) => n.path === path)?.title || stem.replace(/-/g, " ");
    const input = window.prompt("Rename", current)?.trim();
    if (!input) return;
    const slug = input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "untitled";
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const newPath = dir ? `${dir}/${slug}.md` : `${slug}.md`;
    try {
      await commands.renameNote(path, newPath, input);
      onRefresh();
      if (selectedPath === path) onSelect(newPath);
    } catch (e) { window.alert(String(e)); }
  }, [notes, onRefresh, onSelect, selectedPath]);

  const handleDuplicateFile = useCallback(async (path: string) => {
    try {
      const newPath = await commands.duplicateNote(path);
      onRefresh();
      onSelect(newPath);
    } catch (e) { window.alert(String(e)); }
  }, [onRefresh, onSelect]);

  const handleRevealFile = useCallback((path: string) => {
    commands.revealPath(path).catch((e) => window.alert(String(e)));
  }, []);

  const handleCreateFolder = useCallback(async (parentPath: string, name: string) => {
    const cleaned = name.trim().replace(/\/+/g, "");
    if (!cleaned) return;
    const fullPath = `${parentPath.replace(/\/$/, "")}/${cleaned}`;
    await commands.createFolder(fullPath);
    setNewFolderIn(null);
    onRefresh();
  }, [onRefresh]);

  const requestNewFolder = useCallback((parentPath: string) => {
    if (parentPath === "notes/") toggleSection("notes", true);
    else toggleDir(parentPath, true);
    setNewFolderIn(parentPath);
  }, [toggleDir, toggleSection]);

  // A pack's front page — Budget, Habits, Nutrition — is a database page with
  // nothing above it. They were below however many notes the tree happened to
  // hold, which on a phone is a scroll past everything to reach the thing you
  // open most.
  const dashboards = useMemo(
    () => notes
      .filter((n) => n.note_type === "database" && n.path.endsWith("/_index.md") && !n.parent)
      .sort((a, b) => displayTitle(a).localeCompare(displayTitle(b))),
    [notes],
  );

  // One tree: folders, then the collections that live at each level (by their
  // page's `parent:`, top level otherwise), then notes. Rows never appear.
  // Top-level collections already listed under Collections are left out, so a
  // collection is listed once; ones nested in a notes folder stay with it.
  // The days' notes are left to the calendar, which finds them by date.
  const listed = useMemo(() => withoutJournalDays(notes, dirs), [notes, dirs]);
  const notesTree = useMemo(() => {
    const { roots, underFolder } = buildCollectionNodes(notes);
    const above = new Set(dashboards.map((n) => n.path));
    const here = roots.filter((c) => !above.has(c.path));
    return attachCollections(buildTree(listed.notes, "notes/", listed.dirs, explorerSort), here, underFolder);
  }, [notes, listed, explorerSort, dashboards]);
  const templateTree = useMemo(() => buildTree(notes, "templates/", [], explorerSort), [notes, explorerSort]);
  // Recent notes that still exist, in order — a renamed or trashed one drops out.
  const recentNotes = useMemo(() => {
    const byPath = new Map(notes.map((n) => [n.path, n]));
    return recent.map((p) => byPath.get(p)).filter((n): n is NoteEntry => !!n);
  }, [notes, recent]);


  const handleDeleteCollection = useCallback(async (name: string) => {
    if (!await confirmAction(`Move the collection "${name}" to the trash? Its rows, page and row templates go in one by one and can each be restored.`)) return;
    try { await commands.trashCollection(name); onRefresh(); } catch (e) { window.alert(String(e)); }
  }, [onRefresh]);
  const handleRenameCollection = useCallback(async (name: string) => {
    const path = `collections/${name}/_index.md`;
    try {
      const page = await commands.readNote(path);
      const current = typeof page.frontmatter["title"] === "string" ? (page.frontmatter["title"] as string) : name;
      const title = window.prompt("Collection title", current)?.trim();
      if (!title || title === current) return;
      await commands.writeNote(path, { ...page, frontmatter: { ...page.frontmatter, title } });
      onRefresh();
    } catch (e) { window.alert(String(e)); }
  }, [onRefresh]);
  // Nesting is one line of frontmatter on the collection's page; nothing moves on disk.
  const handleMoveCollection = useCallback(async (name: string, parent: string | null) => {
    const path = `collections/${name}/_index.md`;
    try {
      const page = await commands.readNote(path);
      const fm = { ...page.frontmatter };
      const target = parent?.replace(/\/$/, "") ?? null;
      if (target && target !== "notes") fm["parent"] = target; else delete fm["parent"];
      await commands.writeNote(path, { ...page, frontmatter: fm });
      onRefresh();
    } catch (e) { window.alert(String(e)); }
  }, [onRefresh]);

  // Notes section root drop zone: a note or collection dropped on the section
  // itself (not on a folder in it) goes back to the top level.
  const notesDropRef = useDropTarget<HTMLDivElement>((path) => {
    if (path.startsWith(COLLECTION_DRAG)) handleMoveCollection(path.slice(COLLECTION_DRAG.length), null);
    else if (path) handleMoveNote(path, "notes/");
  });

  const treeActions = useMemo<TreeActions>(() => ({
    newFolderIn,
    onNewFolderRequest: requestNewFolder,
    onNewFolderSubmit: handleCreateFolder,
    onNewFolderCancel: () => setNewFolderIn(null),
    onNewNoteInFolder: (parentPath: string) => onNewNote(parentPath),
    onDeleteFolder: handleDeleteFolder,
    onFolderPage: handleFolderPage,
    onMoveNote: handleMoveNote,
    onRenameFile: handleRenameFile,
    onDuplicateFile: handleDuplicateFile,
    onRevealFile: capabilities().reveal ? handleRevealFile : undefined,
    onDeleteFile: onDeleteNote,
    onTurnIntoDatabase,
    onToggleFavorite,
    isFavorite,
    onOpenCollection,
    onRenameCollection: handleRenameCollection,
    onDeleteCollection: handleDeleteCollection,
    onMoveCollection: handleMoveCollection,
  }), [newFolderIn, requestNewFolder, handleCreateFolder, onNewNote, handleDeleteFolder, handleFolderPage, handleMoveNote,
       handleRenameFile, handleDuplicateFile, handleRevealFile, onDeleteNote, onTurnIntoDatabase, onToggleFavorite, isFavorite,
       onOpenCollection, handleRenameCollection, handleDeleteCollection, handleMoveCollection]);

  const templateActions = useMemo<TreeActions>(() => ({
    ...treeActions, onNewFolderRequest: () => {}, newFolderIn: null,
  }), [treeActions]);

  const notesCount = useMemo(() => listed.notes.filter((n) => n.path.startsWith("notes/")).length, [listed]);
  // The section counts what it shows: notes plus the collections left in its tree.
  const treeCollectionCount = useMemo(() => {
    const walk = (nodes: TreeNode[]): number =>
      nodes.reduce((sum, n) => sum + (n.type === "collection" ? 1 : 0) + (n.type === "file" ? 0 : walk(n.children)), 0);
    return walk(notesTree);
  }, [notesTree]);

  // ── Getting started ────────────────────────────────────────────────────

  const openCommandPalette = useCallback(() => {
    if (onOpenCommandPalette) onOpenCommandPalette();
    else replayShortcut("command-palette");
  }, [onOpenCommandPalette]);

  // "Try a template": the marketplace when there is one to browse, else the
  // vault's own templates (or a fresh one).
  const tryTemplate = useCallback(() => {
    if (onOpenMarketplace) { onOpenMarketplace(); return; }
    const files = templateTree.filter((n) => n.type === "file");
    const pick = files.find((n) => n.path === "templates/note.md") ?? files[0];
    if (pick) onNewFromTemplate(pick.path.slice("templates/".length));
    else onNewNote("templates");
  }, [templateTree, onNewFromTemplate, onNewNote, onOpenMarketplace]);

  const openAgentsDoc = useCallback(() => {
    if (notes.some((n) => n.path === "AGENTS.md")) onSelect("AGENTS.md");
    else if (capabilities().reveal) commands.revealPath("AGENTS.md").catch(() => window.alert("This vault has no AGENTS.md yet."));
    else window.alert("This vault has no AGENTS.md yet.");
  }, [notes, onSelect]);

  const dismissGettingStarted = useCallback(() => {
    saveGettingStartedDismissed();
    setGettingStartedDismissed(true);
  }, []);

  // Counted with the days' notes: somebody who has kept a journal has started.
  const showGettingStarted = notes.filter((n) => n.path.startsWith("notes/")).length <= 1 && !gettingStartedDismissed;
  const gettingStartedSteps = useMemo<GettingStartedStep[]>(() => [
    { id: "gs:new",      label: "Create your first note",     hint: shortcutFor("new-note"),        run: () => onNewNote() },
    { id: "gs:palette",  label: "Open the command palette",   hint: shortcutFor("command-palette"), run: openCommandPalette },
    { id: "gs:template", label: "Try a template",                                                   run: tryTemplate },
    { id: "gs:agents",   label: "Ask an agent",               hint: "AGENTS.md",                    run: openAgentsDoc },
  ], [onNewNote, openCommandPalette, tryTemplate, openAgentsDoc]);

  // ── Row list ───────────────────────────────────────────────────────────
  // The keyboard's view of the sidebar, in render order. Anything rendered
  // as a row below must be pushed here under the same id, and vice versa.

  const rows = useMemo<TreeRow[]>(() => {
    const out: TreeRow[] = [];

    if (searchResults) {
      for (const n of searchResults) {
        out.push({ id: `result:${n.path}`, kind: "note", label: noteName(n), depth: 0, parentId: null, path: n.path, folder: dirOf(n.path) });
      }
      return out;
    }

    const section = (id: SectionId, label: string, folder?: string) => {
      const rowId = `section:${id}`;
      out.push({ id: rowId, kind: "section", label, depth: 0, parentId: null, expanded: sectionOpen[id], folder });
      return sectionOpen[id] ? rowId : null;
    };
    const pushTree = (tree: ReturnType<typeof buildTree>, parentId: string, rootFolder: string) => {
      for (const { node, depth, parentPath } of flattenTree(tree, isDirOpen)) {
        const pid = parentPath ?? parentId;
        if (node.type === "dir") {
          // A folder with a page: Enter opens the page (Space still folds).
          const page = node.note;
          out.push({
            id: node.path, kind: "dir", label: node.name, depth: depth + 1, parentId: pid, expanded: isDirOpen(node.path, depth), path: node.path, folder: node.path,
            run: page ? () => onSelect(page.path) : undefined,
          });
        } else if (node.type === "collection") {
          const c = node.collection;
          out.push({
            id: node.path, kind: "collection", label: node.name, depth: depth + 1, parentId: pid, path: node.path,
            expanded: node.children.length > 0 ? isDirOpen(node.path, depth) : undefined,
            folder: parentPath && !parentPath.startsWith("collections/") ? parentPath : rootFolder,
            run: () => onOpenCollection(c), remove: () => handleDeleteCollection(c),
          });
        } else {
          out.push({ id: node.path, kind: "note", label: node.name, depth: depth + 1, parentId: pid, path: node.path, folder: parentPath ?? rootFolder });
        }
      }
    };

    if (favorites.length > 0) {
      const pid = section("favorites", "Favorites");
      if (pid) for (const path of favorites) {
        const note = notes.find((n) => n.path === path);
        if (!note) continue;
        out.push({
          id: `fav:${path}`, kind: "note", label: noteName(note), depth: 1, parentId: pid, path, folder: dirOf(path),
          remove: () => onToggleFavorite(path),
        });
      }
    }

    if (dashboards.length > 0) {
      const pid = section("databases", "Collections");
      if (pid) for (const note of dashboards) {
        out.push({ id: `db:${note.path}`, kind: "note", label: displayTitle(note), depth: 1, parentId: pid, path: note.path, folder: dirOf(note.path) });
      }
    }

    if (recentNotes.length > 0) {
      const pid = section("recent", "Recent");
      if (pid) for (const note of recentNotes) {
        out.push({ id: `recent:${note.path}`, kind: "note", label: noteName(note), depth: 1, parentId: pid, path: note.path, folder: dirOf(note.path) });
      }
    }

    {
      const pid = section("notes", "Notes", "notes/");
      if (pid) {
        if (showGettingStarted) {
          for (const s of gettingStartedSteps) {
            out.push({ id: s.id, kind: "action", label: s.label, depth: 1, parentId: pid, run: s.run, remove: dismissGettingStarted, folder: "notes/" });
          }
        }
        if (notesTree.length === 0 && newFolderIn !== "notes/") {
          out.push({ id: "action:notes-empty", kind: "action", label: "Create a note", depth: 1, parentId: pid, run: () => onNewNote(), folder: "notes/" });
        } else {
          pushTree(notesTree, pid, "notes/");
        }
      }
    }

    {
      const pid = section("templates", "Templates", "templates/");
      if (pid) {
        if (templateTree.length === 0) {
          out.push({ id: "action:templates-empty", kind: "action", label: "Create a template", depth: 1, parentId: pid, run: () => onNewNote("templates"), folder: "templates/" });
        } else {
          pushTree(templateTree, pid, "templates/");
        }
        if (onOpenMarketplace) {
          out.push({ id: "action:templates-more", kind: "action", label: "Get more templates", depth: 1, parentId: pid, run: onOpenMarketplace, folder: "templates/" });
        }
      }
    }

    if (trash.length > 0) {
      const pid = section("trash", "Trash");
      if (pid) {
        for (const t of trash) {
          out.push({ id: `trash:${t.id}`, kind: "trash", label: t.title || "Untitled", depth: 1, parentId: pid, run: () => onRestoreTrashed(t.id), remove: () => onDeleteTrashed(t.id) });
        }
        out.push({ id: "action:empty-trash", kind: "action", label: "Empty trash", depth: 1, parentId: pid, run: onEmptyTrash });
      }
    }

    return out;
  }, [searchResults, sectionOpen, isDirOpen, favorites, dashboards, recentNotes, notes, showGettingStarted, gettingStartedSteps, dismissGettingStarted, onOpenMarketplace,
      notesTree, newFolderIn, templateTree, trash, onToggleFavorite, onNewNote, onSelect, onNewCollection, onOpenCollection, handleDeleteCollection,
      onRestoreTrashed, onDeleteTrashed, onEmptyTrash]);

  const rowsById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const { containerRef, activeId, focusRow, rowA11y } = useRovingRows(rows, selectedPath);
  const typeAhead = useTypeAhead();

  const a11y = useCallback<A11yFor>((id, selected) => {
    const row = rowsById.get(id);
    return row ? rowA11y(row, selected) : undefined;
  }, [rowsById, rowA11y]);

  useImperativeHandle(ref, () => ({
    focus() {
      const selected = selectedPath && rowsById.has(selectedPath) ? selectedPath : null;
      focusRow(selected ?? activeId ?? rows[0]?.id ?? null);
    },
  }), [selectedPath, rowsById, focusRow, activeId, rows]);

  // ── Keyboard ───────────────────────────────────────────────────────────

  const activate = useCallback((row: TreeRow) => {
    switch (row.kind) {
      case "section": toggleSection(row.id.slice("section:".length) as SectionId); break;
      case "dir": if (row.run) row.run(); else toggleDir(row.path!); break;
      case "note": onSelect(row.path!); break;
      default: row.run?.();
    }
  }, [toggleSection, toggleDir, onSelect]);

  const setExpanded = useCallback((row: TreeRow, open: boolean) => {
    if (row.kind === "section") toggleSection(row.id.slice("section:".length) as SectionId, open);
    else if (row.kind === "dir" || (row.kind === "collection" && row.expanded !== undefined)) toggleDir(row.path!, open);
  }, [toggleSection, toggleDir]);

  const handleTreeKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // App-level chords belong to Shell; typing in an inline input is typing.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) return;

    const idx = activeId ? rows.findIndex((r) => r.id === activeId) : -1;
    const row = idx >= 0 ? rows[idx] : undefined;
    const go = (i: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (r) focusRow(r.id);
    };
    // Focus a neighbour before the row disappears, so focus never drops to <body>.
    const removeRow = (r: TreeRow) => {
      const neighbour = rows[idx + 1] ?? rows[idx - 1];
      if (neighbour) focusRow(neighbour.id);
      if (r.remove) r.remove();
      else if (r.kind === "note" && r.path) onDeleteNote(r.path);
    };

    let handled = true;
    switch (e.key) {
      case "ArrowDown": case "j": go(idx + 1); break;
      case "ArrowUp":   case "k": go(idx - 1); break;
      case "Home": go(0); break;
      case "End":  go(rows.length - 1); break;
      case "ArrowRight": case "l": {
        if (!row) { go(0); break; }
        if (row.expanded === false) setExpanded(row, true);
        else if (row.expanded === true) {
          const next = rows[idx + 1];
          if (next && next.parentId === row.id) focusRow(next.id);
        }
        break;
      }
      case "ArrowLeft": case "h": {
        if (!row) break;
        if (row.expanded === true) setExpanded(row, false);
        else if (row.parentId) focusRow(row.parentId);
        break;
      }
      case "Enter": if (row) activate(row); break;
      // Space folds whatever can fold (a section, a folder, a tag or a
      // collection with children); Enter is what opens a page.
      case " ": if (row && row.expanded !== undefined) setExpanded(row, !row.expanded); break;
      case "n": onNewNote(row?.folder); break;
      case "Delete": case "Backspace": if (row) removeRow(row); break;
      case "f": if (row?.kind === "note" && row.path) onToggleFavorite(row.path); break;
      case "/": searchRef.current?.focus(); searchRef.current?.select(); break;
      case "Escape": target.blur(); onEscape?.(); break;
      default: {
        if (e.key.length === 1 && /\S/.test(e.key)) {
          const hit = typeAhead(rows, idx, e.key);
          if (hit) focusRow(hit.id);
        } else {
          handled = false;
        }
      }
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  const handleSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      focusRow(activeId ?? rows[0]?.id ?? null);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusRow(rows[0]?.id ?? null);
    } else if (e.key === "Enter" && searchResults?.[0]) {
      onSelect(searchResults[0].path);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────

  const sectionProps = (id: SectionId) => ({
    a11y: a11y(`section:${id}`),
    open: sectionOpen[id],
    onToggle: () => toggleSection(id),
  });

  return (
    <div className={styles.root}>
      {/* ── Search ──────────────────────────────────────────────── */}
      <div className={styles.searchRow}>
        <div className={styles.searchBox}>
          <SearchIcon size={13} />
          <input
            ref={searchRef}
            className={styles.searchInput}
            placeholder="Search…"
            title={`Search notes (/ from the tree · ${shortcutFor("quick-switcher")} to jump anywhere)`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {query
            ? <button className={styles.clearBtn} tabIndex={-1} onClick={() => setQuery("")} title="Clear search"><CloseIcon size={13} /></button>
            : <Kbd className={styles.searchKey}>/</Kbd>}
        </div>
      </div>

      {/* ── Tree / Search results ────────────────────────────────── */}
      <div
        ref={containerRef}
        className={styles.treeArea}
        role="tree"
        aria-label="Sidebar"
        onKeyDown={handleTreeKeyDown}
      >
        {searchResults ? (
          <div className={styles.searchResults}>
            {searchResults.length === 0 && <p className={styles.empty}>No matches for "{query}"</p>}
            {searchResults.length > 0 && (
              <p className={styles.resultCount}>{searchResults.length} {searchResults.length === 1 ? "note" : "notes"}</p>
            )}
            {searchResults.map((n) => (
              <LeafRow
                key={n.path}
                id={`result:${n.path}`}
                a11y={a11y}
                depth={-1}
                selected={n.path === selectedPath}
                icon={n.icon ? <span className={styles.emoji}>{n.icon}</span> : <FileIcon />}
                label={noteName(n)}
                title={n.path}
                className={`${styles.resultRow} ${n.path === selectedPath ? styles.resultCurrent : ""}`}
                onClick={() => onSelect(n.path)}
                // Where the note lives, by its folder's own name (the full
                // path is the row's tooltip): quiet, after a short title,
                // under a long one, so the title is never cut for it.
                trailing={folderLabel(n.path) ? <span className={styles.resultFolder}>{folderLabel(n.path).split(" / ").pop()}</span> : undefined}
              >
                {n.snippet && (
                  <div className={styles.resultSnippet}>
                    <Snippet text={n.snippet} />
                  </div>
                )}
              </LeafRow>
            ))}
          </div>
        ) : (
          <>
            {favorites.length > 0 && (
              <Section {...sectionProps("favorites")} label="Favorites" count={favorites.length}>
                {favorites.map((path) => {
                  const note = notes.find((n) => n.path === path);
                  if (!note) return null;
                  return (
                    <LeafRow
                      key={path}
                      id={`fav:${path}`}
                      a11y={a11y}
                      depth={0}
                      selected={path === selectedPath}
                      icon={note.icon ? <span className={styles.emoji}>{note.icon}</span> : <FileIcon />}
                      label={noteName(note)}
                      title={`${path} · Delete unpins`}
                      onClick={() => onSelect(path)}
                      trailing={
                        <button
                          className={styles.favStar}
                          tabIndex={-1}
                          onClick={(e) => { e.stopPropagation(); onToggleFavorite(path); }}
                          title="Remove from favorites (f)"
                        ><StarFilledIcon size={12} /></button>
                      }
                    />
                  );
                })}
              </Section>
            )}

            {dashboards.length > 0 && (
              <Section {...sectionProps("databases")} label="Collections" count={dashboards.length}>
                {dashboards.map((note) => (
                  <LeafRow
                    key={note.path}
                    id={`db:${note.path}`}
                    a11y={a11y}
                    depth={0}
                    selected={note.path === selectedPath}
                    icon={note.icon ? <span className={styles.emoji}>{note.icon}</span> : <DatabaseIcon />}
                    label={displayTitle(note)}
                    title={note.path}
                    onClick={() => onSelect(note.path)}
                  />
                ))}
              </Section>
            )}

            {recentNotes.length > 0 && (
              <Section {...sectionProps("recent")} label="Recent" count={recentNotes.length}>
                {recentNotes.map((note) => (
                  <LeafRow
                    key={note.path}
                    id={`recent:${note.path}`}
                    a11y={a11y}
                    depth={0}
                    selected={note.path === selectedPath}
                    icon={note.icon ? <span className={styles.emoji}>{note.icon}</span> : <FileIcon />}
                    label={noteName(note)}
                    hint={dirOf(note.path).replace(/\/$/, "")}
                    title={note.path}
                    onClick={() => onSelect(note.path)}
                  />
                ))}
              </Section>
            )}

            <Section
              {...sectionProps("notes")}
              label="Notes"
              count={notesCount + treeCollectionCount}
              actions={[
                { title: NEW_NOTE_HINT, icon: <PlusIcon size={13} />, run: () => onNewNote() },
                { title: "New folder", icon: <FolderPlusIcon size={13} />, run: () => requestNewFolder("notes/") },
                { title: "New collection", icon: <DatabaseIcon size={13} />, run: onNewCollection },
                {
                  title: `Sort: ${SORT_FIELDS.find((f) => f.value === explorerSort.field)?.label} ${explorerSort.dir === "asc" ? "↑" : "↓"}`,
                  icon: <SortIcon size={13} />,
                  run: (e) => setSortMenu({ x: e.clientX, y: e.clientY }),
                },
                { title: `Graph view (${shortcutFor("graph")})`, icon: <GraphIcon size={12} />, run: onOpenGraph },
              ]}
              dropRef={notesDropRef}
            >
              {showGettingStarted && (
                <GettingStarted steps={gettingStartedSteps} a11y={a11y} onDismiss={dismissGettingStarted} />
              )}
              {notesTree.length === 0 && newFolderIn !== "notes/"
                ? <ActionRow
                    id="action:notes-empty"
                    a11y={a11y}
                    depth={0}
                    icon={<PlusIcon size={12} />}
                    text="No notes"
                    action="Create one"
                    title={NEW_NOTE_HINT}
                    onClick={() => onNewNote()}
                  />
                : <FileTree
                    nodes={notesTree}
                    currentPath="notes/"
                    selectedPath={selectedPath}
                    isDirOpen={isDirOpen}
                    onToggleDir={toggleDir}
                    actions={treeActions}
                    onSelect={onSelect}
                    a11y={a11y}
                  />}
            </Section>


            <Section
              {...sectionProps("templates")}
              label="Templates"
              count={templateTree.length}
              actions={[
                ...(onOpenMarketplace ? [{ title: `Browse templates (${shortcutFor("marketplace")})`, icon: <PackageIcon size={13} />, run: onOpenMarketplace }] : []),
                { title: "New template", icon: <PlusIcon size={13} />, run: () => onNewNote("templates") },
              ]}
            >
              {templateTree.length === 0
                ? <ActionRow
                    id="action:templates-empty"
                    a11y={a11y}
                    depth={0}
                    icon={<PlusIcon size={12} />}
                    text="No templates"
                    action="Create one"
                    title="A starting point for new notes"
                    onClick={() => onNewNote("templates")}
                  />
                : <FileTree
                    nodes={templateTree}
                    currentPath="templates/"
                    selectedPath={selectedPath}
                    isDirOpen={isDirOpen}
                    onToggleDir={toggleDir}
                    actions={templateActions}
                    onSelect={onSelect}
                    a11y={a11y}
                  />}
              {onOpenMarketplace && (
                <ActionRow
                  id="action:templates-more"
                  a11y={a11y}
                  depth={0}
                  icon={<PackageIcon size={12} />}
                  action="Get more templates"
                  title="Browse the template marketplace — note templates and collections, installed as plain files"
                  onClick={onOpenMarketplace}
                />
              )}
            </Section>

            {trash.length > 0 && (
              <Section {...sectionProps("trash")} label="Trash" count={trash.length}>
                {trash.map((t) => (
                  <LeafRow
                    key={t.id}
                    id={`trash:${t.id}`}
                    a11y={a11y}
                    depth={0}
                    icon={<TrashIcon size={13} />}
                    label={t.title || "Untitled"}
                    title={`${t.original_path} · Enter restores · Delete removes permanently`}
                    onClick={() => onRestoreTrashed(t.id)}
                    trailing={
                      <>
                        <span className={styles.trashAction}>Restore</span>
                        <button
                          className={styles.trashDelete}
                          tabIndex={-1}
                          onClick={(e) => { e.stopPropagation(); onDeleteTrashed(t.id); }}
                          title="Delete permanently"
                        >
                          <CloseIcon size={12} />
                        </button>
                      </>
                    }
                  />
                ))}
                <ActionRow
                  id="action:empty-trash"
                  a11y={a11y}
                  depth={0}
                  action="Empty trash"
                  onClick={onEmptyTrash}
                />
              </Section>
            )}
          </>
        )}
      </div>

      {/* ── Proposals ───────────────────────────────────────────── */}
      <ProposalsSection
        agentBranches={agentBranches}
        onDiscardBranch={onDiscardBranch}
        onReviewBranch={setReview}
      />

      {/* ── Footer (under the change log) ───────────────────────── */}
      <div className={styles.footer}>
        {onOpenCalendar && (
          <button
            className={`${styles.footerBtn} ${calendarOpen ? styles.footerBtnOn : ""}`}
            onClick={onOpenCalendar}
            aria-current={calendarOpen ? "page" : undefined}
            title={`Calendar (${shortcutFor("calendar")}): everything in the vault with a date, day by day`}
          >
            <CalendarIcon size={15} />
            <span>Calendar</span>
          </button>
        )}
        {onOpenMarketplace && (
          <button
            className={styles.footerBtn}
            onClick={onOpenMarketplace}
            title={`Browse templates (${shortcutFor("marketplace")}) — note templates and collections, installed as plain files`}
          >
            <PackageIcon size={15} />
            <span>Templates</span>
          </button>
        )}
        <button className={styles.footerBtn} onClick={onOpenSettings} title={`Settings (${shortcutFor("settings")})`}>
          <GearIcon size={15} />
          <span>Settings</span>
        </button>
      </div>

      {sortMenu && (
        <SortMenu
          x={sortMenu.x}
          y={sortMenu.y}
          sort={explorerSort}
          onChange={onSetExplorerSort}
          onClose={() => setSortMenu(null)}
        />
      )}
      {review && (
        <CommitDiffModal
          branch={review}
          onClose={() => setReview(null)}
          onApply={() => onApplyBranch(review.name)}
          onDiscard={() => onDiscardBranch(review.name)}
        />
      )}
    </div>
  );
});

// ── Section ───────────────────────────────────────────────────────────────────
// The header is itself a tree row (Enter/Space/arrows fold it); its buttons
// are hover affordances and stay out of the tab order.

interface SectionAction {
  title: string;
  icon: ReactNode;
  /** The click, for actions that anchor a menu to the button. */
  run: (e: ReactMouseEvent<HTMLButtonElement>) => void;
}

function Section({
  a11y, label, count, open, onToggle, actions = [],
  dropRef, children,
}: {
  a11y: ReturnType<A11yFor>;
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  actions?: SectionAction[];
  /** Makes the whole section a drop target (see `useDropTarget`). */
  dropRef?: (el: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  return (
    <div className={styles.section} ref={dropRef}>
      <div
        {...a11y}
        className={styles.sectionHeader}
        onClick={onToggle}
        title={`${label} · ${count}`}
      >
        <span className={`${styles.chevron} ${open ? styles.chevronOpen : ""}`} aria-hidden>
          <ChevronRightIcon size={12} />
        </span>
        <span className={styles.sectionLabel}>{label}</span>
        <span className={styles.sectionCount}>{count}</span>
        {actions.length > 0 && (
          <div className={styles.sectionActions}>
            {actions.map((a) => (
              <button
                key={a.title}
                className={styles.sectionAction}
                tabIndex={-1}
                onClick={(e) => { e.stopPropagation(); a.run(e); }}
                title={a.title}
              >
                {a.icon}
              </button>
            ))}
          </div>
        )}
      </div>
      {open && <div className={styles.sectionBody} role="group">{children}</div>}
    </div>
  );
}

// ── Explorer sort menu ────────────────────────────────────────────────────────
// Field and direction are separate picks, each written straight to
// `explorer_sort` in settings.yaml (so `cortex settings set` sees the same value).

function SortMenu({ x, y, sort, onChange, onClose }: {
  x: number;
  y: number;
  sort: ExplorerSort;
  onChange: (sort: ExplorerSort) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [onClose]);

  const left = Math.min(x, window.innerWidth - 200);
  const top = Math.min(y, window.innerHeight - 220);
  const pick = (next: ExplorerSort) => { onChange(next); onClose(); };
  const check = (on: boolean) => <span className={menuStyles.ctxHint}>{on ? "✓" : ""}</span>;

  return (
    <div
      ref={ref}
      className={menuStyles.ctxMenu}
      style={{ left, top }}
      role="menu"
      aria-label="Sort notes by"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {SORT_FIELDS.map((f) => (
        <button key={f.value} className={menuStyles.ctxItem} role="menuitemradio" aria-checked={sort.field === f.value}
          onClick={() => pick({ ...sort, field: f.value })}>
          {f.label} {check(sort.field === f.value)}
        </button>
      ))}
      <div className={menuStyles.ctxSep} />
      <button className={menuStyles.ctxItem} role="menuitemradio" aria-checked={sort.dir === "asc"} onClick={() => pick({ ...sort, dir: "asc" })}>
        Ascending {check(sort.dir === "asc")}
      </button>
      <button className={menuStyles.ctxItem} role="menuitemradio" aria-checked={sort.dir === "desc"} onClick={() => pick({ ...sort, dir: "desc" })}>
        Descending {check(sort.dir === "desc")}
      </button>
    </div>
  );
}

// ── Tag tree ──────────────────────────────────────────────────────────────────
// `project/alpha` nests under `project`; a parent's count includes its
// children. Enter or a click opens the tag page; the chevron (or Space) folds.


// ── Proposals ─────────────────────────────────────────────────────────────────
// What an agent has left for review. The repository's own state — what has
// changed, what was committed — lives in Settings → Git; a proposal is not
// that. It is work waiting on a person, so it stays where it will be seen.

function ProposalsSection({ agentBranches, onDiscardBranch, onReviewBranch }: {
  agentBranches: AgentBranch[];
  onDiscardBranch: (name: string) => void;
  onReviewBranch: (branch: AgentBranch) => void;
}) {
  if (agentBranches.length === 0) return null;
  return (
    <details className={styles.gitSection}>
      <summary>{agentBranches.length} suggested {agentBranches.length===1?"change":"changes"}</summary>
      {agentBranches.map((b) => (
        <div key={b.name} className={styles.agentBranch} title={`${b.name}${b.remote ? " (on origin)" : ""} · ${b.commit_count} commit${b.commit_count === 1 ? "" : "s"}`}>
          <span className={styles.agentDot}>●</span>
          <button className={styles.agentDesc} onClick={() => onReviewBranch(b)}>{b.description}</button>
          <button className={styles.applyBtn} onClick={() => onReviewBranch(b)}>Review</button>
          <button className={styles.discardBtn} onClick={() => onDiscardBranch(b.name)} title="Discard proposal"><CloseIcon size={12} /></button>
        </div>
      ))}
    </details>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Parent folder of a vault path, with trailing slash ("notes/a/b.md" → "notes/a/"). */
function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i + 1);
}

/** Fire a registered shortcut as if typed, so Shell's global handler runs it.
 *  Lets this panel trigger app actions it has no prop for without a Shell change. */
function replayShortcut(id: ShortcutId) {
  const parts = SHORTCUTS[id].keys.toLowerCase().split("+");
  const key = parts.pop() ?? "";
  const mod = parts.includes("mod");
  window.dispatchEvent(new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ctrlKey: mod && !isMac,
    metaKey: mod && isMac,
    shiftKey: parts.includes("shift"),
    altKey: parts.includes("alt"),
  }));
}
