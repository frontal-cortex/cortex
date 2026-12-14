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

/** The text colour for a pill of this colour. A desktop palette's tag
 *  foreground is its hue pulled only a quarter of the way to the text colour,
 *  which on the pill's own wash fell to 2.3–3:1 on half of Omarchy's themes;
 *  pulled 60% of the way it holds 4.5:1 on every bundled dark theme while the
 *  hue still shows. (The light palettes' own foreground is too pale to get
 *  there from here; that is tokens.css's to fix.) The stock themes'
 *  foregrounds only gain from the same mix. */
export function tagText(color: string | undefined): string {
  const c = normalize(color);
  return `color-mix(in oklab, var(--tag-${c}-fg) 40%, var(--text-primary))`;
}

/** Inline style for a colored pill, resolving to theme-aware CSS variables. */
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
