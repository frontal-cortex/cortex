// The one way a view, a chart or a panel says "nothing here yet": an icon,
// a title, one line of hint and, when there is an obvious first step, the
// button that takes it. Before this, "No data points yet.", "No milestones
// yet. + New milestone" and the tracker's titled card each had a layout of
// their own.
//
//   inline — a row on the content's left edge, for a table, list or panel
//            that would otherwise be one empty line;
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
  return (
    <div
      className={`${styles.empty} ${size === "block" ? styles.block : styles.inline} ${className ?? ""}`}
      style={minHeight ? { minHeight } : undefined}
      role="status"
    >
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
    </div>
  );
}
