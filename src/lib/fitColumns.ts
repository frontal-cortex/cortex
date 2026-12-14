// Which columns of a table or list fit a narrow column of a dashboard. The
// title keeps at least a share of the width — a row whose name is cut to
// "Almon…" says nothing — and the other columns follow in their order (the
// order is their priority) while there is room; the rest are left out whole
// rather than shown half-cut at the edge. Pure, so it is tested without a
// DOM (fitColumns.test.ts).

/** How many of `widths` (the columns after the title, in priority order) fit
 *  in `width`, after `reserved` pixels of fixed chrome and a title of at
 *  least `titleShare` of the width (or `titleMin` pixels, whichever is more).
 *  A width of 0 (not measured yet) fits everything. */
export function fitColumns(width: number, widths: number[], opts: { reserved?: number; titleShare?: number; titleMin?: number } = {}): number {
  if (width <= 0) return widths.length;
  const { reserved = 0, titleShare = 0.4, titleMin = 120 } = opts;
  let room = width - reserved - Math.max(titleMin, width * titleShare);
  let n = 0;
  for (const w of widths) {
    if (w > room) break;
    room -= w;
    n++;
  }
  return n;
}

/** How many columns a grid of `count` tiles gets in `width`: as many as fit
 *  at `min` pixels each (with `gap` between), then evened out so the rows are
 *  as full as each other — four tiles where three fit are two by two, not
 *  three and a lone one. A width of 0 (not measured yet) puts every tile on
 *  one row. */
export function balancedColumns(width: number, count: number, min: number, gap = 0): number {
  if (count <= 0) return 1;
  if (width <= 0) return count;
  const fit = Math.max(1, Math.min(count, Math.floor((width + gap) / (min + gap))));
  const rows = Math.ceil(count / fit);
  return Math.ceil(count / rows);
}

/** How a column's values are drawn, for contentWidth: plain text (13px), a
 *  coloured pill (12px, padded), or a link (13px text after a link mark). */
export type CellKind = "text" | "pill" | "link";

/** About how wide a column needs to be to show its header and its values
 *  whole, from the text alone — so a fitted table sizes "Donella H. Meadows"
 *  by its name rather than a flat guess that cut it to "Donella H. Mead…",
 *  and a column of "p1" pills does not hold the room of a sentence. Each
 *  cell is its values (a multi-select's pills sit side by side); `pad` is
 *  the cell's side padding, counted twice; the result is kept in
 *  `[min, max]`. Character widths are averages of the UI face at its sizes. */
export function contentWidth(cells: string[][], kind: CellKind, header: string, opts: { pad?: number; min?: number; max?: number } = {}): number {
  const { pad = 8, min = 56, max = 280 } = opts;
  const charW = kind === "pill" ? 6.6 : 7;
  const per = kind === "pill" ? 16 : kind === "link" ? 15 : 0;
  const gap = kind === "pill" ? 4 : 10;
  let widest = 0;
  for (const parts of cells) {
    const w = parts.reduce((t, p, i) => t + p.length * charW + per + (i ? gap : 0), 0);
    if (w > widest) widest = w;
  }
  // The header is 12px, with room for its sort or menu mark.
  const head = header.length * 6.6 + 14;
  return Math.round(Math.min(max, Math.max(min, widest + 2 * pad, head + 2 * pad)));
}
