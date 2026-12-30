// The calendar of the whole vault (Shell/VaultCalendarView.tsx): which days a
// month's grid shows, where a key takes the chosen day, how a day's things
// are grouped, what fits in a cell and what each thing is called there. The
// host says what is on each day (`commands.readCalendar`); nothing here reads
// the vault. Pure (dates are YYYY-MM-DD text, the locale can be passed in),
// so it is tested without a DOM (vaultCalendar.test.ts).

import type { CalendarDay, CalendarItem } from "./commands";
import { friendlyDate, friendlyDateValue, type DateOptions } from "./displayDate.ts";

// ── Days and months ──────────────────────────────────────────────────────────

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, "0");

/** A local date as `YYYY-MM-DD`: the 27th is the 27th wherever you are. */
export function isoDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `YYYY-MM-DD` as a local date, or null when it is not a real day. */
export function parseDay(text: string): Date | null {
  const m = text.match(DAY_RE);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? date : null;
}

/** The day `n` days after `day` (before it, for a negative `n`). */
export function addDays(day: string, n: number): string {
  const date = parseDay(day);
  if (!date) return day;
  date.setDate(date.getDate() + n);
  return isoDay(date);
}

/** The month a day is in: `2026-12-27` → `2026-12`. */
export function monthOf(day: string): string {
  return day.slice(0, 7);
}

/** The month `n` months after `month` (`YYYY-MM`). */
export function addMonths(month: string, n: number): string {
  const m = month.match(MONTH_RE);
  if (!m) return month;
  const date = new Date(Number(m[1]), Number(m[2]) - 1 + n, 1);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

/** A month's first day as a local date, for naming it. */
export function monthDate(month: string): Date {
  return parseDay(`${month}-01`) ?? new Date(NaN);
}

/** How many days a month has. */
export function daysInMonth(month: string): number {
  const m = month.match(MONTH_RE);
  return m ? new Date(Number(m[1]), Number(m[2]), 0).getDate() : 0;
}

/** The same day of another month, or that month's last day when it is
 *  shorter: the 31st of January turned to February is the 28th. */
export function sameDayIn(month: string, day: string): string {
  const n = Math.min(Number(day.slice(8, 10)) || 1, daysInMonth(month) || 1);
  return `${month}-${pad(n)}`;
}

/** The Monday on or before a day. A week starts on Monday everywhere in the
 *  app (a collection's calendar, the trackers), so it does here. */
export function weekStart(day: string): string {
  const date = parseDay(day);
  return date ? addDays(day, -((date.getDay() + 6) % 7)) : day;
}

export interface GridDay {
  /** `YYYY-MM-DD` */
  date: string;
  /** The day of the month, 1 to 31. */
  day: number;
  /** False for the days of the months before and after that fill the first
   *  and last weeks. */
  inMonth: boolean;
}

/** The weeks a month's grid shows: every week that touches the month, Monday
 *  first, seven days each — four, five or six rows. */
export function monthGrid(month: string): GridDay[][] {
  const count = daysInMonth(month);
  if (!count) return [];
  const last = `${month}-${pad(count)}`;
  const weeks: GridDay[][] = [];
  for (let start = weekStart(`${month}-01`); start <= last; start = addDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => {
      const date = addDays(start, i);
      return { date, day: Number(date.slice(8, 10)), inMonth: monthOf(date) === month };
    }));
  }
  return weeks;
}

/** The first and last day a grid shows: what is asked of the host. */
export function gridSpan(weeks: GridDay[][]): { from: string; to: string } | null {
  const first = weeks[0]?.[0];
  const last = weeks[weeks.length - 1]?.[6];
  return first && last ? { from: first.date, to: last.date } : null;
}

/** Where a key takes the chosen day, or null when the key is not one of the
 *  grid's: arrows (and h j k l, as in the data table) by a day or a week,
 *  Home and End to the ends of the week, Page Up and Page Down to the same
 *  day a month away. */
export function moveDay(day: string, key: string): string | null {
  switch (key) {
    case "ArrowLeft": case "h": return addDays(day, -1);
    case "ArrowRight": case "l": return addDays(day, 1);
    case "ArrowUp": case "k": return addDays(day, -7);
    case "ArrowDown": case "j": return addDays(day, 7);
    case "Home": return weekStart(day);
    case "End": return addDays(weekStart(day), 6);
    case "PageUp": return sameDayIn(addMonths(monthOf(day), -1), day);
    case "PageDown": return sameDayIn(addMonths(monthOf(day), 1), day);
    default: return null;
  }
}

// ── What is on a day ─────────────────────────────────────────────────────────

/** Each listed day's things, by date. */
export function byDate(days: CalendarDay[]): Map<string, CalendarItem[]> {
  return new Map(days.map((d) => [d.date, d.items]));
}

/** What tells one group from another: the journal is one group wherever its
 *  notes are kept, a collection is its folder (two may share a title), and
 *  the rest go by kind and name. */
export function groupKey(item: Pick<CalendarItem, "kind" | "collection" | "group">): string {
  if (item.kind === "journal") return "journal";
  if (item.collection) return `collection:${item.collection}`;
  return `${item.kind}:${item.group}`;
}

/** One thing across the days it is on: the same note or task. */
function thingKey(item: CalendarItem): string {
  return `${item.path}\n${item.title}`;
}

export interface DayGroup {
  key: string;
  /** The name a person reads: a collection's title, "Journal", "Notes", "Tasks". */
  group: string;
  kind: CalendarItem["kind"];
  collection: string | null;
  items: CalendarItem[];
}

/** A day's things under what each is filed under, groups and items in the
 *  order the host sent them: the journal, collections by title, loose notes,
 *  then tasks. */
export function groupDay(items: CalendarItem[]): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  for (const item of items) {
    const key = groupKey(item);
    let g = groups.get(key);
    if (!g) {
      g = { key, group: item.group, kind: item.kind, collection: item.collection, items: [] };
      groups.set(key, g);
    }
    g.items.push(item);
  }
  return [...groups.values()];
}

const KIND_RANK: Record<string, number> = { journal: 0, row: 1, note: 2, task: 3 };

export interface LegendGroup extends Omit<DayGroup, "items"> {
  /** How many different things of this group the days hold: a note that is
   *  on five days is one. */
  count: number;
}

/** Every group that has something on the given days, in the order a day
 *  lists them. */
export function legend(days: CalendarDay[]): LegendGroup[] {
  const groups = new Map<string, LegendGroup & { seen: Set<string> }>();
  for (const day of days) {
    for (const item of day.items) {
      const key = groupKey(item);
      let g = groups.get(key);
      if (!g) {
        g = { key, group: item.group, kind: item.kind, collection: item.collection, count: 0, seen: new Set() };
        groups.set(key, g);
      }
      g.seen.add(thingKey(item));
    }
  }
  return [...groups.values()]
    .map(({ seen, ...g }) => ({ ...g, count: seen.size }))
    .sort((a, b) => (KIND_RANK[a.kind] ?? 9) - (KIND_RANK[b.kind] ?? 9) || a.group.localeCompare(b.group) || a.key.localeCompare(b.key));
}

/** The days with the hidden groups' things taken out; a day left with
 *  nothing is dropped, as the host drops it. */
export function withoutGroups(days: CalendarDay[], hidden: ReadonlySet<string>): CalendarDay[] {
  if (!hidden.size) return days;
  return days
    .map((d) => ({ date: d.date, items: d.items.filter((i) => !hidden.has(groupKey(i))) }))
    .filter((d) => d.items.length > 0);
}

/** What a month holds, in two numbers: how many different things, on how
 *  many of its days. The grid's days from the neighbouring months are not
 *  counted. */
export function monthSummary(days: CalendarDay[], month: string): { things: number; days: number } {
  const things = new Set<string>();
  let count = 0;
  for (const day of days) {
    if (monthOf(day.date) !== month || !day.items.length) continue;
    count += 1;
    for (const item of day.items) things.add(thingKey(item));
  }
  return { things: things.size, days: count };
}

/** How many of one group a day's list shows before the rest are asked for. */
export const GROUP_FOLD = 5;

/** How many of a group of `count` are showing. A group one over the fold is
 *  shown whole: the line that asks for the last one would take its place. */
export function showingOf(count: number, opened: boolean): number {
  return opened || count <= GROUP_FOLD + 1 ? count : GROUP_FOLD;
}

/** "12 things on 9 days", in the singular where it is one. */
export function summaryText(summary: { things: number; days: number }): string {
  const { things, days } = summary;
  return `${things} ${things === 1 ? "thing" : "things"} on ${days} ${days === 1 ? "day" : "days"}`;
}

// ── A cell ───────────────────────────────────────────────────────────────────

/** The sizes a cell is drawn in, in px: the row of the day's number, one
 *  line of the list (its gap included), and the space under the last line.
 *  The stylesheet draws to the same numbers. */
export const CELL = { head: 28, line: 21, foot: 4, minHeight: 100, minWidthForTitles: 84 } as const;

/** How many lines of things a cell of this height has room for. */
export function linesThatFit(cellHeight: number): number {
  const height = Math.max(cellHeight, CELL.minHeight);
  return Math.max(0, Math.floor((height - CELL.head - CELL.foot) / CELL.line));
}

/** A day's things in the order a cell lists them: a range first (the
 *  earliest, then the longest), so one that runs across a week sits on the
 *  same line in each of its days; then the host's order. */
export function cellOrder(items: CalendarItem[]): CalendarItem[] {
  const ranged = items.filter((i) => i.start && i.end);
  const rest = items.filter((i) => !(i.start && i.end));
  ranged.sort((a, b) => a.start!.localeCompare(b.start!) || b.end!.localeCompare(a.end!) || a.path.localeCompare(b.path));
  return [...ranged, ...rest];
}

/** What a cell with room for `lines` lines shows: every thing when they fit;
 *  otherwise as many as leave the last line for "+N more". */
export function cellFit(items: CalendarItem[], lines: number): { shown: CalendarItem[]; more: number } {
  if (items.length <= lines) return { shown: items, more: 0 };
  const shown = items.slice(0, Math.max(lines - 1, 0));
  return { shown, more: items.length - shown.length };
}

/** For a range on one of its days: whether it began before this day and
 *  whether it goes on after it. Null for a thing on a single day. */
export function rangeEdges(item: CalendarItem, day: string): { before: boolean; after: boolean } | null {
  if (!item.start || !item.end) return null;
  return { before: item.start < day, after: item.end > day };
}

// ── What a thing is called ───────────────────────────────────────────────────

/** The day a title names when the title is nothing but a date
 *  (`2026-12-27`): a tracker's rows and the journal's notes are titled so. */
export function titleDay(title: string): string | null {
  const text = title.trim();
  return parseDay(text) ? text : null;
}

const NOUN: Record<CalendarItem["kind"], string> = { row: "entry", journal: "note", note: "note", task: "task" };

/** What a thing is called inside a day's cell. A title that is only that
 *  day's date says nothing there, so such a thing goes by what it is filed
 *  under ("Muscle Tracker", "Journal"); titled for another day, it says
 *  which ("Muscle Tracker · 20 Dec"). Anything else keeps its title. */
export function cellName(item: CalendarItem, day: string, opts: DateOptions = {}): string {
  const named = titleDay(item.title);
  if (!named) return item.title;
  return named === day ? item.group : `${item.group} · ${friendlyDate(named, opts)}`;
}

/** What a thing is called in the day's list, under its group's heading: the
 *  heading already says "Muscle Tracker", so a row titled for the day is
 *  "This day's entry", and one titled for another day "Entry for 20 Dec". */
export function listName(item: CalendarItem, day: string, opts: DateOptions = {}): string {
  const named = titleDay(item.title);
  if (!named) return item.title;
  const noun = NOUN[item.kind] ?? "entry";
  if (named === day) return `This day's ${noun}`;
  return `${noun.charAt(0).toUpperCase()}${noun.slice(1)} for ${friendlyDate(named, opts)}`;
}

/** Why a thing is on its day, as one line: its labels, and for a range the
 *  days it runs ("Stay · 26 Dec → 2 Jan"). */
export function whyText(item: CalendarItem, opts: DateOptions = {}): string {
  const labels = item.labels.join(" · ");
  const span = item.start && item.end ? friendlyDateValue({ start: item.start, end: item.end }, opts) : null;
  return span ? `${labels} · ${span}` : labels;
}

// ── A group's colour ─────────────────────────────────────────────────────────

/** The `--chart-N` tokens a collection may take, far apart in this order.
 *  Blue is left to the journal (it takes the accent), orange to tasks, the
 *  grey to loose notes, and red reads as "something is wrong". */
export const COLLECTION_HUES = [5, 3, 8, 7, 6, 12, 9, 11] as const;

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** A group's colour, as a CSS value. The journal, loose notes and tasks have
 *  their own; a collection takes a hue by its place among the vault's
 *  collections (`collections`: their folder names, sorted), so no two share
 *  one until the hues run out and a collection keeps its colour from month
 *  to month. One the list does not know takes a hue from its name. */
export function groupColor(group: Pick<CalendarItem, "kind" | "collection" | "group">, collections: readonly string[]): string {
  if (group.kind === "journal") return "var(--accent)";
  if (group.collection) {
    const at = collections.indexOf(group.collection);
    const n = at >= 0 ? at : fnv1a(group.collection);
    return `var(--chart-${COLLECTION_HUES[n % COLLECTION_HUES.length]})`;
  }
  return group.kind === "task" ? "var(--chart-2)" : "var(--chart-10)";
}
