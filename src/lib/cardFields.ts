// Which of a row's properties a card shows, and in what order. A card is a
// summary, not the row: where a task stands (its status) leads beside the
// title, then what decides what to do next (priority, due date), then the
// rest, and derived numbers and completion stamps last — so a "Days left"
// formula never pushes the status off a four-line card, and a done card's
// "Completed" date does not shift "Due" down. Pure, so it is tested without a
// DOM (cardFields.test.ts).

export interface CardField {
  key: string;
  /** The schema type (`status`, `select`, `date`, `formula`…), when typed. */
  type?: string;
  /** Holds a day: a date property or a date-typed column. */
  date?: boolean;
  /** Worked out, not typed in: a formula, a rollup, a reverse relation. */
  computed?: boolean;
}

const PILL_TYPES = new Set(["status", "select", "multi_select", "person"]);
const PRIORITY = /^(priority|prio|importance|urgency)$/i;
const DUE = /(^|_)(due|deadline)(_|$)/i;
const DONE_STAMP = /^(completed|completed_on|completed_at|done_on|finished|finished_on|closed|closed_on)$/i;

function isStatus(f: CardField): boolean {
  return f.type === "status" || (f.key.toLowerCase() === "status" && (!f.type || PILL_TYPES.has(f.type)));
}

/** A field that holds a day something is due by. */
export function isDueField(f: CardField): boolean {
  return !!f.date && DUE.test(f.key);
}

function tier(f: CardField): number {
  if (isStatus(f)) return 0;
  if (DONE_STAMP.test(f.key)) return 6;
  if (PRIORITY.test(f.key)) return 1;
  if (isDueField(f)) return 2;
  if (f.computed) return 5;
  if (f.type && PILL_TYPES.has(f.type)) return 3;
  return 4;
}

/** `fields` most useful first; fields of the same kind keep their order. */
export function rankCardFields<T extends CardField>(fields: T[]): T[] {
  return fields.map((f, i) => ({ f, i, t: tier(f) })).sort((a, b) => a.t - b.t || a.i - b.i).map((x) => x.f);
}

/** The field a card shows beside its title: the status, else (a table
 *  grouped by something) nothing — the section heading already says it. */
export function leadField<T extends CardField>(fields: T[], group?: string | null): T | null {
  return fields.find((f) => isStatus(f) && f.key !== group) ?? null;
}

const DONE_VALUE = /^(done|complete|completed|closed|cancell?ed|dropped|archived|finished)$/i;

/** A status that means the work is over ("Done", "Finished"): a board's
 *  lane of these reads quieter than the lanes still in play. */
export function isDoneValue(status: string): boolean {
  return DONE_VALUE.test(status.trim());
}

/** A due day that has passed on a row that is not finished: the view should
 *  flag it. `day` and `today` are `YYYY-MM-DD`; `status` is the row's status
 *  text, empty when it has none. */
export function isOverdue(day: string, today: string, status = ""): boolean {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return false;
  return day.slice(0, 10) < today && !DONE_VALUE.test(status.trim());
}

/** How many days past due a row is: 0 when it is not overdue (see
 *  `isOverdue`). Whole calendar days, so a time on `day` does not count. */
export function daysOverdue(day: string, today: string, status = ""): number {
  if (!isOverdue(day, today, status)) return 0;
  const utc = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((utc(today) - utc(day)) / 86_400_000);
}

/** "1 day late", "12 days late" — an overdue date said in words, so it does
 *  not rest on the red alone. */
export function lateText(days: number): string {
  return `${days} ${days === 1 ? "day" : "days"} late`;
}

const DAYS_LEFT = /^days?[_ -]?(left|until|remaining|to[_ -]?go)$/i;

/** A count of days to a deadline ("days_left"): on a card that already says
 *  how late the due date is, it repeats it. */
export function isDaysLeftField(f: CardField): boolean {
  return DAYS_LEFT.test(f.key);
}
