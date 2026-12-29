import {Decisions} from "./Decisions";
import {OrganizerContext} from "../../hooks/useOrganizer";
import {day,stampBlocks} from "../../lib/brief";
import "@blocknote/mantine/style.css";
import { forwardRef, useImperativeHandle, type MutableRefObject } from "react";
import {
  useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems,
  FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems, useComponentsContext,
  LinkToolbar, LinkToolbarController, EditLinkButton, OpenLinkButton, DeleteLinkButton, type LinkToolbarProps,
  SideMenu, SideMenuController, useBlockNoteEditor, useExtensionState, type SideMenuProps,
} from "@blocknote/react";
import { filterSuggestionItems, SideMenuExtension } from "@blocknote/core/extensions";
import { BlockNoteView } from "@blocknote/mantine";
import { useContext, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useState } from "react";
import Picker from "@emoji-mart/react";
import data from "@emoji-mart/data";
import { Extension } from "@tiptap/core";
import { Plugin } from "prosemirror-state";
import { useColorScheme } from "../../hooks/useColorScheme";
import { Note, NoteEntry, TagNode, CommitEntry, Member, ViewDef, CommentAnchor, CommentThread, commands, ClipboardContent } from "../../lib/commands";
import { CollabConfig, CollabSession, createNoteSession } from "../../lib/collab";
import { wikiLinkExtension } from "../../lib/wikiLinkExtension";
import { wikiLinkSuggestionExtension, SuggestionCoords, SuggestionHandle, SuggestionTrigger } from "../../lib/wikiLinkSuggestion";
import { dueDateExtension, dueKeyDown, blockDays, setBlockDue, focusBlockWords, DueDateHandle } from "../../lib/dueDateExtension";
import { DueDatePopover, DueAnchor, dueDateSlashItem } from "./DueDatePopover";
import { CalendarHandle, ymd } from "./DatePicker";
import { parseWikiLink, WikiLink } from "../../lib/wikiLink";
import { linkResolver } from "../../lib/graph";
import { PropertiesPanel } from "./PropertiesPanel";
import { isCollectionRow } from "../../lib/rows";
import { isUntitled } from "../../lib/fileTree";
import { isDesktop } from "../../lib/transport";
import { Contextual } from "./Organizer";
import { BacklinksPanel } from "./BacklinksPanel";
import { WikiLinkDropdown, SuggestItem } from "./WikiLinkDropdown";
import { flattenTags } from "../../lib/tags";
import { NoteHistoryModal } from "./NoteHistoryModal";
import { PlusIcon, HistoryIcon, TrashIcon, TableIcon, CommentIcon, GlobeIcon, ChevronDownIcon } from "./icons";
import { cortexSchema } from "./schema";
import { inflateViewBlocks, flattenViewBlocks, cortexSlashItems } from "./CortexViewBlock";
import {
  CollectionPageContext, CollectionPage, inflateCollectionViews, flattenCollectionViews,
  ensureCollectionViewsBlock, collectionViewsSlashItem,
} from "./CollectionViewsBlock";
import { isDatabaseNote, collectionNameFromIndex, parseViews, defaultViews, viewToFrontmatter } from "../../lib/database";
import { rowCollection } from "../../lib/paths";
import { inflateEmbeds, flattenEmbeds, noteEmbedSlashItem } from "./NoteEmbedBlock";
import { inflateCallouts, flattenCallouts, calloutSlashItem } from "./CalloutBlock";
import { mathSlashItem, inlineMathInputRule } from "./MathBlock";
import { bookmarkSlashItem, turnLinkInto } from "./BookmarkBlock";
import { webEmbedSlashItem } from "./WebEmbedBlock";
import { extractEmbedLines, inflateWebBlocks, flattenWebBlocks, isWebUrl } from "../../lib/webBlocks";
import { extractMath, inflateMath, flattenMath, restoreMath } from "../../lib/math";
import { joinSoftBreaks, trimBreakIndent } from "../../lib/softBreaks";
import { inflateRichFormats, flattenRichFormats } from "./richFormats";
import { NotePathContext, NoteTitleContext, inflateButtons, flattenButtons, buttonSlashItem } from "./ButtonBlock";
import { columnsSlashItems } from "./ColumnBlocks";
import { inflateColumns, flattenColumns } from "../../lib/columns";
import { collectButtons, setNoteButtons, expandPlaceholders } from "../../lib/buttons";
import { collectAssetRefs, assetsToDisplayUrls, displayUrlsToAssets, inflateFileBlocks } from "../../lib/assets";
import { imageAlignments } from "../../lib/alignment";
import { shortcutFor } from "../../lib/keymap";
import { findInNoteExtension, setFindQuery, stepFind, clearFind, FindState } from "../../lib/findInNote";
import { textStats, formatStats, outlineOf, blockOrder, activeHeading, OutlineEntry, TextStats } from "../../lib/textStats";
import { aboutSection, sameSection, isBlankDocument, sectionAtLine, AboutSection, PageBlock } from "../../lib/pageSections";
import { OutlinePane } from "./OutlinePane";
import { Keys } from "./Kbd";
import { FindBar } from "./FindBar";
import { CommentsPanel, CommentDraft } from "./CommentsPanel";
import { commentAnchorExtension, anchorForSelection, locateAnchor, setCommentHighlight } from "../../lib/commentAnchors";
import { tapIsBlockChrome } from "../../lib/editorFocus";
import styles from "./Editor.module.css";

// Maps data URIs → vault-relative paths (e.g. "assets/image-123.png")
// so that on save we can write the clean path instead of the data URI.
const dataUriToRelPath = new Map<string, string>();

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Save file to vault/assets/, return a data URI for BlockNote to display. */
async function saveFileAsAsset(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const relPath = await commands.saveAsset(file.name, uint8ToBase64(bytes));
  // Read it back as a data URI so BlockNote can render it without asset:// scope issues
  const dataUri = await commands.readAsset(relPath);
  dataUriToRelPath.set(dataUri, relPath);
  return dataUri;
}

/** Data URI for a vault asset, cached so the save path can map it back. */
async function displayUrlFor(relPath: string): Promise<string> {
  let dataUri = [...dataUriToRelPath.entries()].find(([, p]) => p === relPath)?.[0];
  if (!dataUri) {
    dataUri = await commands.readAsset(relPath);
    dataUriToRelPath.set(dataUri, relPath);
  }
  return dataUri;
}

/** Read every displayed asset (image, video, audio — the forms are listed
 *  in src/lib/assets.ts) as a data URI and swap it into the body so
 *  BlockNote can render it. A file missing on disk keeps its reference. */
async function loadAssetsForDisplay(body: string): Promise<string> {
  const urls = new Map<string, string>();
  for (const rel of collectAssetRefs(body)) {
    try {
      urls.set(rel, await displayUrlFor(rel));
    } catch {
      // Asset missing on disk — leave reference as-is
    }
  }
  return assetsToDisplayUrls(body, urls);
}

/** A note body (assets already swapped for display URLs) as editor blocks. */
function bodyToBlocks<E extends { tryParseMarkdownToBlocks(md: string): unknown[] }>(editor: E, displayBody: string): ReturnType<E["tryParseMarkdownToBlocks"]> {
  // Soft-wrapped lines join first, so a hard-wrapped file reads as
  // flowing paragraphs (src/lib/softBreaks.ts). Then `$…$` / `$$…$$`
  // are lifted out so the Markdown parser never sees LaTeX
  // (see src/lib/math.ts).
  const math = extractMath(joinSoftBreaks(displayBody));
  // Alignment is read off the markdown: BlockNote parses it back for
  // text blocks but not for images (see lib/alignment.ts).
  const aligns = imageAlignments(displayBody);
  // An autolink alone on a line (`<https://…>`, a web embed) is
  // handed to the parser as a link so its URL is read verbatim.
  const blocks = trimBreakIndent(editor.tryParseMarkdownToBlocks(extractEmbedLines(math.md)) as never[]);
  // Translate `cortex-view` / `cortex-views` fences, `![[embeds]]`,
  // `[title](url)` bookmarks and `<url>` web embeds, `[!callout]`
  // blockquotes, `==highlights==`, math and `[file](assets/…)` links
  // into live blocks on load.
  // Columns fold last so every other inflater sees a flat document;
  // button fences become pills.
  return inflateColumns(inflateMath(inflateRichFormats(inflateCallouts(inflateWebBlocks(inflateEmbeds(inflateCollectionViews(inflateButtons(inflateViewBlocks(inflateFileBlocks(blocks))))))), aligns), math.spans)) as ReturnType<E["tryParseMarkdownToBlocks"]>;
}

/** Folding a collection page's About section is the editor's drawing, not
 *  the document's: rules keyed to its blocks' ids, so ProseMirror's DOM is
 *  never touched. Unfolded, only the room for its label is kept. Folded, the
 *  label alone is the disclosure: a one-line preview under it cut the
 *  description mid-sentence into a fragment and an ellipsis. */
function aboutRules(a: AboutSection, folded: boolean): string {
  const outer = (id: string) => `[data-about] .bn-block-outer[data-id="${CSS.escape(id)}"]`;
  const rules = [`${outer(a.afterId)} { padding-bottom: var(--about-head); }`];
  if (folded) rules.push(`${outer(a.afterId)} ~ .bn-block-outer { display: none; }`);
  return rules.join("\n");
}

interface Props {
  note: Note | null;
  saving: boolean;
  allNotes: NoteEntry[];
  /** The vault's tag tree — what `#` autocompletes from. */
  tags?: TagNode[];
  /** Open a tag's notes (Shell's tag view). */
  onOpenTag?: (tag: string) => void;
  vaultPath?: string;
  /** Bumped by the shell when the note's file changed on disk (e.g. a sync
   *  pulled teammate edits) — remounts the editor so it re-parses content. */
  reloadToken?: number;
  /** Relay config for live co-editing + presence; null = solo mode. */
  collab?: CollabConfig | null;
  /** Monk mode: just the page — no properties, backlinks, or action buttons. */
  monk?: boolean;
  /** Shown in the side peek, whose header already carries version history. */
  inPeek?: boolean;
  onSave: (note: Note) => void | Promise<void>;
  onDelete: (path: string) => void;
  onNavigate: (target: string) => void;
  onApplyNote: (note: Note) => void;
  /** A collection's page offers "Convert to checklist note" in its views menu. */
  onConvertToNote?: (collection: string) => void;
  /** The note's comment threads (from `useComments`) and the margin that shows them. */
  comments: CommentThread[];
  commentsOpen: boolean;
  onToggleComments: () => void;
  onAddComment: (text: string, anchor: CommentAnchor | null) => Promise<void>;
  onReplyComment: (id: string, text: string) => Promise<void>;
  onResolveComment: (id: string, resolved: boolean) => Promise<void>;
  onDeleteComment: (id: string) => Promise<void>;
}

/** What the shell can do to the editor's focus. Keyboard-first: a new note
 *  lands you in its title, opening an existing one lands you in its body. */
export interface EditorHandle {
  focusTitle(): void;
  focusBody(): void;
  /** Expand or collapse the note's property panel under the title. */
  toggleProperties(): void;
  /** Flip `publish: true` on the note — marks it for the site, publishes nothing. */
  togglePublic(): void;
  /** Flip `width: full` on the note — the page column widens to the pane. */
  toggleFullWidth(): void;
  /** Open (or refocus) the find-in-note bar. */
  openFind(): void;
  /** Show or hide the outline pane beside the page. */
  toggleOutline(): void;
  /** Scroll the body to the heading whose text matches (case-insensitive). */
  scrollToHeading(section: string): void;
  scrollToPassage(text: string, occurrence: number): void;
  /** Start a comment thread on the selected text (or the whole note when
   *  nothing is selected): opens the margin with a draft to type into. */
  commentOnSelection(): void;
}

const OUTLINE_OPEN_KEY = "cortex.outlineOpen";

export const Editor = forwardRef<EditorHandle, Props>(function Editor({
  note, saving, allNotes, tags = [], onOpenTag, reloadToken = 0, collab = null, monk = false, inPeek = false, onSave, onDelete, onNavigate, onApplyNote, onConvertToNote,
  comments, commentsOpen, onToggleComments, onAddComment, onReplyComment, onResolveComment, onDeleteComment,
}, ref) {
  const [showHistory, setShowHistory] = useState(false);
  // Bumping `rev` forces NoteEditor to remount so it re-parses restored content.
  const [rev, setRev] = useState(0);
  // The outline pane is a way of reading, not a fact about the note, so its
  // open state lives here (it outlives each NoteEditor) and in localStorage.
  const [outlineOpen, setOutlineOpen] = useState<boolean>(() => {
    try { return localStorage.getItem(OUTLINE_OPEN_KEY) === "1"; } catch { return false; }
  });
  const toggleOutline = useCallback(() => {
    setOutlineOpen((v) => {
      try { localStorage.setItem(OUTLINE_OPEN_KEY, v ? "0" : "1"); } catch { /* fine */ }
      return !v;
    });
  }, []);
  // NoteEditor remounts per note; it re-registers itself here each time.
  const inner = useRef<EditorHandle | null>(null);
  useImperativeHandle(ref, () => ({
    focusTitle: () => inner.current?.focusTitle(),
    focusBody: () => inner.current?.focusBody(),
    toggleProperties: () => inner.current?.toggleProperties(),
    togglePublic: () => inner.current?.togglePublic(),
    toggleFullWidth: () => inner.current?.toggleFullWidth(),
    openFind: () => inner.current?.openFind(),
    toggleOutline,
    scrollToPassage: (text, occurrence) => inner.current?.scrollToPassage(text, occurrence),
    scrollToHeading: (section) => inner.current?.scrollToHeading(section),
    commentOnSelection: () => inner.current?.commentOnSelection(),
  }), [toggleOutline]);

  if (!note) {
    return (
      <div className={styles.empty}>
        <p className={styles.emptyTitle}>No note open</p>
        <p className={styles.emptyHint}>
          Select a note from the sidebar, or press{" "}
          <kbd className={styles.emptyKbd}>{shortcutFor("new-note")}</kbd> to create one.
        </p>
      </div>
    );
  }

  return (
    <>
      <NoteEditor
        // `collab` in the key: the config loads async, so a session arriving
        // after first mount remounts the editor into collaborative mode.
        key={`${note.path}:${rev}:${reloadToken}:${collab ? "c" : "s"}`}
        note={note}
        saving={saving}
        allNotes={allNotes}
        tags={tags}
        onOpenTag={onOpenTag}
        collab={collab}
        monk={monk}
        outlineOpen={outlineOpen}
        onToggleOutline={toggleOutline}
        handleRef={inner}
        onSave={onSave}
        onDelete={onDelete}
        onNavigate={onNavigate}
        onShowHistory={inPeek ? undefined : () => setShowHistory(true)}
        onConvertToNote={onConvertToNote}
        comments={comments}
        commentsOpen={commentsOpen}
        onToggleComments={onToggleComments}
        onAddComment={onAddComment}
        onReplyComment={onReplyComment}
        onResolveComment={onResolveComment}
        onDeleteComment={onDeleteComment}
      />
      {showHistory && (
        <NoteHistoryModal
          path={note.path}
          current={note}
          onClose={() => setShowHistory(false)}
          onRestored={(restored) => { onApplyNote(restored); setRev((r) => r + 1); }}
        />
      )}
    </>
  );
});

interface SuggestionState {
  query: string;
  coords: SuggestionCoords;
  from: number;
  trigger: SuggestionTrigger;
  /** The block the caret is in, when it is one a due day can be given to. */
  dueBlock: string | null;
}

/** An item offered in the suggestion dropdown: a note to wiki-link, (for `@`)
 *  a date to insert as plain text or the calendar for a task's due day, or
 *  (for `#`) a tag. `display` is what the dropdown renders. */
type MentionItem =
  | { kind: "note"; note: NoteEntry; display: SuggestItem }
  | { kind: "date"; value: string; display: SuggestItem }
  | { kind: "due"; display: SuggestItem }
  | { kind: "person"; name: string; display: SuggestItem }
  | { kind: "tag"; tag: string; display: SuggestItem };

/** Existing tags offered after `#`, filtered by the typed query; a query that
 *  matches no tag exactly is offered as a new one, so Enter completes it. */
function tagItems(tags: TagNode[], query: string): MentionItem[] {
  const q = query.toLowerCase();
  const all = flattenTags(tags);
  const hits = all
    .filter((t) => !q || t.path.toLowerCase().includes(q))
    .sort((a, b) => Number(b.path.toLowerCase().startsWith(q)) - Number(a.path.toLowerCase().startsWith(q)))
    .slice(0, 8)
    .map((t): MentionItem => ({
      kind: "tag", tag: t.path,
      display: { key: `tag:${t.path}`, title: `#${t.path}`, badge: `${t.count} note${t.count === 1 ? "" : "s"}` },
    }));
  const exact = all.some((t) => t.path.toLowerCase() === q);
  if (q && !exact && !/^\d+$/.test(q)) {
    hits.push({ kind: "tag", tag: query, display: { key: "tag:new", title: `#${query}`, badge: "New tag" } });
  }
  return hits;
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Relative-date shortcuts offered after `@`, filtered by the typed query. */
function dateSuggestions(query: string): MentionItem[] {
  const now = new Date();
  const mk = (label: string, d: Date): MentionItem => {
    const value = isoDate(d);
    return { kind: "date", value, display: { key: `date:${label}`, title: label, badge: "Date", subtitle: value } };
  };
  const all = [
    mk("Today", now),
    mk("Tomorrow", new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)),
    mk("Yesterday", new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)),
  ];
  const q = query.toLowerCase();
  if (!q) return all;
  return all.filter((it) => it.display.title.toLowerCase().includes(q) || it.display.subtitle?.includes(q));
}

/** "Due date" offered after `@` in a task, or a line that can become one:
 *  it opens the calendar (typing `@due` in full does the same). */
function dueSuggestion(query: string): MentionItem[] {
  const q = query.toLowerCase();
  if (!"due date".startsWith(q) && !"date".startsWith(q)) return [];
  return [{ kind: "due", display: { key: "due", title: "Due date", badge: "Task", subtitle: "Pick a day" } }];
}

function noteItem(note: NoteEntry): MentionItem {
  return {
    kind: "note",
    note,
    display: {
      key: note.path,
      title: note.title || pathToTitle(note.path),
      badge: note.note_type ?? undefined,
      subtitle: note.path.split("/").pop()?.replace(/\.md$/, ""),
    },
  };
}

/** Team members offered after `@`, filtered by the typed query. */
function personItems(members: Member[], query: string): MentionItem[] {
  const q = query.toLowerCase();
  return members
    .filter((m) => m.name && (!q || m.name.toLowerCase().includes(q)))
    .map((m) => ({
      kind: "person" as const,
      name: m.name,
      display: { key: `person:${m.name}`, title: m.name, badge: "Person" },
    }));
}

const PROPS_EXPANDED_KEY = "cortex.propertiesExpanded";

function NoteEditor({
  note, saving, allNotes, tags, onOpenTag, collab, monk, outlineOpen, onToggleOutline, handleRef, onSave, onDelete, onNavigate, onShowHistory, onConvertToNote,
  comments, commentsOpen, onToggleComments, onAddComment, onReplyComment, onResolveComment, onDeleteComment,
}: {
  note: Note;
  saving: boolean;
  allNotes: NoteEntry[];
  tags: TagNode[];
  onOpenTag?: (tag: string) => void;
  collab: CollabConfig | null;
  monk: boolean;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  handleRef: MutableRefObject<EditorHandle | null>;
  onSave: (n: Note) => void | Promise<void>;
  onDelete: (path: string) => void;
  onNavigate: (target: string) => void;
  /** Absent when something around the editor offers history instead (the peek). */
  onShowHistory?: () => void;
  onConvertToNote?: (collection: string) => void;
  comments: CommentThread[];
  commentsOpen: boolean;
  onToggleComments: () => void;
  onAddComment: (text: string, anchor: CommentAnchor | null) => Promise<void>;
  onReplyComment: (id: string, text: string) => Promise<void>;
  onResolveComment: (id: string, resolved: boolean) => Promise<void>;
  onDeleteComment: (id: string) => Promise<void>;
}) {
  const decisionsModel=useContext(OrganizerContext);
  const noteRef = useRef(note);
  noteRef.current = note;

  // A collection's own page: `collections/<name>/_index.md`. Its views live in
  // the frontmatter and render through the bound views block in the body.
  const collection = isDatabaseNote(note) ? collectionNameFromIndex(note.path) : null;
  const pageViews = useMemo(() => { const v = parseViews(note.frontmatter); return v.length ? v : defaultViews(); }, [note.frontmatter]);
  const setPageViews = useCallback((views: ViewDef[]) => {
    onSave({ ...noteRef.current, frontmatter: { ...noteRef.current.frontmatter, type: "database", views: views.map(viewToFrontmatter) } });
  }, [onSave]);
  const page = useMemo<CollectionPage | null>(() => collection ? {
    collection,
    views: pageViews,
    setViews: setPageViews,
    onConvertToNote: onConvertToNote ? () => onConvertToNote(collection) : undefined,
  } : null, [collection, pageViews, setPageViews, onConvertToNote]);

  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  // Which links land on a note and which do not exist yet, for the decoration.
  // A ref, so the extension (created once) always asks the current note list.
  const resolveLink = useMemo(() => linkResolver(allNotes), [allNotes]);
  const resolveRef = useRef(resolveLink);
  resolveRef.current = resolveLink;
  // A note is an editable document: the first tap on a wiki link only puts the
  // cursor there, so following it took two taps. The tap below opens it, and
  // this remembers that, so the editor's own click handler doesn't open it
  // again a moment later.
  const wikiTap = useRef({ target: "", at: 0 });
  const followWikiLink = useCallback((target: string) => {
    wikiTap.current = { target, at: Date.now() };
    navigateRef.current(target);
  }, []);

  // ── Live co-editing session (one Yjs room per note path) ───────────────────
  // Created synchronously so it exists before useCreateBlockNote runs. The
  // component is keyed by note path + collab mode, so both are fixed per mount.
  const collabSession = useMemo<CollabSession | null>(
    () => (collab ? createNoteSession(collab, note.path) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => () => { collabSession?.destroy(); }, [collabSession]);

  // Other people in this note right now (from the room's awareness states).
  const [peers, setPeers] = useState<{ name: string; color: string }[]>([]);
  useEffect(() => {
    if (!collabSession) return;
    const aw = collabSession.provider.awareness;
    const update = () => {
      const others: { name: string; color: string }[] = [];
      aw.getStates().forEach((s, id) => {
        if (id !== aw.clientID && s.user) others.push(s.user as { name: string; color: string });
      });
      setPeers(others);
    };
    aw.on("change", update);
    update();
    return () => aw.off("change", update);
  }, [collabSession]);

  const bodyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Suggestion state ───────────────────────────────────────────────────────
  const [suggestion, setSuggestion] = useState<SuggestionState | null>(null);
  const [suggActiveIdx, setSuggActiveIdx] = useState(0);

  // Refs so the ProseMirror plugin always calls the latest versions
  const keyHandlerRef = useRef<((key: string) => boolean) | null>(null);
  const callbacksRef = useRef({
    onOpen: (_q: string, _c: SuggestionCoords, _f: number, _t: SuggestionTrigger) => {},
    onUpdate: (_q: string, _c: SuggestionCoords, _f: number, _t: SuggestionTrigger) => {},
    onClose: () => {},
  });

  // Team roster, for `@person` mentions.
  const [members, setMembers] = useState<Member[]>([]);
  useEffect(() => {
    let alive = true;
    commands.getMembers().then((m) => { if (alive) setMembers(m); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // Unified item list for the suggestion dropdown: notes for `[[`; people, dates,
  // and notes for `@`; tags for `#`.
  const filteredItems = useMemo<MentionItem[]>(() => {
    if (!suggestion) return [];
    if (suggestion.trigger === "tag") return tagItems(tags, suggestion.query);
    // `[[Note#Sec|alias` filters on `Note` alone; the rest is kept on insert.
    const q = (suggestion.trigger === "wiki" ? parseWikiLink(suggestion.query).target : suggestion.query).toLowerCase();
    const matchNote = (n: NoteEntry) =>
      !q ||
      n.title.toLowerCase().includes(q) ||
      (n.path.split("/").pop()?.replace(/\.md$/, "").toLowerCase().includes(q) ?? false);
    const notes = allNotes.filter(matchNote).slice(0, 8).map(noteItem);
    if (suggestion.trigger === "mention") {
      return [...personItems(members, suggestion.query), ...dateSuggestions(suggestion.query), ...(suggestion.dueBlock ? dueSuggestion(suggestion.query) : []), ...notes];
    }
    return notes;
  }, [suggestion, allNotes, members, tags]);

  // Keep items accessible in the key handler without stale closure
  const filteredRef = useRef(filteredItems);
  filteredRef.current = filteredItems;

  const suggActiveIdxRef = useRef(suggActiveIdx);
  suggActiveIdxRef.current = suggActiveIdx;

  // ── Editor ─────────────────────────────────────────────────────────────────
  const handle: SuggestionHandle = useMemo(() => ({
    keyHandler: keyHandlerRef,
    callbacks: callbacksRef,
  }), []);

  // Ref so the paste/drop plugin can access the editor after creation
  const editorRef = useRef<ReturnType<typeof useCreateBlockNote> | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  // The property panel is collapsed to one quiet line by default; the choice
  // persists across notes and launches (it is a way of reading, not a per-note
  // fact, so it lives in localStorage rather than frontmatter).
  //
  // A collection row is the exception: its properties are what you opened it
  // for, so it opens with them showing, every time. Collapsing one lasts until
  // you open another note, and never changes the preference for ordinary notes.
  const isRow = isCollectionRow(note.path);
  const storedExpanded = () => { try { return localStorage.getItem(PROPS_EXPANDED_KEY) === "1"; } catch { return false; } };
  const [propsExpanded, setPropsExpanded] = useState<boolean>(() => isRow || storedExpanded());
  useEffect(() => { setPropsExpanded(isRow || storedExpanded()); }, [note.path]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleProperties = useCallback(() => {
    setPropsExpanded((v) => {
      if (!isRow) { try { localStorage.setItem(PROPS_EXPANDED_KEY, v ? "0" : "1"); } catch { /* fine */ } }
      return !v;
    });
  }, [isRow]);

  // Register this note's focus targets with the shell (see EditorHandle).
  useEffect(() => {
    handleRef.current = {
      focusTitle() {
        const el = titleInputRef.current;
        if (!el) return;
        el.focus();
        el.select();
      },
      focusBody() {
        editorRef.current?.focus();
      },
      toggleProperties,
      togglePublic: () => togglePublicRef.current(),
      toggleFullWidth: () => toggleFullWidthRef.current(),
      openFind: () => openFindRef.current(),
      toggleOutline: onToggleOutline,
      commentOnSelection: () => commentOnSelectionRef.current(),
      scrollToPassage(text, occurrence) {
        const root = editorRef.current?._tiptapEditor.view.dom as HTMLElement | undefined;
        const blocks = root ? Array.from(root.querySelectorAll<HTMLElement>(".bn-inline-content")) : [];
        const normalize = (s: string) => s.trim().replace(/\s+/g, " ");
        const matches = blocks.filter(b => normalize(b.textContent ?? "") === normalize(text));
        const line = matches[occurrence - 1];
        if (!line) return;
        line.scrollIntoView({ block: "center" });
        line.animate?.([{ backgroundColor: "var(--bg-active)", offset: 0.65 }, { backgroundColor: "transparent" }], 2300);
      },
      scrollToHeading(section) {
        const want = section.trim().toLowerCase();
        const root = editorRef.current?._tiptapEditor.view.dom as HTMLElement | undefined;
        const headings: HTMLElement[] = root ? Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6")) : [];
        const el = headings.find((h) => (h.textContent ?? "").trim().toLowerCase() === want);
        el?.scrollIntoView({ block: "start", behavior: "smooth" });
      },
    };
    return () => { handleRef.current = null; };
  }, [handleRef, toggleProperties, onToggleOutline]);
  // Assigned once their dependencies exist (they are declared further down).
  const togglePublicRef = useRef<() => void>(() => {});
  const toggleFullWidthRef = useRef<() => void>(() => {});
  const openFindRef = useRef<() => void>(() => {});
  const commentOnSelectionRef = useRef<() => void>(() => {});

  // ── Find in note ───────────────────────────────────────────────────────────
  // The plugin owns the matches; React only shows the bar and relays keys.
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusToken, setFindFocusToken] = useState(0);
  const [find, setFind] = useState<FindState>({ query: "", matches: [], active: 0 });
  const findExtension = useMemo(() => findInNoteExtension(setFind), []);
  const commentAnchorExt = useMemo(() => commentAnchorExtension(), []);

  // WebKitGTK on Wayland sometimes swallows Ctrl+V: the keydown reaches the
  // page and no `paste` event follows, for text and images alike (seen with
  // screenshots copied by omacapture). When a Ctrl+V is not followed by a paste
  // event within a few ms, the Rust side reads the clipboard and the editor
  // places what it finds — an image as an asset, text as text.
  const pasteSeenAt = useRef(0);
  const fallbackAt = useRef(0);
  const viaFallback = useRef(false);
  const clipboardToldRef = useRef(false);
  const insertImageAtCursor = useCallback((url: string) => {
    const ed = editorRef.current;
    if (!ed) return;
    const pos = ed.getTextCursorPosition();
    if (pos) ed.insertBlocks([{ type: "image", props: { url } }], pos.block, "after");
  }, []);
  const pasteFromSystemClipboard = useCallback(async (pasteText: (text: string) => boolean) => {
    // Served to a browser there is no desktop clipboard to read; the browser's
    // own paste event already did this.
    if (!isDesktop()) return;
    let c: ClipboardContent;
    try {
      c = await commands.readClipboard();
    } catch (e) {
      if (!clipboardToldRef.current) {
        clipboardToldRef.current = true;
        window.alert(`Paste could not read the clipboard: ${String(e)}`);
      }
      return;
    }
    if (c.kind === "none") return;
    const bytes = Uint8Array.from(atob(c.data_base64), (ch) => ch.charCodeAt(0));
    if (c.kind === "image") {
      fallbackAt.current = Date.now();
      const ext = (c.mime.split("/")[1] ?? "png").replace("jpeg", "jpg");
      const file = new File([bytes], `pasted-${Date.now()}.${ext}`, { type: c.mime });
      const url = await saveFileAsAsset(file);
      insertImageAtCursor(url);
    } else {
      // pasteText raises a synthetic paste event that must reach ProseMirror's
      // own handling — the guard below lets it through.
      viaFallback.current = true;
      try { pasteText(new TextDecoder().decode(bytes)); } finally { viaFallback.current = false; }
      fallbackAt.current = Date.now();
    }
  }, [insertImageAtCursor]);

  const imagePasteDropExtension = useMemo(() => Extension.create({
    name: "imagePasteDrop",
    addProseMirrorPlugins() {
      return [new Plugin({
        props: {
          handleKeyDown(view, event) {
            const mod = event.ctrlKey || event.metaKey;
            if (!mod || event.altKey || event.shiftKey || event.key.toLowerCase() !== "v") return false;
            const armed = Date.now();
            // WebKit dispatches `paste` synchronously while handling the key, so
            // a short wait is enough to know it did not.
            setTimeout(() => {
              if (pasteSeenAt.current >= armed) return;
              void pasteFromSystemClipboard((text) => view.pasteText(text));
            }, 80);
            return false;
          },
          handlePaste(_view, event) {
            pasteSeenAt.current = Date.now();
            if (viaFallback.current) return false;
            // The fallback already placed this paste (a late event would double it).
            if (Date.now() - fallbackAt.current < 1000) { event.preventDefault(); return true; }
            const items = event.clipboardData?.items;
            if (!items) return false;
            for (const item of Array.from(items)) {
              if (!item.type.startsWith("image/")) continue;
              const file = item.getAsFile();
              if (!file) continue;
              event.preventDefault();
              saveFileAsAsset(file).then((url) => {
                const ed = editorRef.current;
                if (!ed) return;
                const pos = ed.getTextCursorPosition();
                if (pos) ed.insertBlocks([{ type: "image", props: { url } }], pos.block, "after");
              });
              return true;
            }
            return false;
          },
          handleDrop(_view, event) {
            const files = event.dataTransfer?.files;
            if (!files?.length) return false;
            for (const file of Array.from(files)) {
              if (!file.type.startsWith("image/")) continue;
              event.preventDefault();
              saveFileAsAsset(file).then((url) => {
                const ed = editorRef.current;
                if (!ed) return;
                const pos = ed.getTextCursorPosition();
                if (pos) ed.insertBlocks([{ type: "image", props: { url } }], pos.block, "after");
              });
              return true;
            }
            return false;
          },
        },
      })];
    },
  }), []);

  // ── A task's day: a chip, and a calendar to choose it on ──────────────────
  // (lib/dueDateExtension.ts draws the chip over the `@due(…)` text.)
  // Boxes ticked in this sitting, and the day each is saved as finished: the
  // stamp is written on save, so the chip asks here to say "Done" at once.
  const stamps = useRef(new Map<string,string>());
  const [duePicker, setDuePicker] = useState<{ blockId: string; day: string | null; from: "chip" | "typing" | "menu" } | null>(null);
  const duePickerRef = useRef(duePicker);
  duePickerRef.current = duePicker;
  const dueCalendarRef = useRef<CalendarHandle>(null);
  const dueCallbacks = useRef({
    onChip: (_blockId: string) => {},
    onTyping: (_blockId: string | null) => {},
    onTypingKey: (_key: string): boolean => false,
  });
  const dueHandle = useMemo<DueDateHandle>(() => ({
    callbacks: dueCallbacks,
    completed: (id) => stamps.current.get(id),
  }), []);
  const dueExtension = useMemo(() => dueDateExtension(dueHandle), [dueHandle]);
  const dueKeys = useMemo(() => dueKeyDown(dueHandle), [dueHandle]);

  const editor = useCreateBlockNote({
    schema: cortexSchema,
    uploadFile: (file) => saveFileAsAsset(file),
    // Live co-editing: the shared Y.Doc fragment replaces local block state;
    // peers' cursors render with their roster name + color.
    collaboration: collabSession
      ? {
          provider: collabSession.provider,
          fragment: collabSession.doc.getXmlFragment("document-store"),
          user: collab!.user,
        }
      : undefined,
    _tiptapOptions: {
      editorProps: {
        // Asked before any plugin, BlockNote's own list keys included: Enter
        // and Tab while `@due` is being typed, → onto a task's chip. The
        // `[[` / `@` / `#` list is asked here first for the same reason: in a
        // list item BlockNote's Enter and Tab come before the suggestion
        // plugin, and split or indented the line under an open list.
        handleKeyDown: (view, event) => {
          if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key) && keyHandlerRef.current?.(event.key)) {
            event.preventDefault();
            return true;
          }
          return dueKeys(view, event);
        },
        handleDOMEvents: {
          // A tap on a block's own chrome — a view's tabs, its gear, a button
          // block — is that block's business. Left to ProseMirror it selects
          // the node and focuses the editor, and on a phone the keyboard then
          // slides up over what was just tapped. Answering "handled" leaves
          // the click to the block and the editor unfocused.
          mousedown: (_view, event) => tapIsBlockChrome(event.target),
        },
      },
      extensions: [
        wikiLinkExtension((t) => {
          if (t === wikiTap.current.target && Date.now() - wikiTap.current.at < 700) return;
          navigateRef.current(t);
        }, (t) => !!resolveRef.current(t)),
        dueExtension,
        wikiLinkSuggestionExtension(handle),
        imagePasteDropExtension,
        findExtension,
        commentAnchorExt,
        inlineMathInputRule,
      ],
    },
  });

  editorRef.current = editor;

  const pmView = () => editor._tiptapEditor.view;

  const openDuePicker = useCallback((blockId: string, from: "chip" | "typing" | "menu") => {
    const days = blockDays(editor._tiptapEditor.state, blockId);
    if (days) setDuePicker({ blockId, day: days.due, from });
  }, [editor]);
  dueCallbacks.current = {
    // A second click on the chip closes its calendar.
    onChip: (blockId) => {
      if (duePickerRef.current?.blockId === blockId && duePickerRef.current.from !== "typing") setDuePicker(null);
      else openDuePicker(blockId, "chip");
    },
    onTyping: (blockId) => {
      if (blockId) openDuePicker(blockId, "typing");
      else setDuePicker((p) => (p?.from === "typing" ? null : p));
    },
    // The focus stays in the text while `@due` is typed, so a date typed out
    // by hand still can be. Enter, Tab or ↓ steps into the calendar; Escape
    // puts it away and the text stays as typed.
    onTypingKey: (key) => {
      const p = duePickerRef.current;
      if (p?.from !== "typing") return false;
      if (key === "Escape") setDuePicker(null);
      else dueCalendarRef.current?.focusDay(p.day ?? ymd(new Date()));
      return true;
    },
  };
  const dueAnchor = useCallback((): DueAnchor | null => {
    const p = duePickerRef.current;
    if (!p) return null;
    try {
      if (p.from === "typing") {
        const view = editor._tiptapEditor.view;
        const c = view.coordsAtPos(view.state.selection.head);
        return { left: c.left, top: c.top, bottom: c.bottom };
      }
      const content = editor.domElement?.querySelector(`.bn-block-outer[data-id="${CSS.escape(p.blockId)}"] > .bn-block > .bn-block-content`);
      const el = content?.querySelector("[data-due-chip]") ?? content?.querySelector(".bn-inline-content") ?? content;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, bottom: r.bottom };
    } catch { return null; }
  }, [editor]);
  const pickDue = useCallback((day: string | null) => {
    const p = duePickerRef.current;
    setDuePicker(null);
    if (p) setBlockDue(editor._tiptapEditor.view, p.blockId, day);
  }, [editor]);
  const closeDuePicker = useCallback((why: "escape" | "away") => {
    const p = duePickerRef.current;
    if (!p) return;
    setDuePicker(null);
    if (why !== "escape") return;
    // Back to the text: after the task's words, or where `@due` was being typed.
    const view = editor._tiptapEditor.view;
    if (p.from === "typing") view.focus(); else focusBlockWords(view, p.blockId);
  }, [editor]);

  // Decorations are recomputed on a transaction, not when the note list
  // changes — so when a note appears or goes, an empty transaction asks for
  // them again. Nothing in the document changes, so nothing is saved.
  useEffect(() => {
    try {
      const tt = editor._tiptapEditor;
      if (tt.isDestroyed) return;
      tt.view.dispatch(tt.state.tr.setMeta("preventUpdate", true));
    } catch {
      // Not mounted yet: the first render decorates from scratch anyway.
    }
  }, [editor, resolveLink]);

  // A phone shows the keyboard for as long as the editor holds the focus, and
  // puts it back up by itself when the page reflows under it. So a tap on a
  // block's own chrome — switching a view, opening its settings — has to do
  // more than not take the focus (`handleDOMEvents.mousedown`, above): it has
  // to hand back the focus the editor already had, and take it off again if
  // the browser hands it over on the tap's release anyway. A text field inside
  // the block keeps what it is given.
  useEffect(() => {
    const root = () => editor.domElement as HTMLElement | null | undefined;
    const holdsFocus = (el: HTMLElement | null | undefined) => {
      const active = document.activeElement as HTMLElement | null;
      return !!el && !!active && (active === el || el.contains(active));
    };
    let tappedChromeAt = 0;
    const onPointerDown = (e: Event) => {
      if (!tapIsBlockChrome(e.target)) return;
      tappedChromeAt = Date.now();
      const el = root();
      if (holdsFocus(el)) (document.activeElement as HTMLElement).blur();
    };
    const onFocusIn = (e: Event) => {
      if (Date.now() - tappedChromeAt > 500) return;
      const el = root(), target = e.target as HTMLElement | null;
      if (!el || !target || target.closest?.("[data-block-chrome]")) return;
      if (target === el || el.contains(target)) el.blur();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [editor]);
  /** Is a passage actually highlighted? A caret, or a block selected whole,
   *  is not — and neither should bring up the formatting toolbar. */
  const hasHighlight = () => {
    try {
      const { from, to, empty } = pmView().state.selection;
      return !empty && pmView().state.doc.textBetween(from, to, " ").trim().length > 0;
    } catch { return false; }
  };
  openFindRef.current = () => {
    // Seed the query from a text selection, the way a browser's find does.
    const { from, to } = pmView().state.selection;
    const selected = from === to ? "" : pmView().state.doc.textBetween(from, to, " ");
    if (selected && !selected.includes("\n") && selected.length <= 120) setFindQuery(pmView(), selected);
    setFindOpen(true);
    setFindFocusToken((t) => t + 1);
  };
  const closeFind = useCallback(() => {
    clearFind(pmView(), true);
    setFindOpen(false);
    editor.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // ── Comments ───────────────────────────────────────────────────────────────
  // The threads come from the shell (they live in the note's sidecar); here
  // is only what is selected, what is being written, and the highlight on
  // the passage the selected thread quotes.
  const [selectedThread, setSelectedThread] = useState<string | null>(null);
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const [draftFocusToken, setDraftFocusToken] = useState(0);
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const highlight = (anchor: CommentAnchor | null, scroll: boolean) => {
    try { setCommentHighlight(pmView(), anchor, scroll); } catch { /* view not mounted yet */ }
  };
  commentOnSelectionRef.current = () => {
    const anchor = anchorForSelection(pmView().state);
    if (!commentsOpen) onToggleComments();
    setSelectedThread(null);
    setDraft({ anchor });
    setDraftFocusToken((t) => t + 1);
  };
  useEffect(() => {
    if (draft) { highlight(draft.anchor, false); return; }
    const t = commentsRef.current.find((c) => c.id === selectedThread);
    highlight(t?.anchor ?? null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedThread, draft]);
  // Closing the margin drops the selection and any half-written draft.
  useEffect(() => {
    if (!commentsOpen) { setSelectedThread(null); setDraft(null); }
  }, [commentsOpen]);
  // A thread just opened from the draft is the last one; select it so the
  // passage stays highlighted.
  const selectNewest = useRef(false);
  useEffect(() => {
    if (!selectNewest.current || comments.length === 0) return;
    selectNewest.current = false;
    setSelectedThread(comments[comments.length - 1].id);
  }, [comments]);
  // Threads whose quoted passage has been edited away read as note-level.
  const [docTick, setDocTick] = useState(0);
  const detached = useMemo(() => {
    const doc = editor._tiptapEditor.state.doc;
    return new Set(comments.filter((c) => c.anchor && !locateAnchor(doc, c.anchor)).map((c) => c.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comments, docTick, editor]);

  // ── Derived reading aids: outline + word count ─────────────────────────────
  // Recomputed from the live document on every change; shown, never stored.
  const [outline, setOutline] = useState<OutlineEntry[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [stats, setStats] = useState<TextStats>({ words: 0, characters: 0, readingMinutes: 0 });
  const [showsData, setShowsData] = useState(false);
  // A note with nothing in it yet offers a few ways to start (see StarterRow).
  const [blank, setBlank] = useState(false);

  // About this database.
  // On a collection's page the prose after its views is the database's
  // description: a section under a hairline and a label, folded to a few
  // lines until asked. Whether it is open is remembered per page; the file
  // is never touched.
  const aboutKey = `cortex.aboutOpen:${note.path}`;
  const [aboutOpen, setAboutOpen] = useState<boolean>(() => {
    try { return localStorage.getItem(aboutKey) === "1"; } catch { return false; }
  });
  const toggleAbout = useCallback(() => {
    setAboutOpen((v) => {
      try { if (v) localStorage.removeItem(aboutKey); else localStorage.setItem(aboutKey, "1"); } catch { /* fine */ }
      return !v;
    });
  }, [aboutKey]);
  const [about, setAbout] = useState<AboutSection | null>(null);
  const aboutRef = useRef<AboutSection | null>(null);

  const outlineRef = useRef<OutlineEntry[]>([]);
  const orderRef = useRef<string[]>([]);
  const docWrapRef = useRef<HTMLDivElement>(null);
  const cursorBlockId = useCallback((): string | null => {
    try { return editor.getTextCursorPosition().block.id; } catch { return null; }
  }, [editor]);
  // The outline's current section: the caret's, while the caret is in sight
  // in a focused editor; otherwise what is being read — the last heading to
  // reach the top of the pane, none above the first. (Opened at the top, the
  // outline used to mark the section of a caret parked at the end.)
  const currentSection = useCallback((): string | null => {
    const entries = outlineRef.current;
    if (!entries.length) return null;
    const cursor = cursorBlockId();
    const wrap = docWrapRef.current;
    const root = editor.domElement;
    if (!wrap || !root) return activeHeading(entries, orderRef.current, cursor);
    const rect = (id: string) => {
      const r = root.querySelector(`[data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      return r && r.height > 0 ? r : null;
    };
    const pane = wrap.getBoundingClientRect();
    const caret = cursor && editor.isFocused() ? rect(cursor) : null;
    if (caret && caret.bottom > pane.top && caret.top < pane.bottom) return activeHeading(entries, orderRef.current, cursor);
    return sectionAtLine(entries.map((e) => ({ id: e.id, top: rect(e.id)?.top ?? null })), pane.top + 64);
  }, [editor, cursorBlockId]);
  // The caret in a folded About section (a click on its text, the arrow
  // keys, typing the first line of one) unfolds it: it is being edited, not
  // skimmed. Only for this visit; the remembered state is the toggle's.
  const unfoldAtCaret = useCallback(() => {
    const a = aboutRef.current;
    const id = cursorBlockId();
    if (a && id && editor.isFocused() && a.ids.includes(id)) setAboutOpen(true);
  }, [editor, cursorBlockId]);
  const refreshDerived = useCallback(() => {
    const blocks = editor.document;
    outlineRef.current = outlineOf(blocks);
    orderRef.current = blockOrder(blocks);
    setOutline(outlineRef.current);
    setActiveHeadingId(currentSection());
    const doc = editor._tiptapEditor.state.doc;
    setStats(textStats(doc.textBetween(0, doc.content.size, "\n", " ")));
    setShowsData(hasDataBlock(blocks));
    setBlank(!hydrating.current && isBlankDocument(blocks as PageBlock[]));
    const nextAbout = collection ? aboutSection(blocks as PageBlock[], collection) : null;
    if (!sameSection(aboutRef.current, nextAbout)) { aboutRef.current = nextAbout; setAbout(nextAbout); }
    unfoldAtCaret();
    setDocTick((n) => n + 1);
    // The palette lists this note's buttons by label while it is open.
    setNoteButtons(noteRef.current.path, collectButtons(blocks));
  }, [editor, currentSection, collection, unfoldAtCaret]);
  useEffect(() => () => setNoteButtons("", []), []);
  useEffect(() => editor.onSelectionChange(() => {
    setActiveHeadingId(currentSection());
    unfoldAtCaret();
  }), [editor, currentSection, unfoldAtCaret]);
  // While the outline is open it also follows reading, on scroll.
  const scrollFrame = useRef(0);
  const trackScroll = useCallback(() => {
    if (!outlineOpen || scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      setActiveHeadingId(currentSection());
    });
  }, [outlineOpen, currentSection]);

  // ── About this database: where it is drawn ─────────────────────────────────
  const editorWrapRef = useRef<HTMLDivElement>(null);
  // Where the label sits: measured off the block the section follows, which
  // lives in ProseMirror's DOM where this overlay cannot.
  const [aboutAt, setAboutAt] = useState<number | null>(null);
  // Folded unless opened — and never while finding, so no match is hidden.
  const aboutFolded = !!about && !aboutOpen && !findOpen;
  useLayoutEffect(() => {
    const wrap = editorWrapRef.current;
    const root = editor.domElement;
    if (!about || !wrap || !root) { setAboutAt(null); return; }
    const outer = (id: string) => root.querySelector(`.bn-block-outer[data-id="${CSS.escape(id)}"]`);
    const measure = () => {
      const anchor = outer(about.afterId);
      if (!anchor) { setAboutAt(null); return; }
      setAboutAt(Math.round(anchor.getBoundingClientRect().bottom - wrap.getBoundingClientRect().top));
    };
    measure();
    // The views load after the page and grow; any change of height above the
    // section moves it, and every one of them resizes the editor.
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
  }, [about, aboutFolded, editor]);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  const jumpToHeading = useCallback((id: string) => {
    try { editor.setTextCursorPosition(id, "start"); } catch { return; }
    editor.focus();
    editor.domElement?.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [editor]);

  /** The caret's block, when it is a task or a paragraph: one `@` can date. */
  const dueBlockAtCaret = (): string | null => {
    try {
      const block = editor.getTextCursorPosition().block;
      return block.type === "checkListItem" || block.type === "paragraph" ? block.id : null;
    } catch { return null; }
  };
  // Wire suggestion callbacks (updated every render via ref)
  callbacksRef.current = {
    onOpen: (query, coords, from, trigger) => {
      setSuggestion({ query, coords, from, trigger, dueBlock: dueBlockAtCaret() });
      setSuggActiveIdx(0);
    },
    onUpdate: (query, coords, from, trigger) => {
      setSuggestion({ query, coords, from, trigger, dueBlock: dueBlockAtCaret() });
      setSuggActiveIdx(0);
    },
    onClose: () => setSuggestion(null),
  };

  // ── Suggestion insertion ───────────────────────────────────────────────────
  // A note becomes a `[[wiki link]]` (for both `[[` and `@`); a date becomes
  // plain ISO text; a tag becomes `#tag ` (the space ends the tag, so the
  // dropdown closes and the next keystroke is prose). The trigger text
  // (`[[query`, `@query` or `#query`) is replaced wholesale; a `#section` or
  // `|alias` already typed after `[[` is carried over.
  const insertItem = useCallback((item: MentionItem) => {
    if (!suggestion) return;
    const { from } = suggestion;
    const to = editor._tiptapEditor.state.selection.from;
    if (item.kind === "due") {
      // What was typed to get here goes; the day is chosen on the calendar.
      const blockId = suggestion.dueBlock;
      editor._tiptapEditor.commands.command(({ tr, dispatch }) => { if (dispatch) tr.delete(from, to); return true; });
      setSuggestion(null);
      if (blockId) openDuePicker(blockId, "menu");
      return;
    }
    const typed: WikiLink = suggestion.trigger === "wiki" ? parseWikiLink(suggestion.query) : { target: "" };
    const text = item.kind === "note"
      ? `[[${item.note.title || pathToTitle(item.note.path)}${typed.section ? `#${typed.section}` : ""}${typed.alias ? `|${typed.alias}` : ""}]]`
      : item.kind === "person"
        ? `@${item.name}`
        : item.kind === "tag"
          ? `#${item.tag} `
          : item.value;

    editor._tiptapEditor.commands.command(({ tr, dispatch }) => {
      if (dispatch) {
        tr.replaceWith(from, to, editor._tiptapEditor.schema.text(text));
      }
      return true;
    });

    setSuggestion(null);
  }, [editor, suggestion, openDuePicker]);

  // Wire key handler (updated every render via ref)
  keyHandlerRef.current = (key: string) => {
    if (!suggestion) return false;
    const items = filteredRef.current;
    const idx = suggActiveIdxRef.current;

    if (key === "ArrowDown") { setSuggActiveIdx((i) => Math.min(i + 1, items.length - 1)); return true; }
    if (key === "ArrowUp")   { setSuggActiveIdx((i) => Math.max(i - 1, 0)); return true; }
    if (key === "Enter" || key === "Tab") {
      if (items[idx]) insertItem(items[idx]);
      return true;
    }
    if (key === "Escape") { setSuggestion(null); return true; }
    return false;
  };

  // ── Editor population & auto-save ─────────────────────────────────────────
  // While true, onChange events are ignored. Programmatically loading the note
  // body emits onChange, which would otherwise autosave on open — bumping the
  // file mtime (reordering the sidebar) and dirtying git just from viewing.
  const hydrating = useRef(true);
  // Last serialized body, captured while the editor is alive (see below).
  const pendingMd = useRef<string | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  useEffect(() => {
    const finish = () => {
      // A collection's page always shows its views, even before the note has a fence.
      if (collection) { try { ensureCollectionViewsBlock(editor, collection, parseViews(note.frontmatter).length > 0); } catch { /* editor torn down */ } }
      hydrating.current = false;
      try { refreshDerived(); } catch { /* editor torn down */ }
    };
    const seedFromMarkdown = () => {
      if (!note.body.trim()) { seedFromRowTemplate(); return; }
      seedBody(note.body);
    };

    // A row with nothing written on it shows the layout its collection's row
    // template carries — the lists and totals that belong to one row of this
    // database, as if it had been made from the template. A row made by hand
    // or by an agent gets the same page as one made with + New. Nothing is
    // written until the page is edited (the hydration guard below), and a row
    // that has its own text keeps it.
    const seedFromRowTemplate = () => {
      const coll = rowCollection(note.path);
      if (!coll) { finish(); return; }
      commands.readNote(`collections/${coll}/_template-${coll}.md`)
        .then((t) => {
          const body = expandPlaceholders(t.body ?? "").replace(/\{\{\s*title\s*\}\}/gi, String(note.frontmatter["title"] ?? ""));
          if (body.trim()) seedBody(body); else finish();
        })
        .catch(finish);
    };

    const seedBody = (body: string) => {
      loadAssetsForDisplay(body)
        .then((displayBody) => {
          try {
            editor.replaceBlocks(editor.document, bodyToBlocks(editor, displayBody));
          } finally {
            // Always clear the guard, even if parsing throws — otherwise saves
            // would be suppressed forever for this note.
            finish();
          }
        })
        .catch(finish);
    };

    if (!collabSession) {
      seedFromMarkdown();
      return;
    }

    // Collab mode: the shared doc is the live truth. Seed it from markdown only
    // if it's still empty after the first server sync — i.e. we're the first
    // one here. If the relay is unreachable, the timeout seeds locally so the
    // note never appears blank (the doc merges when the connection returns).
    let decided = false;
    const fragment = collabSession.doc.getXmlFragment("document-store");
    const decide = () => {
      if (decided) return;
      decided = true;
      if (fragment.length === 0) seedFromMarkdown();
      else finish(); // peers already have content — take theirs
    };
    collabSession.provider.once("sync", decide);
    const fallback = setTimeout(decide, 1500);
    return () => clearTimeout(fallback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Write whatever was last serialized. Uses the stashed markdown (not a fresh
  // editor read) so flushing during unmount/teardown is safe even if BlockNote
  // has already torn the editor down.
  const flush = useCallback(() => {
    if (bodyTimer.current) { clearTimeout(bodyTimer.current); bodyTimer.current = null; }
    if (pendingMd.current === null) return;
    onSaveRef.current({ ...noteRef.current, body: pendingMd.current });
    pendingMd.current = null;
  }, []);

  useEffect(() => {
    const savePending = (event:Event) => {
      if ((event as CustomEvent<string>).detail === noteRef.current.path) flush();
    };
    window.addEventListener("cortex:flush-history",savePending);
    return () => window.removeEventListener("cortex:flush-history",savePending);
  },[flush]);

  useEffect(() => {
    const unsub = editor.onChange((_,{getChanges}) => {
      refreshDerived();
      if (hydrating.current) return;
      let restamped=false;
      for(const {type,block,prevBlock,source} of getChanges()){
        if (type==="delete" || source.type==="yjs-remote" || source.type==="undo" || source.type==="undo-redo"){
          stamps.current.delete(block.id);
          continue;
        }
        if(type!=="update" || block.type!=="checkListItem" || prevBlock.type!=="checkListItem") continue;
        if(block.props.checked!==prevBlock.props.checked){
          stamps.current.set(block.id,block.props.checked ? day(new Date()) : "");
          restamped=true;
        }
      }
      // A box just ticked reads "Done" from the stamp, which the chips only
      // look up when they are drawn: ask for them again. Nothing in the
      // document changes, so this saves nothing.
      if(restamped){
        try { const tt=editor._tiptapEditor; tt.view.dispatch(tt.state.tr.setMeta("preventUpdate",true)); } catch { /* editor torn down */ }
      }
      // Serialize NOW, while the editor is definitely alive, and stash the
      // result. A checkbox toggle is a single quick action often followed
      // immediately by navigating away — capturing here means the pending
      // write survives the editor being destroyed on unmount.
      void (async () => {
        // richFormats runs last so toggles, underline, highlight and image
        // width reach the exporter in a form it writes verbatim; math is
        // flattened first so its nodes are plain text by then.
        // Columns unfold first so the rest work on a flat document.
        const doc = flattenRichFormats(flattenCallouts(flattenWebBlocks(flattenEmbeds(flattenCollectionViews(flattenViewBlocks(flattenButtons(flattenMath(flattenColumns(stamps.current.size ? stampBlocks(editor.document,stamps.current) : editor.document))))))))) as typeof editor.document;
        const md = await editor.blocksToMarkdownLossy(doc);
        pendingMd.current = restoreMath(displayUrlsToAssets(md, dataUriToRelPath));
        if (bodyTimer.current) clearTimeout(bodyTimer.current);
        bodyTimer.current = setTimeout(flush, 400);
      })();
    });
    return () => {
      unsub();
      flush(); // persist any pending edit before this editor goes away
    };
  }, [editor, flush, refreshDerived]);

  // Title edits only update frontmatter. The filename is fixed at creation —
  // renaming the file on every keystroke caused stale paths (note couldn't open)
  // and rename/save races that duplicated notes.
  const handleTitleChange = useCallback((value: string) => {
    if (titleTimer.current) clearTimeout(titleTimer.current);
    titleTimer.current = setTimeout(() => {
      onSave({ ...noteRef.current, frontmatter: { ...noteRef.current.frontmatter, title: value } });
    }, 400);
  }, [onSave]);

  // A title change is a rename as far as `[[links]]` are concerned, but
  // rewriting referrers on every keystroke would pass through half-typed
  // titles (and any note that happens to share one). So: remember the title
  // when the field gains focus, and once the edit is final — blur, or the
  // editor going away — flush the save and let cortex-core point every
  // `[[Old Title]]` at the new one (one commit when auto-commit is on).
  const titleAtFocus = useRef<string | null>(null);
  const titleLatest = useRef<string | null>(null);
  const finishTitleEdit = useCallback(() => {
    const before = titleAtFocus.current;
    const after = titleLatest.current;
    titleAtFocus.current = null;
    titleLatest.current = null;
    if (before === null || after === null || after.trim() === before.trim()) return;
    const path = noteRef.current.path;
    if (titleTimer.current) { clearTimeout(titleTimer.current); titleTimer.current = null; }
    void (async () => {
      await onSaveRef.current({ ...noteRef.current, frontmatter: { ...noteRef.current.frontmatter, title: after } });
      await commands.titleChanged(path, before, after).catch(() => {});
    })();
  }, []);
  useEffect(() => () => finishTitleEdit(), [finishTitleEdit]);

  const handleFrontmatterChange = useCallback((updated: Record<string, unknown>) => {
    onSave({ ...noteRef.current, frontmatter: updated });
  }, [onSave]);

  // ── Ways to start a blank note (StarterRow) ────────────────────────────────
  // Each fills the page and puts the caret in it; the row goes with the
  // first content, since it is only shown while the note is blank.
  const startWith = useCallback((blocks: unknown[]) => {
    editor.replaceBlocks(editor.document, blocks as never);
    const first = editor.document[0];
    try { if (first) editor.setTextCursorPosition(first, "end"); } catch { /* a block with no text */ }
    editor.focus();
  }, [editor]);
  const startWithTable = useCallback(() => startWith([
    { type: "table", content: { type: "tableContent", rows: [{ cells: ["", "", ""] }, { cells: ["", "", ""] }] } },
    { type: "paragraph" },
  ]), [startWith]);
  const startWithChecklist = useCallback(() => startWith([{ type: "checkListItem" }]), [startWith]);
  // A template's body, placeholders filled in, and any of its properties the
  // note does not have yet — the same note "New from template" would make.
  const startWithTemplate = useCallback(async (name: string) => {
    const t = await commands.readNote(`templates/${name}`).catch(() => null);
    if (!t) return;
    const title = String(noteRef.current.frontmatter["title"] ?? "");
    const body = expandPlaceholders(t.body ?? "").replace(/\{\{\s*title\s*\}\}/gi, title);
    startWith(bodyToBlocks(editor, await loadAssetsForDisplay(body)));
    const have = noteRef.current.frontmatter;
    const missing = Object.keys(t.frontmatter).filter((k) => k !== "title" && !(k in have));
    if (missing.length) handleFrontmatterChange({ ...Object.fromEntries(missing.map((k) => [k, t.frontmatter[k]])), ...have });
  }, [editor, startWith, handleFrontmatterChange]);
  togglePublicRef.current = () => {
    const fm = { ...noteRef.current.frontmatter };
    if (fm["publish"] === true) delete fm["publish"]; else fm["publish"] = true;
    handleFrontmatterChange(fm);
  };
  toggleFullWidthRef.current = () => {
    const fm = { ...noteRef.current.frontmatter };
    if (fm["width"] === "full") delete fm["width"]; else fm["width"] = "full";
    handleFrontmatterChange(fm);
  };
  const fullWidth = note.frontmatter["width"] === "full";

  const title =
    typeof note.frontmatter["title"] === "string"
      ? note.frontmatter["title"]
      : pathToTitle(note.path);

  // A note still titled "Untitled" shows that as the field's placeholder, so a
  // new note opens on an empty title to type into rather than a selected word.
  const untitled = typeof note.frontmatter["title"] === "string" && isUntitled(note.frontmatter["title"]);

  const icon = typeof note.frontmatter["icon"] === "string" ? note.frontmatter["icon"] : null;
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);

  // Match BlockNote to the app's theme. Without this it themes off the OS, so
  // forcing light mode under a dark OS left light-gray text on a white page.
  const colorScheme = useColorScheme();

  // Who last committed this note (git author) — surfaces teammates' edits.
  const [lastEdit, setLastEdit] = useState<CommitEntry | null>(null);
  useEffect(() => {
    let alive = true;
    commands.noteHistory(note.path, 1)
      .then((h) => { if (alive) setLastEdit(h[0] ?? null); })
      .catch(() => { if (alive) setLastEdit(null); });
    return () => { alive = false; };
  }, [note.path]);

  // Monk mode's way out is said on entry, then fades after a few seconds so
  // nothing sits over the page; any move of the pointer says it again.
  const [monkHint, setMonkHint] = useState(true);
  useEffect(() => {
    if (!monk) return;
    let timer = 0;
    const wake = () => {
      setMonkHint(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => setMonkHint(false), 3000);
    };
    wake();
    window.addEventListener("mousemove", wake);
    return () => { clearTimeout(timer); window.removeEventListener("mousemove", wake); };
  }, [monk]);

  const handleIconSelect = useCallback((emoji: { native: string }) => {
    setShowEmojiPicker(false);
    handleFrontmatterChange({ ...noteRef.current.frontmatter, icon: emoji.native });
  }, [handleFrontmatterChange]);

  return (
    <CollectionPageContext.Provider value={page}>
    <NotePathContext.Provider value={note.path}>
    <NoteTitleContext.Provider value={String(note.frontmatter["title"] ?? "")}>
    <div className={`${styles.root} ${collection ? styles.wide : ""} ${fullWidth ? styles.full : ""} ${findOpen ? styles.finding : ""} ${monk ? styles.monk : ""}`}>
     <div className={styles.main}>
     <div className={styles.column}>
      <div className={styles.docWrap} ref={docWrapRef} onScroll={trackScroll}>
        <div className={styles.docInner}>
          {/* Everything above the body. Its affordances — add cover, history,
              delete, add a property — show only while the pointer is here (or
              one of them has keyboard focus), so a note at rest is a title,
              one quiet line, and prose. */}
          <div className={styles.topZone}>
          {/* Cover image */}
          <CoverImage
            cover={typeof note.frontmatter["cover"] === "string" ? note.frontmatter["cover"] : null}
            onChange={(dataUri, relPath) => {
              if (relPath) dataUriToRelPath.set(dataUri, relPath);
              handleFrontmatterChange({ ...noteRef.current.frontmatter, cover: relPath ?? dataUri });
            }}
            onRemove={() => {
              const fm = { ...noteRef.current.frontmatter };
              delete fm["cover"];
              handleFrontmatterChange(fm);
            }}
          />

          <div className={styles.header}>
            <NoteIconButton
              icon={icon}
              onEmojiClick={() => setShowEmojiPicker((x) => !x)}
            />
            <input
              key={note.path}
              ref={titleInputRef}
              className={styles.titleInput}
              defaultValue={untitled ? "" : title}
              placeholder="Untitled"
              // An empty field on an untitled note still means its stored title,
              // so focusing it, or clearing what was typed, renames nothing.
              onFocus={(e) => { const t = e.target.value || title; titleAtFocus.current = t; titleLatest.current = t; }}
              onChange={(e) => { const t = e.target.value || (untitled ? title : ""); titleLatest.current = t; handleTitleChange(t); }}
              onBlur={finishTitleEdit}
            />
            {!monk && <div className={styles.headerActions}>
              {peers.map((p, i) => (
                <span
                  key={`${p.name}-${i}`}
                  className={styles.peerChip}
                  style={{ backgroundColor: p.color }}
                  title={`${p.name} is in this note`}
                >
                  {p.name.slice(0, 1).toUpperCase()}
                </span>
              ))}
              {saving && <span className={styles.saving}>Saving…</span>}
              {onShowHistory && <button className={styles.deleteBtn} onClick={onShowHistory} title="Version history">
                <HistoryIcon />
              </button>}
              <button className={styles.deleteBtn} onClick={() => onDelete(note.path)} title="Delete note">
                <TrashIcon />
              </button>
            </div>}
          </div>
          {showEmojiPicker && (
            <div className={styles.emojiPickerWrap}>
              <Picker data={data} onEmojiSelect={handleIconSelect} theme="auto" previewPosition="none" skinTonePosition="none" />
            </div>
          )}

          {!monk && (
            <PropertiesPanel
              frontmatter={note.frontmatter}
              notePath={note.path}
              lastEdit={lastEdit}
              expanded={propsExpanded}
              onToggle={toggleProperties}
              onChange={handleFrontmatterChange}
              onOpenTag={onOpenTag}
            />
          )}
          </div>

          <div
            ref={editorWrapRef}
            className={styles.editorWrap}
            data-about={about ? "" : undefined}
            onPointerUp={(e) => {
              if (e.pointerType === "mouse" || !e.isPrimary) return;
              const target = (e.target as Element | null)?.closest?.("[data-wiki-target]")?.getAttribute("data-wiki-target");
              if (target) followWikiLink(target);
            }}
          >
            <BlockNoteView editor={editor} slashMenu={false} formattingToolbar={false} linkToolbar={false} sideMenu={false} theme={colorScheme}>
              {/* The `+` / drag handle, except beside a block that is wider
                  than the column it would sit left of. */}
              <SideMenuController sideMenu={GutterSideMenu} />
              {/* Default link toolbar plus "Bookmark" / "Embed" for web links. */}
              <LinkToolbarController linkToolbar={(props) => <CortexLinkToolbar {...props} editor={editor} />} />
              {/* Default formatting toolbar + our "Convert to collection" action. */}
              <FormattingToolbarController
                formattingToolbar={() => {
                  // Nothing highlighted, nothing to format: a tap that selects a
                  // whole block (a view, an embed, an image) counts as a
                  // selection to the editor, and the toolbar — comment button
                  // and all — used to appear over the text for it.
                  if (!hasHighlight()) return <></>;
                  // Place our button right after the block-type dropdown (item 0),
                  // before the text-style buttons.
                  const items = getFormattingToolbarItems();
                  return (
                    <FormattingToolbar>
                      {items.slice(0, 1)}
                      <ConvertToDatabaseButton key="convert-db" editor={editor} baseName={title} />
                      <CommentButton key="comment" onClick={() => commentOnSelectionRef.current()} />
                      {items.slice(1)}
                    </FormattingToolbar>
                  );
                }}
              />
              <SuggestionMenuController
                triggerCharacter="/"
                getItems={async (query) =>
                  filterSuggestionItems(
                    [...withDueDate(getDefaultReactSlashMenuItems(editor), dueDateSlashItem(editor, (id) => openDuePicker(id, "menu"))), ...cortexSlashItems(editor), collectionViewsSlashItem(editor), noteEmbedSlashItem(editor), calloutSlashItem(editor), mathSlashItem(editor), bookmarkSlashItem(editor), webEmbedSlashItem(editor), buttonSlashItem(editor), ...columnsSlashItems(editor)],
                    query,
                  )
                }
              />
            </BlockNoteView>
            {about && <style>{aboutRules(about, aboutFolded)}</style>}
            {about && aboutAt !== null && (
              <div className={styles.aboutHead} style={{ top: `calc(${aboutAt}px - var(--about-head))` }}>
                <button className={styles.aboutToggle} aria-expanded={!aboutFolded} onClick={toggleAbout} title={aboutFolded ? "Show the description" : "Fold the description"}>
                  <span className={`${styles.aboutChevron} ${aboutFolded ? styles.aboutChevronFolded : ""}`}><ChevronDownIcon size={12} /></span>
                  About this database
                </button>
              </div>
            )}
          </div>

          {blank && !collection && !monk && (
            <StarterRow onTemplate={startWithTemplate} onTable={startWithTable} onChecklist={startWithChecklist} />
          )}

          {/* A database's page is not a note anyone writes its name in
              prose for: its "unlinked mentions" were rows and notes that use
              the word, an offer nobody takes. */}
          {!monk && decisionsModel && <Decisions model={decisionsModel} open={onNavigate} path={note.path}/>}
          {!monk && <Contextual path={note.path} saving={saving} open={onNavigate} />}
          {!monk && <BacklinksPanel path={note.path} saving={saving} onNavigate={onNavigate} mentions={!collection} />}
        </div>
      </div>

      {findOpen && (
        <FindBar
          query={find.query}
          count={find.matches.length}
          active={find.active}
          focusToken={findFocusToken}
          onQuery={(q) => setFindQuery(pmView(), q)}
          onStep={(dir) => stepFind(pmView(), dir)}
          onClose={closeFind}
        />
      )}

      {/* A quiet status line: how much is here, and how long it takes to read.
          Not on a page of data (a collection's page, a dashboard), where it
          counted the prose round the views and "min read" meant nothing, nor
          on an empty note, where "0 words" is noise. Empty, it is not drawn. */}
      {!monk && (
        <div className={styles.statusLine}>
          {!collection && !showsData && stats.words > 0 && <span className={styles.statusText}>{formatStats(stats)}</span>}
        </div>
      )}
      {monk && <div className={`${styles.monkHint} ${monkHint ? "" : styles.monkHintAsleep} kbd-hint`} aria-hidden><Keys combo={shortcutFor("monk-mode")} hint={false} /> leaves monk mode</div>}
     </div>

     {outlineOpen && !monk && (
       <OutlinePane entries={outline} activeId={activeHeadingId} onJump={jumpToHeading} onClose={onToggleOutline} />
     )}
     {commentsOpen && !monk && (
       <CommentsPanel
         threads={comments}
         selectedId={selectedThread}
         onSelect={setSelectedThread}
         detached={detached}
         draft={draft}
         draftFocusToken={draftFocusToken}
         onDraftSubmit={async (text) => {
           await onAddComment(text, draft?.anchor ?? null);
           selectNewest.current = true;
           setDraft(null);
         }}
         onDraftCancel={() => { setDraft(null); editor.focus(); }}
         onNewComment={() => commentOnSelectionRef.current()}
         onReply={onReplyComment}
         onResolve={onResolveComment}
         onDelete={async (id) => { await onDeleteComment(id); if (selectedThread === id) setSelectedThread(null); }}
         onClose={onToggleComments}
       />
     )}
     </div>

      {suggestion && (
        <WikiLinkDropdown
          query={suggestion.query}
          items={filteredItems.map((it) => it.display)}
          coords={suggestion.coords}
          activeIndex={suggActiveIdx}
          emptyLabel={suggestion.trigger === "mention"
            ? `No matches for "${suggestion.query}"`
            : `No notes match "${suggestion.query}"`}
          onSelectIndex={(i) => { if (filteredItems[i]) insertItem(filteredItems[i]); }}
          onMouseEnterIndex={setSuggActiveIdx}
          onClose={() => setSuggestion(null)}
        />
      )}
      {duePicker && (
        <DueDatePopover
          key={`${duePicker.blockId}:${duePicker.from}`}
          ref={dueCalendarRef}
          day={duePicker.day}
          anchor={dueAnchor}
          autoFocus={duePicker.from !== "typing"}
          onPick={pickDue}
          onClose={closeDuePicker}
        />
      )}
    </div>
    </NoteTitleContext.Provider>
    </NotePathContext.Provider>
    </CollectionPageContext.Provider>
  );
}


/** Under a blank note's first line: a few ways to start, quiet enough to
 *  ignore — typing is the first of them. Templates are listed on demand. */
function StarterRow({ onTemplate, onTable, onChecklist }: {
  onTemplate: (name: string) => void;
  onTable: () => void;
  onChecklist: () => void;
}) {
  const [templates, setTemplates] = useState<string[] | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!templates) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setTemplates(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setTemplates(null); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [templates]);
  const pickTemplate = () => {
    if (templates) { setTemplates(null); return; }
    commands.listTemplates().then(setTemplates).catch(() => setTemplates([]));
  };
  return (
    <div className={styles.starters} ref={ref}>
      <span>Start writing, or:</span>
      <span className={styles.starterWrap}>
        <button className={styles.starter} onClick={pickTemplate} aria-expanded={!!templates}>Use a template</button>
        {templates && (
          <div className={styles.starterMenu} role="menu">
            {templates.map((t) => (
              <button key={t} role="menuitem" className={styles.starterItem} onClick={() => { setTemplates(null); onTemplate(t); }}>
                {t.replace(/\.md$/, "")}
              </button>
            ))}
            {templates.length === 0 && <span className={styles.starterNone}>No templates yet</span>}
            <button role="menuitem" className={styles.starterItem} onClick={() => { setTemplates(null); window.dispatchEvent(new CustomEvent("cortex:open-marketplace")); }}>
              Browse templates…
            </button>
          </div>
        )}
      </span>
      <span aria-hidden>·</span>
      <button className={styles.starter} onClick={onTable}>Add a table</button>
      <span aria-hidden>·</span>
      <button className={styles.starter} onClick={onChecklist}>Insert a checklist</button>
    </div>
  );
}

/** The slash menu's own items with "Due date" set after "Check List", in the
 *  same group; at the end if this BlockNote has no such item. */
function withDueDate<T extends object>(items: T[], due: T): T[] {
  const at = items.findIndex((i) => (i as { key?: string }).key === "check_list");
  return at === -1 ? [...items, due] : [...items.slice(0, at + 1), due, ...items.slice(at + 1)];
}

/** Blocks that show a collection's data rather than text. */
const DATA_BLOCKS = new Set(["collectionViews", "cortexView"]);

/** Does the page show data anywhere — at the top level, in a column, nested? */
function hasDataBlock(blocks: { type: string; children?: unknown[] }[]): boolean {
  return blocks.some((b) => DATA_BLOCKS.has(b.type) || hasDataBlock((b.children ?? []) as typeof blocks));
}

function pathToTitle(path: string): string {
  return path.split("/").pop()?.replace(/\.md$/, "").replace(/-/g, " ") ?? "Untitled";
}

// ── Side menu ─────────────────────────────────────────────────────────────────

/** Does the block draw past the column's left edge? The side menu sits in
 *  the gutter left of the column, so over a block that reaches into that
 *  gutter (a view or table bled wider than the text) it would land on top of
 *  its content — a view's tabs. Measured rather than listed by type, so any
 *  wide block is covered and a narrow one keeps its handle. */
function overhangsColumn(root: Element | null | undefined, id: string): boolean {
  const outer = root?.querySelector(`.bn-block-outer[data-id="${CSS.escape(id)}"]`);
  const content = outer?.querySelector(":scope > .bn-block > .bn-block-content");
  if (!outer || !content) return false;
  const left = outer.getBoundingClientRect().left;
  for (const el of content.querySelectorAll(":scope > *, :scope > * > *, :scope > * > * > *")) {
    if (el.getBoundingClientRect().left < left - 4) return true;
  }
  return false;
}

/** BlockNote's side menu, left out for a block that overhangs its gutter:
 *  there is no room left of it, and a handle drawn over its content hides
 *  what it is for. The block still moves by keyboard and by cut and paste.
 *  Nor is there one beside a collection page's own views: that block is the
 *  page, and a `+ ⋮⋮` hanging off its tab row was noise on every database.
 *  Keyed by block, so each block's handle fades in after a short pause
 *  (Editor.module.css `.sideMenu`) rather than chasing the pointer down the
 *  page. */
function GutterSideMenu(props: SideMenuProps) {
  const editor = useBlockNoteEditor();
  const page = useContext(CollectionPageContext);
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  if (page && block.type === "collectionViews") {
    const own = String((block.props as { collection?: string }).collection ?? "").trim();
    if (!own || own === page.collection) return null;
  }
  if (overhangsColumn(editor.domElement, block.id)) return null;
  return <div key={block.id} className={styles.sideMenu}><SideMenu {...props} /></div>;
}

// ── "Convert selection to database" (formatting toolbar) ──────────────────────

const LIST_TYPES = ["checkListItem", "bulletListItem", "numberedListItem"];

function blockPlainText(b: any): string {
  const c = b?.content;
  if (!Array.isArray(c)) return "";
  return c.map((n: any) => (typeof n?.text === "string" ? n.text : "")).join("");
}

/** Take the selected list items, build a database from them, and replace the
 *  selection with an inline data-view block pointing at it. */
async function convertSelectionToDatabase(editor: any, baseName: string) {
  const blocks = editor.getSelection()?.blocks ?? [];
  const items = blocks
    .map((b: any) => ({
      text: blockPlainText(b),
      done: b.type === "checkListItem" ? !!b.props?.checked : false,
    }))
    .filter((i: { text: string }) => i.text.trim());
  if (items.length === 0) return;
  try {
    const date = new Date().toISOString().slice(0, 10);
    const slug = await commands.createDatabaseFromItems(baseName || "Tasks", items, date);
    const spec = `source: collections/${slug}\ntype: table\n`;
    editor.replaceBlocks(blocks, [{ type: "cortexView", props: { spec, lang: "cortex-view" } }]);
  } catch (e) {
    window.alert(String(e));
  }
}

/** Toolbar button shown only when the selection includes list items. */
function ConvertToDatabaseButton({ editor, baseName }: { editor: any; baseName: string }) {
  const Components = useComponentsContext()!;
  const blocks = editor.getSelection?.()?.blocks ?? [];
  if (!blocks.some((b: any) => LIST_TYPES.includes(b.type))) return null;
  return (
    <Components.FormattingToolbar.Button
      mainTooltip="Convert these items to a collection"
      label="Convert to collection"
      icon={<TableIcon size={17} />}
      onClick={() => convertSelectionToDatabase(editor, baseName)}
    />
  );
}

/** Toolbar button: start a comment thread on the selected text. */
function CommentButton({ onClick }: { onClick: () => void }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button
      mainTooltip={`Comment (${shortcutFor("comment")})`}
      label="Comment"
      icon={<CommentIcon size={16} />}
      onClick={onClick}
    />
  );
}

// ── Link toolbar: the defaults plus "Bookmark" / "Embed" ─────────────────────

/** Hovering a link shows BlockNote's edit / open / delete buttons; a web
 *  link also offers to become a bookmark card or a web embed block. */
function CortexLinkToolbar({ editor, ...props }: LinkToolbarProps & { editor: any }) {
  const Components = useComponentsContext()!;
  const web = isWebUrl(props.url);
  const turn = (kind: "bookmark" | "webEmbed") => {
    props.setToolbarOpen?.(false);
    turnLinkInto(editor, kind, props.url, props.text, props.range);
  };
  return (
    <LinkToolbar {...props}>
      <EditLinkButton {...props} />
      <OpenLinkButton url={props.url} />
      {web && (
        <Components.LinkToolbar.Button
          mainTooltip="Turn into a bookmark card"
          label="Bookmark"
          icon={<GlobeIcon size={14} />}
          onClick={() => turn("bookmark")}
        />
      )}
      {web && props.url.startsWith("https://") && (
        <Components.LinkToolbar.Button
          mainTooltip="Embed the page in a frame"
          label="Embed"
          onClick={() => turn("webEmbed")}
        />
      )}
      <DeleteLinkButton range={props.range} setToolbarOpen={props.setToolbarOpen} />
    </LinkToolbar>
  );
}

// ── Cover image banner ────────────────────────────────────────────────────────

function CoverImage({
  cover, onChange, onRemove,
}: {
  cover: string | null;
  onChange: (dataUri: string, relPath: string | undefined) => void;
  onRemove: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (file: File) => {
    if (!file.type.startsWith("image/")) return;
    const dataUri = await saveFileAsAsset(file);
    const relPath = dataUriToRelPath.get(dataUri);
    onChange(dataUri, relPath);
  };

  const [dragOver, setDragOver] = useState(false);

  // Resolve display URL: asset paths need to be converted to data URIs.
  const [displayUrl, setDisplayUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!cover) { setDisplayUrl(null); return; }
    if (cover.startsWith("data:") || cover.startsWith("http")) {
      setDisplayUrl(cover); return;
    }
    // It's a vault-relative path — read it as a data URI.
    import("../../lib/commands").then(({ commands }) =>
      commands.readAsset(cover).then(setDisplayUrl).catch(() => setDisplayUrl(null))
    );
  }, [cover]);

  if (!cover && !dragOver) {
    return (
      <div
        className={styles.coverEmpty}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      >
        <button
          className={styles.coverAddBtn}
          onClick={() => fileInputRef.current?.click()}
          title="Add cover image"
        >
          + Add cover
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); }}
        />
      </div>
    );
  }

  return (
    <div
      className={`${styles.cover} ${dragOver ? styles.coverDragOver : ""}`}
      style={displayUrl ? { backgroundImage: `url(${displayUrl})` } : undefined}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault(); setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file) handleFile(file);
      }}
    >
      <div className={styles.coverActions}>
        <button className={styles.coverBtn} onClick={() => fileInputRef.current?.click()}>
          Change cover
        </button>
        <button className={styles.coverBtn} onClick={onRemove}>Remove</button>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); }}
      />
    </div>
  );
}

// ── Note icon button (emoji + image upload) ───────────────────────────────────

function NoteIconButton({
  icon, onEmojiClick,
}: {
  icon: string | null;
  onEmojiClick: () => void;
}) {
  const isImage = icon && !icon.match(/\p{Emoji}/u) && (icon.startsWith("assets/") || icon.startsWith("data:"));
  const [imgSrc, setImgSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!isImage || !icon) { setImgSrc(null); return; }
    if (icon.startsWith("data:")) { setImgSrc(icon); return; }
    commands.readAsset(icon).then(setImgSrc).catch(() => setImgSrc(null));
  }, [icon, isImage]);

  return (
    <div className={`${styles.iconBtnGroup} ${!icon ? styles.iconBtnGroupEmpty : ""}`}>
      <button
        className={`${styles.iconBtn} ${!icon ? styles.iconBtnEmpty : ""}`}
        onClick={onEmojiClick}
        title={icon ? "Change icon" : "Add icon"}
      >
        {isImage && imgSrc
          ? <img src={imgSrc} alt="icon" className={styles.iconImage} />
          : icon
            ? <span className={styles.iconEmoji}>{icon}</span>
            : <span className={styles.iconPlaceholder}><PlusIcon size={20} /></span>}
      </button>
    </div>
  );
}
