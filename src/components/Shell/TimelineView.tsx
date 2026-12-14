// ── Timeline view ─────────────────────────────────────────────────────────────
// One row per item, a bar from its start date to its end date on a horizontal
// week axis: a roadmap, a set of trips, a project's milestones. The data is the
// same `run_view` table the table and board use; only the field mapping is the
// view's — `start:` and `end:` (default `start` / `end`, else the first two
// date columns; with one date column every item is a one-day bar). A
// `date_range` property carries both ends itself: `start: trip` (or the first
// range column, when nothing is declared) draws each row from its start to its
// end. Items with no start sit under "Unscheduled", with a prompt to set the
// dates; a bar scrolled out of view leaves a dated hint at the edge it went
// off, which brings it back, and one that runs past an edge is capped there
// with a chevron. A bar carries its dates (its title is in the label column
// beside it); a key under the axis names the colours. Read-only in this pass: click a bar to open
// the row, j/k to move, Enter to open, t to scroll to today. Drag the axis to
// pan (mouse, pen or finger — one pointer path), pinch or Ctrl+wheel to zoom;
// `-` / `=` zoom from the keyboard.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ViewTable, ViewColumn } from "../../lib/commands";
import { openRow } from "../../lib/rows";
import { DRAG_THRESHOLD_PX, Point, clamp, distance, pinchFactor, wheelZoomFactor, zoomAnchored } from "../../lib/gestures";
import { displayName, inlineName } from "../../lib/displayName";
import { monthSpans, monthLabel, barLabelInside, labelWidth, openingScroll, offSide, clippedEnds, spanLabel } from "../../lib/timelineAxis";
import { rangeOf, rangeEnd } from "./PropertyInputs";
import { ChevronLeftIcon, ChevronRightIcon, TimelineIcon } from "./icons";
import styles from "./TimelineView.module.css";

/** Pixels per day at the default zoom, and the zoom's bounds. */
const DAY_PX = 18;
const MIN_DAY_PX = 4;
const MAX_DAY_PX = 60;
const MIN_WEEKS = 8;
/** Below this many pixels a day, weekends are too thin to shade. */
const WEEKEND_MIN_PX = 8;

function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}
/** Whole days from a to b (both local midnights). */
function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}
/** The Monday on or before d. */
function mondayOf(d: Date): Date {
  return addDays(d, -((d.getDay() + 6) % 7));
}
/** A cell's date as YYYY-MM-DD, or null when it is not a date. */
function dateOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function peek(spec: string, key: string): string | undefined {
  return spec.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1]?.trim();
}

/** The start/end fields: the spec's, else `start`/`end`, else a date-range
 *  column (which is both ends at once), else the date columns. */
export function timelineFields(table: ViewTable, spec: string): { start: string | null; end: string | null } {
  const has = (k: string | undefined) => !!k && table.columns.some((c) => c.key === k);
  const isRange = (k: string | null) => !!k && table.columns.some((c) => c.key === k && (c.ty === "date_range" || c.schema?.type === "date_range"));
  const rangeCols = table.columns.filter((c) => c.ty === "date_range" || c.schema?.type === "date_range").map((c) => c.key);
  const dateCols = table.columns.filter((c) => c.ty === "date" && c.key !== "$body").map((c) => c.key);
  const declaredStart = peek(spec, "start");
  const declaredEnd = peek(spec, "end");
  const start = has(declaredStart) ? declaredStart! : has("start") ? "start" : rangeCols[0] ?? dateCols[0] ?? null;
  if (isRange(start)) return { start, end: start };
  const rest = dateCols.filter((k) => k !== start);
  const end = has(declaredEnd) ? declaredEnd! : has("end") && "end" !== start ? "end" : rest[0] ?? null;
  return { start, end };
}

interface Item {
  id: string;
  title: string;
  start: string | null;
  end: string | null;
  /** The colour property's value, for the key. */
  status: string;
  color: string | null;
}

interface Props {
  table: ViewTable;
  spec: string;
  source: string;
  /** Persist a chosen start field when the view has no date to draw from. */
  onStartChange?: (field: string) => void;
}

export function TimelineView({ table, spec, source, onStartChange }: Props) {
  const { start: startField, end: endField } = timelineFields(table, spec);
  const canOpen = source.startsWith("collections/");
  const scrollRef = useRef<HTMLDivElement>(null);
  const headLabelRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [dayPx, setDayPx] = useState(DAY_PX);
  // The axis's scroll offset, so the month scrolled partly under the labels
  // is named for what is left of it rather than cut off mid-word.
  const [scrollX, setScrollX] = useState(0);
  const scrollFrame = useRef(0);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(() => setScrollX(el.scrollLeft));
  };
  const WEEK_PX = dayPx * 7;
  // How much of the axis is on screen, for the edge hints of bars outside it.
  const [view, setView] = useState({ width: 0, label: 0 });

  // Bar colour: the first select/status property's option colour for the row.
  const colorCol: ViewColumn | undefined = table.columns.find((c) => c.schema?.type === "select" || c.schema?.type === "status");

  const { scheduled, unscheduled, axisStart, weeks, todayIdx } = useMemo(() => {
    const items: Item[] = table.rows.map((row) => {
      // A range cell carries both ends; a plain date is its own start.
      const sr = startField ? rangeOf(row.cells[startField]) : null;
      const s = sr && dateOf(sr.start) ? sr.start : null;
      let e = endField === startField ? (sr ? dateOf(rangeEnd(sr)) : null) : endField ? dateOf(row.cells[endField]) : null;
      if (s && (!e || e < s)) e = s;
      const val = colorCol ? String(row.cells[colorCol.key] ?? "") : "";
      const color = colorCol?.schema?.options?.find((o) => o.name === val)?.color ?? null;
      return { id: row.id, title: String(row.cells["title"] ?? row.id), start: s, end: e, status: val, color };
    });
    const scheduled = items.filter((i) => i.start).sort((a, b) => a.start!.localeCompare(b.start!));
    const unscheduled = items.filter((i) => !i.start);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    // The axis covers every bar and today, padded a week each side, Monday-aligned.
    let lo = today, hi = today;
    for (const i of scheduled) {
      const s = parseYmd(i.start!), e = parseYmd(i.end!);
      if (s < lo) lo = s;
      if (e > hi) hi = e;
    }
    const axisStart = mondayOf(addDays(lo, -7));
    const weeks = Math.max(MIN_WEEKS, Math.ceil((daysBetween(axisStart, addDays(hi, 7)) + 1) / 7));
    return { scheduled, unscheduled, axisStart, weeks, todayIdx: daysBetween(axisStart, today) };
  }, [table.rows, startField, endField, colorCol]);

  const width = weeks * WEEK_PX;
  const xOf = (day: string) => daysBetween(axisStart, parseYmd(day)) * dayPx;
  const spans = useMemo(() => monthSpans(axisStart, weeks * 7), [axisStart, weeks]);
  // The label column is as wide as the titles need, within bounds; the CSS
  // caps it further in a narrow column (--label-cap).
  const labelFit = useMemo(() => labelWidth([...scheduled, ...unscheduled].map((i) => i.title)), [scheduled, unscheduled]);

  const scrollToToday = () => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = Math.max(0, todayIdx * dayPx - (el.clientWidth - labelW()) / 3);
  };
  // Open on today with as much of what came before as fits, and again only
  // when the axis itself moves — a reload with the same span keeps the
  // user's scroll position.
  const axisKey = axisStart.getTime();
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const firstX = scheduled.length ? xOf(scheduled[0].start!) : todayIdx * dayPx;
    el.scrollLeft = openingScroll(todayIdx * dayPx, firstX, el.clientWidth - labelW());
  }, [axisKey]); // reads refs, dayPx and the bars, which move with axisKey
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView({ width: el.clientWidth, label: labelW() }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [startField, labelFit]);
  /** Bring a bar that is off screen back, a quarter of the way in. */
  const reveal = (it: Item) => {
    const el = scrollRef.current;
    if (el && it.start) el.scrollTo({ left: Math.max(0, xOf(it.start) - (el.clientWidth - labelW()) / 4), behavior: "smooth" });
  };

  // ── Zoom + pan ──────────────────────────────────────────────────────────────
  // The day under the pointer (or between the fingers) stays put while the
  // scale changes: the scroll position is corrected in the same frame.
  const labelW = () => headLabelRef.current?.offsetWidth ?? 0;
  // The corrected scroll position lands after the render that resizes the
  // axis — set before it, a zoom-in would be clamped to the old width.
  const pendingScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingScroll.current == null || !scrollRef.current) return;
    scrollRef.current.scrollLeft = pendingScroll.current;
    pendingScroll.current = null;
  }, [dayPx]);
  const zoomAt = (factor: number, clientX: number) => {
    const el = scrollRef.current;
    const next = clamp(dayPx * factor, MIN_DAY_PX, MAX_DAY_PX);
    if (next === dayPx) return;
    if (el) {
      const offset = clientX - el.getBoundingClientRect().left - labelW();
      pendingScroll.current = zoomAnchored(el.scrollLeft, offset, next / dayPx);
    }
    setDayPx(next);
  };
  const zoomCentred = (factor: number) => {
    const el = scrollRef.current;
    zoomAt(factor, el ? el.getBoundingClientRect().left + labelW() + (el.clientWidth - labelW()) / 2 : 0);
  };
  // Ctrl / Cmd + wheel zooms; a plain wheel keeps scrolling. Attached by hand
  // because React registers `wheel` as passive, so `onWheel` could not
  // stop the browser zooming the page too.
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomAtRef.current(wheelZoomFactor(e.deltaY), e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [startField]);

  // Pointer drag pans the axis (one pointer) or pinches the zoom (two).
  // `touch-action: pan-y` on the scroller leaves vertical page scrolling to
  // the browser and hands sideways moves and pinches to us. A press that
  // moved is a pan, so the click that follows must not open a row.
  const pointers = useRef(new Map<number, Point>());
  const pan = useRef<{ x: number; scrollLeft: number; dist: number; dayPx: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const el = e.currentTarget;
    suppressClick.current = false;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    el.setPointerCapture(e.pointerId);
    const pts = [...pointers.current.values()];
    pan.current = {
      x: pts.length >= 2 ? (pts[0].x + pts[1].x) / 2 : e.clientX,
      scrollLeft: el.scrollLeft,
      dist: pts.length >= 2 ? distance(pts[0], pts[1]) : 0,
      dayPx,
      moved: pan.current?.moved ?? false,
    };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pan.current;
    if (!p || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const el = e.currentTarget;
    const pts = [...pointers.current.values()];
    if (pts.length >= 2) {
      const factor = pinchFactor(p.dist, distance(pts[0], pts[1]));
      const next = clamp(p.dayPx * factor, MIN_DAY_PX, MAX_DAY_PX);
      const mid = (pts[0].x + pts[1].x) / 2;
      const offset = p.x - el.getBoundingClientRect().left - labelW();
      const target = zoomAnchored(p.scrollLeft, offset, next / p.dayPx) - (mid - p.x);
      if (next !== dayPx) { pendingScroll.current = target; setDayPx(next); } else el.scrollLeft = target;
      p.moved = true;
      return;
    }
    const dx = e.clientX - p.x;
    if (Math.abs(dx) >= DRAG_THRESHOLD_PX) p.moved = true;
    if (p.moved) el.scrollLeft = p.scrollLeft - dx;
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size > 0) {
      // Down to one finger: pan on from where it stands.
      const [pt] = pointers.current.values();
      pan.current = { x: pt.x, scrollLeft: e.currentTarget.scrollLeft, dist: 0, dayPx, moved: true };
      return;
    }
    if (pan.current?.moved) suppressClick.current = true;
    pan.current = null;
  };
  /** The click that ends a pan is not a click on the bar it ended over. */
  const onClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.stopPropagation();
    e.preventDefault();
  };

  const all = [...scheduled, ...unscheduled];
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (all.length === 0) return;
    const cur = focus ?? -1;
    switch (e.key) {
      case "j": case "ArrowDown": e.preventDefault(); setFocus(Math.min(all.length - 1, cur + 1)); return;
      case "k": case "ArrowUp": e.preventDefault(); setFocus(Math.max(0, cur - 1)); return;
      case "Enter": if (cur >= 0 && canOpen) { e.preventDefault(); openRow(source, all[cur].id); } return;
      case "t": e.preventDefault(); scrollToToday(); return;
      case "-": e.preventDefault(); zoomCentred(1 / 1.25); return;
      case "=": case "+": e.preventDefault(); zoomCentred(1.25); return;
      case "Escape": setFocus(null); e.currentTarget.blur(); return;
    }
  };

  if (!startField) {
    return <TimelineSetup table={table} onPick={(f) => onStartChange?.(f)} />;
  }

  const barStyle = (color: string | null | undefined): React.CSSProperties | undefined =>
    color ? { "--bar-bg": `var(--tag-${color}-bg)`, "--bar-fg": `var(--tag-${color}-fg)` } as React.CSSProperties : undefined;

  const row = (it: Item, idx: number) => {
    const left = it.start ? xOf(it.start) : 0;
    const days = it.start ? daysBetween(parseYmd(it.start), parseYmd(it.end!)) + 1 : 0;
    // A one-day item is a milestone: a diamond on its day, not a sliver.
    const milestone = days === 1;
    const barW = days * dayPx;
    const span = it.start ? spanLabel(it.start, it.end!) : "";
    const inside = !milestone && barLabelInside(barW, span);
    const open = canOpen ? () => openRow(source, it.id) : undefined;
    // Off the visible stretch entirely: a dated hint at that edge. Running
    // past an edge: a chevron capping the bar there, so it does not read as
    // ending at the frame.
    const visible = view.width > 0 ? [scrollX, scrollX + view.width - view.label] as const : null;
    const side = it.start && visible ? offSide(left, left + Math.max(barW, dayPx), visible[0], visible[1]) : null;
    const clip = it.start && visible && !milestone ? clippedEnds(left, left + barW, visible[0], visible[1]) : { start: false, end: false };
    return (
      <div
        key={it.id}
        className={`${styles.row} ${focus === idx ? styles.rowFocus : ""}`}
        onMouseEnter={() => setFocus(idx)}
      >
        <div className={`${styles.label} ${canOpen ? styles.labelOpen : ""}`} title={it.title} onClick={open}>
          <span className={styles.labelText}>{it.title}</span>
        </div>
        <div className={styles.lane} style={{ width }}>
          {!it.start && (
            <button type="button" className={styles.noDates} onClick={open} tabIndex={-1} disabled={!open}
              title={open ? `Open ${it.title} to set its ${inlineName(startField)}` : undefined}>
              No {inlineName(startField)} set{open ? " — open to schedule" : ""}
            </button>
          )}
          {side === "left" && (
            <button type="button" className={`${styles.edgeHint} ${styles.edgeLeft}`} onClick={() => reveal(it)} tabIndex={-1} title={`Scroll back to ${it.title}`}>
              ‹ {span}
            </button>
          )}
          {side === "right" && (
            <button type="button" className={`${styles.edgeHint} ${styles.edgeRight}`} onClick={() => reveal(it)} tabIndex={-1} title={`Scroll on to ${it.title}`}>
              {span} ›
            </button>
          )}
          {it.start && (
            <button
              type="button"
              className={`${styles.bar} ${milestone ? styles.milestone : ""}`}
              style={{ ...barStyle(it.color), left: milestone ? left + dayPx / 2 : left, width: milestone ? undefined : barW }}
              title={milestone ? `${it.title} · ${it.start}` : `${it.title} · ${it.start} → ${it.end}`}
              aria-label={`${it.title}, ${span}`}
              onClick={open}
              tabIndex={-1}
            >
              {inside && <span className={styles.barText}>{clip.start && <span className={styles.barBefore} title={`Starts ${it.start}`}><ChevronLeftIcon size={13} /></span>}{span}</span>}
              {clip.end && <span className={styles.barMore} title={`Runs on to ${it.end}`}><ChevronRightIcon size={13} /></span>}
            </button>
          )}
          {it.start && !inside && (
            <span className={styles.barOutside} style={{ left: milestone ? left + dayPx / 2 + 12 : left + barW + 6 }} aria-hidden>
              {span}
            </span>
          )}
        </div>
      </div>
    );
  };

  // The header names what a bar spans, in plain words: a swatch there read
  // as one more colour of the key below.
  const caption = endField && endField !== startField
    ? `${displayName(startField)} → ${displayName(endField)}`
    : displayName(startField);
  const showToday = todayIdx >= 0 && todayIdx < weeks * 7;
  // The colour key: the options the bars use, in the property's own order.
  const used = new Set(all.map((i) => i.status));
  const legend = colorCol?.schema?.options?.filter((o) => o.color && used.has(o.name)) ?? [];
  const todayX = todayIdx * dayPx + dayPx / 2;
  // Today's number on an accent disc in the weeks' row, as the calendar
  // marks it; the Monday number it would sit on steps aside.
  const todayWeek = showToday && todayX - Math.floor(todayIdx / 7) * WEEK_PX < 40 ? Math.floor(todayIdx / 7) : -1;

  return (
    <div
      className={styles.root}
      tabIndex={0}
      onKeyDown={onKey}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocus(null); }}
      aria-label="Timeline — j k to move, Enter to open, t for today, - = to zoom"
    >
      <div
        className={styles.scroll}
        ref={scrollRef}
        data-weekends={dayPx >= WEEKEND_MIN_PX ? "" : undefined}
        style={{ "--week-px": `${WEEK_PX}px`, "--day-px": `${dayPx}px`, "--label-fit": `${labelFit}px` } as React.CSSProperties}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClickCapture={onClickCapture}
        onScroll={onScroll}
      >
        <div className={styles.body} style={{ width: `calc(var(--label-w) + ${width}px)` }}>
          {/* Two tiers, like a printed planner: the months, then each week's
              Monday. Today is a dot on the axis and a line through the rows —
              never across the labels. */}
          <div className={styles.header}>
            <div ref={headLabelRef} className={`${styles.label} ${styles.headerLabel}`} title={`Bars run from ${caption.replace(" → ", " to ")}`}>
              <span className={styles.labelText}>{caption}</span>
            </div>
            <div className={styles.axis} style={{ width }}>
              <div className={styles.months}>
                {spans.map((m) => {
                  const shown = Math.min(m.days * dayPx, (m.start + m.days) * dayPx - scrollX);
                  return (
                    <span key={m.start} className={styles.month} style={{ left: m.start * dayPx, width: m.days * dayPx }}>
                      <span className={styles.monthText}>{monthLabel(m.month, m.year, shown)}</span>
                    </span>
                  );
                })}
              </div>
              <div className={styles.weeks}>
                {Array.from({ length: weeks }, (_, w) => (
                  <span key={w} className={styles.week} style={{ left: w * WEEK_PX, width: WEEK_PX }}>
                    {w !== todayWeek && addDays(axisStart, w * 7).getDate()}
                  </span>
                ))}
              </div>
              {showToday && <span className={styles.todayBadge} style={{ left: todayX }} title={`Today · ${ymd(new Date())}`}>{new Date().getDate()}</span>}
            </div>
          </div>
          {scheduled.map((it, i) => row(it, i))}
          {unscheduled.length > 0 && (
            <div className={styles.section}>
              <div className={`${styles.label} ${styles.sectionLabel}`}>Unscheduled</div>
            </div>
          )}
          {unscheduled.map((it, i) => row(it, scheduled.length + i))}
          {showToday && (
            <div className={styles.today} style={{ left: `calc(var(--label-w) + ${todayX}px)` }} />
          )}
        </div>
      </div>
      {scheduled.length === 0 && unscheduled.length === 0 && (
        <div className={styles.stub}>Nothing here yet — add a row with a {inlineName(startField)}.</div>
      )}
      {legend.length > 0 && (
        <div className={styles.legend} aria-label={`Bar colour: ${displayName(colorCol!.key)}`}>
          <span className={styles.legendName}>{displayName(colorCol!.key)}</span>
          {legend.map((o) => (
            <span key={o.name} className={styles.legendItem}>
              <span className={styles.legendSwatch} style={barStyle(o.color)} />
              {o.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Setup: no date to draw from ───────────────────────────────────────────────

function TimelineSetup({ table, onPick }: { table: ViewTable; onPick: (field: string) => void }) {
  const fields = table.columns.filter((c) => c.key !== "$body" && c.key !== "id" && c.key !== "title");
  return (
    <div className={styles.setup}>
      <TimelineIcon size={22} />
      <div className={styles.setupTitle}>Which property is the start date?</div>
      <div className={styles.setupHint}>
        A timeline draws each row as a bar from a <code>start</code> date to an <code>end</code> date. Pick the property holding the start, or add a date property first.
      </div>
      {fields.length > 0 && (
        <div className={styles.setupChips}>
          {fields.map((c) => <button key={c.key} className={styles.setupChip} onClick={() => onPick(c.key)}>{c.key}</button>)}
        </div>
      )}
    </div>
  );
}
