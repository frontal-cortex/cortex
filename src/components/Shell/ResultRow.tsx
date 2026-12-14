// ── Result row ────────────────────────────────────────────────────────────────
// One row design for every list that answers a query — the quick switcher,
// the command palette and the tag page: an icon, the title with the match
// highlighted, a quiet second line only when there is something to say (a
// matched tag, an excerpt), and on the right the folder or keycaps. All in
// the UI face; nothing in mono.

import { Fragment, ReactNode } from "react";
import { matchRange } from "../../lib/results";
import styles from "./ResultRow.module.css";

/** `text` with the first match of `query` marked. */
export function Highlight({ text, query }: { text: string; query?: string }) {
  const range = query ? matchRange(text, query) : null;
  if (!range) return <>{text}</>;
  const [a, b] = range;
  return (
    <Fragment>
      {text.slice(0, a)}<mark className={styles.mark}>{text.slice(a, b)}</mark>{text.slice(b)}
    </Fragment>
  );
}

export function ResultRow({
  id, index, icon, title, query, detail, titleAfter, meta, trail, active, onActivate, onPick, tooltip,
}: {
  id?: string;
  /** Position in the list (`data-idx`), for scrolling the active row into view. */
  index: number;
  icon: ReactNode;
  title: string;
  /** Highlighted in the title. */
  query?: string;
  /** The second line. */
  detail?: ReactNode;
  /** Small things on the title's own line, after it (a note's other tags). */
  titleAfter?: ReactNode;
  /** Right-aligned quiet text that gives way to the title (a folder). */
  meta?: string;
  /** Right-aligned: keycaps, a count. */
  trail?: ReactNode;
  active: boolean;
  /** The pointer moved onto the row. Moved, not entered: a list scrolling
   *  under a still pointer must not steal the keyboard's selection. */
  onActivate: () => void;
  onPick: () => void;
  tooltip?: string;
}) {
  return (
    <div
      id={id}
      data-idx={index}
      role="option"
      aria-selected={active}
      className={`${styles.row} ${active ? styles.active : ""}`}
      onMouseMove={active ? undefined : onActivate}
      onClick={onPick}
      title={tooltip}
    >
      <span className={styles.icon}>{icon}</span>
      <span className={styles.text}>
        {titleAfter ? (
          <span className={styles.titleLine}>
            <span className={styles.title}><Highlight text={title} query={query} /></span>
            {titleAfter}
          </span>
        ) : (
          <span className={styles.title}><Highlight text={title} query={query} /></span>
        )}
        {detail && <span className={styles.detail}>{detail}</span>}
      </span>
      {meta && <span className={styles.meta}>{meta}</span>}
      {trail && <span className={styles.trail}>{trail}</span>}
    </div>
  );
}

/** The list's footer: which keys do what. Hidden on touch screens. */
export function ResultKeys({ children }: { children: ReactNode }) {
  return <div className={`${styles.keys} kbd-hint`}>{children}</div>;
}
