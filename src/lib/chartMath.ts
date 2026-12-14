// The numbers behind an x/y chart, kept apart from the drawing so they are
// tested without a DOM (chartMath.test.ts): round axis ticks, short value
// labels, readable x labels, and the order series stack and take colours in.

import { displayName } from "./displayName.ts";
import { plainNumber } from "./numberFormat.ts";
import { formatMonth, friendlyDate, type DateOptions } from "./displayDate.ts";

/** Where a chart's axis starts: at zero, or at the data. */
export type Baseline = "zero" | "fit";

/** Ticks from the baseline to past the maximum on a 1/2/5 × 10ⁿ step, so the
 *  axis reads 0 · 2,000 · 4,000 · 6,000 · 8,000, never 7,512.1.
 *
 *  A bar is read as an area from zero, so its axis includes zero. A line is
 *  read by its shape, and a weight charted from zero is a flat line across the
 *  top of an empty picture — `fit` gives those the data's own range.
 *
 *  `integers` is for data that only holds whole numbers (a count of tasks):
 *  its axis steps by whole numbers too, so it never reads 0 · 0.3 · 0.5. */
export function niceTicks(min: number, max: number, target = 4, baseline: Baseline = "zero", integers = false): number[] {
  const lo = baseline === "zero" ? Math.min(0, min) : min;
  const hi = max > lo ? max : lo + 1;
  const raw = (hi - lo) / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  // 2.5 × 10ⁿ is whole only from 25 up; below that the next whole step is 5.
  const step = integers ? (nice < 1 ? 1 : Number.isInteger(nice) ? nice : Math.ceil(nice / 5) * 5) : nice;
  const start = Math.floor(lo / step) * step;
  const ticks: number[] = [];
  for (let v = start; v < hi + step * 0.999; v += step) ticks.push(Math.round(v / step) * step);
  // The top tick is the first round number at or past the data, never a step
  // of headroom more: a count of one reads 0 · 1, not 0 · 1 · 2 with every
  // bar at half height.
  return ticks;
}

/** How wide one bar may get: past this a bar reads as a block, not a mark. */
export const BAND_MAX = 40;

/** The ticks of a count axis from zero. A small count (a top of four or
 *  less) runs to its peak exactly in steps of one — one task a week on
 *  0 · 1, not on 0 · 1 · 2 with half the plot empty above every bar (the
 *  bar's own label says the number). Larger counts take niceTicks' whole
 *  steps. */
export function countTicks(min: number, max: number): number[] {
  if (min < 0 || max > 4) return niceTicks(min, max, 4, "zero", true);
  const top = Math.max(1, Math.ceil(max));
  return Array.from({ length: top + 1 }, (_, i) => i);
}

export interface PlotLayout {
  /** The plot's width: all of `avail`. */
  plotW: number;
  /** The width each x value takes. */
  slot: number;
  /** One bar's width (side-by-side series share the band). */
  bw: number;
}

/** Where x values go across `avail` pixels: `n` values, `perSlot` bars side
 *  by side in each. The plot fills its container — a chart that stops at
 *  400px of a 1070px view looks unfinished — and each value gets an equal
 *  slot; the bar is centred in it at most BAND_MAX wide, so few values read
 *  as marks with air between them rather than slabs. (Sparse time series get
 *  their empty buckets back first, timeAxis, so they rarely have few slots.) */
export function plotLayout(avail: number, n: number, perSlot = 1): PlotLayout {
  const per = Math.max(1, perSlot);
  const plotW = Math.max(0, avail);
  const slot = plotW / Math.max(1, n);
  const bw = Math.max(2, Math.min(BAND_MAX, (slot * 0.62) / per));
  return { plotW, slot, bw };
}

/** Today as a local calendar date, `YYYY-MM-DD`. */
export function localDay(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DAY_MS = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const dayOf = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const dayNum = (s: string) => Math.round(dayOf(s) / DAY_MS);
/** Day 4 since the epoch (5 Jan 1970) is a Monday: week n starts on day 4 + 7n. */
const MONDAY0 = 4;

export type TimeBucket = "day" | "week" | "month" | "quarter" | "year";

/** The shortest run of buckets a date-bucketed bar chart shows, ending at
 *  the current period: two bars alone read as a broken chart, but a run of
 *  empty weeks before them is most of the plot spent on nothing. */
export const MIN_BUCKETS: Record<TimeBucket, number> = { day: 7, week: 4, month: 4, quarter: 4, year: 4 };

/** Each bucket as a run of whole numbers, and back, and the bucket a date falls in. */
const BUCKETS: Record<TimeBucket, { index: (x: string) => number; key: (i: number) => string; of: (day: string) => string }> = {
  day: { index: dayNum, key: (i) => isoDay(i * DAY_MS), of: (d) => d },
  week: {
    index: (x) => Math.floor((dayNum(x) - MONDAY0) / 7),
    key: (i) => isoDay((i * 7 + MONDAY0) * DAY_MS),
    of: (d) => isoDay((Math.floor((dayNum(d) - MONDAY0) / 7) * 7 + MONDAY0) * DAY_MS),
  },
  month: {
    index: (x) => Number(x.slice(0, 4)) * 12 + Number(x.slice(5, 7)) - 1,
    key: (i) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`,
    of: (d) => d.slice(0, 7),
  },
  quarter: {
    index: (x) => Number(x.slice(0, 4)) * 4 + Number(x.slice(6)) - 1,
    key: (i) => `${Math.floor(i / 4)}-Q${(i % 4) + 1}`,
    of: (d) => `${d.slice(0, 4)}-Q${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1}`,
  },
  year: { index: Number, key: String, of: (d) => d.slice(0, 4) },
};

/** Which bucket a set of x values is, or null when they are not dates.
 *  Days that are all Mondays a multiple of seven days apart are weeks (the
 *  engine keys a week by its Monday). */
export function timeBucket(xs: string[]): TimeBucket | null {
  if (!xs.length) return null;
  const all = (re: RegExp) => xs.every((x) => re.test(x));
  if (all(/^\d{4}-\d{2}-\d{2}$/)) {
    const days = xs.map(dayNum);
    if (days.some(isNaN)) return null;
    const weekly = days.every((d) => (((d - MONDAY0) % 7) + 7) % 7 === 0);
    return weekly ? "week" : "day";
  }
  if (all(/^\d{4}-(0[1-9]|1[0-2])$/)) return "month";
  if (all(/^\d{4}-Q[1-4]$/)) return "quarter";
  if (all(/^(19|20|21)\d{2}$/)) return "year";
  return null;
}

/** Date-bucketed x values with the empty buckets between them put back, so
 *  time reads continuously: weeks `2026-11-23`, `2026-12-07` gain the
 *  `2026-11-30` between them (an empty slot, not a skipped week). Months
 *  (`2026-07`), quarters (`2026-Q3`), years and days are filled the same way.
 *  Anything that is not a date, or a span that would come out longer than
 *  `max`, is returned as it came. `xs` must be sorted. */
export function fillTimeGaps(xs: string[], max = 120): string[] {
  if (xs.length < 2) return xs;
  return timeAxis(xs, null, max);
}

/** The x axis of a date-bucketed bar chart: the gaps filled (fillTimeGaps),
 *  and run on to the bucket `today` falls in and back to at least
 *  MIN_BUCKETS of them, so a sparse series sits on a real stretch of time
 *  ending now. Data past today (planned dates) keeps its own end; a run that
 *  would reach today only by passing `max` buckets ends at the data instead.
 *  With `today` null only the gaps are filled. `xs` must be sorted. */
export function timeAxis(xs: string[], today: string | null, max = 120): string[] {
  const kind = timeBucket(xs);
  if (!kind) return xs;
  const b = BUCKETS[kind];
  const idx = xs.map(b.index);
  const first = idx[0], last = idx[idx.length - 1];
  let start = first, end = last;
  if (today) {
    const now = b.index(b.of(today));
    if (Math.max(last, now) - first < max) end = Math.max(last, now);
    start = Math.min(first, end - MIN_BUCKETS[kind] + 1);
  }
  if (end - start >= max) return xs;
  const out: string[] = [];
  for (let i = start; i <= end; i++) out.push(b.key(i));
  return out;
}

/** A bar chart's x axis: date buckets start at the first one holding a
 *  value (empty periods before the data are a blank half-chart), then run on
 *  to now over at least MIN_BUCKETS (timeAxis). Categories are left alone.
 *  `xs` must be sorted. */
export function barAxis(xs: string[], hasValue: (x: string) => boolean, today: string | null): string[] {
  if (!timeBucket(xs)) return xs;
  const first = xs.findIndex(hasValue);
  return timeAxis(first > 0 ? xs.slice(first) : xs, today);
}

/** A value short enough to sit on top of a bar: 950, 1.2k, 12k, 3.4M. */
export function compactNumber(n: number): string {
  if (!isFinite(n)) return "—";
  const a = Math.abs(n);
  const trim = (s: string) => s.replace(/\.0$/, "");
  if (a >= 1e6) return `${trim((n / 1e6).toFixed(a >= 1e7 ? 0 : 1))}M`;
  if (a >= 1e4) return `${trim((n / 1e3).toFixed(0))}k`;
  if (a >= 1e3) return `${trim((n / 1e3).toFixed(1))}k`;
  if (Number.isInteger(n)) return String(n);
  // Under ten a second decimal still matters: 0.25 is not 0.3.
  return a >= 100 ? n.toFixed(0) : trim(n.toFixed(a >= 10 ? 1 : 2).replace(/(\.\d)0$/, "$1"));
}

/** Fields that name a row rather than measure it: charted as y they can
 *  only have been counted. */
const ROW_NAMES = new Set(["", "title", "name", "file", "id"]);

/** The caption over a chart's y axis: what its numbers are. A caller that
 *  knows the spec's aggregate passes its own ("Total amount"); otherwise the
 *  y field names it ("Amount"), and a row's title — which is only ever
 *  counted — reads "Count". */
export function measureLabel(yField: string, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim();
  return ROW_NAMES.has(yField.trim().toLowerCase()) ? "Count" : displayName(yField);
}

/** A value in full for a tooltip: 1,549.09 — the same text a stat tile shows. */
export function fullNumber(n: number): string {
  return plainNumber(n);
}

/** Whether every value is a whole number, so the axis should be too. */
export function allIntegers(values: number[]): boolean {
  return values.every((v) => Number.isInteger(v));
}

/** An x value as a person reads it, in the reader's own date order: a
 *  bucketed month `2026-07` is "Jul 2026", a quarter `2026-Q3` stays, a day
 *  `2026-07-14` is "14 Jul" (or "Jul 14"). */
export function xLabel(x: string, opts: DateOptions = {}): string {
  const month = x.match(/^(\d{4})-(\d{2})$/);
  if (month && Number(month[2]) >= 1 && Number(month[2]) <= 12) return formatMonth(new Date(Number(month[1]), Number(month[2]) - 1, 1), "short", opts);
  if (/^\d{4}-\d{2}-\d{2}$/.test(x)) return friendlyDate(x, opts);
  return x;
}

/** x values in order: numbers numerically, everything else as text (ISO dates sort as text). */
export function sortXs(xs: string[]): string[] {
  return [...new Set(xs)].sort((a, b) => {
    const [p, q] = [Number(a), Number(b)];
    return a.trim() !== "" && b.trim() !== "" && !isNaN(p) && !isNaN(q) ? p - q : a.localeCompare(b);
  });
}

export interface Series { name: string; points: { x: string; y: number }[] }

/** Series biggest first: the largest sits at the bottom of a stack and takes
 *  the first, most distinct colour; ties keep their names in order. */
export function orderSeries<S extends Series>(series: S[]): S[] {
  const total = (s: S) => s.points.reduce((t, p) => t + Math.max(0, p.y), 0);
  return [...series].sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name));
}

/** Toggle one series in a selection. A plain click shows only that series (or
 *  everything again when it was already the only one); with `add`, it joins or
 *  leaves the selection. An empty selection means every series. */
export function toggleSelection(selected: string[], name: string, add: boolean): string[] {
  if (add) return selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name];
  return selected.length === 1 && selected[0] === name ? [] : [name];
}

/** Slices under this share of the whole are slivers: too thin to point at
 *  or tell apart, so two or more of them become one "Other". */
export const SLIVER = 0.03;

/** A round chart's slices with its slivers folded into "Other" (joining an
 *  "Other" the engine already made under `limit:`), kept last. One sliver
 *  alone keeps its name: "Other" would say less than it does. */
export function foldSlivers(points: { x: string; y: number }[]): { x: string; y: number }[] {
  const total = points.reduce((t, p) => t + p.y, 0);
  const thin = points.filter((p) => p.x !== "Other" && p.y / total < SLIVER);
  if (thin.length < 2) return points;
  const kept = points.filter((p) => p.x !== "Other" && !thin.includes(p));
  const other = points.filter((p) => p.x === "Other" || thin.includes(p)).reduce((t, p) => t + p.y, 0);
  return [...kept, { x: "Other", y: other }];
}
