// How a date reads anywhere in the app: one formatter, three styles, in the
// reader's own order. Before this, one screen said "Monday, December 14",
// another "14 Dec" and a third "2026-12-10"; now the browser locale decides
// day-before-month or month-before-day once, through Intl, and every caller
// follows it. ISO stays inside inputs, code and the files themselves.
// Pure (the locale and "now" can be passed in), so it is tested without a DOM
// (displayDate.test.ts).

/** `long`: "Monday, 14 December" — a page's own day (Home, a daily note).
 *  `short`: "14 Dec" — a cell, a card, a chip; the year only when it is not
 *  this one. `numeric`: "14/12/2026" — the tightest, always with the year. */
export type DateStyle = "long" | "short" | "numeric";

export interface DateOptions {
  /** A BCP 47 tag; the browser's own by default. Tests pass one. */
  locale?: string;
  /** What "this year" is measured against; today by default. */
  now?: Date;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** Intl formatters are dear to build and a table formats one per cell: one per option set. */
function intl(locale: string | undefined, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${JSON.stringify(o)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, o);
    formats.set(key, f);
  }
  return f;
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;

/** `2026-09-16` (or `2026-09-16T08:30`) as a local Date, or null when it is
 *  not a real day. Local, not UTC: the 16th is the 16th wherever you are. */
export function parseIsoDate(text: string): Date | null {
  const m = text.trim().match(ISO_RE);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d, m[4] ? Number(m[4]) : 0, m[5] ? Number(m[5]) : 0);
  // 2026-13-01 or 2026-02-31 roll over in Date; they are not dates.
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

/** A day as it reads, in `style` (see DateStyle). */
export function formatDate(date: Date, style: DateStyle = "short", opts: DateOptions = {}): string {
  const { locale } = opts;
  const now = opts.now ?? new Date();
  const otherYear = date.getFullYear() !== now.getFullYear();
  switch (style) {
    case "long":
      return intl(locale, { weekday: "long", day: "numeric", month: "long", ...(otherYear ? { year: "numeric" } : {}) }).format(date);
    case "numeric":
      return intl(locale, { day: "numeric", month: "numeric", year: "numeric" }).format(date);
    default:
      // The year is what a reader already knows: it goes unless the date is in another one.
      return intl(locale, { day: "numeric", month: "short", ...(otherYear ? { year: "numeric" } : {}) }).format(date);
  }
}

/** A day and month with no year, for a place that already says the year (a
 *  calendar cell): "1 Dec" or "Dec 1". */
export function formatDayMonth(date: Date, opts: DateOptions = {}): string {
  return intl(opts.locale, { day: "numeric", month: "short" }).format(date);
}

/** A run of days in the reader's order, sharing what it can: "8–14 Dec 2026"
 *  or "Dec 8 – 14, 2026"; across a month, "28 Sept – 4 Oct 2026". */
export function formatDateRange(start: Date, end: Date, opts: DateOptions = {}): string {
  // formatRange is ES2021; the app's lib is ES2020, every engine it runs in has it.
  const f = intl(opts.locale, { day: "numeric", month: "short", year: "numeric" }) as Intl.DateTimeFormat & { formatRange?: (a: Date, b: Date) => string };
  return f.formatRange ? f.formatRange(start, end) : `${f.format(start)} – ${f.format(end)}`;
}

/** A time of day in the reader's clock: "8:30" or "8:30 AM". */
export function formatTime(date: Date, opts: DateOptions = {}): string {
  return intl(opts.locale, { hour: "numeric", minute: "2-digit" }).format(date);
}

/** A month: "Dec 2026" (`short`) or "December 2026" (`long`). */
export function formatMonth(date: Date, style: "short" | "long" = "short", opts: DateOptions = {}): string {
  return intl(opts.locale, { month: style, year: "numeric" }).format(date);
}

/** A weekday's name: "Mon" (`short`), "Monday" (`long`) or "M" (`narrow`). */
export function formatWeekday(date: Date, style: "short" | "long" | "narrow" = "short", opts: DateOptions = {}): string {
  return intl(opts.locale, { weekday: style }).format(date);
}

/** A stored date's text as it reads: `2026-09-16` → "16 Sep" (or "Sep 16"),
 *  with the year when it is another; `2026-09-16T08:30` adds the time.
 *  Anything that is not an ISO day comes back unchanged. */
export function friendlyDate(text: string, opts: DateOptions = {}, style: DateStyle = "short"): string {
  const date = parseIsoDate(text);
  if (!date) return text;
  const day = formatDate(date, style, opts);
  return /[T ]\d{2}:\d{2}/.test(text.trim()) ? `${day}, ${formatTime(date, opts)}` : day;
}

/** A date or a `{start, end}` range as it reads: "14 Sep → 21 Sep". */
export function friendlyDateValue(v: unknown, opts: DateOptions = {}): string | null {
  if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}/.test(v.trim()) ? friendlyDate(v, opts) : null;
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const r = v as { start?: unknown; end?: unknown };
    if (typeof r.start !== "string") return null;
    const start = friendlyDate(r.start, opts);
    return typeof r.end === "string" && r.end && r.end !== r.start ? `${start} → ${friendlyDate(r.end, opts)}` : start;
  }
  return null;
}
