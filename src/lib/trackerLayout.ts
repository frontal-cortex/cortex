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
  /** The table's own minimum width, for the scroll case. */
  minWidth: number;
}

export const STREAK_W = 56;
export const WEEK_W = 52;
const NAME_MAX = 220;

export function dayGridLayout(width: number, days: number, opts: { month: boolean; touch: boolean }): DayGridLayout {
  const { month, touch } = opts;
  const streakCol = month ? width >= 640 : width >= 420;
  const weekCol = !month && width >= 560;
  const stats = (streakCol ? STREAK_W : 0) + (weekCol ? WEEK_W : 0);
  // The name column starts from a floor and takes what the days would not
  // use at a comfortable size, up to a ceiling: a long name is read whole
  // where there is room for it, and never squeezes the days.
  const floor = width >= 720 ? 176 : width >= 560 ? 136 : 108;
  const comfy = month ? 14 : touch ? 32 : 40;
  const nameW = Math.max(floor, Math.min(NAME_MAX, width - stats - days * comfy));
  const fixed = nameW + stats;
  // A week's days are always something to hit; a month's are on a phone, and
  // on a desktop may shrink to a pointer-sized square.
  const minDay = month && !touch ? 12 : 28;
  const fit = days > 0 ? Math.floor((Math.max(0, width - fixed)) / days) : minDay;
  const dayW = Math.max(minDay, fit);
  const scroll = fit < minDay;
  const markSize = month
    ? Math.max(9, Math.min(18, dayW - 4))
    : Math.max(20, Math.min(28, dayW - 10));
  return {
    nameW,
    dayW,
    minDay,
    markSize,
    streakCol,
    weekCol,
    dow: dayW >= 40 ? "long" : "short",
    allNumbers: !month || dayW >= 22,
    scroll,
    minWidth: fixed + days * minDay,
  };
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
