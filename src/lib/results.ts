// ── Search results: ranking and match ranges ─────────────────────────────────
//
// Shared by every list that answers a typed query — the quick switcher, the
// command palette, the sidebar search and the tag page — so a note ranks and
// highlights the same way wherever it is found.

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

/** A note's folder for a result's second line: `notes/tour/x.md` → `tour`,
 *  `collections/books/y.md` → `books`. The top-level `notes/` says nothing. */
export function folderLabel(path: string): string {
  const parts = path.split("/").slice(0, -1);
  if (parts[0] === "notes") parts.shift();
  return parts.join(" / ");
}
