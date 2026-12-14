// GUI filter / sort / group / columns builder for a data view. Edits the
// STRUCTURED form of the spec (parsed by Rust) and serializes straight back to
// YAML — the on-disk spec stays the source of truth, so a view built here is
// identical to a hand-written one. Clauses join under one connector, and a
// clause may be one parenthesised group with its own — `a and (b or c)`. A
// filter too complex to flatten (mixed and/or without parentheses, nested
// groups, `not`) is surfaced as a notice that defers to the raw "Edit" escape
// hatch.

import { useEffect, useRef, useState, type RefObject } from "react";
import { commands, StructuredSpec } from "../../lib/commands";
import { isMac } from "../../lib/keymap";
import { displayName, inlineName } from "../../lib/displayName";
import { Dropdown } from "./Dropdown";
import { FilterBuilder } from "./FilterBuilder";
import { useSourceFields } from "./useSourceFields";
import { useScrollFade } from "./useScrollFade";
import { useViewport } from "../../hooks/useViewport";
import { CloseIcon, SearchIcon, GearIcon } from "./icons";
import styles from "./ViewToolbar.module.css";

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  return { open, setOpen, ref };
}

/** Whether a group by this type can fold into days, weeks, months… */
function isDateType(type: string | undefined): boolean {
  return type === "date" || type === "date_range" || type === "created_time" || type === "edited_time";
}

interface Props {
  spec: string;
  /** All source fields (the universe) — for the dropdowns and the column list. */
  fields: string[];
  /** Fields currently shown (the projected columns) — for checkbox state. */
  visibleColumns: string[];
  /** Whether this view is a board (a group is required). */
  isBoard: boolean;
  /** Whether this view is a table (a group is optional — sections, or none). */
  isTable?: boolean;
  onSpecChange: (nextSpec: string) => void;
  /** The search box: a client-side narrowing of the rows shown, never part of
   *  the spec. Absent = no box. */
  search?: string;
  onSearchChange?: (query: string) => void;
  /** So a data view can hand focus here on mod+f. */
  searchRef?: RefObject<HTMLInputElement | null>;
  /** The view is narrow (a phone, a side peek beside it, a dashboard
   *  column): Filter, one "View options" and the search as an icon, as a
   *  phone has them. By default, on a phone. */
  compact?: boolean;
  /** Set (a table's "3 hidden" was pressed): open the properties list, then
   *  say so through `onColumnsShown`. */
  showColumns?: boolean;
  onColumnsShown?: () => void;
}

export function ViewToolbar({ spec, fields, visibleColumns, isBoard, isTable, onSpecChange, search, onSearchChange, searchRef, compact: compactProp, showColumns, onColumnsShown }: Props) {
  const [s, setS] = useState<StructuredSpec | null>(null);
  // The source's property types: a date filter offers "This month", a select its options.
  const { props } = useSourceFields(s?.source);

  useEffect(() => {
    let alive = true;
    commands.parseViewSpec(spec)
      .then((parsed) => { if (alive) setS(parsed); })
      .catch(() => { if (alive) setS(null); });
  }, [spec]);

  const filterPop = usePopover();
  const sortPop = usePopover();
  const colsPop = usePopover();
  const groupPop = usePopover();
  const bucketPop = usePopover();
  // A narrow view keeps Filter and Search out; Sort, Properties and Group
  // wait behind one "View options" sheet instead of a strip of chips.
  const optionsPop = usePopover();

  // The search box: typed text is debounced into the parent's query; clearing
  // is immediate. The parent may reset it (a view switch) — follow that.
  const [query, setQuery] = useState(search ?? "");
  useEffect(() => { setQuery(search ?? ""); }, [search]);
  useEffect(() => {
    if (!onSearchChange || query === (search ?? "")) return;
    const t = setTimeout(() => onSearchChange(query), 150);
    return () => clearTimeout(t);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const clearSearch = () => { setQuery(""); onSearchChange?.(""); };

  // A phone's toolbar is one row: Filter, View options and the search, which
  // waits as an icon until tapped. Should it still overflow, it fades at the
  // end with more rather than cutting a word.
  const { isPhone } = useViewport();
  const compact = compactProp ?? isPhone;
  const barRef = useRef<HTMLDivElement>(null);
  const fade = useScrollFade(barRef, [s, isPhone]);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchShown = !compact || searchOpen || !!query;
  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchRef?.current?.focus());
  };

  // A table's "N hidden" asks for the properties list: the one in the strip,
  // or the View options sheet that holds it in a narrow view.
  useEffect(() => {
    if (!showColumns || !s) return;
    (compact ? optionsPop : colsPop).setOpen(true);
    onColumnsShown?.();
  }, [showColumns, s, compact]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!s) return null;

  // All selectable fields: the table's columns plus any field already named in
  // the spec (so hidden-but-referenced fields stay editable).
  const referenced = new Set<string>([
    ...fields,
    ...s.filters.flatMap((f) => (f.clauses?.length ? f.clauses.map((c) => c.field) : [f.field])),
    ...s.sort.map((so) => so.field),
    ...(s.group ? [s.group] : []),
  ]);
  const allFields = [...referenced].filter((f) => f && f !== "$body");
  const firstField = allFields[0] ?? "title";

  const commit = (next: StructuredSpec) => {
    setS(next);
    commands.serializeViewSpec(next).then(onSpecChange).catch(() => {});
  };

  // ── Sort ──
  const addSort = () =>
    commit({ ...s, sort: [...s.sort, { field: firstField, desc: false }] });
  const setSort = (i: number, patch: Partial<{ field: string; desc: boolean }>) =>
    commit({ ...s, sort: s.sort.map((so, j) => (j === i ? { ...so, ...patch } : so)) });
  const removeSort = (i: number) =>
    commit({ ...s, sort: s.sort.filter((_, j) => j !== i) });

  // ── Columns (visibility). `columns: null` means "all" — toggling materializes
  // an explicit ordered list. ──
  const visible = s.columns ?? visibleColumns;
  const toggleColumn = (key: string) => {
    const base = s.columns ?? visibleColumns;
    const next = base.includes(key) ? base.filter((k) => k !== key) : [...base, key];
    commit({ ...s, columns: next });
  };

  // ── Group (board: required; table: optional sections) ──
  const setGroup = (field: string | null) => { commit({ ...s, group: field }); groupPop.setOpen(false); };
  // How a date group folds: day | week | month | quarter | year (the engine ignores it for non-dates).
  const bucket = typeof s.bucket === "string" ? s.bucket : "";
  const setBucket = (b: string) => { commit({ ...s, bucket: b || undefined }); bucketPop.setOpen(false); };

  const filterCount = s.filterComplex ? 1 : s.filters.length;
  const hasGroup = isBoard || isTable;
  const hasBucket = hasGroup && !!s.group && (!!bucket || isDateType(props[s.group]?.type));

  // Each control's popover body, so a phone's options sheet stacks the same ones.
  const sortBody = (<>
    {s.sort.length === 0 && <div className={styles.empty}>No sorts yet.</div>}
    {s.sort.map((so, i) => (
      <div key={i} className={styles.clauseRow}>
        <Dropdown
          value={so.field}
          options={allFields.map((fl) => ({ value: fl, label: displayName(fl) }))}
          onChange={(v) => setSort(i, { field: v })}
        />
        <button className={styles.dirToggle}
          onClick={() => setSort(i, { desc: !so.desc })}
          title={so.desc ? "Descending" : "Ascending"}>
          {so.desc ? "↓ Desc" : "↑ Asc"}
        </button>
        <button className={styles.rowDel} onClick={() => removeSort(i)} title="Remove">
          <CloseIcon size={12} />
        </button>
      </div>
    ))}
    <button className={styles.addBtn} onClick={addSort}>+ Add sort</button>
  </>);
  const colsBody = (<>
    {fields.filter((f) => f !== "$body").map((f) => (
      <label key={f} className={styles.checkRow}>
        <input type="checkbox" checked={visible.includes(f)}
          onChange={() => toggleColumn(f)} />
        {displayName(f)}
      </label>
    ))}
  </>);
  const groupBody = (<>
    {isTable && (
      <button className={`${styles.optionBtn} ${!s.group ? styles.optionOn : ""}`} onClick={() => setGroup(null)}>
        None{!s.group ? " ✓" : ""}
      </button>
    )}
    {allFields.map((f) => (
      <button key={f}
        className={`${styles.optionBtn} ${s.group === f ? styles.optionOn : ""}`}
        onClick={() => setGroup(f)}>
        {displayName(f)}{s.group === f ? " ✓" : ""}
      </button>
    ))}
  </>);
  const bucketBody = (<>
    {["", "day", "week", "month", "quarter", "year"].map((b) => (
      <button key={b}
        className={`${styles.optionBtn} ${bucket === b ? styles.optionOn : ""}`}
        onClick={() => setBucket(b)}>
        {b || "value"}{bucket === b ? " ✓" : ""}
      </button>
    ))}
  </>);
  const optionsCount = s.sort.length + (s.group ? 1 : 0);

  return (
    <div className={`${styles.bar} ${compact ? styles.compact : ""}`} ref={barRef} onScroll={fade.onScroll} style={isPhone ? fade.style : undefined}>
      {/* Filter */}
      <div className={styles.control} ref={filterPop.ref}>
        <button
          className={`${styles.chip} ${filterCount ? styles.chipActive : ""}`}
          onClick={() => filterPop.setOpen((o) => !o)}
        >
          Filter{filterCount ? <span className={styles.chipCount}>{filterCount}</span> : null}
        </button>
        {filterPop.open && (
          <div className={styles.popover}>
            {s.filterComplex ? (
              <div className={styles.notice}>
                This filter nests groups, uses <code>not</code>, or mixes
                <code> and</code>/<code>or</code> without parentheses. Use the raw
                <strong> Edit </strong> view to change it.
              </div>
            ) : (
              <FilterBuilder
                filters={s.filters}
                join={s.filterJoin}
                fields={allFields}
                props={props}
                onChange={(filters, filterJoin) => commit({ ...s, filters, filterJoin })}
              />
            )}
          </div>
        )}
      </div>

      {compact && (
        <div className={styles.control} ref={optionsPop.ref}>
          <button
            className={`${styles.chip} ${optionsCount ? styles.chipActive : ""}`}
            aria-haspopup="dialog"
            aria-expanded={optionsPop.open}
            onClick={() => optionsPop.setOpen((o) => !o)}
          >
            <GearIcon size={13} /> View options{optionsCount ? <span className={styles.chipCount}>{optionsCount}</span> : null}
          </button>
          {optionsPop.open && (
            <div className={`${styles.popover} ${styles.sheet}`} role="dialog" aria-label="View options">
              <div className={styles.sheetHeading}>Sort</div>
              {sortBody}
              {hasGroup && (<>
                <div className={styles.sheetHeading}>Group</div>
                {groupBody}
              </>)}
              {hasBucket && (<>
                <div className={styles.sheetHeading}>Group dates by</div>
                {bucketBody}
              </>)}
              {fields.length > 0 && (<>
                <div className={styles.sheetHeading}>Properties</div>
                {colsBody}
              </>)}
            </div>
          )}
        </div>
      )}

      {/* Sort */}
      {!compact && (
      <div className={styles.control} ref={sortPop.ref}>
        <button
          className={`${styles.chip} ${s.sort.length ? styles.chipActive : ""}`}
          onClick={() => sortPop.setOpen((o) => !o)}
        >
          Sort{s.sort.length ? <span className={styles.chipCount}>{s.sort.length}</span> : null}
        </button>
        {sortPop.open && (
          <div className={styles.popover}>
            {sortBody}
          </div>
        )}
      </div>
      )}

      {/* Columns */}
      {!compact && fields.length > 0 && (
        <div className={styles.control} ref={colsPop.ref}>
          <button className={styles.chip} onClick={() => colsPop.setOpen((o) => !o)}>
            Properties
          </button>
          {colsPop.open && (
            <div className={styles.popover}>
              {colsBody}
            </div>
          )}
        </div>
      )}

      {/* Group (board, table) */}
      {!compact && hasGroup && (
        <div className={styles.control} ref={groupPop.ref}>
          <button className={`${styles.chip} ${s.group ? styles.chipActive : ""}`}
            onClick={() => groupPop.setOpen((o) => !o)}>
            Group{s.group ? ` · ${inlineName(s.group)}` : ""}
          </button>
          {groupPop.open && (
            <div className={styles.popover}>
              {groupBody}
            </div>
          )}
        </div>
      )}

      {/* Bucket — how a date group folds into sections */}
      {!compact && hasBucket && (
        <div className={styles.control} ref={bucketPop.ref}>
          <button className={`${styles.chip} ${bucket ? styles.chipActive : ""}`}
            title="How dates fold into groups"
            onClick={() => bucketPop.setOpen((o) => !o)}>
            {bucket ? `Per ${bucket}` : "Per date"}
          </button>
          {bucketPop.open && (
            <div className={styles.popover}>
              {bucketBody}
            </div>
          )}
        </div>
      )}

      {/* Search — the rows shown, narrowed as you type. mod+f from the view
          lands here; inside the box it stays here (no find-in-note). */}
      {onSearchChange && !searchShown && (
        <button className={`${styles.chip} ${styles.searchIcon}`} title="Search rows" aria-label="Search rows" onClick={openSearch}>
          <SearchIcon size={14} />
        </button>
      )}
      {onSearchChange && searchShown && (
        <div className={`${styles.search} ${query ? styles.searchActive : ""}`}>
          <SearchIcon size={12} />
          <input
            ref={searchRef}
            className={styles.searchInput}
            value={query}
            placeholder="Search rows…"
            spellCheck={false}
            data-find-scope
            aria-label="Search rows"
            onChange={(e) => setQuery(e.target.value)}
            onBlur={() => { if (!query) setSearchOpen(false); }}
            onKeyDown={(e) => {
              const mod = isMac ? e.metaKey : e.ctrlKey;
              if (mod && e.key.toLowerCase() === "f") { e.preventDefault(); e.currentTarget.select(); return; }
              if (e.key === "Escape") { e.preventDefault(); if (query) clearSearch(); else e.currentTarget.blur(); }
            }}
          />
          {query && (
            <button className={styles.searchClear} title="Clear search" onClick={clearSearch}>
              <CloseIcon size={11} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
