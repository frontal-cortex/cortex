import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { dueEdit, dueLabel, isLate, taskDays, typingDue, typingDueStart, type TaskDays } from "./dueDate";
import { friendlyDate } from "./displayDate";

/**
 * A task's day as a chip, chosen on a calendar.
 *
 * In the file a task ends with its day — `- [ ] Call mum @due(2026-12-22)`,
 * and `@completed(2026-12-23)` after that once it is finished — and that is
 * what the briefing reads (see lib/dueDate.ts). So the document is not
 * changed at all: the marker stays the plain text it always was, and this
 * draws over it, the way lib/wikiLinkExtension.ts draws a link over
 * `[[Note]]`. What is saved is the same text as before, to the byte, because
 * nothing about the document knows a chip exists.
 *
 * - **Shown.** In a checklist item the trailing markers are hidden and a chip
 *   stands in their place: "Tomorrow", "22 Dec", in the late colour once the
 *   day has passed and the box is unticked; "Done 21 Dec" for a finished one.
 *   The chip's words are drawn by CSS from `data-label`, so the block's text
 *   content is still exactly its Markdown (the shell finds a task's line by
 *   it — `scrollToPassage`).
 * - **Changed.** A click on the chip (or Enter on it: → from the end of the
 *   task's words reaches it) asks the host for the calendar; `setBlockDue`
 *   writes the choice.
 * - **Added.** Typing `@due` in a checklist item or a paragraph asks for the
 *   same calendar, and a paragraph given a day becomes a checklist item.
 *
 * The marker has to stay last on its line, so the caret is kept out of it:
 * a caret that lands in or after the hidden text is put back where the words
 * end, and typing there goes before the marker. Enter there starts the next
 * task, and the marker stays on the task it dates.
 *
 * Keys are answered from the editor's own props (`dueKeyDown`), not from this
 * plugin: BlockNote's blocks bind Enter and Tab for list items in plugins
 * that are asked before any added here.
 */

/** The blocks a day can be given to: a task, or a line about to become one. */
const DUE_BLOCKS = new Set(["checkListItem", "paragraph"]);
/** Stands in for anything in a line that is not text (inline math, an image),
 *  so a character in the line is a position in the document. */
const LEAF = "\uFFFC";

export interface DueDateHandle {
  /** Set from the component side, read at the moment of use. */
  callbacks: { current: {
    /** A chip was clicked, or Enter pressed on it. */
    onChip: (blockId: string) => void;
    /** `@due` is being typed in this block — or, for null, no longer is. */
    onTyping: (blockId: string | null) => void;
    /** A key pressed while `@due` is being typed; true when the calendar took it. */
    onTypingKey: (key: string) => boolean;
  } };
  /** The day a box ticked in this sitting will be saved as finished, "" for
   *  one unticked; undefined when it has not been touched (see `stampBlocks`
   *  in lib/brief.ts: the stamp is written on save, not into the document). */
  completed: (blockId: string) => string | undefined;
}

const KEY = new PluginKey<string | null>("dueDate");

/** A block's inline content as one line, a character per document position;
 *  null when that cannot be had (an inline node with content of its own). */
function lineOf(content: PMNode): string | null {
  let flat = true;
  content.forEach((child) => { if (!child.isText && !child.isLeaf) flat = false; });
  if (!flat) return null;
  return content.textBetween(0, content.content.size, undefined, (leaf) => (leaf.type.name === "hardBreak" ? "\n" : LEAF));
}

/** A checklist item's line and the days it ends with — none, when the item
 *  runs over a line break (the briefing reads the first line only) or the
 *  marker is written as code, which is showing the syntax. */
function taskLine(content: PMNode): ({ line: string } & TaskDays) | null {
  if (content.type.name !== "checkListItem") return null;
  const line = lineOf(content);
  if (line === null) return null;
  const plain = { line, wordsEnd: line.length, markersAt: line.length, due: null, completed: null };
  if (line.includes("\n")) return plain;
  const days = taskDays(line);
  let code = false;
  content.nodesBetween(days.markersAt, line.length, (n) => {
    if (n.isText && n.marks.some((m) => m.type.spec.code)) code = true;
  });
  return code ? plain : { line, ...days };
}

/** The block with this id: its content node and the position before it. */
function findBlock(doc: PMNode, blockId: string): { content: PMNode; pos: number } | null {
  let found: { content: PMNode; pos: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.attrs.id === blockId && node.firstChild?.isTextblock) found = { content: node.firstChild, pos: pos + 1 };
    return !node.isTextblock;
  });
  return found;
}

/** The days a block's line ends with; null when it is not a block that takes one. */
export function blockDays(state: EditorState, blockId: string): TaskDays | null {
  const block = findBlock(state.doc, blockId);
  if (!block || !DUE_BLOCKS.has(block.content.type.name)) return null;
  const line = lineOf(block.content);
  return line === null ? null : taskDays(line);
}

/** Give a block its day (null takes the day away), in one undoable step: any
 *  marker already there goes — half-typed ones included — and the new one is
 *  written after the words as plain text, whatever the words are styled as
 *  (a bold marker would not be read). A paragraph given a day becomes a
 *  checklist item. The caret is left where the words end. */
export function setBlockDue(view: EditorView, blockId: string, day: string | null): boolean {
  const block = findBlock(view.state.doc, blockId);
  if (!block || !DUE_BLOCKS.has(block.content.type.name) || lineOf(block.content) === null) return false;
  const { schema, selection } = view.state;
  const start = block.pos + 1;
  const tr = view.state.tr;
  // What was being typed at the caret to get here goes first, even run up
  // against the next word (`@due|tomorrow`), where it would not read as a
  // marker and so would be left behind.
  if (selection.empty && selection.$head.parent === block.content) {
    const caret = selection.$head.parentOffset;
    const typed = typingDueStart(block.content.textBetween(0, caret, undefined, LEAF));
    if (typed !== -1) tr.delete(start + typed, start + caret);
  }
  const line = lineOf(tr.doc.nodeAt(block.pos)!) ?? "";
  const { remove, insert } = dueEdit(line, day);
  if (insert && block.content.type.name !== "checkListItem") tr.setNodeMarkup(block.pos, schema.nodes.checkListItem, block.content.attrs);
  // The insertion sits after every range taken out, so it goes first and the
  // ranges from the last backwards: no offset moves under what is still to do.
  if (insert) tr.insert(start + insert.at, schema.text(insert.text));
  for (let i = remove.length - 1; i >= 0; i--) tr.delete(start + remove[i][0], start + remove[i][1]);
  const after = lineOf(tr.doc.nodeAt(block.pos)!) ?? "";
  tr.setSelection(TextSelection.create(tr.doc, start + taskDays(after).markersAt));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

/** Put the caret where a block's words end, and the focus in the text. */
export function focusBlockWords(view: EditorView, blockId: string): void {
  const block = findBlock(view.state.doc, blockId);
  if (block) {
    const end = taskLine(block.content)?.markersAt ?? block.content.content.size;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, block.pos + 1 + end)));
  }
  view.focus();
}

/** The block where `@due` is being typed at the caret, if it is. */
function typingBlock(state: EditorState): string | null {
  const sel = state.selection;
  if (!(sel instanceof TextSelection) || !sel.empty) return null;
  const $head = sel.$head;
  if (!DUE_BLOCKS.has($head.parent.type.name) || $head.depth < 1) return null;
  if ($head.marks().some((m) => m.type.spec.code)) return null;
  if (!typingDue($head.parent.textBetween(0, $head.parentOffset, undefined, LEAF))) return null;
  const id = $head.node($head.depth - 1).attrs.id;
  return typeof id === "string" ? id : null;
}

/** Is a due marker being typed at the caret? The `@` mention list stands
 *  down for it (lib/wikiLinkSuggestion.ts). */
export function typingDueAt(state: EditorState): boolean {
  return typingBlock(state) !== null;
}

/** The caret to the start of whatever comes after this block's own line. */
function toNextBlock(view: EditorView, after: number): void {
  const next = Selection.findFrom(view.state.doc.resolve(after), 1, true);
  if (next) view.dispatch(view.state.tr.setSelection(next).scrollIntoView());
  view.focus();
}

/** The marker carried down by a split made where a task's words end: the
 *  line was `words␣@due(…)` with the caret between the two, and is now a
 *  task holding the words and, below it, one holding only the marker with
 *  the caret before it. The transaction that puts the marker back, or null
 *  when that is not what just happened. */
function strandedMarker(docChanged: boolean, oldState: EditorState, newState: EditorState): Transaction | null {
  if (!docChanged) return null;
  const was = oldState.selection, now = newState.selection;
  if (!(was instanceof TextSelection) || !was.empty || !(now instanceof TextSelection) || !now.empty) return null;
  const before = taskLine(was.$head.parent);
  if (!before || before.markersAt === before.line.length || was.$head.parentOffset !== before.markersAt) return null;
  const $head = now.$head;
  if ($head.parentOffset !== 0 || $head.depth < 2) return null;
  const tail = before.line.slice(before.markersAt);
  if ($head.parent.type.name !== "checkListItem" || lineOf($head.parent) !== tail) return null;
  // The task above: the one the words stayed on.
  const below = $head.before($head.depth - 1);
  const above = newState.doc.resolve(below).nodeBefore?.firstChild;
  if (!above || above.type.name !== "checkListItem" || lineOf(above) !== before.line.slice(0, before.markersAt)) return null;
  const aboveEnd = below - newState.doc.resolve(below).nodeBefore!.nodeSize + 2 + above.content.size;
  return newState.tr
    .delete($head.start(), $head.end())
    .insert(aboveEnd, newState.schema.text(tail));
}

/** The keys a task's day answers, for the editor's `handleKeyDown` prop. */
export function dueKeyDown(handle: DueDateHandle) {
  return (view: EditorView, event: KeyboardEvent): boolean => {
    // `@due` is being typed: the calendar may take the key.
    if (KEY.getState(view.state) && ["Enter", "Tab", "ArrowDown", "Escape"].includes(event.key) && !event.shiftKey) {
      if (handle.callbacks.current.onTypingKey(event.key)) { event.preventDefault(); return true; }
    }
    const sel = view.state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return false;
    const $head = sel.$head;
    const task = taskLine($head.parent);
    if (!task || task.markersAt === task.line.length || $head.parentOffset < task.markersAt) return false;
    // The caret is where the words end, with the marker hidden after it.
    if (event.key === "ArrowRight" && !event.shiftKey) {
      // → steps onto the chip, which Enter opens; with a modifier (a word, a
      // line) or past a finished task's "Done", on to the next block.
      const chip = event.metaKey || event.ctrlKey || event.altKey ? null
        : (view.nodeDOM($head.before()) as HTMLElement | null)?.querySelector?.<HTMLElement>("[data-due-chip]");
      if (chip) chip.focus(); else toNextBlock(view, $head.after());
      event.preventDefault();
      return true;
    }
    // Forward delete would eat into the marker a character at a time.
    if (event.key === "Delete") { event.preventDefault(); return true; }
    return false;
  };
}

export function dueDateExtension(handle: DueDateHandle) {
  /** The chip. It holds no text of its own (see the note at the top). */
  const chipFor = (blockId: string, kind: "due" | "done", label: string, late: boolean) => (view: EditorView, getPos: () => number | undefined): HTMLElement => {
    const el = document.createElement("span");
    el.contentEditable = "false";
    el.setAttribute("data-label", label);
    if (kind === "done") {
      el.className = "due-chip due-chip-done";
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", label);
      // Nothing to open: a click on it is a click at the end of the line.
      el.addEventListener("mousedown", (e) => { e.preventDefault(); focusBlockWords(view, blockId); });
      return el;
    }
    el.className = late ? "due-chip due-chip-late" : "due-chip";
    el.setAttribute("data-due-chip", "");
    el.setAttribute("role", "button");
    el.setAttribute("aria-haspopup", "dialog");
    el.setAttribute("aria-label", `${late ? "Was due" : "Due"} ${label}. Change the day`);
    el.title = "Change the day";
    el.tabIndex = 0;
    // The caret stays where it is: the click is the chip's, not the text's.
    el.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
    el.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); handle.callbacks.current.onChip(blockId); });
    el.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Enter" || e.key === " ") handle.callbacks.current.onChip(blockId);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "Escape") focusBlockWords(view, blockId);
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        const end = getPos();
        if (end === undefined) return;
        toNextBlock(view, view.state.doc.resolve(end).after());
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
    return el;
  };

  return Extension.create({
    name: "dueDate",

    addProseMirrorPlugins() {
      return [
        new Plugin<string | null>({
          key: KEY,

          // The block `@due` is being typed in. It starts with a keystroke —
          // a caret merely placed after an old `@due` opens nothing — and
          // lasts for as long as what is at the caret is still a marker.
          state: {
            init: () => null,
            apply(tr, prev, _old, next) {
              const now = typingBlock(next);
              return now && (prev || tr.docChanged) ? now : null;
            },
          },

          view() {
            return {
              update(view, prevState) {
                const before = KEY.getState(prevState) ?? null;
                const now = KEY.getState(view.state) ?? null;
                if (before !== now) handle.callbacks.current.onTyping(now);
              },
            };
          },

          appendTransaction(trs, oldState, newState) {
            // Enter where a task's words end splits the line at the caret, and
            // the marker — hidden just after it — goes down to the new task.
            // It dates the one it was on: it is put back, in the same step.
            const back = strandedMarker(trs.some((tr) => tr.docChanged), oldState, newState);
            if (back) return back;
            // The caret never rests in or after the hidden marker; a selection
            // being stretched across it takes it whole.
            const sel = newState.selection;
            if (!(sel instanceof TextSelection)) return null;
            const task = taskLine(sel.$head.parent);
            if (!task || task.markersAt === task.line.length) return null;
            const at = sel.$head.parentOffset;
            if (at <= task.markersAt) return null;
            const start = sel.$head.start();
            if (sel.empty) return newState.tr.setSelection(TextSelection.create(newState.doc, start + task.markersAt));
            if (at === task.line.length || trs.some((tr) => tr.docChanged)) return null;
            const forward = sel.head > oldState.selection.head;
            return newState.tr.setSelection(TextSelection.create(newState.doc, sel.anchor, start + (forward ? task.line.length : task.markersAt)));
          },

          props: {
            decorations(state) {
              const decorations: Decoration[] = [];
              const now = new Date();
              state.doc.descendants((node, pos, parent) => {
                if (!node.isTextblock) return true;
                const task = taskLine(node);
                if (!task) return false;
                const id = String(parent?.attrs.id ?? "");
                const stamped = handle.completed(id);
                const done = stamped !== undefined ? stamped || null : task.completed;
                const end = pos + 1 + task.line.length;
                if (task.markersAt < task.line.length) {
                  decorations.push(Decoration.inline(pos + 1 + task.markersAt, end, { class: "due-source" }));
                }
                const chip = done
                  ? { kind: "done" as const, label: `Done ${friendlyDate(done, { now })}`, late: false }
                  : task.due
                    ? { kind: "due" as const, label: dueLabel(task.due, { now }), late: !node.attrs.checked && isLate(task.due, now) }
                    : null;
                if (chip) {
                  decorations.push(Decoration.widget(end, chipFor(id, chip.kind, chip.label, chip.late), {
                    side: 1,
                    marks: [],
                    ignoreSelection: true,
                    stopEvent: () => true,
                    key: `due:${id}:${chip.kind}:${chip.label}:${chip.late}`,
                  }));
                }
                return false;
              });
              return DecorationSet.create(state.doc, decorations);
            },
          },
        }),
      ];
    },
  });
}
