// ── Home: what the start page lists ──────────────────────────────────────────
// Kept clear of React so the choices (which databases, what "jump back in"
// means on a first launch) are tested on their own (home.test.ts).

import { collectionOfIndex, rowCollection } from "./paths.ts";

interface Entry {
  path: string;
  title: string;
  note_type: string | null;
  modified: number;
  parent: string | null;
}

export interface HomeDatabase<T extends Entry> {
  note: T;
  /** Rows in the collection itself. */
  rows: number;
  /** Databases nested under it (`parent: <name>`), e.g. Budget's Accounts. */
  children: number;
}

/** Every top-level database page — a pack's dashboard is a database page with
 *  nothing above it — alphabetically, each with what it holds. All of them:
 *  the home page is where you find a database, so it never drops one. */
export function homeDatabases<T extends Entry>(notes: T[]): HomeDatabase<T>[] {
  const rows = new Map<string, number>();
  const children = new Map<string, number>();
  for (const n of notes) {
    const c = rowCollection(n.path);
    if (c) rows.set(c, (rows.get(c) ?? 0) + 1);
    if (n.note_type === "database" && n.parent && collectionOfIndex(n.path)) {
      children.set(n.parent, (children.get(n.parent) ?? 0) + 1);
    }
  }
  return notes
    .filter((n) => n.note_type === "database" && !n.parent && collectionOfIndex(n.path))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((note) => {
      const name = collectionOfIndex(note.path)!;
      return { note, rows: rows.get(name) ?? 0, children: children.get(name) ?? 0 };
    });
}

/** "12 rows", "3 databases · 12 rows", "Empty". `short` is for a phone's
 *  half-width card, where the long form is cut off mid-word: one count,
 *  spelled out — the rows when there are any, else "3 databases". */
export function databaseSummary(d: { rows: number; children: number }, style: "long" | "short" = "long"): string {
  const rows = d.rows ? `${d.rows} row${d.rows === 1 ? "" : "s"}` : "";
  const dbs = d.children ? `${d.children} database${d.children === 1 ? "" : "s"}` : "";
  if (style === "short") return rows || dbs || "Empty";
  return [dbs, rows || (dbs ? "" : "Empty")].filter(Boolean).join(" · ");
}

/** A page that was started and never named — nothing to jump back to. */
function isUnnamed(n: Entry): boolean {
  const t = n.title.trim().toLowerCase();
  return t === "" || t === "untitled";
}

/** "Jump back in": the notes you opened last; on a first launch, before
 *  there are any, the notes changed most recently. Pages only — not rows,
 *  database pages or templates, which have their own homes — and never an
 *  untitled page. */
export function jumpBackIn<T extends Entry>(notes: T[], recent: string[], exclude: string[], limit = 6): T[] {
  const skip = new Set(exclude);
  for (const n of notes) if (isUnnamed(n)) skip.add(n.path);
  const isPage = (n: T) => !n.path.startsWith("templates/") && !n.path.startsWith("collections/");
  const byPath = new Map(notes.map((n) => [n.path, n]));
  const opened = recent.map((p) => byPath.get(p)).filter((n): n is T => !!n && !skip.has(n.path));
  if (opened.length) return opened.slice(0, limit);
  return notes
    .filter((n) => isPage(n) && !skip.has(n.path))
    .sort((a, b) => b.modified - a.modified)
    .slice(0, limit);
}

/** "Good morning" and friends, by the local hour. */
export function greeting(hour: number): string {
  if (hour < 5) return "Good evening";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

import type { BriefItem, exposure } from "./brief";

/** Keep today's first deadline or the user's explicit focus. Reserve space
 * for late work before tomorrow's tasks. Expand either group in place. */
export function homeAgenda(shown: ReturnType<typeof exposure>, today: string, focus?: string) {
  const late = [...shown.overdue].sort((a,b) => a.priority-b.priority);
  const due = shown.imminent.filter(i=>i.date===today);
  const tomorrow = shown.imminent.slice(due.length);
  const pinned=shown.cards.find(i=>(i.thread??i.id)===focus);
  const first = pinned ?? due[0] ?? late[0] ?? tomorrow[0] ?? shown.cards[0];
  const rest = (items:BriefItem[])=>items.filter(i=>i!==first);
  const todayRows=rest(due);
  const lateRows=rest(late);
  const upcoming=rest(tomorrow);
  const roomForLate=late.includes(first)?0:1;
  const lateCount=Math.min(roomForLate,lateRows.length);
  const dueCount=Math.min(2-lateCount,todayRows.length);
  const nextCount=Math.max(0,2-dueCount-lateCount);
  return {first,groups:[
    {label:"due today",items:todayRows,count:dueCount},
    {label:"overdue",items:lateRows,count:lateCount},
    {label:"due tomorrow",items:upcoming,count:nextCount},
  ]};
}
