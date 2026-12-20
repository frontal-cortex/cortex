import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./Start.module.css";
import { ChevronDownIcon, MoreIcon } from "./icons";

export type Page =
  | "Home"
  | "Tools & settings"
  | "All tasks"
  | "Today"
  | "View all"
  | "Hidden"
  | "Weekly review"
  | "Schedule"
  | "Decisions"
  | "Organizer"
  | "30-day check"
  | "Google";
export const HomeNav = createContext<{
  page: Page;
  go: (page: Page) => void;
  resume?: { path: string; title: string; open: () => void };
  start: () => void;
  addTask: () => void;
  write?: ReactNode;
  recent?: (omit?: string) => ReactNode;
  noteTitle?: (path: string) => string | undefined;
}>({ page: "Home", go: () => {}, start: () => {}, addTask: () => {} });

export function More({ label, children, text }: { label: string; children: ReactNode; text?: string }) {
  const root = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      const el = root.current;
      if (el?.open && !el.contains(e.target as Node)) el.open = false;
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  return (
    <details
      onToggle={(e) => setOpen(e.currentTarget.open)}
      ref={root}
      className={styles.more}
      onKeyDown={(e) => {
        if (e.key === "Escape" && root.current?.open) {
          e.stopPropagation();
          root.current.open = false;
          root.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label={label} title={label}>
        {text}
        {text ? <ChevronDownIcon size={14} /> : <MoreIcon size={18} />}
      </summary>
      <div
        className={styles.menu}
        onClick={(e) => {
          if ((e.target as Element).closest("button") && root.current) {
            root.current.open = false;
            root.current.querySelector("summary")?.focus();
          }
        }}
      >
        {children}
      </div>
    </details>
  );
}
