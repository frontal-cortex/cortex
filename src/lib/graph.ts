// The graph model behind GraphView: pure functions over the note list and the
// `links` table (`get_all_links`), nothing stored. Link targets are the raw
// wiki-link targets the indexer recorded, so they are resolved here the way
// `vault::resolve` does it — exact path, then title, then filename stem, all
// case-insensitive. Filters reuse the search box's grammar (`search.rs`):
// bare words match the title, `tag:x` / `path:x` / `type:x` match the note,
// and any term can be negated with `-`.
//
// No d3 in here so the model runs under `node --test` (see graph.test.ts);
// the view owns positions and physics.

import type { NoteEntry } from "./commands";
import { hasTag } from "./tags.ts";
import { isTemplatePath, noteName } from "./results.ts";

/** What drew an edge: a `[[wiki link]]` someone wrote, or a relation property
 *  pointing at another row (an expense's category, a transfer's accounts). */
export type LinkKind = "link" | "relation";

export interface GraphLink {
  source: string;
  target: string;
  kind: LinkKind;
}

export interface GraphNode {
  /** The note path — the node id. */
  id: string;
  title: string;
  icon: string | null;
  tags: string[];
  /** Directory of the note: `notes`, `notes/work`, `collections/tasks`. */
  folder: string;
  /** Links in + out over the whole vault (not just the shown subgraph), so a
   *  hub stays big when the view is filtered down. */
  degree: number;
  /** Hops from the centre in local mode; undefined in global mode. */
  distance?: number;
}

export type GraphMode = "global" | "local";
export type ColorBy = "none" | "tag" | "folder";

export interface GraphOptions {
  mode: GraphMode;
  /** The open note — the centre of the local graph. */
  centre: string | null;
  /** Local mode only: neighbours up to this many hops (1–3). */
  depth: number;
  filter: string;
  showOrphans: boolean;
  /** Draw the edges relation properties make (default true). */
  showRelations?: boolean;
  /** Include templates/ (default false): a template is a mould whose title
   *  is `{{title}}`, not a note anyone links to. */
  showTemplates?: boolean;
}

export interface GraphModel {
  nodes: GraphNode[];
  links: GraphLink[];
  /** Nodes hidden only by the orphans toggle — for the toolbar count. */
  hiddenOrphans: number;
  /** Notes the graph draws from (every note, less templates unless shown). */
  total: number;
}

export const MIN_DEPTH = 1;
export const MAX_DEPTH = 3;

export function clampDepth(depth: number): number {
  return Math.min(MAX_DEPTH, Math.max(MIN_DEPTH, Math.round(depth) || MIN_DEPTH));
}

// ── Links ─────────────────────────────────────────────────────────────────────

function stem(path: string): string {
  return path.split("/").pop()?.replace(/\.md$/i, "") ?? "";
}

/** Mirror of `vault::resolve`: a lookup from every name a link may use to the
 *  note path. Exact paths win over titles, titles over stems. */
export function linkResolver(notes: NoteEntry[]): (target: string) => string | undefined {
  const byPath = new Map<string, string>();
  const byTitle = new Map<string, string>();
  const byStem = new Map<string, string>();
  for (const n of notes) {
    byPath.set(n.path.toLowerCase(), n.path);
    const title = n.title.trim().toLowerCase();
    if (title && !byTitle.has(title)) byTitle.set(title, n.path);
    const s = stem(n.path).toLowerCase();
    if (s && !byStem.has(s)) byStem.set(s, n.path);
  }
  return (target) => {
    const t = target.trim().toLowerCase();
    if (!t) return undefined;
    return byPath.get(t) ?? byPath.get(`${t}.md`) ?? byTitle.get(t) ?? byStem.get(t);
  };
}

/** Turn `(source path, raw target[, kind])` rows into path→path links:
 *  unresolved targets and self-links are dropped, duplicates collapse to one
 *  edge, and an edge that is both a written link and a relation counts as the
 *  link — the stronger of the two. */
export function resolveLinks(notes: NoteEntry[], raw: Array<[string, string] | [string, string, string]>): GraphLink[] {
  const resolve = linkResolver(notes);
  const known = new Set(notes.map((n) => n.path));
  const at = new Map<string, GraphLink>();
  const out: GraphLink[] = [];
  for (const row of raw) {
    const [source, target] = row;
    const kind: LinkKind = row[2] === "relation" ? "relation" : "link";
    if (!known.has(source)) continue;
    const path = resolve(target);
    if (!path || path === source) continue;
    const key = `${source}\0${path}`;
    const already = at.get(key);
    if (already) { if (kind === "link") already.kind = "link"; continue; }
    const edge: GraphLink = { source, target: path, kind };
    at.set(key, edge);
    out.push(edge);
  }
  return out;
}

// ── Filter grammar ────────────────────────────────────────────────────────────

interface Term {
  field: "title" | "tag" | "path" | "type";
  value: string;
  negated: boolean;
}

/** Tokens split on whitespace, with `"quoted phrases"` kept whole. */
function tokens(text: string): string[] {
  const out: string[] = [];
  const re = /-?(?:[a-z]+:)?"[^"]*"|\S+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[0]);
  return out;
}

export function parseFilter(text: string): Term[] {
  const terms: Term[] = [];
  for (let tok of tokens(text)) {
    let negated = false;
    if (tok.startsWith("-") && tok.length > 1) { negated = true; tok = tok.slice(1); }
    let field: Term["field"] = "title";
    const colon = tok.indexOf(":");
    if (colon > 0) {
      const key = tok.slice(0, colon).toLowerCase();
      const known: Record<string, Term["field"]> = { tag: "tag", tags: "tag", path: "path", file: "path", type: "type" };
      if (key in known) { field = known[key]; tok = tok.slice(colon + 1); }
    }
    const value = tok.replace(/^"(.*)"$/, "$1").trim().toLowerCase();
    if (!value) continue;
    terms.push({ field, value, negated });
  }
  return terms;
}

export function matchesFilter(note: NoteEntry, terms: Term[]): boolean {
  for (const t of terms) {
    let hit: boolean;
    switch (t.field) {
      case "tag": hit = hasTag(note.tags, t.value); break;
      case "path": hit = note.path.toLowerCase().includes(t.value); break;
      case "type": hit = (note.note_type ?? "").toLowerCase() === t.value; break;
      default: hit = displayTitle(note).toLowerCase().includes(t.value) || stem(note.path).toLowerCase().includes(t.value);
    }
    if (hit === t.negated) return false;
  }
  return true;
}

// ── Model ─────────────────────────────────────────────────────────────────────

/** A node's name: the note's title, or words from its file name where the
 *  title is a placeholder or a bare file name (`lib/results.ts`). */
export function displayTitle(n: NoteEntry): string {
  return noteName(n);
}

export function folderOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** The nodes and edges to draw for these options. Global mode is every note
 *  passing the filter; local mode walks `depth` hops out from the centre
 *  through notes passing the filter (the centre itself always shows). With
 *  orphans off, nodes with no edge in the shown graph are dropped. */
export function buildGraph(everyNote: NoteEntry[], rawLinks: Array<[string, string] | [string, string, string]>, opts: GraphOptions): GraphModel {
  // Templates leave before links resolve, so a link to one is dropped like
  // any link to a note that isn't drawn.
  const notes = opts.showTemplates ? everyNote : everyNote.filter((n) => !isTemplatePath(n.path));
  const all = resolveLinks(notes, rawLinks);
  // Relations can be switched off: what a database relates is most of the
  // edges in a vault that keeps one, and sometimes you want only what you wrote.
  const links = opts.showRelations === false ? all.filter((l) => l.kind === "link") : all;
  const degree = new Map<string, number>();
  const adj = new Map<string, Set<string>>();
  for (const l of links) {
    degree.set(l.source, (degree.get(l.source) ?? 0) + 1);
    degree.set(l.target, (degree.get(l.target) ?? 0) + 1);
    if (!adj.has(l.source)) adj.set(l.source, new Set());
    if (!adj.has(l.target)) adj.set(l.target, new Set());
    adj.get(l.source)!.add(l.target);
    adj.get(l.target)!.add(l.source);
  }

  const terms = parseFilter(opts.filter);
  const centre = opts.mode === "local" && opts.centre && notes.some((n) => n.path === opts.centre) ? opts.centre : null;
  const allowed = new Set<string>();
  for (const n of notes) if (n.path === centre || matchesFilter(n, terms)) allowed.add(n.path);

  let distance: Map<string, number> | null = null;
  if (centre) {
    distance = new Map([[centre, 0]]);
    let frontier = [centre];
    const depth = clampDepth(opts.depth);
    for (let d = 1; d <= depth && frontier.length; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const nb of adj.get(id) ?? []) {
          if (!allowed.has(nb) || distance.has(nb)) continue;
          distance.set(nb, d);
          next.push(nb);
        }
      }
      frontier = next;
    }
  }

  const kept = new Set<string>();
  for (const id of allowed) if (!distance || distance.has(id)) kept.add(id);
  const shownLinks = links.filter((l) => kept.has(l.source) && kept.has(l.target));

  let hiddenOrphans = 0;
  if (!opts.showOrphans) {
    const linked = new Set<string>();
    for (const l of shownLinks) { linked.add(l.source); linked.add(l.target); }
    for (const id of [...kept]) {
      if (!linked.has(id) && id !== centre) { kept.delete(id); hiddenOrphans++; }
    }
  }

  const nodes: GraphNode[] = notes
    .filter((n) => kept.has(n.path))
    .map((n) => ({
      id: n.path,
      title: displayTitle(n),
      icon: n.icon,
      tags: n.tags,
      folder: folderOf(n.path),
      degree: degree.get(n.path) ?? 0,
      distance: distance?.get(n.path),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return { nodes, links: shownLinks, hiddenOrphans, total: notes.length };
}

// ── Colouring ─────────────────────────────────────────────────────────────────

/** The hues legend keys take, biggest group first: eight chart colours that
 *  stay apart at node size, neighbours in the ranking far apart in hue. Past
 *  them a key is gray, like "no key" — twenty-six folders on a twelve-step
 *  wheel gave several near-identical reds. Orange (the default accent, which
 *  marks the open note's links) and red (danger) are not among them. */
export const NODE_COLORS = ["blue", "green", "purple", "yellow", "cyan", "pink", "indigo", "lime"] as const;
export type NodeColor = (typeof NODE_COLORS)[number] | "gray";

export interface LegendEntry {
  key: string;
  color: NodeColor;
  count: number;
}

/** What a node is coloured by: its first tag, or its folder. Empty = none. */
export function colorKey(node: GraphNode, by: ColorBy): string {
  if (by === "tag") return node.tags[0] ?? "";
  if (by === "folder") return node.folder;
  return "";
}

/** Keys ranked by how many shown nodes carry them, each with a palette colour
 *  (wrapping past the palette — the legend still lists every key). */
export function buildLegend(nodes: GraphNode[], by: ColorBy): LegendEntry[] {
  if (by === "none") return [];
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const k = colorKey(n, by);
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count], i) => ({ key, count, color: i < NODE_COLORS.length ? NODE_COLORS[i] : "gray" }));
}

export function colorOf(node: GraphNode, by: ColorBy, legend: LegendEntry[]): NodeColor {
  const k = colorKey(node, by);
  return legend.find((e) => e.key === k)?.color ?? "gray";
}

/** The chart series each node colour fills with: full-chroma hues that stay
 *  apart in every theme, where the pastel tag chips blur into one another at
 *  node size. Gray (no key) is the quiet text tone. */
const NODE_FILL: Record<NodeColor, string> = {
  blue: "var(--chart-1)", green: "var(--chart-3)", purple: "var(--chart-5)", yellow: "var(--chart-6)",
  cyan: "var(--chart-7)", pink: "var(--chart-8)", lime: "var(--chart-11)", indigo: "var(--chart-12)",
  gray: "var(--text-tertiary)",
};
export function nodeFill(color: NodeColor): string {
  return NODE_FILL[color];
}

/** A legend key as a reader names it: a folder by its last segment
 *  (`food-log`, not `collections/food-log`), a tag with its `#`. */
export function legendLabel(key: string, by: ColorBy): string {
  if (by === "tag") return `#${key}`;
  return key.split("/").pop() || key;
}

/** Which nodes may carry a name at this zoom. Three hundred labels at once
 *  are a grey smear over specks; the hubs say what a cluster is. So: about as
 *  many names as there is room for (forty at rest, more as the view zooms in
 *  and fewer nodes crowd the screen), given to the best-connected nodes and
 *  never to a leaf — plus `always`, the open note and its neighbours. A graph
 *  that fits names every node, and so does full zoom. */
export function labelEligible(nodes: Array<{ id: string; degree: number }>, scale: number, always: Set<string> = new Set()): Set<string> {
  const room = Math.floor(40 * Math.pow(Math.max(0.2, scale), 1.5));
  if (nodes.length <= room) return new Set(nodes.map((n) => n.id));
  const out = new Set([...always].filter((id) => nodes.some((n) => n.id === id)));
  const hubs = nodes
    .filter((n) => n.degree >= 2 && !out.has(n.id))
    .sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id))
    .slice(0, room);
  for (const n of hubs) out.add(n.id);
  return out;
}

/** Node radius from its link count: 5px for an orphan, growing with the
 *  square root so a hub is plainly bigger than its leaves without
 *  swallowing them. `max` caps it lower where a few nodes are drawn large
 *  (a local graph, where a 26px hub is a balloon beside its names). */
export function nodeRadius(degree: number, max = 26): number {
  return Math.min(max, 5 + Math.sqrt(degree) * 4);
}
/** The cap on a local graph's nodes: a dozen discs spread over the canvas
 *  read as points with names, not balloons the edges and names run into. */
export const LOCAL_MAX_RADIUS = 14;

/** How many of the best-connected notes are named at any zoom: enough
 *  landmarks to say what each region of a big graph is, few enough to
 *  stay a map rather than a list. */
export const LANDMARKS = 12;

/** The `count` best-connected nodes (two links or more), best first. */
export function landmarks(nodes: Array<{ id: string; degree: number }>, count = LANDMARKS): Set<string> {
  return new Set(nodes
    .filter((n) => n.degree >= 2)
    .sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id))
    .slice(0, count)
    .map((n) => n.id));
}

/** The smallest on-screen radius at which a node's emoji is drawn: below it
 *  the glyph is an illegible smudge and a plain dot says more. */
export const ICON_MIN_PX = 9;
export function showsIcon(radius: number, scale: number): boolean {
  return radius * scale >= ICON_MIN_PX;
}

// ── Fit and labels ────────────────────────────────────────────────────────────
// The view draws in graph units, centred on the origin, under one pan/zoom
// transform; labels stay a constant size on screen, so their boxes in graph
// units shrink as the view zooms in. Both helpers are plain geometry.

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
export interface ViewTransform { x: number; y: number; scale: number }

/** The box around every node's circle and the label hanging under it. */
export function graphBounds(nodes: Array<{ x?: number; y?: number; r: number }>, below = 20): Bounds | null {
  if (nodes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    const x = n.x ?? 0, y = n.y ?? 0;
    minX = Math.min(minX, x - n.r);
    maxX = Math.max(maxX, x + n.r);
    minY = Math.min(minY, y - n.r);
    maxY = Math.max(maxY, y + n.r + below);
  }
  return { minX, minY, maxX, maxY };
}

export interface Insets { top: number; right: number; bottom: number; left: number }

/** The transform that shows `bounds` whole inside a `width`×`height` view,
 *  `padding` in from each edge (one number for all four, or per side — the
 *  legend's corner is kept clear that way). The view's origin is its centre,
 *  so the offset moves the middle of the bounds to the middle of the room
 *  left. A tiny graph is not blown up past `maxScale`: nine notes at 4× read
 *  as a diagram of circles, not a graph. */
export function fitTransform(bounds: Bounds, width: number, height: number, padding: number | Insets, minScale = 0.2, maxScale = 1.6): ViewTransform {
  const p = typeof padding === "number" ? { top: padding, right: padding, bottom: padding, left: padding } : padding;
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const roomW = Math.max(1, width - p.left - p.right);
  const roomH = Math.max(1, height - p.top - p.bottom);
  const scale = Math.min(maxScale, Math.max(minScale, Math.min(roomW / bw, roomH / bh)));
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return { x: -cx * scale + (p.left - p.right) / 2, y: -cy * scale + (p.top - p.bottom) / 2, scale };
}

/** A label clipped to what a graph label should ever need. */
export function labelText(title: string, max = 28): string {
  return title.length > max ? title.slice(0, max - 1).trimEnd() + "…" : title;
}

export interface LabelCandidate {
  id: string;
  x: number;
  y: number;
  /** Node radius, graph units. */
  r: number;
  text: string;
  /** The label's width on screen in pixels, when the view has measured it;
   *  otherwise estimated from the text's length. */
  w?: number;
  /** Higher keeps its label first (the centre, then hubs). */
  priority: number;
  /** False: the node's circle keeps labels off it, but it gets none. */
  named?: boolean;
  /** Always named (the open note): placed first, whatever it lands on, so
   *  every other label keeps clear of it. */
  force?: boolean;
  /** A landmark (one of the best-connected): named whenever its label clears
   *  every other label, even if every side lands on some small node's circle
   *  — it is drawn on a plate, over the node. */
  landmark?: boolean;
}

/** The most nodes a landmark's name may sit over: beyond that it would
 *  hide the cluster it names, so it waits for a zoom. */
const LANDMARK_COVERS = 2;

/** Where a label hangs off its node. Below first (the reading position),
 *  then above, then to either side, then off the four corners — every
 *  side is tried before a name is dropped or allowed over a node. */
export type LabelSide = "below" | "above" | "right" | "left" | "belowRight" | "belowLeft" | "aboveRight" | "aboveLeft";
const SIDES: LabelSide[] = ["below", "above", "right", "left", "belowRight", "belowLeft", "aboveRight", "aboveLeft"];
/** How far round the circle a corner label starts (cos 45°). */
const CORNER = Math.SQRT1_2;

/** Screen metrics of a label: an average glyph advance and a line height,
 *  for the 12px UI face. Estimated, not measured — close enough to keep
 *  boxes apart, and it runs without a DOM. */
export const LABEL_PX = { char: 6.4, height: 14, gap: 3, plateX: 5, plateY: 2 };

/** The top-left corner of a label's text box, in graph units, on `side` of
 *  a node at (x, y) with radius r — for the view to draw it where it was
 *  placed. `w` and `h` are the text's size in graph units; `plate` is how
 *  far the plate behind it reaches past the text on each side, so `gap` is
 *  kept between the node and the plate's edge, not the text's. */
export function labelOrigin(
  side: LabelSide, x: number, y: number, r: number, w: number, h: number, gap: number,
  plate: { x: number; y: number } = { x: 0, y: 0 },
): { x: number; y: number } {
  const c = r * CORNER;
  switch (side) {
    case "belowRight": return { x: x + c + plate.x, y: y + c + gap + plate.y };
    case "belowLeft": return { x: x - c - plate.x - w, y: y + c + gap + plate.y };
    case "aboveRight": return { x: x + c + plate.x, y: y - c - gap - plate.y - h };
    case "aboveLeft": return { x: x - c - plate.x - w, y: y - c - gap - plate.y - h };
    case "above": return { x: x - w / 2, y: y - r - gap - plate.y - h };
    case "right": return { x: x + r + gap + plate.x, y: y - h / 2 };
    case "left": return { x: x - r - gap - plate.x - w, y: y - h / 2 };
    default: return { x: x - w / 2, y: y + r + gap + plate.y };
  }
}

/**
 * An edge drawn between two circles' rims rather than their centres, so a
 * line never runs under a disc, its ring or the open note's halo. Circles
 * that touch or overlap get a zero-length edge at the midpoint.
 */
export function edgeEnds(
  sx: number, sy: number, sr: number, tx: number, ty: number, tr: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const dx = tx - sx, dy = ty - sy;
  const d = Math.hypot(dx, dy);
  if (d <= sr + tr) { const mx = (sx + tx) / 2, my = (sy + ty) / 2; return { x1: mx, y1: my, x2: mx, y2: my }; }
  const ux = dx / d, uy = dy / d;
  return { x1: sx + ux * sr, y1: sy + uy * sr, x2: tx - ux * tr, y2: ty - uy * tr };
}

/** Which labels to draw, and on which side of their node: greedily, forced
 *  ones (the open note) first, then by priority — the view ranks the open
 *  note's neighbours above everything else, then by degree — each label takes the first side
 *  whose plate — padded by its halo — clears every label already kept and
 *  every other node's circle. A forced label (the open note) tries every
 *  side too, and only when none is clear takes the one over the fewest
 *  nodes, rather than always hanging below into its own cluster. Hubs say
 *  what a cluster is; the names that find no room wait for a zoom (or the
 *  pointer). `w` is the text's width; the boxes tested are the plates drawn
 *  behind it (LABEL_PX.plateX / plateY), so a label never clears on paper
 *  and overlaps on screen. */
export function placeLabels(
  cands: LabelCandidate[], scale: number,
  px: { char: number; height: number; gap: number; plateX?: number; plateY?: number } = LABEL_PX,
): Map<string, LabelSide> {
  const k = 1 / Math.max(0.05, scale);
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const hit = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const circles = cands.map((c) => ({ id: c.id, box: { x0: c.x - c.r, y0: c.y - c.r, x1: c.x + c.r, y1: c.y + c.r } }));
  const kept: Box[] = [];
  const out = new Map<string, LabelSide>();
  const order = cands
    .filter((c) => c.named !== false || c.force)
    .sort((a, b) => Number(!!b.force) - Number(!!a.force) || b.priority - a.priority || a.text.localeCompare(b.text));
  const plate = { x: (px.plateX ?? 0) * k, y: (px.plateY ?? 0) * k };
  // Two labels never touch: each keeps its halo's width clear on every side.
  const pad = px.gap * k;
  for (const c of order) {
    const w = (c.w ?? c.text.length * px.char) * k;
    const h = px.height * k;
    const boxOn = (side: LabelSide): Box => {
      const o = labelOrigin(side, c.x, c.y, c.r, w, h, px.gap * k, plate);
      return { x0: o.x - plate.x - pad, y0: o.y - plate.y - pad, x1: o.x + w + plate.x + pad, y1: o.y + h + plate.y + pad };
    };
    const clearOfLabels = (b: Box) => !kept.some((o) => hit(o, b));
    const nodesUnder = (b: Box) => circles.filter((o) => o.id !== c.id && hit(o.box, b)).length;
    let side: LabelSide | undefined = SIDES.find((s) => { const b = boxOn(s); return clearOfLabels(b) && nodesUnder(b) === 0; });
    // A landmark may cover a few specks, on the side that covers fewest.
    if (!side && c.landmark) {
      const open = SIDES.filter((s) => clearOfLabels(boxOn(s)) && nodesUnder(boxOn(s)) <= LANDMARK_COVERS);
      side = open.sort((a, b) => nodesUnder(boxOn(a)) - nodesUnder(boxOn(b)))[0];
    }
    if (!side && c.force) {
      // Fewest labels crossed first (two forced names stay apart), then fewest nodes.
      const cost = (s: LabelSide) => { const b = boxOn(s); return kept.filter((o) => hit(o, b)).length * 1000 + nodesUnder(b); };
      side = SIDES.reduce((best, s) => (cost(s) < cost(best) ? s : best), SIDES[0]);
    }
    if (!side) continue;
    kept.push(boxOn(side));
    out.set(c.id, side);
  }
  return out;
}
