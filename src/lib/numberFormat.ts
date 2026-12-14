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
