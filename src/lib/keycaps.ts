// ── Keycaps: a shortcut as the keys you press ────────────────────────────────
// One parser behind every keycap in the app (Kbd.tsx), so "Ctrl+Shift+P" is
// three caps in the palette, the shortcut overlay and the home cards alike.
// Pure, so it is tested without a DOM (keycaps.test.ts).

/** macOS modifier glyphs, which formatKeys writes run together ("⌘⇧K"). */
const MAC_MODS = new Set(["⌘", "⌥", "⇧", "⌃"]);

/** Keys the keymap spells out that a cap names short, as keyboards print
 *  them — so one overlay never says "Escape" in one row and "Esc" in another. */
const CAP_NAME: Record<string, string> = { Escape: "Esc", Delete: "Del" };

/** One chord as caps: "Ctrl+Shift+P" → [Ctrl, Shift, P]; "⌘⇧K" → [⌘, ⇧, K];
 *  "Ctrl++" keeps its "+" key; "↑ ↓" (keys pressed in turn) → [↑, ↓]. */
export function chordCaps(chord: string): string[] {
  const out: string[] = [];
  for (const word of chord.trim().split(/\s+/).filter(Boolean)) {
    // A "+" between keys joins them; a trailing "+" is the key itself.
    for (let part of word.split(/\+(?!$)/)) {
      while (part.length > 1 && MAC_MODS.has(part[0])) { out.push(part[0]); part = part.slice(1); }
      if (part) out.push(CAP_NAME[part] ?? part);
    }
  }
  return out;
}

/** Alternatives as written in the keymap ("Tab / Shift+Tab", "↑ ↓ / j k"),
 *  each as its caps. A lone "/" is the slash key, not a separator. */
export function keyCaps(keys: string): string[][] {
  return keys.split(" / ").map(chordCaps).filter((caps) => caps.length > 0);
}
