// ── Search results: ranking and match ranges ─────────────────────────────────
//
// Shared by every list that answers a typed query — the quick switcher, the
// command palette, the sidebar search and the tag page — so a note ranks and
// highlights the same way wherever it is found.

import { displayTitle } from "./fileTree.ts";

/** Lower is better. A title that starts with the query beats one that merely
 *  contains it, and any title hit beats a note found by its tag or path. */
export const Tier = {
  Exact: 0,
  Prefix: 1,
  WordPrefix: 2,
  Substring: 3,
  Tag: 4,
  Path: 5,
  Extra: 6,
} as const;
export type Tier = (typeof Tier)[keyof typeof Tier];

export type Range = [start: number, end: number];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** How `text` matches `query` (case-insensitive), or null when it doesn't. */
export function textTier(text: string, query: string): Tier | null {
  const t = text.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return null;
  if (t === q) return Tier.Exact;
  if (t.startsWith(q)) return Tier.Prefix;
  if (new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(q)}`, "u").test(t)) return Tier.WordPrefix;
  if (t.includes(q)) return Tier.Substring;
  return null;
}

/** Where to highlight `query` in `text`: the first match at a word start,
 *  else the first match anywhere. */
export function matchRange(text: string, query: string): Range | null {
  const q = query.trim();
  if (!q) return null;
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])(${escapeRegExp(q)})`, "iu").exec(text);
  if (word) {
    const start = word.index + word[1].length;
    return [start, start + q.length];
  }
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? null : [i, i + q.length];
}

export interface Ranked<T> {
  item: T;
  tier: Tier;
  /** For a tag hit: the tag that matched, so the row can say why it is here. */
  tag?: string;
}

/** Notes matching `query` by title, then tag, then path — best first, and in
 *  the given order within a tier (callers pass recency or modified order). */
export function rankNotes<T extends { title: string; path: string; tags: string[] }>(
  notes: T[],
  query: string,
): Ranked<T>[] {
  const q = query.trim().toLowerCase();
  if (!q) return notes.map((item) => ({ item, tier: Tier.Exact }));
  const out: Ranked<T>[] = [];
  for (const item of notes) {
    const title = textTier(item.title, q);
    if (title !== null) { out.push({ item, tier: title }); continue; }
    const tag = item.tags.find((t) => t.toLowerCase().includes(q));
    if (tag) { out.push({ item, tier: Tier.Tag, tag }); continue; }
    if (item.path.toLowerCase().includes(q)) out.push({ item, tier: Tier.Path });
  }
  return stableByTier(out);
}

/** Items matching by a label (ranked like a title) or, below every label hit,
 *  by extra text such as a description. */
export function rankByLabel<T>(
  items: T[],
  query: string,
  label: (item: T) => string,
  extra?: (item: T) => string | undefined,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const out: Ranked<T>[] = [];
  for (const item of items) {
    const tier = textTier(label(item), q);
    if (tier !== null) out.push({ item, tier });
    else if (extra?.(item)?.toLowerCase().includes(q)) out.push({ item, tier: Tier.Extra });
  }
  return stableByTier(out).map((r) => r.item);
}

function stableByTier<T>(ranked: Ranked<T>[]): Ranked<T>[] {
  return ranked
    .map((r, i) => [r, i] as const)
    .sort((a, b) => a[0].tier - b[0].tier || a[1] - b[1])
    .map(([r]) => r);
}

/** Why a note is in a result list: its title, a tag, its path, or a word in
 *  its body (the full-text index). The groups always come in this order. */
export type MatchGroup = "title" | "tag" | "path" | "body";

export const GROUP_LABEL: Record<MatchGroup, string> = {
  title: "Titles",
  tag: "Tags",
  path: "Folders",
  body: "In the text",
};

export interface GroupedResult<T> {
  item: T;
  group: MatchGroup;
  tag?: string;
}

function groupOf(tier: Tier): MatchGroup {
  return tier === Tier.Tag ? "tag" : tier === Tier.Path ? "path" : "title";
}

/** One ordered list from the instant ranking (title, tag, path) and the
 *  full-text hits after it: a note already found by name is not repeated as
 *  a body hit, and at most `bodyMax` body hits follow. */
export function mergeResults<T extends { path: string }>(ranked: Ranked<T>[], body: T[], bodyMax = 20): GroupedResult<T>[] {
  const out: GroupedResult<T>[] = ranked.map((r) => ({ item: r.item, group: groupOf(r.tier), tag: r.tag }));
  const seen = new Set(out.map((r) => r.item.path));
  for (const hit of body) {
    if (out.length - ranked.length >= bodyMax) break;
    if (seen.has(hit.path)) continue;
    seen.add(hit.path);
    out.push({ item: hit, group: "body" });
  }
  return out;
}

/** The section label to draw before row `i`, when the list mixes groups:
 *  the first row of each group gets its group's name. A list from one group
 *  needs no labels. The tag group lists notes, not tags, so it says which
 *  tag they carry ("Tagged #tour") when they share one. */
export function groupHeading<T>(rows: GroupedResult<T>[], i: number): string | null {
  if (!rows.length || rows.every((r) => r.group === rows[0].group)) return null;
  if (i !== 0 && rows[i - 1].group === rows[i].group) return null;
  if (rows[i].group === "tag") {
    const tag = sharedTag(rows);
    return tag ? `Tagged #${tag}` : "Tagged";
  }
  return GROUP_LABEL[rows[i].group];
}

/** The one tag every tag-group row matched, or null when they differ. */
export function sharedTag<T>(rows: GroupedResult<T>[]): string | null {
  const tags = new Set(rows.filter((r) => r.group === "tag").map((r) => r.tag));
  return tags.size === 1 ? ([...tags][0] ?? null) : null;
}

/** Rows' folders for the right-hand hint, blank where every row of a group
 *  lives in the same folder: the same word down a whole section says
 *  nothing (seven "tour"s under seven "Tour: …" titles). */
export function folderHints<T extends { path: string }>(rows: GroupedResult<T>[]): string[] {
  const folders = rows.map((r) => folderLabel(r.item.path));
  return rows.map((r, i) => {
    const peers = rows.flatMap((p, j) => (p.group === r.group ? [folders[j]] : []));
    return peers.length > 1 && peers.every((f) => f === folders[i]) ? "" : folders[i];
  });
}

/** A note's folder for a result's second line: `notes/tour/x.md` → `tour`,
 *  `collections/books/y.md` → `books`. The top-level `notes/` says nothing. */
export function folderLabel(path: string): string {
  const parts = path.split("/").slice(0, -1);
  if (parts[0] === "notes") parts.shift();
  return parts.join(" / ");
}

// ── What a list calls a note ─────────────────────────────────────────────────

/** Templates are the vault's moulds, not its notes: lists that answer a query
 *  leave them out unless the query asks for them by path. */
export function isTemplatePath(path: string): boolean {
  return path.startsWith("templates/");
}

/** Whether a query reaches into templates/ — typed as a path ("templates/",
 *  "path:templates"). */
export function wantsTemplates(query: string): boolean {
  return /(^|\s)templates\/|path:templates\b/i.test(query);
}

/** `notes` without templates, unless `query` asks for them. */
export function withoutTemplates<T extends { path: string }>(notes: T[], query = ""): T[] {
  return wantsTemplates(query) ? notes : notes.filter((n) => !isTemplatePath(n.path));
}

function fileStem(path: string): string {
  return path.split("/").pop()?.replace(/\.md$/i, "") ?? path;
}

/** A file name as words: `daily-with-habits` → "Daily with habits",
 *  `AGENTS` → "Agents". */
function stemWords(stem: string): string {
  const words = stem.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return "Untitled";
  const cased = words === words.toUpperCase() ? words.toLowerCase() : words;
  return cased.charAt(0).toUpperCase() + cased.slice(1);
}

/** A template file's name in a list: the title of its note when the index
 *  has one that is a name, else its file name as words — never the raw slug
 *  (`daily-with-habits.md` → "Daily with habits"). */
export function templateName(file: string, notes: { title: string; path: string }[]): string {
  const note = notes.find((n) => n.path === `templates/${file}`);
  return note ? noteName(note) : stemWords(fileStem(file));
}

/** The name a note goes by in a list. Its title, unless the title is not a
 *  name: a template's `{{title}}` placeholder, or a bare file name shouted in
 *  capitals (`AGENTS.md`, `VAULT.md` have no title, so the index falls back to
 *  the stem) — those read as words from the file name instead. */
export function noteName(note: { title: string; path: string }): string {
  const title = (note.title ?? "").trim();
  if (title.includes("{{")) return stemWords(fileStem(note.path));
  const stem = fileStem(note.path);
  if (title === stem && /\p{L}/u.test(stem) && stem === stem.toUpperCase()) return stemWords(stem);
  return displayTitle(note);
}

// ── Commands, grouped ────────────────────────────────────────────────────────

/** The command palette's sections, in the order they are listed when
 *  nothing is typed (a query ranks across them instead). */
export const COMMAND_GROUPS = ["On this page", "Create", "Templates", "Go to", "View", "This note", "Vault"] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

const COMMAND_GROUP_OF: Record<string, CommandGroup> = {
  "new-note": "Create", today: "Create", capture: "Create", "new-database": "Create", "log-today": "Create",
  graph: "Go to", "local-graph": "Go to", calendar: "Go to", "recent-notes": "Go to", "find-in-note": "Go to", marketplace: "Go to",
  settings: "Go to", "shortcut-help": "Go to", "focus-sidebar": "Go to",
  "toggle-sidebar": "View", "toggle-properties": "View", "toggle-outline": "View", "toggle-comments": "View",
  "toggle-terminal": "View", "monk-mode": "View", "toggle-theme": "View", "toggle-full-width": "View",
  comment: "This note", "toggle-public": "This note",
  sync: "Vault", import: "Vault", publish: "Vault", "check-updates": "Vault",
};

/** Which section a palette command belongs to, by its id: the open page's
 *  buttons first, new-from-template under its own heading after Create,
 *  anything unknown last. */
export function commandGroup(id: string): CommandGroup {
  if (id.startsWith("button:")) return "On this page";
  if (id.startsWith("tpl:")) return "Templates";
  return COMMAND_GROUP_OF[id] ?? "Vault";
}

/** `items` in section order, keeping their order within a section. */
export function byCommandGroup<T extends { id: string }>(items: T[]): T[] {
  const rank = (t: T) => COMMAND_GROUPS.indexOf(commandGroup(t.id));
  return items.map((t, i) => [t, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([t]) => t);
}
