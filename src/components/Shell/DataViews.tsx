// ── DataViews ─────────────────────────────────────────────────────────────────
// The shared tab engine: a row of named views over one collection, one shown at
// a time, plus add / rename / delete. Used by BOTH the full database page
// (views persist to `_index.md` frontmatter) and the embedded data block (views
// persist to the block's YAML). The parent owns the views array + persistence;
// this component owns which tab is active and renders it.

import { useState, useEffect, useMemo, useRef, useCallback, type ReactNode } from "react";
import { commands, ViewTable, ChartResult, StatsResult, ViewDef, ViewType } from "../../lib/commands";
import { VIEW_TYPES, defaultViewOfType, viewFromSpec, specFromView } from "../../lib/database";
import {
  DataTable, BoardView, CalendarView, GalleryView, ListView, MiniChart, StatsView, BoardSetup, MissingCollection, missingCollection, NoMatch, EmptyView, COMPACT_BELOW, ViewHasNewContext,
  newRowId, today, seedFromFilter, searchRows,
} from "./CortexViewBlock";
import { ViewToolbar } from "./ViewToolbar";
import { openRow } from "../../lib/rows";
import { ChartSettings, ChartOptions } from "./ChartSettings";
import { TrackerView, TrackerRange } from "./TrackerView";
import { TimelineView } from "./TimelineView";
import { ErrorBoundary } from "../ErrorBoundary";
import { PlusIcon, TableIcon, BoardIcon, CalendarIcon, GalleryIcon, ListIcon, ChartIcon, StatsIcon, TrackerIcon, TimelineIcon, ChevronDownIcon, CheckIcon } from "./icons";
import styles from "./DatabaseView.module.css";
import { EmptyState } from "./EmptyState";
import { StatsEditor } from "./StatsEditor";
import { useSourceFields } from "./useSourceFields";
import { useScrollFade, scrollIntoStrip } from "./useScrollFade";
import { GearIcon } from "./icons";
import chartStyles from "./ChartSettings.module.css";
import { useViewport } from "../../hooks/useViewport";
import { revealDelta, revealRoom } from "../../lib/reveal";
import { newRowLabel } from "../../lib/displayName";
import { useElementWidth } from "./useElementWidth";
import { usePageCreates } from "./usePageCreates";


export function viewIcon(type: ViewType, size = 14) {
  switch (type) {
    case "board": return <BoardIcon size={size} />;
    case "calendar": return <CalendarIcon size={size} />;
    case "gallery": return <GalleryIcon size={size} />;
    case "list": return <ListIcon size={size} />;
    case "chart": return <ChartIcon size={size} />;
    case "stats": return <StatsIcon size={size} />;
    case "tracker": return <TrackerIcon size={size} />;
    case "timeline": return <TimelineIcon size={size} />;
    default: return <TableIcon size={size} />;
  }
}

/** The nearest ancestor that scrolls up and down: the pane the page is in. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** Bring a view's tab bar to the top of its pane when the view would
 *  otherwise change out of sight (see lib/reveal.ts). */
function revealView(bar: HTMLElement) {
  const pane = scrollParent(bar);
  if (!pane) return;
  const p = pane.getBoundingClientRect();
  const delta = revealDelta(bar.getBoundingClientRect(), p, revealRoom(p.height));
  if (!delta) return;
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  pane.scrollBy({ top: delta, behavior: still ? "auto" : "smooth" });
}

function useOutside(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [onClose]);
  return ref;
}

interface Props {
  source: string;
  views: ViewDef[];
  onViewsChange: (views: ViewDef[]) => void;
  /** Alt+1…9 pick a view — on for a collection's own page, off for embedded blocks. */
  hotkeys?: boolean;
  /** Drawn after "+ New" at the end of the tab row (the block's own menu). */
  trailing?: ReactNode;
  /** Shown in another note rather than on the collection's own page: a
   *  table's schema chrome waits for the pointer, and no rows is one line. */
  embedded?: boolean;
}

export function DataViews({ source, views, onViewsChange, hotkeys, trailing, embedded }: Props) {
  const [activeIdx, setActiveIdx] = useState(0);
  // The active tab's menu is drawn by the bar, not the tab: the tab strip scrolls
  // sideways, and a menu inside a scroller would be cut off.
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [menuLeft, setMenuLeft] = useState(0);
  const tabBarRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // A phone has no room for a strip of tabs: one picker names the view. Nor
  // has a narrow view on a wide screen — the block's own width decides, not
  // the window's, so a side peek opening beside it does not cut a tab
  // mid-word.
  const { isPhone } = useViewport();
  const [rootRef, rootWidth, rootNode] = useElementWidth<HTMLDivElement>();
  const compact = isPhone || (rootWidth > 0 && rootWidth < COMPACT_BELOW);
  // Which ends of the strip have tabs scrolled out of sight: each gets a fade.
  const tabsFade = useScrollFade(tabsRef, [views, compact]);
  // A view the user picked (a tab, Alt+n, a button asking for it) comes into
  // sight; the view a page opens on does not move the page.
  const [revealTick, setRevealTick] = useState(0);
  useEffect(() => {
    if (!revealTick) return;
    const f = requestAnimationFrame(() => { if (tabBarRef.current) revealView(tabBarRef.current); });
    return () => cancelAnimationFrame(f);
  }, [revealTick]);
  const pickView = (i: number) => { setMenuFor(null); setActiveIdx(i); setRevealTick((t) => t + 1); };
  useEffect(() => {
    if (menuFor === null) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || tabsRef.current?.contains(t)) return;
      setMenuFor(null);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuFor]);
  const toggleMenu = (i: number, el: HTMLElement) => {
    const bar = tabBarRef.current;
    setMenuLeft(bar ? Math.max(0, el.getBoundingClientRect().left - bar.getBoundingClientRect().left) : 0);
    setMenuFor((m) => (m === i ? null : i));
  };
  useEffect(() => {
    if (!hotkeys) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || !/^[1-9]$/.test(e.key)) return;
      const i = Number(e.key) - 1;
      if (i < views.length) { e.preventDefault(); pickView(i); }
    };
    // A button (`action: open` with `view:`) asks the page's views for a tab by name.
    const onSelect = (e: Event) => {
      const name = String((e as CustomEvent).detail?.name ?? "").trim().toLowerCase();
      const i = views.findIndex((v) => v.name.trim().toLowerCase() === name);
      if (i >= 0) pickView(i);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("cortex:select-view", onSelect);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("cortex:select-view", onSelect); };
  }, [hotkeys, views]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = views[Math.min(activeIdx, views.length - 1)] ?? views[0];
  const activeSpec = useMemo(() => specFromView(active, source), [active, source]);
  const isChart = active.type === "chart";
  const isTracker = active.type === "tracker";
  const isStats = active.type === "stats";
  const statEntries = useMemo(() => (isStats ? statEntriesOf(active) : null), [isStats, active]);

  // ── data load ──
  const [table, setTable] = useState<ViewTable | null>(null);
  const [chart, setChart] = useState<ChartResult | null>(null);
  const [stats, setStats] = useState<StatsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The toolbar's search: narrows the rows on show, per view, never written.
  const [search, setSearch] = useState("");
  useEffect(() => { setSearch(""); }, [activeIdx]);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearch = () => searchRef.current?.focus();
  const shown = useMemo(() => (table ? searchRows(table, search) : null), [table, search]);

  const reload = useCallback(() => {
    // The tracker loads its own data (items + log, computed streaks).
    if (isTracker) { setTable(null); setChart(null); setStats(null); setError(null); return Promise.resolve(); }
    setLoading(true);
    setError(null);
    const p = isChart
      ? commands.runChart(activeSpec).then((c) => { setChart(c); setTable(null); setStats(null); })
      : isStats
        ? commands.runStats(activeSpec).then((s) => { setStats(s); setTable(null); setChart(null); })
        : commands.runView(activeSpec).then((t) => { setTable(t); setChart(null); setStats(null); });
    return p.catch((e) => setError(String(e))).finally(() => setLoading(false));
  }, [activeSpec, isChart, isStats, isTracker]);
  useEffect(() => { reload(); }, [reload]);

  // Re-run when a sync pulls teammate changes.
  useEffect(() => {
    const onChanged = () => reload();
    window.addEventListener("cortex:data-changed", onChanged);
    return () => window.removeEventListener("cortex:data-changed", onChanged);
  }, [reload]);

  // ── persistence ──
  const updateActive = (v: ViewDef) => onViewsChange(views.map((x, i) => (i === activeIdx ? v : x)));
  const onSpecChange = (nextSpec: string) => updateActive(viewFromSpec(nextSpec, active.name));

  // Says what it makes ("New task"), as every add button in the views does.
  const collection = source.match(/^collections\/([^/]+)/)?.[1];
  const newLabel = newRowLabel(collection);
  // A page whose own button already adds this collection's rows ("Quick add")
  // keeps that one: the view's primary would be a second, louder copy.
  const pageCreates = usePageCreates(rootNode, collection);
  // A table's "N hidden" pressed: the toolbar opens its properties list.
  const [showColumns, setShowColumns] = useState(false);
  // A row made from here opens straight away with its title selected, so
  // typing names it. Left in place, an Untitled row in a tracker or a gallery
  // had no field to rename it from.
  const newRow = () => {
    const id = newRowId();
    commands.addRow(source, id, { title: "Untitled", created: today(), ...seedFromFilter(activeSpec) })
      .then(() => { reload(); openRow(source, id, "title"); })
      .catch((e) => setError(String(e)));
  };

  // ── view CRUD ──
  const [showAddView, setShowAddView] = useState(false);
  const addViewRef = useOutside(() => setShowAddView(false));

  const addView = (type: ViewType) => {
    const label = VIEW_TYPES.find((t) => t.type === type)!.label;
    const taken = new Set(views.map((v) => v.name));
    let name = label, n = 2;
    while (taken.has(name)) name = `${label} ${n++}`;
    const next = [...views, defaultViewOfType(type, name)];
    onViewsChange(next);
    pickView(next.length - 1);
    setShowAddView(false);
  };

  const renameView = (i: number) => {
    const name = window.prompt("Rename view", views[i].name)?.trim();
    if (name) onViewsChange(views.map((v, j) => (j === i ? { ...v, name } : v)));
  };
  const deleteView = (i: number) => {
    if (views.length <= 1) { window.alert("Keep at least one view."); return; }
    if (!window.confirm(`Delete the "${views[i].name}" view? (rows are not affected)`)) return;
    onViewsChange(views.filter((_, j) => j !== i));
    setActiveIdx((cur) => Math.max(0, Math.min(cur, views.length - 2)));
  };

  return (
    <div className={`${styles.views} ${compact ? styles.compact : ""}`} ref={rootRef}>
      <div className={styles.tabBar} ref={tabBarRef}>
        {compact ? (
          <ViewPicker
            views={views}
            activeIdx={Math.min(activeIdx, views.length - 1)}
            onPick={pickView}
            onAdd={addView}
            onRename={() => renameView(activeIdx)}
            onDelete={() => deleteView(activeIdx)}
          />
        ) : (<>
          <div className={styles.tabs} ref={tabsRef} onScroll={tabsFade.onScroll} style={tabsFade.style}>
            {views.map((v, i) => (
              <ViewTab
                key={`${v.name}-${i}`}
                view={v}
                active={i === activeIdx}
                onClick={() => pickView(i)}
                onToggleMenu={(el) => toggleMenu(i, el)}
              />
            ))}
          </div>
          {/* Right after the last tab, so it reads as "another tab", not as a
              second way to add a row beside "+ New". */}
          <div className={styles.addView} ref={addViewRef}>
            <button className={styles.addBtn} title="Add view" aria-label="Add view" onClick={() => setShowAddView((s) => !s)}>
              <PlusIcon size={14} />
            </button>
            {showAddView && (
              <div className={styles.addMenu}>
                {VIEW_TYPES.map((t) => (
                  <button key={t.type} className={styles.addItem} onClick={() => addView(t.type)}>
                    <span className={styles.addIcon}>{viewIcon(t.type, 15)}</span> {t.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </>)}
        {/* Without the button its place still pushes the menu to the far end. */}
        {pageCreates
          ? <span className={styles.newBtn} aria-hidden="true" />
          : <button className={`btn btn-primary ${styles.newBtn}`} onClick={newRow}><PlusIcon size={13} />{newLabel}</button>}
        {trailing}
        {menuFor !== null && views[menuFor] && (
          <div className={styles.tabMenu} style={{ left: menuLeft }} ref={menuRef}>
            <button className={styles.tabMenuItem} onClick={() => { const i = menuFor; setMenuFor(null); renameView(i); }}>Rename</button>
            <button className={styles.tabMenuItem} onClick={() => { const i = menuFor; setMenuFor(null); deleteView(i); }}>Delete view</button>
          </div>
        )}
      </div>

      {isChart ? (
        <ChartConfigBar view={active} source={source} onChange={updateActive} />
      ) : isStats ? (
        <StatsConfigBar view={active} source={source} onChange={updateActive} />
      ) : isTracker ? null : (
        <ViewToolbar
          spec={activeSpec}
          fields={table?.allColumns ?? []}
          visibleColumns={table?.columns.map((c) => c.key).filter((k) => k !== "$body") ?? []}
          isBoard={active.type === "board"}
          isTable={active.type === "table"}
          onSpecChange={onSpecChange}
          search={search}
          onSearchChange={setSearch}
          searchRef={searchRef}
          compact={compact}
          showColumns={showColumns}
          onColumnsShown={() => setShowColumns(false)}
        />
      )}

      <div className={styles.content}>
       <ViewHasNewContext.Provider value={!pageCreates}>
       <ErrorBoundary inline label={`the ${active.name} view`} key={`${activeIdx}:${active.type}`}>
        {error && (missingCollection(error)
          ? <MissingCollection name={missingCollection(error)!} />
          : <div className={styles.error}>{error}</div>)}
        {isTracker ? (
          <TrackerView
            key={active.name}
            spec={activeSpec}
            source={source}
            onRangeChange={(r: TrackerRange) => updateActive({ ...active, range: r })}
            onLogChange={(l) => updateActive({ ...active, log: l })}
          />
        ) : isStats
          ? (stats ? <StatsView stats={stats} entries={statEntries} source={source} /> : loading ? <div className={styles.stub}>Loading…</div> : null)
          : isChart
          ? (chart
              ? (chart.points.length === 0
                  ? <EmptyState size="block" icon={<ChartIcon size={18} />} title="No data points yet" hint="Rows with a value for the chart's X and Y fields show here; pick them in Chart settings." />
                  : <MiniChart chart={chart} source={source} series={active.series} />)
              : loading ? <div className={styles.stub}>Loading…</div> : null)
          : (table && shown
              ? (embedded && table.rows.length === 0 && active.type !== "calendar"
                  ? <EmptyView source={source} spec={activeSpec} onChanged={reload} />
                  : search.trim() && shown.rows.length === 0 && active.type !== "calendar"
                  ? <NoMatch query={search} onClear={() => setSearch("")} />
                  : active.type === "board"
                  ? (active.group
                      ? <BoardView table={shown} spec={activeSpec} source={source} onChanged={reload} />
                      : <BoardSetup table={table} onPick={(f) => updateActive({ ...active, group: f })} />)
                  : active.type === "calendar"
                    ? <CalendarView table={shown} spec={activeSpec} source={source} onChanged={reload} onModeChange={(m) => updateActive({ ...active, mode: m })} />
                    : active.type === "gallery"
                      ? <GalleryView table={shown} spec={activeSpec} source={source} onChanged={reload} />
                      : active.type === "list"
                        ? <ListView table={shown} spec={activeSpec} source={source} onChanged={reload} onFind={focusSearch} />
                      : active.type === "timeline"
                        ? <TimelineView table={shown} spec={activeSpec} source={source} onStartChange={(f) => updateActive({ ...active, start: f })} />
                        : <DataTable table={shown} spec={activeSpec} source={source} onChanged={reload} onSpecChange={onSpecChange} onFind={focusSearch} gutter quiet={embedded}
                            onShowColumns={() => setShowColumns(true)} />)
              : loading ? <div className={styles.stub}>Loading…</div> : null)}
       </ErrorBoundary>
       </ViewHasNewContext.Provider>
      </div>
    </div>
  );
}

function ViewTab({ view, active, onClick, onToggleMenu }: {
  view: ViewDef; active: boolean; onClick: () => void; onToggleMenu: (el: HTMLElement) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the active tab in view when the strip scrolls (sideways only — never
  // move the page for it).
  // Clear of the strip's edge fades, so the active tab is never the faded one.
  useEffect(() => {
    const el = ref.current, strip = el?.parentElement;
    if (active && el && strip) scrollIntoStrip(strip, el);
  }, [active]);
  return (
    <div className={`${styles.tab} ${active ? styles.tabActive : ""}`} ref={ref}>
      <button className={styles.tabBtn} onClick={active ? (e) => onToggleMenu(e.currentTarget) : onClick}>
        <span className={styles.tabIcon}>{viewIcon(view.type)}</span>{view.name}
      </button>
    </div>
  );
}

/** A phone's view switcher: the view on show, named in full, opening a menu
 *  of every view — and adding, renaming and deleting them, which the tab
 *  strip does on a wider screen. */
function ViewPicker({ views, activeIdx, onPick, onAdd, onRename, onDelete }: {
  views: ViewDef[]; activeIdx: number; onPick: (i: number) => void; onAdd: (type: ViewType) => void;
  onRename: () => void; onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const close = useCallback(() => { setOpen(false); setAdding(false); }, []);
  const ref = useOutside(close);
  const active = views[activeIdx] ?? views[0];
  const run = (f: () => void) => () => { close(); f(); };
  return (
    <div className={styles.picker} ref={ref}>
      <button
        className={styles.pickerBtn}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`View: ${active.name} (${activeIdx + 1} of ${views.length})`}
        onClick={() => { setAdding(false); setOpen((o) => !o); }}
      >
        <span className={styles.tabIcon}>{viewIcon(active.type)}</span>
        <span className={styles.pickerName}>{active.name}</span>
        <span className={styles.pickerCaret}><ChevronDownIcon size={14} /></span>
      </button>
      {open && (
        <div className={styles.pickerMenu} role="menu">
          {adding ? (<>
            <div className={styles.pickerLabel}>Add a view</div>
            {VIEW_TYPES.map((t) => (
              <button key={t.type} role="menuitem" className={styles.addItem} onClick={run(() => onAdd(t.type))}>
                <span className={styles.addIcon}>{viewIcon(t.type, 15)}</span> {t.label}
              </button>
            ))}
          </>) : (<>
            {views.map((v, i) => (
              <button
                key={`${v.name}-${i}`}
                role="menuitemradio"
                aria-checked={i === activeIdx}
                className={`${styles.addItem} ${i === activeIdx ? styles.pickerOn : ""}`}
                onClick={run(() => onPick(i))}
              >
                <span className={styles.addIcon}>{viewIcon(v.type, 15)}</span>
                <span className={styles.pickerItemName}>{v.name}</span>
                {i === activeIdx && <CheckIcon size={14} />}
              </button>
            ))}
            <div className={styles.pickerSep} />
            <button role="menuitem" className={styles.addItem} onClick={() => setAdding(true)}>
              <span className={styles.addIcon}><PlusIcon size={14} /></span> Add view
            </button>
            <button role="menuitem" className={styles.addItem} onClick={run(onRename)}>
              <span className={styles.addIcon} /> Rename view
            </button>
            {views.length > 1 && (
              <button role="menuitem" className={styles.addItem} onClick={run(onDelete)}>
                <span className={styles.addIcon} /> Delete view
              </button>
            )}
          </>)}
        </div>
      )}
    </div>
  );
}

/** A saved stats view's `stats:` entries, every value as text. An unreadable
 *  list reads as empty; the file is untouched until a change. */
function statEntriesOf(view: ViewDef): Record<string, string>[] {
  try {
    const parsed = JSON.parse(view.stats ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e) => e && typeof e === "object")
      .map((e) => Object.fromEntries(Object.entries(e as Record<string, unknown>).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)).map(([k, v]) => [k, String(v)])));
  } catch {
    return [];
  }
}

/** A saved stats view's tiles, behind the same kind of chip a chart's
 *  settings sit behind; the tiles editor opens under it, full width. */
function StatsConfigBar({ view, source, onChange }: { view: ViewDef; source: string; onChange: (v: ViewDef) => void }) {
  const [open, setOpen] = useState(false);
  const entries = statEntriesOf(view);
  return (
    <>
      <div className={chartStyles.bar}>
        <button className={`${chartStyles.chip} ${open ? chartStyles.chipOn : ""}`} onClick={() => setOpen((o) => !o)} title="Edit the tiles">
          <GearIcon size={12} /> Tiles
        </button>
      </div>
      {open && (
        <StatsEditor entries={entries} defaultSource={source}
          onChange={(next) => onChange({ ...view, stats: JSON.stringify(next) })} />
      )}
    </>
  );
}

/** A saved chart view's options, through the shared settings panel (the same
 *  panel a chart block in a note shows). */
function ChartConfigBar({ view, source, onChange }: { view: ViewDef; source: string; onChange: (v: ViewDef) => void }) {
  const { names } = useSourceFields(source);
  const value: ChartOptions = {
    x: view.x ?? "",
    y: view.y ?? "",
    agg: view.agg ?? "",
    chartType: view.chartType ?? "line",
    bucket: view.bucket ?? "",
    series: view.series ?? "",
    stack: view.stack ?? "",
    labels: view.labels ?? "",
    legend: view.legend ?? "",
    height: view.height ?? "",
  };
  return (
    <ChartSettings
      value={value}
      fields={names}
      onChange={(key, v) => onChange({ ...view, [key]: v || undefined })}
    />
  );
}
