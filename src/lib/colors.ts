// Tag/select color palette. Names are stored in schema YAML; the actual swatch
// values live as CSS custom properties (see tokens.css) so they adapt to the
// light/dark theme. An unknown name falls back to gray, so stored data is never
// "invalid" — it just renders neutral.

export const TAG_COLORS = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;

export type TagColor = (typeof TAG_COLORS)[number];

function normalize(color: string | undefined): TagColor {
  return (TAG_COLORS as readonly string[]).includes(color ?? "")
    ? (color as TagColor)
    : "gray";
}

/** The text colour for a pill of this colour: the theme's own tag foreground.
 *  tokens.css derives desktop palettes' foregrounds so each reaches 4.5:1 on
 *  its own fill while keeping its hue (mixing it toward the text colour here
 *  turned every chip cream on tan palettes); the stock themes' hand-picked
 *  pairs are 6.3:1 or better. */
export function tagText(color: string | undefined): string {
  return `var(--tag-${normalize(color)}-fg)`;
}

export function tagStyle(color: string | undefined): React.CSSProperties {
  const c = normalize(color);
  return {
    backgroundColor: `var(--tag-${c}-bg)`,
    color: tagText(c),
  };
}

/** Just the swatch background — for color-picker dots. */
export function swatchStyle(color: string): React.CSSProperties {
  const c = normalize(color);
  return { backgroundColor: `var(--tag-${c}-bg)` };
}

/** Concrete hex per palette name — for collaboration cursors, which need a real
 *  color value (they're rendered by BlockNote, outside our CSS variable scope). */
const CURSOR_HEX: Record<TagColor, string> = {
  gray: "#787774",
  brown: "#9f6b53",
  orange: "#d9730d",
  yellow: "#cb912f",
  green: "#448361",
  blue: "#337ea9",
  purple: "#9065b0",
  pink: "#c14c8a",
  red: "#d44c47",
};

export function cursorColor(color: string): string {
  return CURSOR_HEX[normalize(color)];
}

/** Deterministically assign a color to a never-seen-before option value, so
 *  auto-created options aren't all gray. */
export function autoColor(seed: string): TagColor {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  // Skip gray (index 0) so auto colors are visibly distinct from the fallback.
  return TAG_COLORS[1 + (h % (TAG_COLORS.length - 1))];
}

/** A chart mark (a slice, a bar) in an option's hue: between its pill's text
 *  and fill, so it is solid enough to read as a mark in either theme and is
 *  plainly the same colour as the pill and the timeline bar of that value. */
export function markColor(color: string | undefined): string {
  const c = normalize(color);
  return `color-mix(in oklab, var(--tag-${c}-fg) 62%, var(--tag-${c}-bg))`;
}

/** Each category of a select field in its option's colour (an option with
 *  none takes the colour its pill is drawn in, autoColor), so a donut of
 *  projects by area agrees with the area pills and the timeline beside it.
 *  Null when that would not tell the categories apart — two of them share a
 *  colour, or one is not an option at all ("Other", an empty value) — and
 *  the chart keeps its own palette. */
export function optionColors(names: string[], options: { name: string; color?: string | null }[]): Map<string, string> | null {
  if (!options.length || !names.length) return null;
  const byName = new Map(options.map((o) => [o.name, o.color || autoColor(o.name)]));
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const n of names) {
    const c = byName.get(n);
    if (!c || used.has(normalize(c))) return null;
    used.add(normalize(c));
    out.set(n, markColor(c));
  }
  return out;
}
