// The one way a view, a chart or a panel says "nothing here yet": an icon,
// a title, one line of hint and, when there is an obvious first step, the
// button that takes it. Before this, "No data points yet.", "No milestones
// yet. + New milestone" and the tracker's titled card each had a layout of
// their own.
//
//   inline — one compact line on the content's left edge (icon, words, the
//            first step) for a table, list or panel that would otherwise be
//            one empty line; in a column under 420px the step goes under
//            the words. Every embedded view says it this one way;
//   block  — centred in a quiet box of the height the content would take,
//            for a chart or a grid, so the page does not jump when data comes.

import type { ReactNode } from "react";
import styles from "./EmptyState.module.css";

export interface EmptyAction {
  label: ReactNode;
  onClick: () => void;
  title?: string;
}

export function EmptyState({ icon, title, hint, action, size = "inline", minHeight, className }: {
  icon?: ReactNode;
  title: ReactNode;
  hint?: ReactNode;
  action?: EmptyAction;
  size?: "inline" | "block";
  /** A block's height, so it holds the room the content would take. */
  minHeight?: number;
  className?: string;
}) {
  const body = (<>
    {icon && <span className={styles.icon} aria-hidden="true">{icon}</span>}
    <div className={styles.text}>
      <div className={styles.title}>{title}</div>
      {hint && <div className={styles.hint}>{hint}</div>}
    </div>
    {action && (
      <button type="button" className={`btn btn-secondary ${styles.action}`} title={action.title} onClick={action.onClick}>
        {action.label}
      </button>
    )}
  </>);
  if (size === "block") {
    return (
      <div className={`${styles.empty} ${styles.block} ${className ?? ""}`} style={minHeight ? { minHeight } : undefined} role="status">
        {body}
      </div>
    );
  }
  // The outer box is what the layout asks the width of (a container query):
  // one line when there is room for it, the step under the words when not.
  return (
    <div className={`${styles.inline} ${className ?? ""}`} role="status">
      <div className={`${styles.empty} ${styles.line} ${icon ? "" : styles.noIcon}`}>{body}</div>
    </div>
  );
}
