// One way to write a number, so the same value reads the same in every widget:
// a stat tile, a donut's centre, a table cell and a tooltip all say 1,549.09,
// never 1549.1 in one and 1,549.09 in another. Pure, so it is tested without
// a DOM (numberFormat.test.ts).

/** Building an Intl.NumberFormat is far dearer than using one: a table of
 *  amounts would make one per cell. One per option set, made once. */
const formats = new Map<string, Intl.NumberFormat>();

/** The shared formatter for `min`–`max` fraction digits, grouped. */
export function numberFormat(min: number, max: number): Intl.NumberFormat {
  const key = `${min}:${max}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(undefined, { minimumFractionDigits: min, maximumFractionDigits: max });
    formats.set(key, f);
  }
  return f;
}

/** A plain number: grouped, at most two decimals — 1,549.09, 12, 0.25. */
export function plainNumber(n: number): string {
  return isFinite(n) ? numberFormat(0, 2).format(n) : "—";
}

/** A share: at most one decimal and a `%` — 51.6%, 96%. */
export function percentNumber(n: number): string {
  return isFinite(n) ? `${numberFormat(0, 1).format(n)}%` : "—";
}

/** How a number should sound beside its neighbours: a negative (a balance
 *  under water, a day count past its deadline) is a warning, a zero is
 *  quieter than a real amount, anything else is plain. */
export type NumberTone = "negative" | "zero" | null;

export function numberTone(n: number | null): NumberTone {
  if (n === null || !isFinite(n)) return null;
  if (n < 0) return "negative";
  return n === 0 ? "zero" : null;
}

/** The decimals a column of plain numbers is written with: as many as its
 *  most precise value has, at most two — so 12.5 beside 3.25 reads 12.50,
 *  and a column of amounts lines up on its point. Whole numbers stay whole. */
export function columnDecimals(values: unknown[]): number {
  let d = 0;
  for (const v of values) {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (!isFinite(n) || Number.isInteger(n)) continue;
    const frac = String(n).split(".")[1] ?? "";
    // 1e-7 and friends have no "." part; they are as precise as we show.
    d = Math.max(d, frac.length || 2);
    if (d >= 2) return 2;
  }
  return d;
}

/** A plain number at a column's decimals, ungrouped (a year stays 2024). */
export function fixedNumber(n: number, decimals: number): string {
  return decimals > 0 ? n.toFixed(decimals) : String(n);
}
