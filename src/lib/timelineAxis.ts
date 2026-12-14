// The timeline's axis, as numbers: which months the visible days cover and
// how each is named at the current zoom, and whether a bar is wide enough to
// carry its own title. Pure, so it is tested without a DOM
// (timelineAxis.test.ts).

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export interface MonthSpan {
  /** First day of the span, counted from the axis start. */
  start: number;
  days: number;
  /** 0–11. */
  month: number;
  year: number;
}

/** A month named to fit `px` pixels: "December 2026", "Dec 2026", "Dec", or
 *  nothing — never a name cut off mid-word. */
export function monthLabel(month: number, year: number, px: number): string {
  return px >= 120 ? `${MONTH[month]} ${year}` : px >= 72 ? `${MON[month]} ${year}` : px >= 30 ? MON[month] : "";
}

/** The months under `totalDays` days from `axisStart`, cut to the axis at both ends. */
export function monthSpans(axisStart: Date, totalDays: number): MonthSpan[] {
  const out: MonthSpan[] = [];
  let i = 0;
  while (i < totalDays) {
    const d = new Date(axisStart.getFullYear(), axisStart.getMonth(), axisStart.getDate() + i);
    const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const days = Math.min(daysInMonth - d.getDate() + 1, totalDays - i);
    out.push({ start: i, days, month: d.getMonth(), year: d.getFullYear() });
    i += days;
  }
  return out;
}

/** Roughly how wide a title set at the bar's 12px sans runs, padding included.
 *  An estimate on purpose: measuring every bar would cost a layout per row. */
export function barTextWidth(title: string): number {
  return Math.ceil(title.length * 6.6) + 16;
}

/** The title sits inside a bar that holds it; a shorter bar (or a one-day
 *  milestone) carries it just to its right. */
export function barLabelInside(barPx: number, title: string): boolean {
  return barPx >= barTextWidth(title);
}

/** The label column's width: the longest title, between a floor that keeps the
 *  header readable and a ceiling that leaves the axis the room. */
export function labelWidth(titles: string[], min = 120, max = 200): number {
  const longest = titles.reduce((n, t) => Math.max(n, t.length), 0);
  return Math.max(min, Math.min(max, Math.ceil(longest * 7.2) + 28));
}

/** Where the axis opens: as much of the earlier bars as can be shown while
 *  today stays in view with the next stretch ahead of it (never past the
 *  last quarter), and otherwise today a third of the way in. All in pixels
 *  along the axis; `view` is the width the axis has on screen. */
export function openingScroll(todayX: number, firstX: number, view: number, pad = 24): number {
  const latest = todayX - view / 3;
  const earliest = todayX - view * 0.75;
  return Math.max(0, Math.max(earliest, Math.min(firstX - pad, latest)));
}

/** Which side of the visible stretch [from, to] a bar from x0 to x1 lies
 *  wholly off, if either: the side its edge hint is drawn on. */
export function offSide(x0: number, x1: number, from: number, to: number): "left" | "right" | null {
  return x1 <= from ? "left" : x0 >= to ? "right" : null;
}

/** Which ends of a bar from x0 to x1 run past the visible stretch [from, to]
 *  while the bar itself is in view: the ends that get a continuation cue. */
export function clippedEnds(x0: number, x1: number, from: number, to: number): { start: boolean; end: boolean } {
  const shown = x1 > from && x0 < to;
  return { start: shown && x0 < from, end: shown && x1 > to };
}

/** What a bar says: its dates, since its title is already in the label
 *  column beside it — "9 – 16 Nov", "23 Nov – 14 Jan", "14 Dec" for a day. */
export function spanLabel(start: string, end: string): string {
  const [, sm, sd] = start.split("-").map(Number);
  const [, em, ed] = end.split("-").map(Number);
  if (start === end) return `${sd} ${MON[sm - 1]}`;
  return sm === em && start.slice(0, 4) === end.slice(0, 4) ? `${sd} – ${ed} ${MON[em - 1]}` : `${sd} ${MON[sm - 1]} – ${ed} ${MON[em - 1]}`;
}
