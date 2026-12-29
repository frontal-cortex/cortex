// A date field that is still a text field. Typed input is welcome — it is the
// fastest way to enter a date — but what lands in the file is always a real
// calendar day in `YYYY-MM-DD` (2026-13-45 is refused, not written). The
// calendar popover is the other way in: click a day, or steer with the
// keyboard (arrows move a day / a week, PageUp/PageDown a month, Enter picks).
//
// Used by the data table's date cells, the properties panel and the calendar
// view's "New row", so a date is entered the same way everywhere. At rest it
// reads the way every other date in the app does ("24 Nov"); the ISO text
// to type over comes back the moment the field takes focus.
//
// The calendar itself is `Calendar`, further down: the month, its keys and
// the quick choices under it, with no field attached. A task's due chip in
// the editor opens that alone (DueDatePopover.tsx): there the day is chosen,
// never typed.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState, KeyboardEvent as ReactKeyboardEvent } from "react";
import { CalendarIcon } from "./icons";
import { formatMonth, formatWeekday, friendlyDate } from "../../lib/displayDate";
import styles from "./DatePicker.module.css";

/** Monday to Sunday in the reader's language, two letters a day (1 Jan 2024
 *  was a Monday). */
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => formatWeekday(new Date(2024, 0, 1 + i), "short").slice(0, 2));

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` for a local Date. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The calendar day a typed value names — `2026-9-8` and `2026-09-08` both
 *  become `2026-09-08`; an ISO date-time keeps its time part. Null when the
 *  text is not a date or names a day that does not exist (2026-02-30). */
export function normalizeDate(text: string): string | null {
  const m = text.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(T\S+)?$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return null;
  if (d > new Date(y, mo, 0).getDate()) return null;
  return `${m[1]}-${pad(mo)}-${pad(d)}${m[4] ?? ""}`;
}

function parseYmd(s: string): Date | null {
  const n = normalizeDate(s);
  if (!n) return null;
  return new Date(Number(n.slice(0, 4)), Number(n.slice(5, 7)) - 1, Number(n.slice(8, 10)));
}

interface Props {
  /** The stored value: "" or a date string. */
  value: string;
  /** A valid, normalised date — or "" to clear. Never called with junk. */
  onChange: (next: string) => void;
  /** Escape in the field, or a blur with nothing to commit. */
  onCancel?: () => void;
  /** Focus the field and open the calendar right away (a table cell being edited). */
  autoFocus?: boolean;
  placeholder?: string;
  /** Extra class for the text input, so a host can lend it its own field look. */
  inputClassName?: string;
}

export function DatePicker({ value, onChange, onCancel, autoFocus, placeholder = "YYYY-MM-DD", inputClassName }: Props) {
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(!!autoFocus);
  const [invalid, setInvalid] = useState(false);
  const [focused, setFocused] = useState(!!autoFocus);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const calendarRef = useRef<CalendarHandle>(null);
  // The day a calendar about to open starts on, and whether it takes the
  // focus (asked for with ↓ or the button) or leaves it in the field.
  const [start, setStart] = useState(() => ({ day: ymd(parseYmd(value) ?? new Date()), focus: false }));

  useEffect(() => { setDraft(value); setInvalid(false); }, [value]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const pick = (day: string) => {
    setDraft(day);
    setInvalid(false);
    setOpen(false);
    onChange(day);
    inputRef.current?.focus();
  };

  /** Commit what was typed: a real day, or empty to clear; else flag it and keep typing. */
  const commitDraft = (): boolean => {
    const t = draft.trim();
    if (t === "") { setInvalid(false); if (value !== "") onChange(""); else onCancel?.(); return true; }
    const n = normalizeDate(t);
    if (!n) { setInvalid(true); return false; }
    setInvalid(false);
    setDraft(n);
    if (n !== value) onChange(n); else onCancel?.();
    return true;
  };

  const openGrid = () => {
    const day = ymd(parseYmd(draft) ?? parseYmd(value) ?? new Date());
    if (open && calendarRef.current) { calendarRef.current.focusDay(day); return; }
    setStart({ day, focus: true });
    setOpen(true);
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (commitDraft()) setOpen(false); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); setDraft(value); setInvalid(false); onCancel?.(); }
    else if (e.key === "ArrowDown" || (e.altKey && e.key === "ArrowUp")) { e.preventDefault(); e.stopPropagation(); openGrid(); }
  };

  // Leaving the whole control (input + popover) commits a typed day, so a Tab
  // away behaves like Enter; junk is dropped rather than written.
  const onBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (wrapRef.current?.contains(e.relatedTarget as Node)) return;
    setFocused(false);
    setOpen(false);
    const t = draft.trim();
    if (t !== "" && !normalizeDate(t)) { setDraft(value); setInvalid(false); onCancel?.(); return; }
    commitDraft();
  };

  return (
    <div className={styles.wrap} ref={wrapRef} onBlur={onBlur}>
      <div className={`${styles.field} ${invalid ? styles.fieldInvalid : ""}`}>
        <input
          ref={inputRef}
          className={`${styles.input} ${inputClassName ?? ""}`}
          value={focused || invalid || !normalizeDate(draft) ? draft : friendlyDate(draft)}
          placeholder={placeholder}
          spellCheck={false}
          autoFocus={autoFocus}
          inputMode="numeric"
          aria-invalid={invalid || undefined}
          title={invalid ? "Not a date — use YYYY-MM-DD" : "Type a date, or ↓ for the calendar"}
          onChange={(e) => { setDraft(e.target.value); setInvalid(false); }}
          onFocus={() => setFocused(true)}
          onKeyDown={onInputKey}
        />
        <button
          type="button"
          className={styles.toggle}
          tabIndex={-1}
          title="Pick a date"
          aria-label="Pick a date"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (open ? setOpen(false) : openGrid())}
        >
          <CalendarIcon size={13} />
        </button>
      </div>
      {open && (
        <div className={styles.popover}>
          <Calendar
            ref={calendarRef}
            selected={normalizeDate(value)?.slice(0, 10) ?? ""}
            start={start.day}
            autoFocus={start.focus}
            onPick={pick}
            onEscape={() => { setOpen(false); inputRef.current?.focus(); }}
            actions={[
              { label: "Today", run: () => pick(ymd(new Date())) },
              ...(value !== "" ? [{ label: "Clear", run: () => { setDraft(""); setOpen(false); onChange(""); } }] : []),
            ]}
          />
        </div>
      )}
    </div>
  );
}

/** What a host can ask of a calendar on screen. */
export interface CalendarHandle {
  /** Put the cursor on a day, show its month and hand the grid the focus. */
  focusDay(day: string): void;
}

interface CalendarProps {
  /** The day marked as chosen: `YYYY-MM-DD`, or "" for none. */
  selected: string;
  /** The day the cursor starts on (and whose month shows first). */
  start: string;
  /** Take the focus on appearing; otherwise it stays where it was. */
  autoFocus?: boolean;
  onPick: (day: string) => void;
  /** Escape in the grid. */
  onEscape: () => void;
  /** The quick choices under the grid. */
  actions: { label: string; run: () => void }[];
  /** With no text field beside it, its buttons are reached with Tab; beside
   *  one, Tab belongs to the field and the grid's own keys do the rest. */
  standalone?: boolean;
}

/** One month and the keys that steer it: arrows (or h j k l) move a day or a
 *  week, PageUp/PageDown a month, Home/End to the week's ends, t is today,
 *  Enter picks. It draws no box of its own; the host supplies the popover. */
export const Calendar = forwardRef<CalendarHandle, CalendarProps>(function Calendar(
  { selected, start, autoFocus, onPick, onEscape, actions, standalone }, ref,
) {
  const gridRef = useRef<HTMLDivElement>(null);
  // The month on show; the day that carries focus inside the grid.
  const first = parseYmd(start) ?? new Date();
  const [view, setView] = useState(new Date(first.getFullYear(), first.getMonth(), 1));
  const [cursor, setCursor] = useState<string>(ymd(first));
  const takeFocus = useRef(!!autoFocus);

  // Moving the cursor moves DOM focus with it once the grid has it (or was
  // asked to take it).
  useEffect(() => {
    const el = gridRef.current?.querySelector<HTMLButtonElement>(`button[data-day="${cursor}"]`);
    if (el && (takeFocus.current || gridRef.current?.contains(document.activeElement))) el.focus();
    takeFocus.current = false;
  }, [cursor, view]);

  const showMonth = (d: Date) => setView(new Date(d.getFullYear(), d.getMonth(), 1));
  const moveCursor = (days: number, months = 0) => {
    const c = parseYmd(cursor) ?? new Date();
    const next = new Date(c.getFullYear(), c.getMonth() + months, c.getDate() + days);
    // The keys only arrive while the grid has the focus, and a step into
    // another month takes away the day that held it: it is handed on.
    takeFocus.current = true;
    setCursor(ymd(next));
    showMonth(next);
  };

  useImperativeHandle(ref, () => ({
    focusDay(day) {
      const d = parseYmd(day) ?? new Date();
      takeFocus.current = true;
      setCursor(ymd(d));
      showMonth(d);
      // Already on that day, nothing re-renders: the focus is handed over here.
      gridRef.current?.querySelector<HTMLButtonElement>(`button[data-day="${ymd(d)}"]`)?.focus();
    },
  }), []);

  const onGridKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    let handled = true;
    switch (e.key) {
      case "ArrowLeft": case "h": moveCursor(-1); break;
      case "ArrowRight": case "l": moveCursor(1); break;
      case "ArrowUp": case "k": moveCursor(-7); break;
      case "ArrowDown": case "j": moveCursor(7); break;
      case "PageUp": moveCursor(0, -1); break;
      case "PageDown": moveCursor(0, 1); break;
      case "Home": { const c = parseYmd(cursor) ?? new Date(); moveCursor(-((c.getDay() + 6) % 7)); break; }
      case "End": { const c = parseYmd(cursor) ?? new Date(); moveCursor(6 - ((c.getDay() + 6) % 7)); break; }
      case "t": onPick(ymd(new Date())); break;
      case "Enter": case " ": onPick(cursor); break;
      case "Escape": onEscape(); break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  const year = view.getFullYear();
  const month = view.getMonth();
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));
  while (cells.length % 7 !== 0) cells.push(null);
  const todayStr = ymd(new Date());
  const tab = standalone ? 0 : -1;

  return (
    <>
      <div className={styles.header}>
        <button type="button" className={styles.nav} tabIndex={tab} onMouseDown={(e) => e.preventDefault()} onClick={() => showMonth(new Date(year, month - 1, 1))} aria-label="Previous month">‹</button>
        <span className={styles.title}>{formatMonth(new Date(year, month, 1), "long")}</span>
        <button type="button" className={styles.nav} tabIndex={tab} onMouseDown={(e) => e.preventDefault()} onClick={() => showMonth(new Date(year, month + 1, 1))} aria-label="Next month">›</button>
      </div>
      <div className={styles.grid} ref={gridRef} onKeyDown={onGridKey} role="grid" aria-label="Calendar — arrows move, Enter picks, t for today">
        {WEEKDAYS.map((w, i) => <span key={i} className={styles.weekday}>{w}</span>)}
        {cells.map((d, i) => {
          if (!d) return <span key={i} />;
          const key = ymd(d);
          return (
            <button
              key={key}
              type="button"
              data-day={key}
              tabIndex={key === cursor ? 0 : -1}
              className={`${styles.day} ${key === selected ? styles.daySelected : ""} ${key === todayStr ? styles.dayToday : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(key)}
              onFocus={() => setCursor(key)}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
      <div className={styles.footer}>
        {actions.map((a) => (
          <button key={a.label} type="button" className={styles.footerBtn} tabIndex={tab} onMouseDown={(e) => e.preventDefault()} onClick={a.run}>{a.label}</button>
        ))}
      </div>
    </>
  );
});
