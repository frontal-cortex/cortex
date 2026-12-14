// ── Keycaps ───────────────────────────────────────────────────────────────────
// The one way a key is drawn: `Kbd` is a single cap, `Keys` a whole shortcut
// as separate caps ("Ctrl+Shift+P" → Ctrl Shift P), with alternatives
// ("Tab / Shift+Tab") divided by a quiet slash. Both are keyboard hints by
// default, hidden on touch screens (`kbd-hint`, index.css).

import { ReactNode } from "react";
import { keyCaps } from "../../lib/keycaps";
import styles from "./Kbd.module.css";

/** A keycap. `hint` (default) hides it on touch screens. */
export function Kbd({ children, hint = true, className }: { children: ReactNode; hint?: boolean; className?: string }) {
  return <kbd className={`${styles.kbd} ${hint ? "kbd-hint" : ""} ${className ?? ""}`}>{children}</kbd>;
}

/** A shortcut as display keys (`shortcutFor(...)`, `formatKeys(...)`). */
export function Keys({ combo, hint = true, className, title }: { combo: string; hint?: boolean; className?: string; title?: string }) {
  const alternatives = keyCaps(combo);
  return (
    <span className={`${styles.keys} ${hint ? "kbd-hint" : ""} ${className ?? ""}`} title={title} aria-label={combo}>
      {/* The slash ends the alternative before it, so a run that wraps
          breaks after "/" and never starts a line with one. */}
      {alternatives.map((caps, i) => (
        <span key={i} className={styles.chord}>
          {caps.map((k, j) => <kbd key={j} className={styles.kbd} aria-hidden>{k}</kbd>)}
          {i < alternatives.length - 1 && <span className={styles.or} aria-hidden>/</span>}
        </span>
      ))}
    </span>
  );
}
