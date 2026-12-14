// What a stat tile says beyond its number: the unit it is counted in, and —
// for a change ("vs last month", "Δ weight") — which way it went and whether
// that is good. The engine returns the number and its format; the rest is
// read from the tile's own entry in the spec (`unit:`, `delta:`) and the
// field's schema. Pure, so it is tested without a DOM (statTiles.test.ts).

import type { StatEntry } from "./visualSpec.ts";

/** The label the engine gives an entry: `label`, else what it measures. */
export function entryLabel(e: StatEntry): string {
  return (e.label || e.field || e.expr || e.agg || "Stat").trim();
}

/** Which way is better for a change: `up` (more is good — saved, earned),
 *  `down` (less is good — spent, weight lost). */
export type DeltaSense = "up" | "down";

/** Whether a tile is a change, and which way is good. `delta: true | up`
 *  and `delta: down | invert` say so; `delta: false` says it is not. A
 *  label that reads as a comparison ("vs last month", "change", "Δ") is a
 *  change where more is good, unless the entry says otherwise. */
export function deltaSense(e: StatEntry | undefined, label: string): DeltaSense | null {
  const d = e?.delta?.trim().toLowerCase();
  if (d === "false" || d === "no" || d === "none") return null;
  if (d === "down" || d === "invert" || d === "inverted" || d === "lower") return "down";
  if (d === "true" || d === "yes" || d === "up" || d === "higher") return "up";
  return isChangeLabel(label) ? "up" : null;
}

/** "vs last month", "Change", "Growth", "Δ weight", "± target". */
export function isChangeLabel(label: string): boolean {
  return /^(vs\.?|versus)\s|\b(change|growth|delta|difference)\b|[Δ±]/i.test(label.trim());
}

export type DeltaTone = "good" | "bad" | "flat";

/** The glyph and tone of a change of `n`: ▲ for a rise, ▼ for a fall, good
 *  or bad by the tile's sense; no glyph for no change. */
export function deltaOf(n: number, sense: DeltaSense): { glyph: string; tone: DeltaTone } {
  if (!isFinite(n) || n === 0) return { glyph: "", tone: "flat" };
  const up = n > 0;
  return { glyph: up ? "▲" : "▼", tone: up === (sense === "up") ? "good" : "bad" };
}

/** Where a unit goes: a currency symbol before the number ($12, €3.50), a
 *  word or an abbreviation after it (72 kg, 1,850 kcal). */
export function unitSide(unit: string): "prefix" | "suffix" {
  return /^[^\p{L}\d\s]{1,3}$/u.test(unit.trim()) ? "prefix" : "suffix";
}

/** The unit of each entry, by label: its own `unit:`, else its field's
 *  schema unit (`unit:` on the property). A formula over other tiles
 *  (`Net = Earned - Spent`) takes the unit its tiles share in the same
 *  format, so a net of two amounts in € is in € too. */
export function statUnits(
  entries: StatEntry[],
  schemaUnit: (source: string, field: string) => string | undefined,
  defaultSource: string,
  /** The format the engine settled on per label (the entry's, else the field's). */
  formatOf: (label: string) => string | undefined = () => undefined,
): Map<string, string> {
  const fmt = (e: StatEntry) => formatOf(entryLabel(e)) ?? e.format ?? "";
  const out = new Map<string, string>();
  const byFormat = new Map<string, Set<string>>();
  for (const e of entries) {
    const unit = e.unit?.trim() || (e.expr ? undefined : schemaUnit(e.source || defaultSource, e.field || "title"));
    if (!unit) continue;
    out.set(entryLabel(e), unit);
    const f = fmt(e);
    byFormat.set(f, (byFormat.get(f) ?? new Set()).add(unit));
  }
  for (const e of entries) {
    const f = fmt(e);
    if (!e.expr || out.has(entryLabel(e)) || !f || f === "percent") continue;
    const shared = byFormat.get(f);
    if (shared?.size === 1) out.set(entryLabel(e), [...shared][0]);
  }
  return out;
}

/** How a formula names a tile: its label in snake case (`Last month` →
 *  `last_month`), as the engine binds it. */
function statKey(label: string): string {
  return label.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");
}

/** A comparison tile's label with the measure it compares: "vs last month"
 *  over `(spent - last_month) / last_month` reads "Spent vs last month" —
 *  the first tile on show its formula names. A label that already says what
 *  it compares, or a formula naming no shown tile, is kept as written. */
export function changeLabel(e: StatEntry | undefined, label: string, entries: StatEntry[]): string {
  if (!e?.expr || !/^(vs\.?|versus)\s/i.test(label.trim())) return label;
  const shown = new Map<string, string>();
  for (const o of entries) {
    const l = entryLabel(o);
    if (o === e || l === label || o.hidden === "true") continue;
    shown.set(statKey(l), l);
  }
  for (const word of e.expr.match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? []) {
    const hit = shown.get(word.toLowerCase());
    if (hit) return `${hit} ${label.trim()}`;
  }
  return label;
}

/** How many tiles to a row on a phone under 420px: two, so a money figure
 *  and a two-line label fit — or three when there are exactly three, which
 *  two to a row would leave one alone. Null leaves it to balancedColumns. */
export function phoneTileColumns(width: number, count: number): number | null {
  if (width <= 0 || width >= 420 || count < 2) return null;
  return count === 3 ? 3 : 2;
}
