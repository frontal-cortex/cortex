// The calendar of the whole vault: a month of days, each with what belongs to
// it written in its cell, and the chosen day's things listed in full beside
// the grid. A thing belongs to a day because it was logged then, because a
// date written on it names that day (an issue's visit, a measurement's date,
// a task's due date) or because it is that day's journal note; the host
// decides (`commands.readCalendar`) and this screen only lays the answer out.
// The arithmetic and the wording are in lib/vaultCalendar.ts, tested there.
//
// It is a page in the place of Home or a note, not something laid over them:
// Shell keeps its month, chosen day and hidden groups (`at`), so opening a
// thing and coming Back finds the calendar as it was left.

import {
  useCallback, useEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { commands, type CalendarItem, type NoteEntry, type VaultCalendar } from "../../lib/commands";
import { formatDate, formatDayMonth, formatMonth, formatWeekday } from "../../lib/displayDate";
import { collectionOfIndex, rowCollection } from "../../lib/paths";
import {
  CELL, addMonths, byDate, cellFit, cellName, cellOrder, gridSpan, groupColor, groupDay, isoDay, legend,
  linesThatFit, listName, monthDate, monthGrid, monthOf, monthSummary, moveDay, parseDay, rangeEdges, sameDayIn,
  showingOf, summaryText, whyText, withoutGroups, type GridDay,
} from "../../lib/vaultCalendar";
import { EmptyState } from "./EmptyState";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, PanelRightIcon } from "./icons";
import styles from "./VaultCalendarView.module.css";

/** Where the calendar is: the month on show (`YYYY-MM`), the chosen day
 *  (`YYYY-MM-DD`) and the groups switched off in the legend (their keys). */
export interface CalendarAt {
  month: string;
  day: string;
  hidden: string[];
}

interface Props {
  /** Null until the calendar has been somewhere: it then opens on today. */
  at: CalendarAt | null;
  onAt: (next: CalendarAt) => void;
  /** The vault's notes: which collections there are (their colours and
   *  icons), and the sign that something was saved. */
  notes: NoteEntry[];
  /** Open a note or a row as the page. */
  onOpen: (path: string) => void;
}

/** Monday to Sunday in the reader's language (1 Jan 2024 was a Monday). */
const WEEK = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i));
const WEEKDAYS = WEEK.map((d) => ({ short: formatWeekday(d, "short"), long: formatWeekday(d, "long") }));

/** Under this width the day's list goes below the grid instead of beside it. */
const NARROW = 760;

const NO_DAYS: VaultCalendar["days"] = [];

/** Today's date, kept current: a calendar left open overnight moves on. */
function useToday(): string {
  const [today, setToday] = useState(() => isoDay(new Date()));
  useEffect(() => {
    const check = () => setToday(isoDay(new Date()));
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return today;
}

/** An element's box, following resizes; zeros until it is first measured. */
function useSize<T extends HTMLElement>(): [(el: T | null) => void, { width: number; height: number }] {
  const observer = useRef<ResizeObserver | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const next = { width: Math.round(e.contentRect.width), height: Math.round(e.contentRect.height) };
      setSize((was) => (was.width === next.width && was.height === next.height ? was : next));
    });
    ro.observe(el);
    observer.current = ro;
  }, []);
  return [ref, size];
}

const tone = (color: string) => ({ "--tone": color }) as CSSProperties;
const things = (n: number) => `${n} ${n === 1 ? "thing" : "things"}`;

export function VaultCalendarView({ at, onAt, notes, onOpen }: Props) {
  const today = useToday();
  const place = useMemo<CalendarAt>(() => at ?? { month: monthOf(today), day: today, hidden: [] }, [at, today]);

  // ── What the vault holds ───────────────────────────────────────────────────
  const weeks = useMemo(() => monthGrid(place.month), [place.month]);
  const span = useMemo(() => gridSpan(weeks), [weeks]);
  const spanKey = span ? `${span.from}:${span.to}:${today}` : "";
  // A month already seen is drawn at once from what was last read of it while
  // it is read again, so turning back and forth does not blink.
  const seen = useRef(new Map<string, VaultCalendar>());
  const [read, setRead] = useState<{ key: string; calendar: VaultCalendar } | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const asked = useRef(0);
  const load = useCallback(() => {
    if (!span) return;
    const mine = ++asked.current;
    commands.readCalendar(span.from, span.to, today).then(
      (calendar) => {
        if (asked.current !== mine) return;
        seen.current.set(spanKey, calendar);
        setRead({ key: spanKey, calendar });
        setFailed(null);
      },
      (e) => {
        if (asked.current !== mine) return;
        setFailed({ key: spanKey, message: e instanceof Error ? e.message : String(e) });
      },
    );
  }, [span, spanKey, today]);
  useEffect(() => { load(); }, [load]);

  // The vault changed (a note saved, a row added, an agent or a sync writing
  // files): read the month again. A burst of changes is one reading.
  const loadRef = useRef(load);
  loadRef.current = load;
  const again = useRef<number | undefined>(undefined);
  const changed = useCallback(() => {
    window.clearTimeout(again.current);
    again.current = window.setTimeout(() => { seen.current.clear(); loadRef.current(); }, 150);
  }, []);
  useEffect(() => {
    window.addEventListener("cortex:data-changed", changed);
    return () => { window.removeEventListener("cortex:data-changed", changed); window.clearTimeout(again.current); };
  }, [changed]);
  const firstNotes = useRef(notes);
  useEffect(() => { if (firstNotes.current !== notes) { firstNotes.current = notes; changed(); } }, [notes, changed]);

  const calendar = read?.key === spanKey ? read.calendar : seen.current.get(spanKey) ?? null;
  const failure = failed?.key === spanKey ? failed.message : null;
  const loading = !calendar && !failure;

  // ── Groups: their colours, their icons, which are switched off ─────────────
  const { collections, icons } = useMemo(() => {
    const names = new Set<string>();
    const icons = new Map<string, string>();
    for (const n of notes) {
      const page = collectionOfIndex(n.path);
      const name = page ?? rowCollection(n.path);
      if (name) names.add(name);
      if (page && n.icon) icons.set(page, n.icon);
    }
    return { collections: [...names].sort(), icons };
  }, [notes]);
  const colorOf = useCallback((g: Pick<CalendarItem, "kind" | "collection" | "group">) => groupColor(g, collections), [collections]);

  const everyDay = calendar?.days ?? NO_DAYS;
  const groups = useMemo(() => legend(everyDay), [everyDay]);
  const hidden = useMemo(() => new Set(place.hidden), [place.hidden]);
  const days = useMemo(() => withoutGroups(everyDay, hidden), [everyDay, hidden]);
  const onDay = useMemo(() => byDate(days), [days]);
  const summary = useMemo(() => monthSummary(days, place.month), [days, place.month]);
  const hiddenHere = useMemo(() => monthSummary(everyDay, place.month).things - summary.things, [everyDay, place.month, summary]);
  const toggleGroup = (key: string) =>
    onAt({ ...place, hidden: hidden.has(key) ? place.hidden.filter((k) => k !== key) : [...place.hidden, key] });

  // ── Moving about ───────────────────────────────────────────────────────────
  const gridRef = useRef<HTMLDivElement | null>(null);
  const sideRef = useRef<HTMLElement | null>(null);
  // Where the keyboard should be once the next render is on screen: on the
  // chosen day when a key moved it (or the calendar was just arrived at).
  const focusDay = useRef(true);
  useEffect(() => {
    if (!focusDay.current) return;
    focusDay.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${place.day}"]`)?.focus({ preventScroll: false });
  });
  const choose = (day: string, focus = false) => {
    if (focus) focusDay.current = true;
    onAt({ ...place, day, month: monthOf(day) });
  };
  const turn = (by: number) => {
    const month = addMonths(place.month, by);
    onAt({ ...place, month, day: sameDayIn(month, place.day) });
  };
  const goToday = (focus = false) => choose(today, focus);

  const entries = () => Array.from(sideRef.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? []);
  const onGridKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!(e.target as HTMLElement).matches("[data-date]")) return;
    if (e.key === "Enter" || e.key === " ") {
      // Into the day's list: Enter there opens the thing.
      e.preventDefault();
      entries()[0]?.focus();
      return;
    }
    if (e.key === "t") { e.preventDefault(); goToday(true); return; }
    const next = moveDay(place.day, e.key);
    if (!next) return;
    e.preventDefault();
    choose(next, true);
  };
  const peek = (path: string) => window.dispatchEvent(new CustomEvent("cortex:peek-note", { detail: { path } }));
  const onSideKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const all = entries();
    const here = all.indexOf(document.activeElement as HTMLElement);
    const to = (i: number) => { e.preventDefault(); all[Math.max(0, Math.min(all.length - 1, i))]?.focus(); };
    switch (e.key) {
      case "ArrowDown": case "j": if (all.length) to(here + 1); break;
      case "ArrowUp": case "k": if (all.length) to(here < 0 ? 0 : here - 1); break;
      case "Home": if (here >= 0) to(0); break;
      case "End": if (here >= 0) to(all.length - 1); break;
      case "p": {
        const path = here >= 0 ? all[here].dataset.side : undefined;
        if (path) { e.preventDefault(); peek(path); }
        break;
      }
      case "Escape":
        // Back to the day; Shell's own Escape handling has nothing open to close here.
        e.preventDefault();
        gridRef.current?.querySelector<HTMLElement>(`[data-date="${place.day}"]`)?.focus();
        break;
    }
  };

  // The row open beside the calendar, so its line in the list can say so.
  const [peeked, setPeeked] = useState<string | null>(null);
  useEffect(() => {
    const onPeek = (e: Event) => setPeeked((e as CustomEvent<{ path?: string | null }>).detail?.path || null);
    window.addEventListener("cortex:peek", onPeek);
    return () => window.removeEventListener("cortex:peek", onPeek);
  }, []);

  // ── Room ───────────────────────────────────────────────────────────────────
  const [pageRef, page] = useSize<HTMLDivElement>();
  const [weeksRef, room] = useSize<HTMLDivElement>();
  const narrow = page.width > 0 && page.width < NARROW;
  // A cell too narrow for a title shows how much the day holds instead.
  const titles = !room.width || room.width / 7 >= CELL.minWidthForTitles;
  const lines = linesThatFit(narrow || !weeks.length ? 0 : (room.height - (weeks.length - 1)) / weeks.length);

  const open = (day: string, item: CalendarItem) => {
    if (day !== place.day) onAt({ ...place, day, month: monthOf(day) });
    onOpen(item.path);
  };
  const itemLabel = (item: CalendarItem, day: string) => `${listName(item, day)}, ${item.group}: ${whyText(item)}`;

  const monthName = formatMonth(monthDate(place.month), "long");
  const chosen = parseDay(place.day);
  const chosenAll = everyDay.find((d) => d.date === place.day)?.items ?? [];
  const chosenItems = onDay.get(place.day) ?? [];
  const chosenGroups = groupDay(chosenItems);
  const chosenHidden = chosenAll.length - chosenItems.length;
  // The groups of the chosen day shown whole: a long one shows its first few
  // until asked, and another day starts folded again.
  const [opened, setOpened] = useState<{ day: string; groups: string[] }>({ day: place.day, groups: [] });
  const wholeGroups = opened.day === place.day ? opened.groups : [];
  const fold = (key: string) => setOpened({
    day: place.day,
    groups: wholeGroups.includes(key) ? wholeGroups.filter((k) => k !== key) : [...wholeGroups, key],
  });

  const renderCell = (d: GridDay) => {
    const items = onDay.get(d.date) ?? [];
    const isToday = d.date === today;
    const isChosen = d.date === place.day;
    const date = parseDay(d.date)!;
    const { shown, more } = cellFit(cellOrder(items), lines);
    const label = `${formatDate(date, "long")}${isToday ? ", today" : ""}: ${items.length ? things(items.length) : "nothing"}`;
    return (
      <div
        key={d.date}
        role="gridcell"
        tabIndex={isChosen ? 0 : -1}
        data-date={d.date}
        aria-selected={isChosen}
        aria-current={isToday ? "date" : undefined}
        aria-label={label}
        className={`${styles.cell} ${d.inMonth ? "" : styles.cellOutside} ${isChosen ? styles.cellChosen : ""}`}
        onClick={() => choose(d.date)}
      >
        <div className={styles.cellHead}>
          <span className={`${styles.dayNumber} ${isToday ? styles.dayToday : ""}`}>
            {/* The first of a month names it, where there is room to. */}
            {d.day === 1 && titles ? formatDayMonth(date) : d.day}
          </span>
          {!titles && items.length > 0 && <span className={styles.cellCount} aria-hidden>{items.length}</span>}
        </div>
        {titles ? (
          <div className={styles.cellList}>
            {shown.map((item) => {
              const edges = rangeEdges(item, d.date);
              return (
                <button
                  key={`${item.path}\n${item.title}`}
                  type="button"
                  tabIndex={-1}
                  className={`${styles.chip} ${edges?.before ? styles.chipBefore : ""} ${edges?.after ? styles.chipAfter : ""}`}
                  style={tone(colorOf(item))}
                  title={`${listName(item, d.date)} · ${item.group} · ${whyText(item)}`}
                  aria-label={itemLabel(item, d.date)}
                  onClick={(e) => { e.stopPropagation(); open(d.date, item); }}
                >
                  {cellName(item, d.date)}
                </button>
              );
            })}
            {more > 0 && (
              <button
                type="button"
                tabIndex={-1}
                className={styles.more}
                aria-label={`${more} more on ${formatDate(date, "long")}: show the whole day`}
                onClick={(e) => { e.stopPropagation(); choose(d.date); }}
              >
                +{more} more
              </button>
            )}
          </div>
        ) : items.length > 0 && (
          <div className={styles.dots} aria-hidden>
            {groupDay(items).slice(0, 4).map((g) => <span key={g.key} className={styles.dot} style={tone(colorOf(g))} />)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div ref={pageRef} className={`${styles.page} ${narrow ? styles.narrow : ""}`} aria-label="Calendar">
      <div className={styles.main}>
        <header className={styles.header}>
          <div className={styles.navGroup}>
            <button type="button" className={styles.nav} onClick={() => turn(-1)} aria-label="Previous month" title="Previous month (Page Up)">
              <ChevronLeftIcon size={15} />
            </button>
            <h1 className={styles.title} aria-live="polite">{monthName}</h1>
            <button type="button" className={styles.nav} onClick={() => turn(1)} aria-label="Next month" title="Next month (Page Down)">
              <ChevronRightIcon size={15} />
            </button>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => goToday()} title="Back to today (t)">Today</button>
          <span className={styles.summary} role="status">
            {loading ? "Reading the calendar…" : calendar && summary.things > 0 ? summaryText(summary) : ""}
          </span>
        </header>

        <div className={styles.legend} role="group" aria-label="Show or hide a group">
          {groups.map((g) => {
            const on = !hidden.has(g.key);
            const icon = g.collection && g.kind === "row" ? icons.get(g.collection) : undefined;
            return (
              <button
                key={g.key}
                type="button"
                className={`${styles.legendChip} ${on ? "" : styles.legendOff}`}
                style={tone(colorOf(g))}
                aria-pressed={on}
                title={`${on ? "Hide" : "Show"} ${g.group} (${things(g.count)} in view)`}
                onClick={() => toggleGroup(g.key)}
              >
                <span className={styles.dot} aria-hidden />
                {icon && <span className={styles.emoji} aria-hidden>{icon}</span>}
                <span className={styles.legendName}>{g.group}</span>
                <span className={styles.legendCount} aria-hidden>{g.count}</span>
              </button>
            );
          })}
        </div>

        {failure && (
          <div className={styles.failed} role="alert">
            <span className={styles.failedText}>
              <strong>The calendar could not be read.</strong> {failure}
              {calendar && " What is shown is from the last time it could."}
            </span>
            <button type="button" className="btn btn-secondary" onClick={load}>Try again</button>
          </div>
        )}
        {calendar && !failure && summary.things === 0 && (
          <div className={styles.note} role="status">
            {hiddenHere > 0 ? (
              <>
                <span>Everything in {monthName} is in a group you have hidden.</span>
                <button type="button" className="btn btn-ghost" onClick={() => onAt({ ...place, hidden: [] })}>Show every group</button>
              </>
            ) : (
              <span>Nothing in {monthName} has a date on it: no note or row was logged, dated or due in this month.</span>
            )}
          </div>
        )}

        <div className={styles.grid} role="grid" aria-label={monthName} aria-busy={loading} ref={gridRef} onKeyDown={onGridKey}>
          <div className={styles.weekdays} role="row">
            {WEEKDAYS.map((w) => (
              <div key={w.long} className={styles.weekday} role="columnheader" aria-label={w.long}>{w.short}</div>
            ))}
          </div>
          <div
            ref={weeksRef}
            className={`${styles.weeks} ${titles ? "" : styles.weeksDots}`}
            role="rowgroup"
            style={{ gridTemplateRows: `repeat(${weeks.length}, minmax(var(--cell-min), 1fr))` }}
          >
            {weeks.map((week) => (
              <div key={week[0].date} className={styles.week} role="row">
                {week.map(renderCell)}
              </div>
            ))}
          </div>
        </div>
      </div>

      <aside
        ref={sideRef}
        className={styles.side}
        aria-label={chosen ? `${formatDate(chosen, "long")}: what is on this day` : "The chosen day"}
        onKeyDown={onSideKey}
      >
        <header className={styles.sideHead}>
          <h2 className={styles.sideTitle}>{chosen ? formatDate(chosen, "long") : place.day}</h2>
          <p className={styles.sideMeta}>
            {place.day === today && <span className={styles.todayMark}>Today</span>}
            {calendar && chosenItems.length > 0 && <span>{things(chosenItems.length)}</span>}
          </p>
        </header>

        {loading ? (
          <p className={styles.sideNote} role="status">Reading this day…</p>
        ) : !calendar ? (
          <p className={styles.sideNote}>This day could not be read. Try again above.</p>
        ) : chosenItems.length === 0 ? (
          <EmptyState
            className={styles.sideEmpty}
            icon={<CalendarIcon size={15} />}
            title="Nothing on this day"
            hint={chosenHidden > 0
              ? `${things(chosenHidden)} here ${chosenHidden === 1 ? "is" : "are"} in a group you have hidden.`
              : "Nothing was logged, dated or due on it."}
          />
        ) : (
          <>
            {chosenGroups.map((g) => {
              const icon = g.collection && g.kind === "row" ? icons.get(g.collection) : undefined;
              const whole = wholeGroups.includes(g.key);
              const showing = showingOf(g.items.length, whole);
              const folds = showingOf(g.items.length, false) < g.items.length;
              return (
                <section key={g.key} className={styles.group} aria-label={g.group}>
                  <h3 className={styles.groupHead} style={tone(colorOf(g))}>
                    <span className={styles.dot} aria-hidden />
                    {icon && <span className={styles.emoji} aria-hidden>{icon}</span>}
                    <span className={styles.groupName}>{g.group}</span>
                    <span className={styles.groupCount} aria-hidden>{g.items.length}</span>
                  </h3>
                  <ul className={styles.entries}>
                    {g.items.slice(0, showing).map((item) => {
                      const side = rowCollection(item.path) ? item.path : undefined;
                      return (
                        <li key={`${item.path}\n${item.title}`} className={`${styles.entryRow} ${peeked === item.path ? styles.entryPeeked : ""}`}>
                          <button
                            type="button"
                            data-entry
                            data-side={side}
                            className={styles.entry}
                            title={item.path}
                            aria-label={itemLabel(item, place.day)}
                            onClick={() => onOpen(item.path)}
                          >
                            <span className={styles.entryName}>{listName(item, place.day)}</span>
                            <span className={styles.entryWhy}>{whyText(item)}</span>
                          </button>
                          {side && (
                            <button
                              type="button"
                              tabIndex={-1}
                              className={styles.entrySide}
                              title="Open to the side (p)"
                              aria-label={`Open ${listName(item, place.day)} to the side`}
                              onClick={() => peek(side)}
                            >
                              <PanelRightIcon size={14} />
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {folds && (
                    <button
                      type="button"
                      data-entry
                      className={styles.unfold}
                      aria-expanded={whole}
                      aria-label={whole ? `Show fewer in ${g.group}` : `Show ${g.items.length - showing} more in ${g.group}`}
                      onClick={() => fold(g.key)}
                    >
                      {whole ? "Show fewer" : `Show ${g.items.length - showing} more`}
                    </button>
                  )}
                </section>
              );
            })}
            {chosenHidden > 0 && (
              <p className={styles.sideNote}>
                {chosenHidden} more {chosenHidden === 1 ? "thing here is" : "things here are"} in a group you have hidden.
              </p>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
