// A task's day: how it is written in the file, and how it reads on the page.
//
// In the file a task is a checklist line that ends with its day, and with
// the day it was finished once it is: `- [ ] Call mum @due(2026-12-22)`,
// `- [x] Call mum @due(2026-12-22) @completed(2026-12-23)`. That text is what
// the briefing reads (crates/cortex-core/src/intelligence.rs): the marker
// follows whitespace and is the last thing on the line, `@completed(…)`
// alone coming after it. Nothing here changes that format: the editor draws
// a chip over the marker and writes it through `dueEdit`, so the day is
// chosen on a calendar and the line stays as the briefing expects it.
//
// Pure — the line is the text after the checkbox, and "today" can be passed
// in — so it is tested without a DOM (dueDate.test.ts).

import { day as dayOf } from "./brief.ts";
import { friendlyDate, parseIsoDate, type DateOptions } from "./displayDate.ts";

const COMPLETED_RE = /(\s+)@completed\((\d{4}-\d{2}-\d{2})\)\s*$/;
const DUE_RE = /(\s+)@due\((\d{4}-\d{2}-\d{2})\)\s*$/;
/** Anything written as a due marker, whole or half-typed: `@due`, `@due(`,
 *  `@due(2026-12`, `@due(2026-12-22)`. It opens the text or follows
 *  whitespace, and nothing is glued on after it — `me@due.example` is an
 *  address and `@duet` a name. */
const ANY_DUE_RE = /(^|\s+)@due(?:\([\d-]*\)?)?(?=\s|$)/g;
/** The same, at the caret: what is being typed is a due marker so far. */
const TYPING_RE = /(?:^|\s)@due(?:\([\d-]*)?$/;

/** `2026-12-22`, and a day the calendar has: 2026-02-31 is not one. */
export function isDay(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && parseIsoDate(text) !== null;
}

export interface TaskDays {
  /** Where the task's words end. From here to the end of the line is the
   *  markers and the space before them; the line's length when it has none. */
  wordsEnd: number;
  /** Where the markers start: the one space the first of them needs before
   *  it. Any more space than that is the words' own — a space just typed
   *  after them, with the next word still to come — so it is this, not
   *  `wordsEnd`, that the editor hides from. The line's length when there
   *  are no markers. */
  markersAt: number;
  due: string | null;
  completed: string | null;
}

/** The days a task line ends with, read the way the briefing reads them. */
export function taskDays(line: string): TaskDays {
  let words = line;
  let markersAt = line.length;
  let completed: string | null = null;
  const c = words.match(COMPLETED_RE);
  if (c && isDay(c[2])) {
    completed = c[2];
    words = words.slice(0, c.index);
    markersAt = c.index! + c[1].length - 1;
  }
  let due: string | null = null;
  const d = words.match(DUE_RE);
  if (d && isDay(d[2])) {
    due = d[2];
    words = words.slice(0, d.index);
    markersAt = d.index! + d[1].length - 1;
  }
  return { wordsEnd: due || completed ? words.length : line.length, markersAt, due, completed };
}

/** A change to a line, in the line's own offsets: ranges to take out, and one
 *  piece of text to put in. The editor applies it to its document (the
 *  insertion first, then the ranges from the last backwards, so no offset
 *  moves under it); `setDue` applies it to a string. */
export interface DueEdit {
  remove: [number, number][];
  insert: { at: number; text: string } | null;
}

/** What giving a task `day` — or no day, for null — does to its line. Every
 *  due marker already there goes, half-typed ones and one stranded mid-line
 *  included, and the new one lands after the words, before `@completed(…)`.
 *  A day that does not exist changes nothing. */
export function dueEdit(line: string, day: string | null): DueEdit {
  const none: DueEdit = { remove: [], insert: null };
  if (day !== null && !isDay(day)) return none;
  const c = line.match(COMPLETED_RE);
  const tail = c && isDay(c[2]) ? c.index! : line.length;
  const head = line.slice(0, tail);
  const remove: [number, number][] = [];
  for (const m of head.matchAll(ANY_DUE_RE)) {
    let to = m.index + m[0].length;
    // A marker that opens the line takes the space after it instead.
    if (m.index === 0) while (to < head.length && /\s/.test(head[to])) to++;
    remove.push([m.index, to]);
  }
  if (day === null && remove.length === 0) return none;
  // No space is left hanging where the words now end.
  let end = tail;
  for (;;) {
    const gone = remove.find(([, to]) => to === end);
    if (gone) end = gone[0];
    else if (end > 0 && /\s/.test(head[end - 1])) remove.push([--end, end + 1]);
    else break;
  }
  return { remove: merge(remove), insert: day === null ? null : { at: tail, text: ` @due(${day})` } };
}

/** Ranges in order, touching ones joined. */
function merge(ranges: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** The line with `day` as its due day, or with none for null. */
export function setDue(line: string, day: string | null): string {
  const { remove, insert } = dueEdit(line, day);
  let out = line;
  if (insert) out = out.slice(0, insert.at) + insert.text + out.slice(insert.at);
  for (let i = remove.length - 1; i >= 0; i--) out = out.slice(0, remove[i][0]) + out.slice(remove[i][1]);
  return out;
}

/** Where the due marker being typed at the caret starts — its `@` — when
 *  the text up to the caret ends in one (`… @due`, `… @due(2026-`); else -1. */
export function typingDueStart(textBeforeCaret: string): number {
  const m = textBeforeCaret.match(TYPING_RE);
  return m ? m.index! + m[0].indexOf("@") : -1;
}

/** Is the text up to the caret a due marker being typed? */
export function typingDue(textBeforeCaret: string): boolean {
  return typingDueStart(textBeforeCaret) !== -1;
}

/** A due day as a chip says it: "Today", "Tomorrow", "Yesterday", else the
 *  app's short date ("22 Dec"). */
export function dueLabel(day: string, opts: DateOptions = {}): string {
  const now = opts.now ?? new Date();
  if (day === dayOf(now)) return "Today";
  if (day === dayOf(now, 1)) return "Tomorrow";
  if (day === dayOf(now, -1)) return "Yesterday";
  return friendlyDate(day, opts);
}

/** Has the day passed? Today is not late. */
export function isLate(day: string, now: Date = new Date()): boolean {
  return day < dayOf(now);
}
