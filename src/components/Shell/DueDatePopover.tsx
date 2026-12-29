// The calendar a task's day is chosen on. It is the date field's own
// calendar (`Calendar` in DatePicker.tsx) standing alone: a task's day is
// picked, never typed, so there is no field. It hangs under the task's chip,
// or under the caret while `@due` is being typed (lib/dueDateExtension.ts),
// and follows it when the page scrolls.

import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DefaultReactSuggestionItem } from "@blocknote/react";
import { insertOrUpdateBlockForSlashMenu } from "@blocknote/core/extensions";
import { Calendar, CalendarHandle, ymd } from "./DatePicker";
import { CalendarIcon } from "./icons";
import picker from "./DatePicker.module.css";

/** Where the calendar hangs, in viewport coordinates: a chip's box or the caret's. */
export interface DueAnchor { left: number; top: number; bottom: number }

interface Props {
  /** The task's day; null when it has none yet. */
  day: string | null;
  /** Asked again whenever the page moves; null keeps the last place. */
  anchor: () => DueAnchor | null;
  /** Take the focus on opening (asked for from the chip or a menu). While
   *  `@due` is being typed it stays in the text, and the host hands it over. */
  autoFocus: boolean;
  /** A day, or null for "No date". */
  onPick: (day: string | null) => void;
  /** Escape gives the text its focus back; a click or Tab away does not take it. */
  onClose: (why: "escape" | "away") => void;
}

// Until it has been measured: the popover's width and a full six-week month.
const WIDTH = 246;
const HEIGHT = 276;

function placeBy(a: DueAnchor, width: number, height: number): { left: number; top: number } {
  const below = window.innerHeight - a.bottom;
  const above = below < height + 8 && a.top > height + 8;
  return {
    left: Math.round(Math.max(8, Math.min(a.left, window.innerWidth - width - 8))),
    top: Math.round(above ? a.top - height - 4 : a.bottom + 4),
  };
}

export const DueDatePopover = forwardRef<CalendarHandle, Props>(function DueDatePopover(
  { day, anchor, autoFocus, onPick, onClose }, ref,
) {
  const boxRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [at, setAt] = useState(() => placeBy(anchor() ?? { left: 8, top: 8, bottom: 8 }, WIDTH, HEIGHT));

  useLayoutEffect(() => {
    const place = () => {
      const a = anchorRef.current();
      const box = boxRef.current?.getBoundingClientRect();
      if (!a || !box) return;
      const next = placeBy(a, box.width, box.height);
      setAt((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, []);

  useEffect(() => {
    const away = (e: MouseEvent) => {
      const target = e.target as Element | null;
      // A click on a chip is the chip's to answer: it closes this, or moves it.
      if (boxRef.current?.contains(target) || target?.closest?.("[data-due-chip]")) return;
      closeRef.current("away");
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  const today = new Date();
  const todayStr = ymd(today);
  const tomorrow = ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1));

  return (
    <div
      ref={boxRef}
      className={picker.popover}
      style={{ position: "fixed", left: at.left, top: at.top, zIndex: 2000 }}
      role="dialog"
      aria-label="Due date"
      data-due-popover
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose("escape");
      }}
      onBlur={(e) => {
        // Tab past the last choice: the calendar does not stay open behind the focus.
        if (boxRef.current?.contains(e.relatedTarget as Node) || !document.hasFocus()) return;
        onClose("away");
      }}
    >
      <Calendar
        ref={ref}
        selected={day ?? ""}
        start={day ?? todayStr}
        autoFocus={autoFocus}
        standalone
        onPick={onPick}
        onEscape={() => onClose("escape")}
        actions={[
          { label: "Today", run: () => onPick(todayStr) },
          { label: "Tomorrow", run: () => onPick(tomorrow) },
          ...(day ? [{ label: "No date", run: () => onPick(null) }] : []),
        ]}
      />
    </div>
  );
});

/** "Due date" in the slash menu: the calendar for the task the caret is in.
 *  A paragraph becomes a task once a day is chosen; anywhere else a new task
 *  is started below, the way "Check List" would. */
export function dueDateSlashItem(editor: any, open: (blockId: string) => void): DefaultReactSuggestionItem {
  return {
    title: "Due date",
    subtext: "Pick a day for this task on a calendar",
    aliases: ["due", "date", "deadline", "task", "todo", "when"],
    group: "Basic blocks",
    icon: <CalendarIcon size={18} />,
    onItemClick: () => {
      const block = editor.getTextCursorPosition().block;
      const task = block.type === "checkListItem" || block.type === "paragraph"
        ? block
        : insertOrUpdateBlockForSlashMenu(editor, { type: "checkListItem" } as never);
      open(task.id);
    },
  };
}
