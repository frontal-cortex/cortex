// ── Tracker view ──────────────────────────────────────────────────────────────
// Items × days with a mark per cell: a habit tracker, a watering schedule, a
// medication log. The items are the view's collection; the days live in a
// second collection (`log:`) with one row per day whose `done:` list names the
// items ticked. Everything shown — streaks, day scores, the heatmap — is
// computed by the backend on read; the only write is a toggle, which edits one
// day's list (creating the day's file from the log's row template on the first
// tick). A missing day is a day with nothing done, so today always exists.
//
// Four ranges: Today (a checklist), Week (habits × Mon–Sun), Month (habits ×
// days), Year (a heatmap of day scores plus a per-habit year strip). The grid
// is a roving keyboard surface: j/k or arrows move between habits, h/l between
// days, Space or Enter toggles, t jumps to today, [ and ] step the range,
// 1–9 tick the n-th habit today.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useElementWidth } from "./useElementWidth";
import { useViewport } from "../../hooks/useViewport";
import { Dropdown } from "./Dropdown";
import { openRow } from "../../lib/rows";
import { dayGridLayout, yearLayout, yearFirstWeek, weekLevel, majorDay, dayLevel, monthColumns, visibleDays, markFill, STREAK_W, WEEK_W } from "../../lib/trackerLayout";
import { commands, TrackerResult, TrackerItem, TrackerCell } from "../../lib/commands";
import { specFromView, viewFromSpec } from "../../lib/database";
import { ChevronLeftIcon, ChevronRightIcon, CheckIcon, TrackerIcon } from "./icons";
import { Kbd } from "./Kbd";
import styles from "./TrackerView.module.css";

export type TrackerRange = "today" | "week" | "month" | "year";
const RANGES: { id: TrackerRange; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
];

const rangeName = (r: TrackerRange) => RANGES.find((x) => x.id === r)!.label.toLowerCase();

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(s: string, n: number): string {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}
function addMonths(s: string, n: number): string {
  const d = parseYmd(s);
  return ymd(new Date(d.getFullYear(), d.getMonth() + n, 1));
}
function stepAnchor(range: TrackerRange, anchor: string, dir: 1 | -1): string {
  switch (range) {
    case "today": return addDays(anchor, dir);
    case "week": return addDays(anchor, 7 * dir);
    case "month": return addMonths(anchor, dir);
    case "year": return addDays(anchor, 364 * dir);
  }
}

/** "Tue 8 Sep", "8 – 14 Sep 2026", "September 2026", "Sep 2025 – Sep 2026". */
function rangeLabel(r: TrackerResult): string {
  const s = parseYmd(r.start), e = parseYmd(r.end);
  const day = (d: Date) => `${d.getDate()} ${MON[d.getMonth()]}`;
  switch (r.range) {
    case "today": return `${DOW[(s.getDay() + 6) % 7]} ${day(s)} ${s.getFullYear()}`;
    case "week": return s.getMonth() === e.getMonth()
      ? `${s.getDate()} – ${e.getDate()} ${MON[e.getMonth()]} ${e.getFullYear()}`
      : `${day(s)} – ${day(e)} ${e.getFullYear()}`;
    case "month": return `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][s.getMonth()]} ${s.getFullYear()}`;
    default: return `${MON[s.getMonth()]} ${s.getFullYear()} – ${MON[e.getMonth()]} ${e.getFullYear()}`;
  }
}

/** A running streak is news ("3-day streak", after a dot of the habit's
 *  colour); none says so in the same words, quietly — the best so far, or
 *  "No streak" — never a bare count that reads as a different measure. */
function streakLabel(it: TrackerItem): string {
  const unit = it.streakUnit === "weeks" ? "week" : "day";
  if (it.currentStreak > 0) return `${it.currentStreak}-${unit} streak`;
  return it.longestStreak > 0 ? `Best ${it.longestStreak}-${unit} streak` : "No streak";
}

/** A cell can be toggled when its day is not in the future. */
function toggleable(cell: TrackerCell): boolean {
  return cell !== "future";
}

/** A row's colour: its marks (and its streak's dot) filled from the chart
 *  series of its category; a habit with none is neutral. */
const itemColor = (it: TrackerItem) => {
  const fill = markFill(it.color);
  return fill ? { "--mark": fill } as React.CSSProperties : undefined;
};

interface Props {
  spec: string;
  source: string;
  /** Persist a range into the view (the tab or the block spec). A range
   *  shown for a while (the picker, the year's Log today) only changes what
   *  is shown: a view called "This week" stays a week the next time it opens,
   *  unless Keep makes the other range its own. */
  onRangeChange?: (range: TrackerRange) => void;
  /** Offer a range picker: for a lone tracker block, with no view tabs that
   *  already say which range is shown (a views block's tabs do). */
  rangeMenu?: boolean;
  /** Persist a chosen log collection when the view has none yet. */
  onLogChange?: (log: string) => void;
  /** Files were written — parents that keep their own data can refresh. */
  onChanged?: () => void;
  /** Compact: no header chrome (the palette's Log today list, a daily note). */
  compact?: boolean;
  /** Several trackers in one window (Log today): this one's rows take the
   *  number keys from `keyFrom + 1`, heard on the window rather than only on
   *  a focused grid, so 1–9 run on across the sections. */
  keyFrom?: number;
  /** How many rows this tracker shows, for the next one's `keyFrom`. */
  onCount?: (n: number) => void;
  /** Take keyboard focus once the rows are in. */
  autoFocus?: boolean;
}

/** Number keys reach the n-th row up to nine. */
const keyOf = (row: number, from = 0) => (row + from < 9 ? row + from + 1 : null);

export function TrackerView({ spec, source, onRangeChange, rangeMenu, onLogChange, onChanged, compact, keyFrom, onCount, autoFocus }: Props) {
  const view = useMemo(() => viewFromSpec(spec, "tracker"), [spec]);
  const specRange = (view.range as TrackerRange | undefined) ?? "week";
  const log = view.log as string | undefined;
  const [range, setRange] = useState<TrackerRange>(specRange);
  useEffect(() => { setRange(specRange); }, [specRange]);
  const [anchor, setAnchor] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<TrackerResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ row: number; col: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  // A title opens its item's row — the habit itself, to rename or edit it.
  const openItem = (id: string) => openRow(source, id);

  // The range the user picked wins over the spec's until it is persisted.
  const runSpec = useMemo(() => specFromView({ ...view, range }, source), [view, range, source]);

  const reload = useCallback(() => {
    if (!log) { setResult(null); return Promise.resolve(); }
    return commands.runTracker(runSpec, anchor)
      .then((r) => { setResult(r); setError(null); })
      .catch((e) => setError(String(e)));
  }, [runSpec, anchor, log]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    const h = () => reload();
    window.addEventListener("cortex:data-changed", h);
    return () => window.removeEventListener("cortex:data-changed", h);
  }, [reload]);

  const pickRange = (r: TrackerRange) => { setRange(r); setFocus(null); };
  const keepRange = onRangeChange && range !== specRange ? () => onRangeChange(range) : undefined;
  const step = (dir: 1 | -1) => { if (result) setAnchor(stepAnchor(range, result.anchor, dir)); };
  const goToday = () => setAnchor(undefined);

  const toggle = useCallback((it: TrackerItem, dayIdx: number) => {
    if (!result) return;
    const day = result.days[dayIdx];
    if (!day || !toggleable(it.cells[dayIdx])) return;
    const key = `${it.id}:${day.date}`;
    const wasDone = it.cells[dayIdx] === "done";
    // Optimistic mark; streaks and scores follow from the reload.
    setResult((r) => r && ({
      ...r,
      items: r.items.map((x) => x.id === it.id
        ? { ...x, cells: x.cells.map((c, i) => (i === dayIdx ? (wasDone ? (day.date === r.today ? "pending" : "missed") : "done") : c)) }
        : x),
    }));
    setBusy(key);
    commands.trackerToggle(result.logSource, result.dateField, result.doneField, day.date, it.title, !wasDone)
      .then(() => { onChanged?.(); return reload(); })
      .catch((e) => { setError(String(e)); reload(); })
      .finally(() => setBusy(null));
  }, [result, reload, onChanged]);

  const count = result?.items.length;
  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;
  useEffect(() => { if (count !== undefined) onCountRef.current?.(count); }, [count]);
  const focused = useRef(false);
  useEffect(() => {
    if (!autoFocus || focused.current || !count) return;
    focused.current = true;
    gridRef.current?.focus({ preventScroll: true });
  }, [autoFocus, count]);

  // Shared number keys (Log today): every section hears them, each ticks
  // only the rows it numbered.
  useEffect(() => {
    if (keyFrom === undefined || !result || range === "year") return;
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable='true']")) return;
      const n = Number(e.key) - 1 - keyFrom;
      const todayIdx = result.days.findIndex((d) => d.date === result.today);
      if (n < 0 || n >= result.items.length || todayIdx < 0) return;
      e.preventDefault();
      toggle(result.items[n], todayIdx);
    };
    window.addEventListener("keydown", onWindowKey);
    return () => window.removeEventListener("keydown", onWindowKey);
  }, [keyFrom, result, range, toggle]);

  // ── keyboard ──
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!result || result.items.length === 0) return;
    const rows = result.items.length;
    const cols = range === "year" ? 1 : result.days.length;
    const todayIdx = Math.max(0, result.days.findIndex((d) => d.date === result.today));
    const cur = focus ?? { row: 0, col: range === "year" ? 0 : todayIdx };
    const move = (dr: number, dc: number) => {
      e.preventDefault();
      setFocus({ row: Math.min(rows - 1, Math.max(0, cur.row + dr)), col: Math.min(cols - 1, Math.max(0, cur.col + dc)) });
    };
    switch (e.key) {
      case "j": case "ArrowDown": return move(1, 0);
      case "k": case "ArrowUp": return move(-1, 0);
      case "l": case "ArrowRight": return move(0, 1);
      case "h": case "ArrowLeft": return move(0, -1);
      case " ": case "Enter":
        e.preventDefault();
        if (range !== "year") { setFocus(cur); toggle(result.items[cur.row], cur.col); }
        return;
      case "t": e.preventDefault(); goToday(); return;
      case "[": e.preventDefault(); step(-1); return;
      case "]": e.preventDefault(); step(1); return;
      case "Escape": setFocus(null); (e.currentTarget as HTMLDivElement).blur(); return;
      default:
        if (keyFrom === undefined && /^[1-9]$/.test(e.key) && range !== "year") {
          const n = Number(e.key) - 1;
          if (n < rows && todayIdx >= 0) { e.preventDefault(); toggle(result.items[n], todayIdx); }
        }
    }
  };

  if (!log) {
    return <LogSetup source={source} onPick={(l) => onLogChange?.(l)} />;
  }
  if (error) return <div className={styles.error}>{error}</div>;
  if (!result) return <div className={styles.stub}>Loading…</div>;

  const todayIdx = result.days.findIndex((d) => d.date === result.today);
  const todayDay = todayIdx >= 0 ? result.days[todayIdx] : null;
  const rangeDone = result.days.reduce((n, d) => n + d.done, 0);
  const rangeExpected = result.days.filter((d) => d.date <= result.today).reduce((n, d) => n + d.expected, 0);
  const pct = rangeExpected > 0 ? Math.round((100 * rangeDone) / rangeExpected) : 0;
  const meterPct = range === "today" && todayDay ? (todayDay.expected > 0 ? Math.round((100 * todayDay.done) / todayDay.expected) : 0) : pct;

  return (
    <div className={`${styles.root} ${compact ? styles.compact : ""}`}>
      {!compact && (
        <div className={styles.bar}>
          <div className={styles.nav}>
            <button className={styles.navBtn} onClick={() => step(-1)} title="Earlier ([)" aria-label="Earlier"><ChevronLeftIcon size={14} /></button>
            <button className={styles.navBtn} onClick={() => step(1)} title="Later (])" aria-label="Later"><ChevronRightIcon size={14} /></button>
            <span className={styles.navLabel}>{rangeLabel(result)}</span>
            {anchor && <button className={styles.todayBtn} onClick={goToday} title="Back to today (t)">Today</button>}
          </div>
          <div className={`${styles.summary} ${range === "today" ? styles.summaryToday : ""}`}>
            {/* Today's count is the list's headline: done of due, at a glance. */}
            {range === "today" && todayDay ? (
              todayDay.expected === 0 ? <span>Nothing due today</span>
                : todayDay.perfect ? <span className={styles.perfect}><CheckIcon size={12} /> All {todayDay.expected} done</span>
                : <span className={styles.todayCount}>Done <strong>{todayDay.done}/{todayDay.expected}</strong></span>
            ) : (
              <span>{rangeDone} of {rangeExpected} · {pct}%</span>
            )}
            <span className={styles.meter}><span className={`${styles.meterFill} ${meterPct >= 100 ? styles.meterFull : ""}`} style={{ width: `${meterPct}%` }} /></span>
          </div>
          {/* The range is the view's: a views block's tabs say which, so only
              a lone block offers a picker, as quiet text. A range shown for a
              while says so, beside both ways out: Keep makes it the view's
              own, Back returns to the saved one. */}
          {(rangeMenu || range !== specRange) && (
            <div className={styles.rangeBox}>
              {range !== specRange && (
                <span className={styles.override}>
                  <span className={styles.overrideNote}>Showing {rangeName(range)} for now</span>
                  {keepRange && <button className={styles.overrideBtn} onClick={keepRange} title={`Open this view on ${rangeName(range)} from now on`}>Keep</button>}
                  <button className={styles.overrideBtn} onClick={() => pickRange(specRange)} title="Back to the range this view is saved with">Back to {rangeName(specRange)}</button>
                </span>
              )}
              {rangeMenu && (
                <Dropdown
                  className={styles.rangePick}
                  value={range}
                  options={RANGES.map((r) => ({ value: r.id, label: r.label, hint: r.id === specRange && range !== specRange ? "saved" : undefined }))}
                  onChange={(v) => pickRange(v as TrackerRange)}
                />
              )}
            </div>
          )}
        </div>
      )}

      {result.items.length === 0 ? (
        <div className={styles.stub}>No items yet — add a row to {source.replace(/^collections\//, "")} and it appears here.</div>
      ) : (
        <div
          ref={gridRef}
          className={styles.grid}
          tabIndex={0}
          onKeyDown={onKey}
          // Focus lands on a row (today's cell), never on the grid as a whole:
          // the keyboard's ring is drawn round that row or cell.
          onFocus={(e) => { if (e.target === e.currentTarget && !focus) setFocus({ row: 0, col: range === "year" ? 0 : Math.max(0, todayIdx) }); }}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocus(null); }}
          aria-label="Tracker grid — j k h l to move, Space to toggle"
        >
          {range === "today" && <TodayList r={result} todayIdx={todayIdx} focus={focus} busy={busy} keyFrom={keyFrom ?? 0} onToggle={toggle} onFocus={setFocus} onOpen={openItem} />}
          {(range === "week" || range === "month") && <DayGrid r={result} range={range} focus={focus} busy={busy} onToggle={toggle} onFocus={setFocus} onOpen={openItem} />}
          {range === "year" && <YearView r={result} title={`All ${source.replace(/^collections\//, "").replace(/[-_]/g, " ")}`} focus={focus} onOpen={openItem} onLogToday={() => pickRange("today")} />}
        </div>
      )}
    </div>
  );
}

// ── Today: a checklist ────────────────────────────────────────────────────────

function TodayList({ r, todayIdx, focus, busy, keyFrom, onToggle, onFocus, onOpen }: {
  r: TrackerResult; todayIdx: number; focus: { row: number; col: number } | null; busy: string | null; keyFrom: number;
  onToggle: (it: TrackerItem, dayIdx: number) => void; onFocus: (f: { row: number; col: number }) => void;
  onOpen: (id: string) => void;
}) {
  const dayIdx = todayIdx >= 0 ? todayIdx : 0;
  const day = r.days[dayIdx];
  return (
    <ul className={styles.todayList}>
      {r.items.map((it, row) => {
        const cell = it.cells[dayIdx];
        const done = cell === "done";
        const off = cell === "off" || cell === "future";
        const key = keyOf(row, keyFrom);
        const streak = streakLabel(it);
        return (
          <li key={it.id}
            className={`${styles.todayRow} ${done ? styles.todayDone : ""} ${off ? styles.todayOff : ""} ${focus?.row === row ? styles.rowFocus : ""}`}
            style={itemColor(it)}
            onMouseEnter={() => onFocus({ row, col: dayIdx })}
          >
            <button
              className={`${styles.check} ${done ? styles.checkOn : ""}`}
              disabled={!toggleable(cell) || busy === `${it.id}:${day?.date}`}
              onClick={() => onToggle(it, dayIdx)}
              title={done ? "Done — click to undo" : off ? "Not scheduled today — click to log it anyway" : `Mark ${it.title} done${key ? ` (${key})` : ""}`}
              aria-pressed={done}
            >
              {done && <CheckIcon size={13} />}
            </button>
            <span className={styles.todayIcon}>{it.icon ?? ""}</span>
            <button className={`${styles.titleLink} ${styles.todayTitle}`} onClick={() => onOpen(it.id)} title={`Open ${it.title}`}>{it.title}</button>
            {/* Every row ends in the same columns — the week's count for a
                weekly habit, the streak (or a dash), the number key — so
                they line up down the list. */}
            <span className={styles.todayMeta}>
              {it.streakUnit === "weeks" && <span className={styles.weekly}>{it.weekDone}/{it.target} this week</span>}
              <span className={`${styles.todayStreak} ${it.currentStreak > 0 ? styles.streak : ""}`}>
                {it.currentStreak > 0 && <span className={styles.streakDot} aria-hidden />}{streak}
              </span>
              <span className={styles.rowKey}>{key && <Kbd>{key}</Kbd>}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// ── Week / month: habits × days ──────────────────────────────────────────────

/** What a cell says when hovered, after the habit and the date. */
const CELL_NOTE: Record<TrackerCell, string> = {
  done: " · done", missed: " · missed", pending: " · due today", free: " · open", off: " · not scheduled", future: "",
};

function DayGrid({ r, range, focus, busy, onToggle, onFocus, onOpen }: {
  r: TrackerResult; range: "week" | "month"; focus: { row: number; col: number } | null; busy: string | null;
  onToggle: (it: TrackerItem, dayIdx: number) => void; onFocus: (f: { row: number; col: number }) => void;
  onOpen: (id: string) => void;
}) {
  const month = range === "month";
  const { isPhone } = useViewport();
  // The names get a column of their own before the days share what is left;
  // the layout follows the width the grid is given (lib/trackerLayout.ts).
  const [wrapRef, width, wrapEl] = useElementWidth<HTMLDivElement>();
  const nameChars = Math.max(0, ...r.items.map((it) => it.title.length));
  const L = dayGridLayout(width || 720, r.days.length, { month, touch: isPhone, nameChars });
  const todayIdx = r.days.findIndex((d) => d.date === r.today);
  const todayDom = todayIdx >= 0 ? parseYmd(r.today).getDate() : -9;
  // Too narrow for every day (a month in a dashboard column, on a phone):
  // scroll, opened on today, whole days at a time between two edge bands
  // (lib/trackerLayout.ts). The bands fade to say there is more; the key
  // under the grid says which days are in view and jumps to either end, so
  // nothing is drawn over the dates.
  const [view, setView] = useState<{ first: number; last: number; atStart: boolean; atEnd: boolean } | null>(null);
  const measure = useCallback(() => {
    const el = wrapEl.current;
    if (!el || !L.scroll) { setView(null); return; }
    setView({
      ...visibleDays(el.scrollLeft, L.perView * L.dayW, L.dayW, r.days.length),
      atStart: el.scrollLeft <= 1,
      atEnd: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1,
    });
  }, [wrapEl, L.scroll, L.perView, L.dayW, r.days.length]);
  useLayoutEffect(() => {
    const el = wrapEl.current;
    if (!el || !L.scroll) return;
    const first = Math.min(r.days.length - L.perView, Math.max(0, todayIdx - Math.floor((L.perView - 1) / 2)));
    el.scrollLeft = Math.max(0, first) * L.dayW;
  }, [L.scroll, L.dayW, L.perView, todayIdx, r.start, r.days.length]);
  useLayoutEffect(measure, [measure, width, r.start]);
  const frame = useRef(0);
  const onScroll = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(measure); };
  const jump = (end: boolean) => wrapEl.current?.scrollTo({ left: end ? wrapEl.current.scrollWidth : 0, behavior: "smooth" });
  const domOf = (i: number) => parseYmd(r.days[i].date).getDate();
  // The bands at either end of a scrolled grid's days, as empty cells.
  const band = (cls?: string) => L.scroll ? <td className={`${styles.band} ${cls ?? ""}`} aria-hidden /> : null;
  const vars = {
    "--name-w": `${L.nameW}px`,
    "--edge": `${L.edge}px`,
    "--edge-end": `${L.edgeEnd}px`,
    "--mark-size": `${L.markSize}px`,
    "--row-h": `${isPhone ? Math.max(44, L.markSize + 12) : month ? Math.max(26, L.markSize + 10) : Math.max(38, L.markSize + 12)}px`,
  } as React.CSSProperties;
  const checkSize = Math.round(L.markSize * 0.55);
  // A month reads in weeks: a rule before each Monday but the first column.
  const colClass = (d: { date: string }, i: number) => {
    const dow = (parseYmd(d.date).getDay() + 6) % 7;
    return `${d.date === r.today ? styles.today : ""} ${dow >= 5 ? styles.weekend : ""} ${month && dow === 0 && i > 0 ? styles.weekStart : ""}`;
  };
  // The key names only the looks this grid is showing.
  const shown = new Set(r.items.flatMap((it) => it.cells));
  // A month's Done row is a dot per day with something ticked: nothing to
  // show until something is, so it waits rather than ringing an empty day.
  const footer = !month || r.days.some((d) => d.done > 0);
  const scoredDays = r.days.filter((d) => d.date <= r.today && d.done > 0);
  const dots = month && footer ? { all: scoredDays.some((d) => d.perfect), some: scoredDays.some((d) => !d.perfect) } : undefined;
  return (
    <>
      <div className={styles.gridFrame} style={vars}>
      <div ref={wrapRef} className={`${styles.tableWrap} ${L.scroll ? styles.tableScroll : ""}`} onScroll={L.scroll ? onScroll : undefined}>
        <table className={styles.table} style={{ width: L.scroll ? `${L.minWidth}px` : "100%" }}>
          <colgroup>
            <col style={{ width: L.nameW }} />
            {L.scroll && <col style={{ width: L.edge }} />}
            {r.days.map((d) => <col key={d.date} />)}
            {L.scroll && <col style={{ width: L.edgeEnd }} />}
            {L.streakCol && <col style={{ width: STREAK_W }} />}
            {L.weekCol && <col style={{ width: WEEK_W }} />}
          </colgroup>
          <thead>
            <tr>
              <th className={styles.thItem} />
              {L.scroll && <th className={styles.band} aria-hidden />}
              {r.days.map((d, i) => {
                const dt = parseYmd(d.date);
                const dow = (dt.getDay() + 6) % 7;
                const isToday = d.date === r.today;
                const numbered = L.allNumbers || majorDay(dt.getDate(), isToday, todayDom);
                return (
                  <th key={d.date}
                    className={`${styles.thDay} ${colClass(d, i)} ${d.date > r.today ? styles.future : ""}`}
                    aria-label={`${DOW[dow]} ${dt.getDate()} ${MON[dt.getMonth()]}${isToday ? ", today" : ""}`}>
                    {!month && <span className={styles.dow}>{L.dow === "long" ? DOW[dow] : DOW[dow][0]}</span>}
                    <span className={styles.dom} data-hidden={numbered ? undefined : ""}>{dt.getDate()}</span>
                  </th>
                );
              })}
              {L.scroll && <th className={styles.band} aria-hidden />}
              {L.streakCol && <th className={styles.thStat}>Streak</th>}
              {L.weekCol && <th className={styles.thStat}>Week</th>}
            </tr>
          </thead>
          <tbody>
            {r.items.map((it, row) => (
              <tr key={it.id} className={focus?.row === row ? styles.rowFocus : ""} style={itemColor(it)}>
                <td className={styles.tdItem}>
                  <span className={styles.itemName}>
                    {it.icon && <span className={styles.itemIcon}>{it.icon}</span>}
                    <button className={`${styles.titleLink} ${styles.itemTitle}`} onClick={() => onOpen(it.id)} title={`Open ${it.title}`}>{it.title}</button>
                  </span>
                </td>
                {band()}
                {it.cells.map((cell, col) => {
                  const d = r.days[col];
                  const isFocus = focus?.row === row && focus?.col === col;
                  return (
                    <td key={d.date} className={`${styles.tdDay} ${colClass(d, col)}`}>
                      <button
                        className={`${styles.mark} ${styles[`mark_${cell}`]} ${isFocus ? styles.markFocus : ""}`}
                        disabled={!toggleable(cell) || busy === `${it.id}:${d.date}`}
                        onClick={() => { onFocus({ row, col }); onToggle(it, col); }}
                        onMouseEnter={() => onFocus({ row, col })}
                        title={`${it.title} · ${d.date}${CELL_NOTE[cell]}`}
                        aria-pressed={cell === "done"}
                      >
                        <span className={styles.markDot}>{cell === "done" && L.markSize >= 16 && <CheckIcon size={checkSize} />}</span>
                      </button>
                    </td>
                  );
                })}
                {band()}
                {L.streakCol && (
                  <td className={styles.tdStat}>
                    {it.currentStreak > 0
                      ? <span className={styles.streak}><span className={styles.streakDot} aria-hidden />{it.currentStreak}{it.streakUnit === "weeks" ? "w" : "d"}</span>
                      : <span className={styles.streakBest}>{it.longestStreak > 0 ? `best ${it.longestStreak}` : "0"}</span>}
                  </td>
                )}
                {L.weekCol && (
                  <td className={styles.tdStat}>
                    <span className={it.weekDone >= it.target ? styles.weekMet : styles.weekly}>{it.weekDone}/{it.target}</span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          {footer && (
            <tfoot>
              <tr>
                <td className={styles.tdFootLabel}>Done</td>
                {band(styles.tdFoot)}
                {r.days.map((d) => {
                  const scored = d.date <= r.today && d.expected > 0;
                  const isToday = d.date === r.today;
                  // No weekend band down here: the bands belong to the habits' rows.
                  // Today's dot wears the today ring, an empty one until something is ticked.
                  return (
                    <td key={d.date} className={styles.tdFoot}>
                      {scored && (month
                        ? (d.done > 0 || isToday) && <span className={styles.scoreDot} data-level={d.perfect ? 2 : d.done > 0 ? 1 : 0} data-today={isToday ? "" : undefined} title={`${d.date}: ${d.done} of ${d.expected}`} />
                        : <span className={`${styles.dayScore} ${d.perfect ? styles.dayPerfect : ""}`} title={`${d.done} of ${d.expected}`}>{d.done}/{d.expected}</span>)}
                    </td>
                  );
                })}
                {band(styles.tdFoot)}
                {L.streakCol && <td className={styles.tdStat} />}
                {L.weekCol && <td className={styles.tdStat} />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {view && !view.atStart && <div className={`${styles.scrollEdge} ${styles.edgeStart}`} aria-hidden />}
      {view && !view.atEnd && <div className={`${styles.scrollEdge} ${styles.edgeEnd}`} aria-hidden />}
      </div>
      <MarkKey cells={shown} dots={dots}>
        {view && (
          <span className={styles.keyRange}>
            <span>Showing {dayRange(r.days[view.first].date, r.days[view.last].date)}</span>
            <span className={styles.jumps}>
              <button className={styles.jump} disabled={view.atStart} onClick={() => jump(false)} title={`Back to the ${ordinal(domOf(0))}`} aria-label={`Back to the ${ordinal(domOf(0))}`}>
                <ChevronLeftIcon size={11} />{domOf(0)}
              </button>
              <button className={styles.jump} disabled={view.atEnd} onClick={() => jump(true)} title={`On to the ${ordinal(domOf(r.days.length - 1))}`} aria-label={`On to the ${ordinal(domOf(r.days.length - 1))}`}>
                {domOf(r.days.length - 1)}<ChevronRightIcon size={11} />
              </button>
            </span>
          </span>
        )}
      </MarkKey>
    </>
  );
}

/** The days in view of a scrolled grid: "4 – 24 Dec", "28 Dec – 3 Jan". */
function dayRange(a: string, b: string): string {
  const s = parseYmd(a), e = parseYmd(b);
  return s.getMonth() === e.getMonth()
    ? `${s.getDate()} – ${e.getDate()} ${MON[e.getMonth()]}`
    : `${s.getDate()} ${MON[s.getMonth()]} – ${e.getDate()} ${MON[e.getMonth()]}`;
}

/** "1st", "2nd", "23rd", "31st". */
function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${s}`;
}

/** A one-line key to the marks, for the looks the grid is showing. Done is
 *  the grid's own tick on a neutral square: each habit fills it in its own
 *  colour, which the row says, not the key. */
const KEY: { cells: TrackerCell[]; cls: string; label: string }[] = [
  { cells: ["done"], cls: "mark_done", label: "Done" },
  { cells: ["pending"], cls: "mark_pending", label: "Today" },
  { cells: ["missed"], cls: "mark_missed", label: "Missed" },
  { cells: ["free"], cls: "mark_free", label: "Any day" },
  { cells: ["future"], cls: "mark_future", label: "Upcoming" },
  { cells: ["off"], cls: "mark_off", label: "Not scheduled" },
];
function MarkKey({ cells, dots, children }: {
  cells: Set<TrackerCell>;
  /** A month's Done row: which of its dots are showing. */
  dots?: { all: boolean; some: boolean };
  children?: React.ReactNode;
}) {
  const entries = KEY.filter((k) => k.cells.some((c) => cells.has(c)));
  const marks = entries.length >= 2;
  if (!marks && !dots && !children) return null;
  return (
    <div className={styles.markKey}>
      {children}
      {marks && entries.map((k) => (
        <span key={k.label} className={`${styles.keyItem} ${styles[k.cls]}`} aria-hidden>
          <span className={styles.markDot}>{k.cls === "mark_done" && <CheckIcon size={9} />}</span>{k.label}
        </span>
      ))}
      {dots && (dots.all || dots.some) && (
        <span className={styles.keyGroup} aria-hidden>
          {dots.all && <span className={styles.keyItem}><span className={styles.scoreDot} data-level={2} />All done</span>}
          {dots.some && <span className={styles.keyItem}><span className={styles.scoreDot} data-level={1} />Some done</span>}
        </span>
      )}
    </div>
  );
}

// ── Year: a heatmap of day scores, then a strip per habit ────────────────────

/** Columns are weeks (Mon–Sun), rows weekdays — the range starts on a Monday.
 *  One pinned column on the left carries the heatmap's title and weekday
 *  margin, then each habit's name, so every habit's strip lines up under the
 *  same weeks as the heatmap above it (lib/trackerLayout.ts yearLayout).
 *  A young tracker opens on the weeks since its first log (three months at
 *  least) rather than a year of empty squares; the whole year is a click. */
function YearView({ r: whole, title, focus, onOpen, onLogToday }: {
  r: TrackerResult; title: string; focus: { row: number; col: number } | null;
  onOpen: (id: string) => void; onLogToday: () => void;
}) {
  const [full, setFull] = useState(false);
  const firstWeek = useMemo(() => yearFirstWeek(whole.days.map((d) => d.done)), [whole.days]);
  const from = full ? 0 : firstWeek * 7;
  const r = useMemo(() => from === 0 ? whole : {
    ...whole,
    days: whole.days.slice(from),
    items: whole.items.map((it) => ({ ...it, cells: it.cells.slice(from) })),
  }, [whole, from]);
  const weeks = Math.ceil(r.days.length / 7);
  const [wrapRef, width, wrapEl] = useElementWidth<HTMLDivElement>();
  const nameChars = Math.max(title.length, ...r.items.map((it) => it.title.length));
  const Y = yearLayout(width || 960, weeks, nameChars);
  const todayIdx = r.days.findIndex((d) => d.date === r.today);
  // Too narrow even at the smallest cell: scroll, opened on today's week.
  useLayoutEffect(() => {
    const el = wrapEl.current;
    if (!el || !Y.scroll) return;
    const col = todayIdx >= 0 ? Math.floor(todayIdx / 7) : weeks - 1;
    el.scrollLeft = Math.max(0, Y.nameW + (col + 3) * (Y.cell + Y.gap) - el.clientWidth);
  }, [Y.scroll, Y.cell, Y.gap, Y.nameW, weeks, todayIdx]);
  const vars = {
    "--name-w": `${Y.nameW}px`, "--cell": `${Y.cell}px`, "--heat-gap": `${Y.gap}px`,
    "--weeks": weeks,
  } as React.CSSProperties;
  // A month is named over the week its 1st falls in, where it begins.
  const monthLabels = monthColumns(r.days.map((d) => d.date));
  const past = r.days.filter((d) => d.date <= r.today);
  const done = past.reduce((n, d) => n + d.done, 0);
  const expected = past.reduce((n, d) => n + d.expected, 0);
  // Nothing logged yet: one line above the grid says so and offers the way
  // in, the heatmap steps back, and the habits' strips (as empty as it is)
  // wait until there is something to break down.
  const empty = done === 0;
  return (
    <div className={`${styles.year} ${empty ? styles.yearDim : ""}`} style={vars}>
      {empty && (
        <div className={styles.yearEmpty}>
          <span className={styles.yearEmptyText}>
            <span className={styles.yearEmptyTitle}>Nothing logged yet</span>
            <span>Each day you tick fills a square here.</span>
          </span>
          <button type="button" className="btn btn-tonal" onClick={onLogToday}>Log today</button>
        </div>
      )}
      <div className={styles.yearFrame}>
      <div ref={wrapRef} className={`${styles.yearScroll} ${Y.scroll ? styles.yearScrolled : ""}`}>
        <div className={styles.yearBody}>
          <div className={styles.yearLine}>
            <span className={styles.yearSide} />
            <div className={styles.heatMonths}>
              {monthLabels.map((m) => <span key={m.col} className={styles.heatMonth} style={{ gridColumnStart: m.col + 1 }}>{MON[m.month]}</span>)}
            </div>
          </div>
          <div className={styles.yearLine}>
            <div className={`${styles.yearSide} ${styles.heatSide}`}>
              <span className={styles.heatTitle}>
                {title}
                {!empty && expected > 0 && <span className={styles.yearMeta}>{Math.round((100 * done) / expected)}% done</span>}
              </span>
              {/* Weekday names on alternate rows, as a calendar's margin. */}
              <span className={styles.heatDays} aria-hidden>
                {DOW.map((d, i) => <span key={d}>{i % 2 === 0 && i < 6 ? d : ""}</span>)}
              </span>
            </div>
            <div className={styles.heat}>
              {r.days.map((d, i) => {
                const lv = d.date <= r.today ? dayLevel(d.done, d.expected) : "future";
                const look = lv === "future" ? styles.heatFuture : lv === "off" ? styles.heatOff : styles[`heat${lv}`];
                return (
                  <span
                    key={d.date}
                    className={`${styles.heatCell} ${look} ${d.date === r.today ? styles.heatToday : ""}`}
                    style={{ gridColumn: Math.floor(i / 7) + 1, gridRow: (i % 7) + 1 }}
                    title={typeof lv === "number" ? `${d.date}: ${d.done} of ${d.expected}${d.perfect ? " — perfect" : ""}` : lv === "off" ? `${d.date} · not scheduled` : d.date}
                  />
                );
              })}
            </div>
          </div>
          {!empty && <ul className={styles.yearList}>
            {r.items.map((it, row) => {
              const levels = Array.from({ length: weeks }, (_, w) => weekLevel(it.cells.slice(w * 7, w * 7 + 7), it.target));
              const rate = it.rangeExpected > 0 && it.rangeDone > 0 ? `${Math.round((100 * it.rangeDone) / it.rangeExpected)}%` : null;
              const streak = it.currentStreak > 0 ? `${it.currentStreak}-${it.streakUnit === "weeks" ? "week" : "day"} streak` : it.longestStreak > 0 ? `best ${it.longestStreak}` : null;
              return (
                <li key={it.id} className={`${styles.yearLine} ${styles.yearRow} ${focus?.row === row ? styles.rowFocus : ""}`} style={itemColor(it)}>
                  <span className={styles.yearSide}>
                    <span className={styles.itemName}>
                      {it.icon && <span className={styles.itemIcon}>{it.icon}</span>}
                      <button className={`${styles.titleLink} ${styles.itemTitle}`} onClick={() => onOpen(it.id)} title={`Open ${it.title}`}>{it.title}</button>
                    </span>
                    <span className={styles.yearMeta}>
                      {rate ?? "Not logged yet"}
                      {rate && streak && <> · <span className={it.currentStreak > 0 ? styles.yearStreak : undefined}>{streak}</span></>}
                    </span>
                  </span>
                  {/* The same cells as the heatmap, a week each. */}
                  <span className={styles.strip}>
                    {levels.map((lv, w) => (
                      <span key={w} className={`${styles.heatCell} ${lv === "future" ? styles.heatFuture : lv === "off" ? styles.heatOff : styles[`strip${lv}`]}`} title={`Week of ${r.days[w * 7]?.date}${lv === "off" ? " · not scheduled" : ""}`} />
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>}
        </div>
      </div>
      </div>
      {/* What a square is (a day above, a week in a habit's row) and what
          its shade says, from nothing done to everything asked. */}
      <div className={styles.yearFoot}>
        <span className={styles.yearCaption}>
          {!empty && <span>Habit rows: a square per week</span>}
          {firstWeek > 0 && (
            <button type="button" className={styles.spanBtn} onClick={() => setFull((f) => !f)}>
              {full ? "Show from the first log" : "Show the whole year"}
            </button>
          )}
        </span>
        <span className={styles.markKey} aria-hidden>
          <span className={styles.keyItem}>
            0%
            <span className={styles.heatScale}>{[0, 1, 2, 3, 4].map((lv) => <span key={lv} className={`${styles.legendCell} ${styles[`heat${lv}`]}`} />)}</span>
            100% done
          </span>
          <span className={styles.keyItem}><span className={`${styles.legendCell} ${styles.heat0} ${styles.legendToday}`} />Today</span>
          <span className={styles.keyItem}><span className={`${styles.legendCell} ${styles.heatFuture}`} />Upcoming</span>
          <span className={styles.keyItem}><span className={`${styles.legendCell} ${styles.heatOff}`} />Not scheduled</span>
        </span>
      </div>
    </div>
  );
}

// ── Setup: pick the log collection ───────────────────────────────────────────

function LogSetup({ source, onPick }: { source: string; onPick: (log: string) => void }) {
  const [collections, setCollections] = useState<string[]>([]);
  useEffect(() => { commands.listCollections().then(setCollections).catch(() => {}); }, []);
  const mine = source.replace(/^collections\//, "");
  const others = collections.filter((c) => c !== mine);
  return (
    <div className={styles.setup}>
      <TrackerIcon size={22} />
      <div className={styles.setupTitle}>Which collection holds the days?</div>
      <div className={styles.setupHint}>
        A tracker ticks the rows of <strong>{mine}</strong> against a log: one row per day with a <code>date</code> and a <code>done</code> list naming what was completed.
      </div>
      {others.length === 0
        ? <div className={styles.setupHint}>Create a collection for the log first (for example <code>{mine}-log</code>).</div>
        : <div className={styles.setupChips}>{others.map((c) => <button key={c} className={styles.setupChip} onClick={() => onPick(`collections/${c}`)}>{c}</button>)}</div>}
    </div>
  );
}
