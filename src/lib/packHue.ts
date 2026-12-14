// ── A template pack's own colour ─────────────────────────────────────────────
// Each marketplace card (and its pack page) is tinted in one hue picked from
// the pack's id, so it never changes between visits and neighbouring cards
// tell apart at a glance. The hues are the theme's chart colours, which every
// theme defines as clear mid tones; the accent (orange) and red are left out,
// since on a card they would read as "act here" or "something is wrong".
// Tested in packHue.test.ts.

/** The --chart-N tokens a pack may take: blue, green, purple, yellow, teal, pink. */
export const PACK_HUES = [1, 3, 5, 6, 7, 8] as const;

/** FNV-1a: spreads short, similar ids ("daily-note", "weekly-review") across
 *  the hues far better than a multiply-by-31 hash, which bunched six of the
 *  nine featured packs on one colour. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** The pack's hue as a CSS colour: `var(--chart-N)`. */
export function packHue(id: string): string {
  return `var(--chart-${PACK_HUES[fnv1a(id) % PACK_HUES.length]})`;
}
