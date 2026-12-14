// How a tracker's week or month grid fits the width it is given: a dashboard
// column, a full page, a phone. The name column is reserved first (it never
// shares pixels with the days), the stat columns go when there is no room for
// them, and the days divide the rest. Below the smallest day that is still a
// target the grid scrolls sideways instead of shrinking further. Pure, so it
// is tested without a DOM (trackerLayout.test.ts).

export interface DayGridLayout {
  /** The habit-name column, padding included. */
  nameW: number;
  /** One day's column as laid out (at least `minDay`). */
  dayW: number;
  /** The smallest day column before the grid scrolls. */
  minDay: number;
  /** The visible square inside a day's cell. */
  markSize: number;
  streakCol: boolean;
  /** Week only: "3/5 this week". */
  weekCol: boolean;
  /** Weekday heads as "Mon" or as "M". */
  dow: "long" | "short";
  /** Every day number in the head, or only the 1st, every fifth and today. */
  allNumbers: boolean;
  /** The days need more room than there is: the grid scrolls sideways. */
  scroll: boolean;
  /** Scroll only: whole days in view at once, between the two edge bands. */
  perView: number;
  /** Scroll only: the bands before the first and after the last day in view.
   *  The edge fades lie over them alone, and the grid snaps to whole days
   *  between them, so no day or label ever sits under a fade. The end band
   *  also takes the pixels left over from fitting whole days. */
  edge: number;
  edgeEnd: number;
  /** The table's own minimum width, for the scroll case. */
  minWidth: number;
}

export const STREAK_W = 56;
export const WEEK_W = 52;
/** One character of a habit's name in the UI sans at --text-sm, and what the
 *  name column adds around the text: icon, gap and padding. */
const CH = 7.2;
const NAME_PAD = 40;
/** Twelve characters: "Sleep by 11" whole, with its icon. */
const NAME_MIN = Math.ceil(12 * CH) + NAME_PAD;
const NAME_FLOOR = 96;
const NAME_MAX = 220;

/** The name column a set of titles asks for (`chars`: the longest), between
 *  twelve characters and a ceiling that leaves the days their room. */
export function nameWidth(chars: number): number {
  return Math.max(NAME_MIN, Math.min(NAME_MAX, Math.ceil(chars * CH) + NAME_PAD));
}

/** What the name may claim of `width`: what it asks for, except that a name
 *  column pinned beside a scrolled grid never takes most of the view. */
function nameNeed(width: number, chars: number): number {
  return Math.min(nameWidth(chars), Math.max(NAME_FLOOR, Math.round(width * 0.4)));
}

export function dayGridLayout(
  width: number,
  days: number,
  opts: { month: boolean; touch: boolean; nameChars?: number },
): DayGridLayout {
  const { month, touch, nameChars = 12 } = opts;
  // The smallest day that is still a target: a fingertip on a phone, and on
  // a desktop a column wide enough for a square that reads at a glance.
  const minDay = touch ? 30 : month ? 18 : 28;
  const comfy = month ? (touch ? 32 : 24) : touch ? 36 : 40;
  // The name is read whole before the days divide the rest. When the days
  // do not fit even at their smallest, the stat columns go first, and then
  // the grid scrolls under a pinned name rather than squeezing either.
  const need = nameNeed(width, nameChars);
  const fits = (stats: number) => width - stats - need >= days * minDay;
  let streakCol = month ? width >= 640 : width >= 420;
  let weekCol = !month && width >= 560;
  if (!fits((streakCol ? STREAK_W : 0) + (weekCol ? WEEK_W : 0))) streakCol = weekCol = false;
  const stats = (streakCol ? STREAK_W : 0) + (weekCol ? WEEK_W : 0);
  const room = width - stats;
  const scroll = days > 0 && !fits(stats);
  if (scroll) {
    // Whole days between two edge bands: as many as fit at the smallest
    // size, then widened to fill the view, the odd pixels going to the end.
    const view = Math.max(minDay, width - need - 2 * SCROLL_EDGE);
    const perView = Math.max(1, Math.min(days, Math.floor(view / minDay)));
    const dayW = Math.floor(view / perView);
    const edgeEnd = SCROLL_EDGE + Math.max(0, view - perView * dayW);
    return {
      nameW: need, dayW, minDay, markSize: markSizeFor(dayW, month, touch),
      streakCol, weekCol,
      dow: dayW >= 40 ? "long" : "short",
      allNumbers: !month || dayW >= 22,
      scroll, perView, edge: SCROLL_EDGE, edgeEnd,
      minWidth: need + SCROLL_EDGE + days * dayW + edgeEnd,
    };
  }
  // Room the days do not need at a comfortable size goes to the name, up to
  // its ceiling, so a long title is read in full where there is space.
  const nameW = need + Math.max(0, Math.min(NAME_MAX - need, room - need - days * comfy));
  const dayW = days === 0 ? minDay : Math.floor((room - nameW) / days);
  return {
    nameW,
    dayW,
    minDay,
    markSize: markSizeFor(dayW, month, touch),
    streakCol,
    weekCol,
    dow: dayW >= 40 ? "long" : "short",
    allNumbers: !month || dayW >= 22,
    scroll,
    perView: days,
    edge: 0,
    edgeEnd: 0,
    minWidth: nameW + stats + days * minDay,
  };
}

/** A scrolled grid's edge band (see DayGridLayout.edge). */
export const SCROLL_EDGE = 12;

/** The square inside a day's cell: a month's grows with its columns, from a
 *  readable 12px to a comfortable 16px (big enough to carry its tick), with
 *  at least 4px of its column clear around it. */
function markSizeFor(dayW: number, month: boolean, touch: boolean): number {
  return month
    ? Math.max(Math.min(12, dayW - 4), Math.min(16, dayW - 8))
    : Math.max(20, Math.min(28, dayW - (touch ? 6 : 10)));
}

/** The year view: a pinned column for the names (and the heatmap's weekday
 *  margin), then a column per week. A cell grows with the room up to a
 *  ceiling; below a readable floor the weeks scroll under the names. */
export const HEAT_MIN = 10;
export const HEAT_MAX = 18;
export function yearLayout(width: number, weeks: number, nameChars: number): { nameW: number; cell: number; gap: number; scroll: boolean } {
  const nameW = nameNeed(width, nameChars);
  const room = Math.max(0, width - nameW);
  const gap = room / weeks >= 14 ? 3 : 2;
  const fit = Math.floor((room - (weeks - 1) * gap) / weeks);
  return { nameW, cell: Math.max(HEAT_MIN, Math.min(HEAT_MAX, fit)), gap, scroll: fit < HEAT_MIN };
}

/** A habit's week in its year strip: nothing to say yet (every day ahead),
 *  nothing asked of it (not scheduled, or before it began), or how much of
 *  what it asked for was done, 0–4. */
export function weekLevel(cells: string[], target: number): number | "future" | "off" {
  if (cells.every((c) => c === "future")) return "future";
  if (cells.every((c) => c === "off" || c === "future")) return "off";
  const done = cells.filter((c) => c === "done").length;
  return done === 0 ? 0 : Math.max(1, Math.min(4, Math.ceil((4 * done) / Math.max(1, Math.min(target, 7)))));
}

/** Day numbers kept when a month is too narrow for all of them: the 1st,
 *  every fifth and today — less any right beside today, where two numbers
 *  would read as one ("1415"). `todayDom` is -9 when today is not shown. */
export function majorDay(dom: number, isToday: boolean, todayDom: number): boolean {
  return isToday || ((dom === 1 || dom % 5 === 0) && Math.abs(dom - todayDom) > 1);
}

/** A year heatmap cell's shade, 0 (nothing done) to 4 (everything). */
export function heatLevel(done: number, expected: number): number {
  return expected === 0 ? 0 : Math.min(4, Math.ceil((4 * done) / expected));
}

/** A past day in the year heatmap: "off" when nothing was asked of it and
 *  nothing done (before the habits began, a rest day), so it reads like the
 *  month grid's not-scheduled day rather than a missed one; else its shade.
 *  Something logged on a day that asked for nothing counts in full. */
export function dayLevel(done: number, expected: number): number | "off" {
  if (expected === 0) return done > 0 ? 4 : "off";
  return heatLevel(done, expected);
}

/** The year's month names, each over the week column its 1st falls in, so a
 *  name marks where its month begins. A span that opens mid-month names that
 *  month over its first column too, when there is room before the next name.
 *  `days` are YYYY-MM-DD from a Monday. */
export function monthColumns(days: string[]): { col: number; month: number }[] {
  const out: { col: number; month: number }[] = [];
  days.forEach((d, i) => {
    if (Number(d.slice(8, 10)) === 1) out.push({ col: Math.floor(i / 7), month: Number(d.slice(5, 7)) - 1 });
  });
  if (days.length && (out[0]?.col ?? Infinity) >= 3) out.unshift({ col: 0, month: Number(days[0].slice(5, 7)) - 1 });
  return out;
}

/** Three months, in weeks: the least a year view shows. */
export const YEAR_MIN_WEEKS = 13;

/** The first week a year view opens on, from each day's count of things done
 *  (Monday first): the week of the first log, so a young tracker is not a
 *  year of empty squares, but never fewer than three months before the end.
 *  Nothing logged: the whole range. */
export function yearFirstWeek(done: number[]): number {
  const first = done.findIndex((n) => n > 0);
  if (first < 0) return 0;
  const weeks = Math.ceil(done.length / 7);
  return Math.max(0, Math.min(Math.floor(first / 7), weeks - YEAR_MIN_WEEKS));
}

/** The days of a sideways-scrolled grid that are in view beside the pinned
 *  names: the first and last at least half shown. `view` is the width the
 *  days have (the scroller less the name column). */
export function visibleDays(scrollLeft: number, view: number, dayW: number, days: number): { first: number; last: number } {
  const clampDay = (n: number) => Math.max(0, Math.min(days - 1, n));
  const first = clampDay(Math.round(scrollLeft / dayW));
  return { first, last: Math.max(first, clampDay(Math.round((scrollLeft + view) / dayW) - 1)) };
}

/** A habit's mark fill from its category's palette name. The tag tokens are
 *  pill colours — a pale wash and a text tone, dark in a light theme — so a
 *  solid square takes the chart series of the same hue, which is made to be
 *  a fill in every theme. Null (the accent) for no colour or an unknown one. */
const MARK_FILL: Record<string, number> = {
  blue: 1, orange: 2, green: 3, red: 4, purple: 5, yellow: 6, pink: 8, brown: 9, gray: 10,
};
export function markFill(color: string | null | undefined): string | null {
  const n = color ? MARK_FILL[color] : undefined;
  return n ? `var(--chart-${n})` : null;
}
