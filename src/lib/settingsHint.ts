// Settings help reads in one line: the first sentence (what the setting
// does) stays, the rest (edge cases, file formats) folds behind "More".

/** Below this, a hint is short enough to show whole. */
const FOLD_OVER = 100;
/** A tail shorter than this costs less to read than a "More" to open. */
const MIN_REST = 30;

/**
 * Split a hint after its first sentence: a `.`, `!` or `?` followed by a
 * space and a capital letter (so "colors.toml" and "e.g. x" don't split).
 * `rest` is null when the hint should be shown whole.
 */
export function splitHint(hint: string): { lead: string; rest: string | null } {
  if (hint.length <= FOLD_OVER) return { lead: hint, rest: null };
  const m = hint.match(/^(.+?[.!?])\s+(?=[A-Z0-9“"(])/s);
  if (!m) return { lead: hint, rest: null };
  const lead = m[1];
  const rest = hint.slice(m[0].length);
  if (rest.length < MIN_REST) return { lead: hint, rest: null };
  return { lead, rest };
}
