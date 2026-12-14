// ── Modal ─────────────────────────────────────────────────────────────────────
// The one overlay every dialog in the shell sits in: a scrim that recedes the
// page (a wash plus a blur, never a grey veil), a panel on the overlay
// shadow, a header with the title and a ×, and a footer with at most one
// accent primary button on the right. Keyboard handling (Escape, arrows)
// stays with each dialog — they differ — so this is only the frame.

import { CSSProperties, KeyboardEvent, ReactNode, Ref } from "react";
import { CloseIcon } from "./icons";
import styles from "./Modal.module.css";

/** Shared classes for buttons and keycaps inside a modal (`modal.primary`…). */
export const modal = styles;

export function Modal({
  label, onClose, width = 560, placement = "top", layer, className, panelRef, onKeyDown, children,
}: {
  /** The dialog's accessible name. */
  label: string;
  /** A press on the scrim (not a drag that ends there) closes. */
  onClose: () => void;
  /** The panel's width on a desktop; a phone always gets the full width. */
  width?: number;
  /** "top" for pickers (they grow downward), "center" for forms. */
  placement?: "top" | "center";
  /** z-index, for the few overlays opened from inside another (default 1000). */
  layer?: number;
  className?: string;
  panelRef?: Ref<HTMLDivElement>;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  return (
    <div
      className={styles.scrim}
      data-placement={placement}
      style={layer ? { zIndex: layer } : undefined}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={panelRef}
        className={`${styles.panel} ${className ?? ""}`}
        style={{ "--modal-width": `${width}px` } as CSSProperties}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </div>
  );
}

export function ModalHeader({ icon, title, meta, onClose, children }: {
  icon?: ReactNode;
  title?: ReactNode;
  /** Quiet text before the × (a count, a destination). */
  meta?: ReactNode;
  onClose: () => void;
  /** Extra header content after the title (crumbs, a search field). */
  children?: ReactNode;
}) {
  return (
    <div className={styles.head}>
      {icon && <span className={styles.headIcon}>{icon}</span>}
      {title && <h2 className={styles.title}>{title}</h2>}
      {children}
      {meta && <span className={styles.meta}>{meta}</span>}
      <button className={styles.close} onClick={onClose} title="Close (Esc)" aria-label="Close">
        <CloseIcon size={15} />
      </button>
    </div>
  );
}

export function ModalFooter({ hint, children }: { hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.foot}>
      <span className={styles.footHint}>{hint}</span>
      {children}
    </div>
  );
}

/** A keycap. `hint` marks it as a keyboard hint, hidden on touch screens. */
export function Kbd({ children, hint = true }: { children: ReactNode; hint?: boolean }) {
  return <kbd className={`${styles.kbd} ${hint ? "kbd-hint" : ""}`}>{children}</kbd>;
}
