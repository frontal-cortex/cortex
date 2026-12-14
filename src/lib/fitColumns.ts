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
