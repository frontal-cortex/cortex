// ── Embeddable data-view block ────────────────────────────────────────────────
// A `cortex-view` / `cortex-chart` fenced code block renders as a live table /
// board / chart inside the editor. On disk it is ALWAYS a standard fenced code
// block (human-readable, git-diffable) — the custom block exists only in memory.
//
// Storage uses the DEFAULT code block (lossless Markdown round-trip via
// blocksToMarkdownLossy / tryParseMarkdownToBlocks). We translate
// codeBlock(language: "cortex-view") <-> our custom block at the load/save
// boundary, so we never depend on BlockNote's lossy custom-block serializer.

import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef, useContext, createContext, ReactNode } from "react";
import { insertOrUpdateBlockForSlashMenu } from "@blocknote/core/extensions";
import { createReactBlockSpec, DefaultReactSuggestionItem } from "@blocknote/react";
import { commands, ViewTable, ViewColumn, ViewGroup, PropType, PropertyDef, ChartResult, Stat, StatsResult } from "../../lib/commands";
import { DatabaseIcon, PlusIcon, SearchIcon, CloseIcon, ClockIcon, OpenIcon, PanelRightIcon, TableIcon, BoardIcon, CalendarIcon, GalleryIcon, ListIcon, ChartIcon, StatsIcon, TrackerIcon, TimelineIcon, CheckIcon, GearIcon, MinusIcon, ChevronDownIcon, ChevronRightIcon } from "./icons";
import { SelectCell } from "./SelectCell";
import { TrackerView } from "./TrackerView";
import { TimelineView } from "./TimelineView";
import { Dropdown } from "./Dropdown";
import { DatePicker } from "./DatePicker";
import { isMac, tableKeysHint } from "../../lib/keymap";
import { ViewToolbar } from "./ViewToolbar";
import { openRow, peekRow, announceRowDeleted } from "../../lib/rows";
import { ChartSettingsPanel, ChartOptions } from "./ChartSettings";
import { useViewport } from "../../hooks/useViewport";
import { dragSource, useDropTarget } from "../../hooks/usePointerDrag";
import { DateRangeInput, FilesInput, Ring, formatRange, rangeOf, rangeEnd } from "./PropertyInputs";
import { DEFAULT_STATS } from "../../lib/database";
import { NotePathContext, NoteTitleContext } from "./ButtonBlock";
import { StatsEditor } from "./StatsEditor";
import { Deferred } from "./Deferred";
import { formatDate, formatDateRange, formatDayMonth, formatMonth, formatWeekday, friendlyDateValue } from "../../lib/displayDate";
import { numberFormat as sharedNumberFormat, percentNumber, plainNumber, numberTone, columnDecimals, fixedNumber } from "../../lib/numberFormat";
import { rankCardFields, leadField, isDueField, isDoneValue, daysOverdue, lateText, isDaysLeftField, CardField } from "../../lib/cardFields";
import { useScrollFade, scrollIntoStrip } from "./useScrollFade";
import { displayName, emptyViewTitle, filterNarrows, inlineName, newRowLabel, rowNoun } from "../../lib/displayName";
import { fitColumns, balancedColumns, contentWidth } from "../../lib/fitColumns";
import { tagText, optionColors } from "../../lib/colors";
import { useElementWidth } from "./useElementWidth";
import { resolveSeedValue } from "../../lib/seedValues";
import { XYChart, seriesColor } from "./XYChart";
import { foldSlivers } from "../../lib/chartMath";
import { FilterText } from "./FilterBuilder";
import { useCollections, useSourceFields } from "./useSourceFields";
import { StatEntry, specReplaceKey, statsBlock } from "../../lib/visualSpec";
import { changeLabel, deltaOf, deltaSense, entryLabel, phoneTileColumns, statUnits, unitSide } from "../../lib/statTiles";
import { EmptyState } from "./EmptyState";
import { usePeekedRow } from "./usePeekedRow";
import styles from "./CortexViewBlock.module.css";
import { BLOCK_CHROME } from "../../lib/editorFocus";

/** Select-like columns render as colored pills (incl. person + relation). The
 *  reverse side of a relation (`from:`) is computed on read, so it is not one. */
function isSelectColumn(col: ViewColumn): boolean {
  const t = col.schema?.type;
  return t === "select" || t === "status" || t === "multi_select" || t === "person" || (t === "relation" && !col.schema?.from);
}

/** A link to rows of another collection: its values render as link chips. */
function isRelation(col: ViewColumn): boolean {
  return col.schema?.type === "relation";
}

/** Rollups, formulas, reverse relations and the git-derived properties
 *  (created / edited time and by): computed by the engine, read-only here. */
function isComputedColumn(col: ViewColumn): boolean {
  const t = col.schema?.type;
  return t === "rollup" || t === "formula" || (t === "relation" && !!col.schema?.from) || isAuthorshipType(t);
}

function isAuthorshipType(t: PropType | undefined): boolean {
  return t === "created_time" || t === "created_by" || t === "edited_time" || t === "edited_by";
}

/** A date-range column: declared as one, or inferred from `{start, end}` values. */
function isRangeColumn(col: ViewColumn): boolean {
  return col.schema?.type === "date_range" || (!col.schema && col.ty === "date_range");
}

const AUTHORSHIP_LABELS: Record<string, string> = {
  created_time: "Created time · from git history",
  created_by: "Created by · from git history",
  edited_time: "Last edited time · from git history",
  edited_by: "Last edited by · from git history",
};

/** Columns whose values are numbers and can carry a display format. */
function isNumericColumn(col: ViewColumn): boolean {
  const t = col.schema?.type;
  return t === "number" || t === "rollup" || t === "formula" || (!t && col.ty === "number");
}

/** Schema key for a source — its collection name, or null for CSV sources. */
function collectionKey(source: string): string | null {
  const m = source.match(/^collections\/([^/]+)/);
  return m ? m[1] : null;
}

const COLUMN_TYPES: { value: PropType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "checkbox", label: "Checkbox" },
  { value: "select", label: "Select" },
  { value: "status", label: "Status" },
  { value: "multi_select", label: "Multi-select" },
  { value: "person", label: "Person" },
  { value: "url", label: "URL" },
  { value: "date_range", label: "Date range" },
  { value: "files", label: "Files" },
  { value: "created_time", label: "Created time" },
  { value: "created_by", label: "Created by" },
  { value: "edited_time", label: "Last edited time" },
  { value: "edited_by", label: "Last edited by" },
];

/** A header's tooltip: what it already said, then what the property means. */
function columnTitle(base: string, description: string): string {
  return description ? `${base}\n${description}` : base;
}

/** Column header with a Notion-style "property type" menu. Setting a select-like
 *  type creates the schema property, which turns the cells into colored pills.
 *  Rename and delete go through the engine, which rewrites every row, the
 *  views and any rollup or formula that names the property. */
function ColumnHeader({ col, canType, onSetType, onSetFormat, onDescribe, onRename, onDelete }: {
  col: ViewColumn;
  canType: boolean;
  onSetType: (type: PropType) => void;
  onSetFormat: (patch: Partial<PropertyDef>) => void;
  /** Save what the property means (`description:` in the schema); "" clears it. */
  onDescribe: (text: string) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [fmtOpen, setFmtOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [describing, setDescribing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // The description being typed. A click outside closes the menu and takes
  // the textarea with it before it can blur, so the draft is saved from here
  // first; `draftLive` keeps a blur that does arrive from saving it twice.
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const draftLive = useRef(false);
  const saveDraft = useRef<() => void>(() => {});

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) { saveDraft.current(); setOpen(false); }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  useEffect(() => { if (!open) { setRenaming(false); setFmtOpen(false); setDescribing(false); } }, [open]);

  const commitRename = (raw: string) => {
    const name = raw.trim();
    setRenaming(false);
    if (name && name !== col.key) { onRename(name); setOpen(false); }
  };

  // What the property means, as its schema says: the tooltip for the owner,
  // and the same words an agent reads from `cortex schema`.
  const description = col.schema?.description?.trim() ?? "";
  if (!canType) return <span title={columnTitle(col.key, description)}>{displayName(col.key)}</span>;

  const commitDescription = (raw: string) => {
    if (!draftLive.current) return;
    draftLive.current = false;
    const text = raw.replace(/\s+/g, " ").trim();
    setDescribing(false);
    if (text !== description) onDescribe(text);
  };
  saveDraft.current = () => { if (draftRef.current) commitDescription(draftRef.current.value); };

  const current = col.schema?.type;
  const computed = isComputedColumn(col);
  const numeric = isNumericColumn(col);
  const format = col.schema?.format ?? "";
  const computedLabel = col.schema?.type === "formula"
    ? `Formula · ${col.schema.expr ?? ""}`
    : isAuthorshipType(col.schema?.type)
      ? AUTHORSHIP_LABELS[col.schema!.type]
    : col.schema?.type === "rollup"
      ? `Rollup · ${col.schema.function ?? "count"}${col.schema.from ? ` from ${col.schema.from}` : ` via ${col.schema.relation ?? ""}`}`
      : `Rows of ${col.schema?.from ?? ""} linking here`;
  const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); };
  return (
    <div className={styles.colHeader} ref={ref}>
      <button className={styles.colHeaderBtn} onClick={() => setOpen((o) => !o)} title={columnTitle(computed ? computedLabel : `${col.key} · property type`, description)}>
        {displayName(col.key)}
      </button>
      {open && (
        <div className={styles.colMenu}>
          {computed && !isAuthorshipType(current) ? (
            <div className={styles.colMenuLabel}>{computedLabel}</div>
          ) : (
            <>
              <div className={styles.colMenuLabel}>Property type</div>
              {COLUMN_TYPES.map((t) => (
                <button
                  key={t.value}
                  className={styles.colMenuItem}
                  onClick={() => { onSetType(t.value); setOpen(false); }}
                >
                  {t.label}{current === t.value ? " ✓" : ""}
                </button>
              ))}
            </>
          )}
          {numeric && (
            <>
              <div className={styles.colMenuSep} />
              <button className={styles.colMenuItem} onClick={() => setFmtOpen((o) => !o)}>
                Format… <span className={styles.colMenuHint}>{NUMBER_FORMATS.find((f) => f.value === format)?.label ?? format}</span>
              </button>
              {fmtOpen && (
                <div className={styles.colSub}>
                  {NUMBER_FORMATS.map((f) => (
                    <button key={f.value} className={styles.colMenuItem} onClick={() => onSetFormat({ format: f.value || undefined })}>
                      {f.label}{format === f.value ? " ✓" : ""}
                    </button>
                  ))}
                  {(format === "currency" || format === "progress") && (
                    <label className={styles.colSubRow}>Unit
                      <input className={styles.colSubInput} defaultValue={col.schema?.unit ?? ""} placeholder={format === "currency" ? "€" : "kg"}
                        onBlur={(e) => onSetFormat({ unit: e.target.value.trim() || undefined })} onKeyDown={blurOnEnter} />
                    </label>
                  )}
                  {format === "progress" && (
                    <label className={styles.colSubRow}>Min
                      <input className={styles.colSubInput} type="number" defaultValue={col.schema?.min ?? ""} placeholder="0"
                        onBlur={(e) => onSetFormat({ min: e.target.value === "" ? undefined : Number(e.target.value) })} onKeyDown={blurOnEnter} />
                    </label>
                  )}
                  {(format === "progress" || format === "stars") && (
                    <label className={styles.colSubRow}>Max
                      <input className={styles.colSubInput} type="number" defaultValue={col.schema?.max ?? ""} placeholder={format === "stars" ? "5" : "100"}
                        onBlur={(e) => onSetFormat({ max: e.target.value === "" ? undefined : Number(e.target.value) })} onKeyDown={blurOnEnter} />
                    </label>
                  )}
                </div>
              )}
            </>
          )}
          <div className={styles.colMenuSep} />
          {col.schema && (
            <>
              <button className={styles.colMenuItem} onClick={() => { draftLive.current = !describing; setDescribing(!describing); }}>
                Description… {description && !describing && <span className={`${styles.colMenuHint} ${styles.colMenuClip}`}>{description}</span>}
              </button>
              {describing && (
                <div className={styles.colSub}>
                  <textarea
                    ref={draftRef}
                    className={`${styles.colSubInput} ${styles.colSubText}`}
                    autoFocus
                    rows={3}
                    defaultValue={description}
                    placeholder="What it means and how to fill it — agents read this"
                    aria-label={`Description of ${col.key}`}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitDescription((e.target as HTMLTextAreaElement).value); }
                      if (e.key === "Escape") { draftLive.current = false; setDescribing(false); }
                    }}
                    onBlur={(e) => commitDescription(e.target.value)}
                  />
                </div>
              )}
            </>
          )}
          <button className={styles.colMenuItem} onClick={() => setRenaming((r) => !r)}>Rename…</button>
          {renaming && (
            <div className={styles.colSub}>
              <input
                className={styles.colSubInput}
                autoFocus
                defaultValue={col.key}
                placeholder="New name"
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename((e.target as HTMLInputElement).value);
                  if (e.key === "Escape") setRenaming(false);
                }}
                onBlur={(e) => commitRename(e.target.value)}
              />
            </div>
          )}
          <button className={`${styles.colMenuItem} ${styles.colMenuDanger}`} onClick={() => { setOpen(false); onDelete(); }}>
            Delete property
          </button>
        </div>
      )}
    </div>
  );
}

/** "+" column header → a small form to add a new typed property to the schema. */
// Relation/rollup/formula need extra config the column-header retype menu can't
// provide, so they're only offered when *adding* a property.
const ADD_PROP_TYPES: { value: PropType; label: string }[] = [
  ...COLUMN_TYPES,
  { value: "relation", label: "Relation" },
  { value: "rollup", label: "Rollup" },
  { value: "formula", label: "Formula" },
];
const ROLLUP_FNS = ["count", "sum", "avg", "min", "max", "values"];
/** `percent` is the share of the reverse rows matching `where`; it only makes sense from the reverse side. */
const REVERSE_ROLLUP_FNS = ["count", "percent", "sum", "avg", "min", "max", "values"];
const FORMULA_HINT = "+ - * / %, comparisons, and or not · days_until, days_since, days_between, today, year, month, round, abs, min, max, if, coalesce, len, contains, concat, lower, upper, empty";

function AddPropertyHeader({ columns, onAdd }: { columns: ViewColumn[]; onAdd: (prop: PropertyDef) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<PropType>("text");
  const [collection, setCollection] = useState("");
  // Rollup source: "rel:<column>" follows one of this collection's relations;
  // "from:<collection>" collects the rows over there that point back here.
  const [via, setVia] = useState("");
  const [relation, setRelation] = useState("");
  const [property, setProperty] = useState("");
  const [fn, setFn] = useState("count");
  const [where, setWhere] = useState("");
  const [expr, setExpr] = useState("");
  const [collections, setCollections] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    commands.listCollections().then(setCollections).catch(() => {});
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const relationCols = columns.filter((c) => c.schema?.type === "relation" && !c.schema.from);
  const reverse = via.startsWith("from:");
  const fns = reverse ? REVERSE_ROLLUP_FNS : ROLLUP_FNS;
  // The rows a rollup reads: the other collection's, whichever way it links.
  // Their properties are picked from lists, and its `where` built as clauses.
  const target = reverse ? via.slice("from:".length) : relationCols.find((c) => `rel:${c.key}` === via)?.schema?.collection;
  const targetFields = useSourceFields(type === "rollup" && target ? `collections/${target}` : undefined);
  const backLinks = targetFields.names.filter((n) => targetFields.props[n]?.type === "relation" && !targetFields.props[n]?.from);
  const viaOptions = [
    ...relationCols.map((c) => ({ value: `rel:${c.key}`, label: `via ${c.key}` })),
    ...collections.map((c, i) => ({ value: `from:${c}`, label: `from ${c}`, hint: "rows that link here", separator: i === 0 && relationCols.length > 0 })),
  ];

  const submit = () => {
    const n = name.trim();
    if (!n) return;
    if (type === "relation" && !collection) return;
    if (type === "rollup" && (!via || !fn || (reverse && !relation.trim()))) return;
    if (type === "formula" && !expr.trim()) return;
    const prop: PropertyDef = { name: n, type, options: [] };
    if (type === "relation") prop.collection = collection;
    if (type === "rollup") {
      if (reverse) {
        prop.from = via.slice("from:".length);
        prop.relation = relation.trim();
        if (where.trim()) prop.where = where.trim();
      } else {
        prop.relation = via.slice("rel:".length);
      }
      prop.function = fn;
      if (fn !== "count" && fn !== "percent" && property.trim()) prop.property = property.trim();
    }
    if (type === "formula") prop.expr = expr.trim();
    onAdd(prop);
    setName(""); setType("text"); setCollection(""); setVia(""); setRelation(""); setProperty(""); setFn("count"); setWhere(""); setExpr("");
    setOpen(false);
  };

  return (
    <div className={styles.addProp} ref={ref}>
      <button className={styles.addPropBtn} title="Add a property" onClick={() => setOpen((o) => !o)}>+</button>
      {open && (
        <div className={styles.addPropMenu}>
          <input
            className={styles.addPropInput}
            autoFocus
            value={name}
            placeholder="Property name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") setOpen(false); }}
          />
          <Dropdown
            fullWidth
            value={type}
            options={ADD_PROP_TYPES.map((t) => ({ value: t.value, label: t.label }))}
            onChange={(v) => setType(v as PropType)}
          />

          {type === "relation" && (
            <Dropdown
              fullWidth
              value={collection}
              placeholder="Links to…"
              options={collections.map((c) => ({ value: c, label: c }))}
              onChange={setCollection}
            />
          )}

          {type === "rollup" && (
            <>
              <Dropdown
                fullWidth
                value={via}
                placeholder="Via relation…"
                options={viaOptions}
                onChange={(v) => { setVia(v); if (!v.startsWith("from:") && fn === "percent") setFn("count"); }}
              />
              {reverse && (backLinks.length ? (
                <Dropdown
                  fullWidth
                  value={relation}
                  placeholder="Their property that links here"
                  options={backLinks.map((n) => ({ value: n, label: n, hint: targetFields.props[n]?.collection ? `→ ${targetFields.props[n]?.collection}` : undefined }))}
                  onChange={setRelation}
                />
              ) : (
                <input
                  className={styles.addPropInput}
                  value={relation}
                  placeholder="Their property that links here"
                  onChange={(e) => setRelation(e.target.value)}
                />
              ))}
              <Dropdown
                fullWidth
                value={fn}
                options={fns.map((f) => ({ value: f, label: f }))}
                onChange={setFn}
              />
              {fn !== "count" && fn !== "percent" && (targetFields.names.length ? (
                <Dropdown
                  fullWidth
                  value={property}
                  placeholder="Property to aggregate"
                  options={targetFields.names.map((n) => ({ value: n, label: n }))}
                  onChange={setProperty}
                />
              ) : (
                <input
                  className={styles.addPropInput}
                  value={property}
                  placeholder="Property to aggregate"
                  onChange={(e) => setProperty(e.target.value)}
                />
              ))}
              {reverse && (
                <div className={styles.addPropWhere}>
                  <div className={styles.addPropHint}>{fn === "percent" ? "Share of their rows where" : "Only their rows where (optional)"}</div>
                  <FilterText value={where} fields={targetFields.names} props={targetFields.props} onChange={setWhere} />
                </div>
              )}
              {viaOptions.length === 0 && <div className={styles.addPropHint}>Add a Relation property first.</div>}
            </>
          )}

          {type === "formula" && (
            <>
              <textarea
                className={styles.addPropInput}
                rows={3}
                value={expr}
                spellCheck={false}
                placeholder="budget - spent"
                onChange={(e) => setExpr(e.target.value)}
              />
              {/* This row's properties, one click into the formula. */}
              <div className={styles.addPropChips}>
                {columns.filter((c) => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(c.key)).map((c) => (
                  <button key={c.key} type="button" className={styles.addPropChip}
                    onClick={() => setExpr((x) => `${x.trimEnd()}${x.trim() ? " " : ""}${c.key}`)}>
                    {c.key}
                  </button>
                ))}
              </div>
              <div className={styles.addPropHint}>{FORMULA_HINT}</div>
            </>
          )}

          <button className={styles.addPropConfirm} onClick={submit}>Add property</button>
        </div>
      )}
    </div>
  );
}

/** Only collection rows are notes that can be opened in the full editor. */

export const VIEW_LANGUAGES = ["cortex-view", "cortex-chart"];

/** The view's own chrome shows a "New …" button (a database's tab bar): an
 *  add row at the foot of its rows would be a second copy of the same
 *  action, so the foot keeps only the count. */
export const ViewHasNewContext = createContext(false);

/** Trash a row and say so, for a shell with that row open to the side. */
function trashRow(source: string, rowId: string): Promise<void> {
  return commands.deleteRow(source, rowId).then(() => announceRowDeleted(source, rowId));
}

// Naive single-level YAML peek — for header chrome only; the real parse + query
// happens in the Rust engine via commands.runView.
function peek(spec: string, key: string): string | undefined {
  const m = spec.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
  return m?.[1]?.trim();
}

/** A map-valued spec key (`summary: {amount: sum}` on one line, or a YAML
 *  block of `  field: function` lines) as an object. */
function peekMap(spec: string, key: string): Record<string, string> {
  const out: Record<string, string> = {};
  const flow = spec.match(new RegExp(`^${key}:[ \\t]*\\{(.*)\\}[ \\t]*$`, "m"));
  const block = flow ? null : spec.match(new RegExp(`^${key}:[ \\t]*\\n((?:[ \\t]+\\S.*(?:\\n|$))+)`, "m"));
  const pairs = flow ? flow[1].split(",") : block ? block[1].split("\n") : [];
  for (const part of pairs) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim().replace(/^['"]|['"]$/g, "");
    if (k && v) out[k] = v;
  }
  return out;
}

function formatCell(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object") return formatRange(v) || JSON.stringify(v);
  return String(v);
}

/** Every number a view shows goes through lib/numberFormat, so a donut's
 *  total and the stat tile beside it say the same 1,549.09. */
const fmtNum = plainNumber;
const nf = sharedNumberFormat;

/** Number display formats a schema can declare (`format:`). */
const NUMBER_FORMATS: { value: string; label: string }[] = [
  { value: "", label: "Plain" },
  { value: "integer", label: "Integer" },
  { value: "decimal", label: "Decimal" },
  { value: "percent", label: "Percent" },
  { value: "progress", label: "Progress bar" },
  { value: "ring", label: "Ring" },
  { value: "currency", label: "Currency" },
  { value: "stars", label: "Stars" },
];

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") { const n = Number(v); return isFinite(n) ? n : null; }
  return null;
}

/** A column's number format, when it declares one we know how to draw. */
function numberFormat(c: ViewColumn): string | undefined {
  const f = c.schema?.format;
  return f && NUMBER_FORMATS.some((o) => o.value === f) ? f : undefined;
}

/** The text of a formatted number — what a bar or the stars carry as a label. */
export function formatNumber(n: number, schema: PropertyDef | undefined): string {
  const unit = schema?.unit ?? "";
  switch (schema?.format) {
    case "percent": return percentNumber(n);
    case "currency": return `${unit}${nf(2, 2).format(n)}`;
    case "integer": return nf(0, 0).format(n);
    case "decimal": return nf(1, 1).format(n);
    case "progress":
    case "ring": {
      // A bare 0–100 bar is a share, so it reads as one; a custom range or unit reads as itself.
      const bare = schema.min === undefined && schema.max === undefined && !unit;
      return `${fmtNum(n)}${bare ? "%" : unit}`;
    }
    default: return fmtNum(n);
  }
}

/** At-rest rendering of a formatted number: a bar, stars, or text. Stars are
 *  clickable when `onSet` is given — the n-th star writes n. */
function FormattedNumber({ value, schema, onSet }: { value: unknown; schema: PropertyDef; onSet?: (n: number) => void }) {
  const n = toNumber(value);
  if (schema.format === "stars") {
    const max = Math.max(1, Math.round(schema.max ?? 5));
    const filled = n === null ? 0 : Math.round(n);
    return (
      <span className={`${styles.stars} ${onSet ? styles.starsSet : ""}`} title={n === null ? "—" : `${formatNumber(n, schema)} of ${max}`}>
        {Array.from({ length: max }, (_, i) => (
          <span
            key={i}
            className={`${styles.star} ${i < filled ? styles.starOn : ""}`}
            onClick={onSet ? (e) => { e.stopPropagation(); onSet(i + 1); } : undefined}
            role={onSet ? "button" : undefined}
            aria-label={`${i + 1} of ${max}`}
          >★</span>
        ))}
      </span>
    );
  }
  if (n === null) return <span className={hasValue(value) ? undefined : styles.cellEmpty}>{formatCell(value)}</span>;
  if (schema.format === "ring") {
    const lo = schema.min ?? 0, hi = schema.max ?? 100;
    return <Ring pct={hi > lo ? ((n - lo) / (hi - lo)) * 100 : 0} text={formatNumber(n, schema)} />;
  }
  if (schema.format === "progress") {
    const lo = schema.min ?? 0, hi = schema.max ?? 100;
    const pct = hi > lo ? Math.min(100, Math.max(0, ((n - lo) / (hi - lo)) * 100)) : 0;
    return (
      <span className={styles.progress}>
        <span className={styles.progressTrack}><span className={styles.progressFill} style={{ width: `${pct}%` }} /></span>
        <span className={styles.progressNum}>{formatNumber(n, schema)}</span>
      </span>
    );
  }
  return <span className={toneClass(n)}>{formatNumber(n, schema)}</span>;
}

/** The class that gives a number its voice: a negative in the danger colour
 *  (a day count past its deadline, a balance under water), a zero quieter
 *  than a real amount. */
function toneClass(n: number | null): string | undefined {
  const tone = numberTone(n);
  return tone === "negative" ? styles.numNegative : tone === "zero" ? styles.numZero : undefined;
}

/** A number column with no display format: written as typed, at the
 *  column's decimals (so 12.5 beside 3.25 reads 12.50), in its tone. */
function isPlainNumber(c: ViewColumn): boolean {
  return !numberFormat(c) && (c.ty === "number" || c.schema?.type === "number");
}

function PlainNumber({ value, decimals = 0, neutral }: { value: unknown; decimals?: number; neutral?: boolean }) {
  const n = toNumber(value);
  if (n === null) return <span className={hasValue(value) ? undefined : styles.cellEmpty}>{formatCell(value)}</span>;
  return <span className={neutral ? undefined : toneClass(n)}>{fixedNumber(n, decimals)}</span>;
}

/** Per plain-number column, the decimals its values are written with. */
function useColumnDecimals(table: ViewTable): Record<string, number> {
  return useMemo(() => {
    const out: Record<string, number> = {};
    for (const c of table.columns) {
      if (isPlainNumber(c)) out[c.key] = columnDecimals(table.rows.map((r) => r.cells[c.key]));
    }
    return out;
  }, [table]);
}

/** A column as the card ranking sees it (lib/cardFields). */
function cardInfo(c: ViewColumn): CardField & { col: ViewColumn } {
  return { key: c.key, type: c.schema?.type, date: isDateColumn(c), computed: isComputedColumn(c), col: c };
}

/** The status column a row's "done" is read from, when the view shows one. */
function statusKeyOf(cols: ViewColumn[]): string | undefined {
  return leadField(cols.map(cardInfo))?.key;
}

/** How many days late a row is by this column's due day: 0 unless the day
 *  has passed and the row is not finished. Only judged when the view shows
 *  the row's status — without it a "done" view would light up every past date. */
function lateDays(c: ViewColumn, row: ViewTable["rows"][number], statusKey: string | undefined): number {
  if (!statusKey || !isDueField(cardInfo(c))) return 0;
  return daysOverdue(toInput(row.cells[c.key]), today(), toInput(row.cells[statusKey]));
}

/** A due day gone by on a card: the date in the warning colour and how late
 *  it is in words, so it does not rest on a small red date alone. */
function DueValue({ c, row, statusKey, children }: {
  c: ViewColumn; row: ViewTable["rows"][number]; statusKey: string | undefined; children: ReactNode;
}) {
  const late = lateDays(c, row, statusKey);
  if (!late) return <>{children}</>;
  return (
    <span className={styles.overdue}>
      {children}<span className={styles.lateNote}> · {lateText(late)}</span>
    </span>
  );
}

/** A date-typed column: its values read as "16 Sep 2026". */
function isDateColumn(c: ViewColumn): boolean {
  const t = c.schema?.type;
  return c.ty === "date" || t === "date" || t === "date_range" || t === "created_time" || t === "edited_time";
}

/** A date as it reads, falling back to the plain cell text. */
function dateText(v: unknown): string {
  return friendlyDateValue(v) ?? formatCell(v);
}

/** A cell for display only: formatted when its column declares a number format,
 *  a date as a date, else plain text. */
function displayCell(c: ViewColumn, v: unknown, decimals?: number): ReactNode {
  if (numberFormat(c)) return <FormattedNumber value={v} schema={c.schema!} />;
  if (isPlainNumber(c)) return <PlainNumber value={v} decimals={decimals} />;
  if (isDateColumn(c)) return dateText(v);
  // A rollup or formula that works out to a day (a next milestone, a last paid) reads as one too.
  const t = c.schema?.type;
  if ((t === "rollup" || t === "formula") && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return dateText(v);
  return formatCell(v);
}

/** Today's date in the user's own timezone — the same day the calendar shows. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function newRowId(): string {
  return `row-${Date.now().toString(36)}`;
}

// A new row in a filtered view would otherwise vanish (it can't match the
// filter). Seed it with the view's top-level equality constraints so it shows
// up where the user expects — e.g. filter `status == 'reading'` → status:reading.
export function seedFromFilter(spec: string, here = ""): Record<string, string> {
  const filter = peek(spec, "filter");
  if (!filter || /\bor\b/i.test(filter)) return {};
  const seed: Record<string, string> = {};
  for (const clause of filter.split(/\band\b/i)) {
    const m = clause.trim().match(/^([A-Za-z_$][\w$]*)\s*==?\s*(.+)$/);
    // `@this` is the page the view sits on, `@today` is today: a row added to
    // a view carries what the filter means, so it belongs to that view.
    if (m) seed[m[1]] = resolveSeedValue(m[2].replace(/^['"]|['"]$/g, ""), here);
  }
  return seed;
}

/** Starter specs used by the slash-menu inserts. */
export const STARTER_VIEW_SPEC = `source: collections/books
type: table
columns: [title, author, rating]`;

export const STARTER_BOARD_SPEC = `source: collections/books
type: board
group: status`;

export const STARTER_CALENDAR_SPEC = `source: collections/books
type: calendar
date: created`;

export const STARTER_GALLERY_SPEC = `source: collections/books
type: gallery`;

export const STARTER_LIST_SPEC = `source: collections/books
type: list`;

export const STARTER_CHART_SPEC = `source: data/weight.csv
type: chart
chartType: line
x: date
y: weight`;

export const STARTER_TRACKER_SPEC = `source: collections/habits
type: tracker
log: collections/habit-log
range: week`;

export const STARTER_TIMELINE_SPEC = `source: collections/projects
type: timeline
start: start
end: end`;

/** The wrapper class for a chart's `height:`. */
function chartHeightClass(chart: ChartResult): string {
  return chart.height === "small" ? styles.chartSmall : chart.height === "large" ? styles.chartLarge : "";
}

/** The colours a select field's categories are drawn in on its pills (and
 *  the timeline's bars), for a chart split by that field; null for any
 *  other field, or when they would not tell the categories apart. */
function useCategoryColors(source: string | undefined, field: string | undefined, names: string[]): ((name: string) => string | undefined) | undefined {
  const { props } = useSourceFields(field && source?.startsWith("collections/") ? source : undefined);
  const def = field ? props[field] : undefined;
  const select = !!def && ["select", "multi_select", "status"].includes(def.type);
  const key = names.join("\n");
  return useMemo(() => {
    const map = select ? optionColors(names, def!.options ?? []) : null;
    return map ? (name: string) => map.get(name) : undefined;
  }, [select, def, key]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** A chart: donut and pie are drawn here; line, area and bar — one series or
 *  several — by XYChart, which measures its width, labels bar totals and lets
 *  a series be isolated. `source` and `series` (the field a chart's series
 *  split by) let a select field's categories keep their option colours. */
export function MiniChart({ chart, source, series }: { chart: ChartResult; source?: string; series?: string }) {
  const round = chart.chartType === "donut" || chart.chartType === "pie";
  const names = round ? chart.points.map((p) => p.x) : chart.series.map((s) => s.name);
  const colorFor = useCategoryColors(source, round ? chart.xLabel : series, names);
  if (round) return <RoundChart chart={chart} colorFor={colorFor} />;
  return <div className={chartHeightClass(chart)}><XYChart chart={chart} colorFor={colorFor} /></div>;
}

/** The width under which a round chart's legend goes below the ring. */
const ROUND_SIDE_BY_SIDE = 420;

/** A donut or pie: one slice per point — in its option's colour when the
 *  slices are a select field's values, else the chart palette — the slice's
 *  value on hover, and the keyboard cycles slices (arrows) once the chart has
 *  focus. A compact key always names the slices, beside the ring or under
 *  it in a narrow column: a ring of unnamed colours says only its total. */
function RoundChart({ chart, colorFor }: { chart: ChartResult; colorFor?: (name: string) => string | undefined }) {
  const [focus, setFocus] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  // Beside the ring the legend needs room for its names; in a narrow column
  // (a dashboard's side) it goes under the ring instead of off the edge.
  const [wrapRef, wrapWidth] = useElementWidth<HTMLDivElement>();
  const stacked = wrapWidth > 0 && wrapWidth < ROUND_SIDE_BY_SIDE;
  const donut = chart.chartType === "donut";
  const slices = useMemo(() => foldSlivers(chart.points.filter((p) => p.y > 0)), [chart.points]);
  const total = slices.reduce((s, p) => s + p.y, 0);
  // One precision for every amount in the key, so 3.80 sits over 1,150.00.
  const decimals = useMemo(() => columnDecimals(slices.map((p) => p.y)), [slices]);
  const amount = (y: number) => nf(decimals, decimals).format(y);
  const S = 220, cx = S / 2, cy = S / 2, R = 100, r = donut ? 62 : 0;
  const arcs: { i: number; x: string; y: number; a0: number; a1: number }[] = [];
  let a = -Math.PI / 2;
  slices.forEach((p, i) => { const a1 = a + (p.y / total) * 2 * Math.PI; arcs.push({ i, x: p.x, y: p.y, a0: a, a1 }); a = a1; });
  const pt = (rad: number, ang: number) => `${(cx + rad * Math.cos(ang)).toFixed(2)},${(cy + rad * Math.sin(ang)).toFixed(2)}`;
  const path = (a0: number, a1: number) => {
    // A lone slice is the whole ring: two half arcs, since one arc cannot close on itself.
    if (a1 - a0 >= 2 * Math.PI - 1e-6) {
      const mid = a0 + Math.PI;
      const outer = `M${pt(R, a0)} A${R},${R} 0 1 1 ${pt(R, mid)} A${R},${R} 0 1 1 ${pt(R, a0)}`;
      return donut ? `${outer} M${pt(r, a0)} A${r},${r} 0 1 0 ${pt(r, mid)} A${r},${r} 0 1 0 ${pt(r, a0)} Z` : `${outer} Z`;
    }
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return donut
      ? `M${pt(R, a0)} A${R},${R} 0 ${large} 1 ${pt(R, a1)} L${pt(r, a1)} A${r},${r} 0 ${large} 0 ${pt(r, a0)} Z`
      : `M${cx},${cy} L${pt(R, a0)} A${R},${R} 0 ${large} 1 ${pt(R, a1)} Z`;
  };
  const active = hover ?? focus;
  const pct = (y: number) => percentNumber((y / total) * 100);
  const onKey = (e: React.KeyboardEvent) => {
    if (arcs.length === 0) return;
    const step = (d: number) => { e.preventDefault(); setFocus((f) => (f === null ? (d > 0 ? 0 : arcs.length - 1) : (f + d + arcs.length) % arcs.length)); };
    if (e.key === "ArrowRight" || e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") step(-1);
    else if (e.key === "Home") { e.preventDefault(); setFocus(0); }
    else if (e.key === "End") { e.preventDefault(); setFocus(arcs.length - 1); }
    else if (e.key === "Escape") setFocus(null);
  };
  const current = active !== null ? arcs[active] : null;
  const caption = current
    ? `${current.x}: ${fmtNum(current.y)} · ${pct(current.y)}`
    : `${displayName(chart.yLabel)} by ${displayName(chart.xLabel)}, total ${fmtNum(total)}`;
  // The key names the slices: a label inside the ring fitted only the big
  // ones and crowded their borders, so none is drawn there. It is never
  // hidden (`legend: false` is for lines and bars).
  const fillOf = (arc: { i: number; x: string }) => colorFor?.(arc.x) ?? seriesColor(arc.i);
  if (arcs.length === 0) return <EmptyState size="block" icon={<ChartIcon size={18} />} title="Nothing to draw yet" hint="Every value is zero or empty." />;
  return (
    <div className={`${styles.chartWrap} ${styles.roundWrap} ${stacked ? styles.roundStacked : ""} ${chartHeightClass(chart)}`} ref={wrapRef}>
      <svg
        viewBox={`0 0 ${S} ${S}`}
        className={`${styles.chart} ${styles.roundChart}`}
        preserveAspectRatio="xMidYMid meet"
        tabIndex={0}
        role="img"
        aria-label={caption}
        onKeyDown={onKey}
        onBlur={() => setFocus(null)}
        onMouseLeave={() => setHover(null)}
      >
        {arcs.map((arc) => {
          const on = active === arc.i;
          const mid = (arc.a0 + arc.a1) / 2;
          const shift = on ? 4 : 0;
          return (
            <path
              key={arc.i}
              d={path(arc.a0, arc.a1)}
              fill={fillOf(arc)}
              className={`${styles.slice} ${on ? styles.sliceOn : ""}`}
              transform={shift ? `translate(${(shift * Math.cos(mid)).toFixed(2)} ${(shift * Math.sin(mid)).toFixed(2)})` : undefined}
              onMouseEnter={() => setHover(arc.i)}
              onClick={() => setFocus(arc.i)}
            >
              <title>{`${arc.x}: ${fmtNum(arc.y)} (${pct(arc.y)})`}</title>
            </path>
          );
        })}
        {donut && (
          <>
            <text x={cx} y={cy - 6} textAnchor="middle" className={styles.roundValue}>{current ? fmtNum(current.y) : fmtNum(total)}</text>
            <text x={cx} y={cy + 12} textAnchor="middle" className={styles.roundSub}>{current ? `${current.x} · ${pct(current.y)}` : "total"}</text>
          </>
        )}
      </svg>
      <ul className={styles.legend}>
        {arcs.map((arc) => (
          <li
            key={arc.i}
            className={`${styles.legendItem} ${active === arc.i ? styles.legendOn : ""}`}
            onMouseEnter={() => setHover(arc.i)}
            onMouseLeave={() => setHover(null)}
            onClick={() => setFocus(arc.i)}
          >
            <span className={styles.legendSwatch} style={{ background: fillOf(arc) }} />
            <span className={styles.legendName} title={arc.x}>{arc.x}</span>
            <span className={styles.legendValue}>{amount(arc.y)} · {pct(arc.y)}</span>
          </li>
        ))}
      </ul>
      {/* The heading above names the chart; a pie (no centre to say it in)
          names the slice being pointed at. */}
      {!donut && current && <div className={styles.count}>{caption}</div>}
    </div>
  );
}

// ── Stats view: a few numbers, each its own query ────────────────────────────

/** A stat's value as text, in its format: a share with `%`, money grouped to
 *  two decimals, `—` for nothing. A change is written without its sign —
 *  the ▲/▼ beside it says which way. */
function statText(s: Stat, unsigned = false): string {
  // A tile that works out to a day — the last time you trained a lift — reads
  // as one, like every other date in a view.
  if (s.value === null) return friendlyDateValue(s.text) ?? s.text;
  const n = unsigned ? Math.abs(s.value) : s.value;
  switch (s.format) {
    case "percent": case "progress": case "ring": return percentNumber(n);
    case "currency": return nf(2, 2).format(n);
    case "integer": return nf(0, 0).format(n);
    case "decimal": return nf(1, 1).format(n);
    default: return nf(0, 2).format(n);
  }
}

/** The narrowest a stat tile gets, and the gap between tiles (`.stats`). A
 *  phone takes tiles at a smaller value; under 420px, two to a row
 *  (phoneTileColumns), so a money figure and its label fit. */
const STAT_MIN = 132;
const STAT_MIN_PHONE = 96;
const STAT_GAP = 12;
/** Below this width a row of tiles takes the compact layout (`.statsCompact`). */
const STAT_COMPACT_BELOW = 520;

/** Each source's schema units by field, for the tiles that count a field. */
function useSchemaUnits(sources: string[]): (source: string, field: string) => string | undefined {
  const key = [...new Set(sources)].sort().join("|");
  const [units, setUnits] = useState<Record<string, Record<string, string>>>({});
  useEffect(() => {
    let live = true;
    const names = key ? key.split("|") : [];
    Promise.all(names.map((src) => {
      const name = src.replace(/^collections\//, "").replace(/\/$/, "");
      return /^[\w-]+$/.test(name)
        ? commands.getSchema(name).then((sc) => [src, Object.fromEntries((sc?.properties ?? []).filter((p) => p.unit).map((p) => [p.name, p.unit!]))] as const).catch(() => [src, {}] as const)
        : Promise.resolve([src, {}] as const);
    })).then((pairs) => { if (live) setUnits(Object.fromEntries(pairs)); });
    return () => { live = false; };
  }, [key]);
  return useCallback((source: string, field: string) => units[source]?.[field], [units]);
}

/** The tiles of a `stats` view: the value large, its label under it, a ring
 *  when the entry asks for one. Read-only — every number comes from the engine.
 *  What the engine does not say is read from the tile's entry (`entries`):
 *  its unit — the entry's `unit:`, else its field's — beside the number in
 *  the quieter colour, and for a change (`vs last month`, `delta:`) a ▲/▼
 *  in good or bad colour (`delta: down` when less is better: spending).
 *  As many to a row as fit, evened out, and a short last row stretches to
 *  the full width — three tiles are never two and a hole — except a lone
 *  last tile, which keeps its column's width rather than spanning the row.
 *  In a column too narrow for two, each figure is one line: the value, then
 *  its label. */
export function StatsView({ stats, entries, source }: {
  stats: StatsResult;
  /** The spec's `stats:` entries, hidden ones too. */
  entries?: StatEntry[] | null;
  /** The view's own source, for entries that name none. */
  source?: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const { isPhone } = useViewport();
  const list = useMemo(() => entries ?? [], [entries]);
  const defaultSource = source ?? "";
  const schemaUnit = useSchemaUnits(list.filter((e) => !e.expr).map((e) => e.source || defaultSource).filter(Boolean));
  const units = useMemo(() => {
    const formats = new Map(stats.stats.map((s) => [s.label, s.format]));
    return statUnits(list, schemaUnit, defaultSource, (l) => formats.get(l));
  }, [list, schemaUnit, defaultSource, stats]);
  const entryOf = (label: string) => list.find((e) => entryLabel(e) === label);
  if (stats.stats.length === 0) {
    return <EmptyState icon={<StatsIcon size={16} />} title="No tiles yet" hint="Add one under the gear: a label, a sum or count of a field, or a formula over other tiles." />;
  }
  const count = stats.stats.length;
  const cols = (isPhone ? phoneTileColumns(width, count) : null) ?? balancedColumns(width, count, isPhone ? STAT_MIN_PHONE : STAT_MIN, STAT_GAP);
  const inline = width > 0 && cols === 1 && count > 1;
  // Narrow (a phone, a dashboard column, a page beside a side peek): each
  // tile's figure beside its label, a short tile instead of a tall box, so
  // the summary does not push the view it sums below the fold.
  const compactTiles = !inline && width > 0 && (isPhone || width < STAT_COMPACT_BELOW);
  const loneLast = cols > 1 && count % cols === 1;
  return (
    <div
      className={`${styles.stats} ${inline ? styles.statsInline : ""} ${compactTiles ? styles.statsCompact : ""}`}
      ref={ref}
      style={{ "--stat-cols": cols } as React.CSSProperties}
    >
      {stats.stats.map((s, i) => {
        const sense = s.value !== null && s.format !== "ring" ? deltaSense(entryOf(s.label), s.label) : null;
        const delta = sense && s.value !== null ? deltaOf(s.value, sense) : null;
        const unit = s.value !== null && s.format !== "percent" && s.format !== "ring" && s.format !== "progress" ? units.get(s.label) : undefined;
        const side = unit ? unitSide(unit) : null;
        // A zero is data, said in the quiet tone — never a warning's.
        const tone = delta
          ? delta.tone === "good" ? styles.statUp : delta.tone === "bad" ? styles.statDown : s.value === 0 ? styles.statZero : ""
          : s.value !== null && s.value < 0 && s.format !== "ring" ? styles.numNegative
          : s.value === 0 && s.format !== "ring" ? styles.statZero : "";
        // A change names what it compares: "Spent vs last month".
        const label = changeLabel(entryOf(s.label), s.label, list);
        return (
          <div key={`${s.label}-${i}`} className={`${styles.statTile} ${s.error ? styles.statError : ""} ${loneLast && i === count - 1 ? styles.statLone : ""}`} title={s.error ?? undefined}>
            <div className={`${styles.statValue} ${tone}`}>
              {s.format === "ring" && s.value !== null
                ? <Ring inside size={inline || compactTiles ? 36 : 48} pct={s.value} text={percentNumber(s.value)} />
                : <span className={styles.statFigure}>
                    {delta?.glyph && <span className={styles.statGlyph} aria-label={s.value! > 0 ? "up" : "down"}>{delta.glyph}</span>}
                    {side === "prefix" && <span className={`${styles.statUnit} ${styles.statUnitPre}`}>{unit}</span>}
                    <span className={styles.statNum}>{statText(s, !!delta?.glyph)}</span>
                    {side === "suffix" && <span className={styles.statUnit}>{unit}</span>}
                  </span>}
            </div>
            <div className={styles.statLabel} title={label}>{label}</div>
            {s.error && <div className={styles.statNote}>{s.error}</div>}
          </div>
        );
      })}
    </div>
  );
}

/** A real checkbox for bool columns: one click flips it and writes a typed
 *  bool; Space toggles when focused. */
function CheckboxCell({ value, editable, saving, onCommit }: {
  value: unknown; editable: boolean; saving: boolean; onCommit: (v: string) => void;
}) {
  const on = value === true || value === "true";
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      className={`${styles.checkbox} ${on ? styles.checkboxOn : ""}`}
      disabled={!editable || saving}
      onClick={(e) => { e.stopPropagation(); onCommit(on ? "false" : "true"); }}
      title={on ? "Yes — click to clear" : "No — click to tick"}
    >
      {on && <CheckIcon size={11} />}
    </button>
  );
}

function toInput(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return formatRange(v);
  return String(v);
}

function EditableCell({ value, editable, saving, onCommit, render, forceOpen, onDone }: {
  value: unknown;
  editable: boolean;
  saving: boolean;
  onCommit: (v: string) => void;
  /** At-rest rendering (a formatted number); the editor still edits the raw value. */
  render?: (v: unknown) => ReactNode;
  /** The table asks the cell to open (Enter on a focused cell). */
  forceOpen?: boolean;
  /** The editor closed, by commit or cancel — the table takes focus back. */
  onDone?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    if (forceOpen && editable && !editing) { setDraft(toInput(value)); setEditing(true); }
  }, [forceOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = render ? render(value) : formatCell(value);
  if (!editable) {
    return <span className={styles.cellReadonly}>{shown}</span>;
  }

  if (!editing) {
    return (
      <span
        className={`${styles.cellEditable} ${toInput(value).trim() === "" ? styles.cellEmpty : ""}`}
        title="Click to edit"
        onClick={() => { setDraft(toInput(value)); setEditing(true); }}
      >
        {saving ? "…" : shown}
      </span>
    );
  }

  const finish = (save: boolean) => {
    setEditing(false);
    const original = toInput(value);
    if (save && draft !== original) onCommit(draft);
    onDone?.();
  };

  return (
    <input
      className={styles.cellInput}
      autoFocus
      value={draft}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        if (e.key === "Escape") { e.preventDefault(); finish(false); }
      }}
      onBlur={() => finish(true)}
    />
  );
}

/** A date cell: at rest the day as stored; open, the date picker (typed input
 *  validated, or a click on the calendar). Nothing but a real day is written. */
function DateCell({ value, editable, saving, onCommit, forceOpen, onDone, late }: {
  value: unknown;
  editable: boolean;
  saving: boolean;
  onCommit: (v: string) => void;
  forceOpen?: boolean;
  onDone?: () => void;
  /** Days a due day has gone by on an open row: said in the danger colour,
   *  with a clock mark, and in words on hover. */
  late?: number;
}) {
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (forceOpen && editable) setEditing(true); }, [forceOpen, editable]);

  const text = toInput(value);
  const shown = late ? <><span className={styles.overdueMark} aria-hidden><ClockIcon size={11} /></span>{dateText(value)}</> : dateText(value);
  if (!editable) return <span className={`${styles.cellReadonly} ${late ? styles.overdue : ""}`} title={late ? lateText(late) : undefined}>{shown}</span>;
  if (!editing) {
    return (
      <span
        className={`${styles.cellEditable} ${text.trim() === "" ? styles.cellEmpty : ""} ${late ? styles.overdue : ""}`}
        title={late ? `${lateText(late)} — click to edit` : "Click to edit"}
        onClick={() => setEditing(true)}
      >
        {saving ? "…" : shown}
      </span>
    );
  }
  const close = () => { setEditing(false); onDone?.(); };
  return (
    <div className={styles.cellDate}>
      <DatePicker
        value={text}
        autoFocus
        inputClassName={styles.cellInput}
        onChange={(v) => { onCommit(v); close(); }}
        onCancel={close}
      />
    </div>
  );
}

/** A date-range cell: "start → end" at rest; open, two date pickers. The
 *  committed text carries both days; the engine stores `{start, end}`. */
function DateRangeCell({ value, editable, saving, onCommit, forceOpen, onDone }: {
  value: unknown;
  editable: boolean;
  saving: boolean;
  onCommit: (v: string) => void;
  forceOpen?: boolean;
  onDone?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (forceOpen && editable) setEditing(true); }, [forceOpen, editable]);
  if (!editable) return <span className={styles.cellReadonly}>{dateText(value)}</span>;
  if (!editing) {
    const text = formatRange(value);
    return (
      <span className={`${styles.cellEditable} ${text === "" ? styles.cellEmpty : ""}`} title="Click to edit" onClick={() => setEditing(true)}>
        {saving ? "…" : dateText(value)}
      </span>
    );
  }
  const close = () => { setEditing(false); onDone?.(); };
  return (
    <div className={styles.cellDate}>
      <DateRangeInput
        value={value}
        autoFocus
        inputClassName={styles.cellInput}
        onChange={(r) => { onCommit(r ? formatRange(r) : ""); if (!r || r.end) close(); }}
        onCancel={close}
      />
    </div>
  );
}

/** A dragged column width, kept between what still shows a value and what
 *  still fits a screen. */
export function clampColumnWidth(px: number): number {
  return Math.round(Math.max(48, Math.min(1200, px)));
}

/** The width class for a column: a floor per kind of value so dates and pills
 *  never squeeze, and text never sprawls. */
function colClass(c: ViewColumn): string {
  const t = c.schema?.type;
  if (t === "relation" || t === "person" || t === "files" || isRangeColumn(c)) return styles.colRel;
  if (isSelectColumn(c)) return styles.colSel;
  if (c.ty === "date" || t === "date") return styles.colDate;
  if (c.ty === "bool" || t === "checkbox") return styles.colBool;
  // A bar and its percentage: a number column's width cut the figure off.
  if (c.schema?.format === "progress") return styles.colProgress;
  if (c.ty === "number" || numberFormat(c)) return styles.colNum;
  return styles.colText;
}

/** The width a list row's actions (its menu) take. Fixed, so a heading row
 *  and a group's total can line up with the rows' numbers. */
const LIST_ACTIONS = 24;

/** About how wide a list line's field runs. */
function listFieldWidth(c: ViewColumn): number {
  if (alignsRight(c)) return 72;
  if (isDateColumn(c)) return 90;
  return isSelectColumn(c) ? 104 : 120;
}

/** Below this width a table is in a dashboard column, not on its own page:
 *  it always fits its columns to the room. Wider, it fits them only when its
 *  default widths would run past the edge (DataTable's `fit`). */
const FIT_BELOW = 720;

/** About how wide a column is drawn when nothing sizes it: its class's floor
 *  (`.colText` and friends, which content may widen) or its content. */
function naturalWidth(c: ViewColumn, rows: ViewTable["rows"], decimals?: number): number {
  const t = c.schema?.type;
  const floor = t === "relation" || t === "person" || t === "files" || isRangeColumn(c) ? 150
    : isSelectColumn(c) ? 96
    : c.ty === "date" || t === "date" ? 104
    : c.ty === "bool" || t === "checkbox" ? 56
    : c.schema?.format === "progress" ? 136
    : c.ty === "number" || numberFormat(c) ? 84
    : 170;
  return Math.max(floor, fitWidth(c, rows, decimals));
}

/** A table's fixed columns (CortexViewBlock.module.css): the select tick, the
 *  add-property "+", and a cell's side padding (`--cell-pad-x`). */
const TICK_W = 28;
const ADD_COL = 36;
const CELL_PAD = 8;

/** About how wide a column's cells run, by what they hold — enough to decide
 *  which columns fit without measuring a table that has not been drawn. */
function estimateWidth(c: ViewColumn): number {
  const t = c.schema?.type;
  if (c.ty === "bool" || t === "checkbox") return 56;
  if (isDateColumn(c)) return 104;
  if (alignsRight(c)) return 84;
  if (isSelectColumn(c)) return 112;
  return 140;
}

/** A cell's values as the text they are drawn with, for contentWidth. */
function cellParts(c: ViewColumn, v: unknown, decimals?: number): string[] {
  if (!hasValue(v)) return [];
  if (Array.isArray(v)) return v.map(String);
  const n = toNumber(v);
  if (n !== null && (numberFormat(c) || isPlainNumber(c))) return [numberFormat(c) ? formatNumber(n, c.schema) : fixedNumber(n, decimals ?? 0)];
  return [formatCell(v)];
}

/** How wide a fitted table draws a column: dates, ticks and bars at their
 *  fixed widths, text, pills and links by their longest value (lib/fitColumns). */
function fitWidth(c: ViewColumn, rows: ViewTable["rows"], decimals?: number): number {
  const t = c.schema?.type;
  if (c.ty === "bool" || t === "checkbox" || isDateColumn(c) || ["progress", "ring", "stars"].includes(c.schema?.format ?? "")) return estimateWidth(c);
  const kind = isRelation(c) ? "link" : isSelectColumn(c) ? "pill" : "text";
  const cells = rows.map((r) => cellParts(c, r.cells[c.key], decimals));
  // A right-aligned figure keeps a wider gap on its right (`.numRight`).
  const extra = alignsRight(c) ? CELL_PAD : 0;
  return extra + contentWidth(cells, kind, displayName(c.key), { pad: CELL_PAD, min: alignsRight(c) ? 48 : 64, max: 280 });
}

/** A column of plain numbers — its header, cells and totals sit on the right, so
 *  the digits line up. A bar, ring or stars keeps its own layout. */
function alignsRight(c: ViewColumn): boolean {
  const t = c.schema?.type;
  const numeric = c.ty === "number" || t === "number" || ((t === "rollup" || t === "formula") && !!numberFormat(c));
  return numeric && !["progress", "ring", "stars"].includes(c.schema?.format ?? "");
}

/** What a blank new row starts with: a title, today, the view's filter seeds
 *  and, for a row made inside a table group, that group's value. */
function blankRowSeed(spec: string, extra?: Record<string, string>, here = ""): Record<string, string> {
  return { title: "Untitled", created: today(), ...seedFromFilter(spec, here), ...(extra ?? {}) };
}

type CellPos = { r: number; c: number };

/** mod+f inside a data view goes to its search box (the Shell leaves the key
 *  alone under a `data-find-scope` element). True when it was handled. */
function findKey(e: React.KeyboardEvent, onFind?: () => void): boolean {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!onFind || !mod || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return false;
  e.preventDefault(); e.stopPropagation();
  onFind();
  return true;
}

/** The rows whose title, visible cells or body contain `query` — the toolbar's
 *  search, applied on the client to what the engine returned. Never part of
 *  the spec, so the file on disk stays as written. */
export function searchRows(table: ViewTable, query: string): ViewTable {
  const q = query.trim().toLowerCase();
  if (!q) return table;
  const keys = [...new Set(["title", ...table.columns.map((c) => c.key), "$body"])];
  const rows = table.rows.filter((row) => keys.some((k) => toInput(row.cells[k]).toLowerCase().includes(q)));
  return { ...table, rows };
}

/** The summary functions a table's footer can pick per column. */
const SUMMARY_FUNCTIONS: { value: string; label: string }[] = [
  { value: "count", label: "Count" },
  { value: "empty", label: "Empty" },
  { value: "not_empty", label: "Not empty" },
  { value: "percent_checked", label: "Checked" },
  { value: "sum", label: "Sum" },
  { value: "avg", label: "Average" },
  { value: "min", label: "Min" },
  { value: "max", label: "Max" },
];

/** Which functions make sense for a column: every column counts; numbers add
 *  the arithmetic, dates a min/max, checkboxes the share ticked. */
function summaryChoices(c: ViewColumn): { value: string; label: string }[] {
  const t = c.schema?.type;
  const numeric = isNumericColumn(c);
  const date = c.ty === "date" || t === "date";
  const bool = c.ty === "bool" || t === "checkbox";
  return SUMMARY_FUNCTIONS.filter((f) => {
    switch (f.value) {
      case "sum": case "avg": return numeric;
      case "min": case "max": return numeric || date;
      case "percent_checked": return bool;
      default: return true;
    }
  });
}

/** The engine's summary value as text — a number in the column's own format. */
function formatSummary(c: ViewColumn, func: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = toNumber(v);
  if (n === null) return formatCell(v);
  if (func === "percent_checked") return percentNumber(n);
  if (func === "count" || func === "empty" || func === "not_empty") return fmtNum(n);
  return c.schema && numberFormat(c) && !["stars", "progress", "ring"].includes(c.schema.format ?? "")
    ? formatNumber(n, c.schema)
    : fmtNum(n);
}

/** One footer cell: the chosen function and its value, or a hover "Calculate"
 *  picker when the view can be edited. Nothing here is written to a row —
 *  the pick goes into the view spec, the value comes from the engine. */
function SummaryCell({ col, func, value, onPick }: {
  col: ViewColumn; func: string | undefined; value: unknown; onPick?: (func: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  const label = SUMMARY_FUNCTIONS.find((f) => f.value === func)?.label ?? func;
  const body = func
    ? <><span className={styles.summaryLabel}>{label}</span> <span className={styles.summaryValue}>{formatSummary(col, func, value)}</span></>
    : <span className={styles.summaryLabel}>Calculate</span>;
  if (!onPick) return func ? <span className={styles.summaryCell}>{body}</span> : null;
  return (
    <div className={`${styles.summaryWrap} ${func ? styles.summarySet : ""}`} ref={ref}>
      <button className={styles.summaryBtn} title="Summarise this column" onClick={() => setOpen((o) => !o)}>
        {body} <span className={styles.summaryCaret}><ChevronDownIcon size={11} /></span>
      </button>
      {open && (
        <div className={styles.summaryMenu}>
          <button className={styles.newRowItem} onClick={() => { setOpen(false); onPick(null); }}>None{!func ? " ✓" : ""}</button>
          {summaryChoices(col).map((f) => (
            <button key={f.value} className={styles.newRowItem} onClick={() => { setOpen(false); onPick(f.value); }}>
              {f.label}{func === f.value ? " ✓" : ""}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** One `group:` section of the table: its rows, and where they start in the
 *  flat display order the keyboard navigates. `label` is the heading (a bucket
 *  such as `September 2026`, else the value); `summary` the engine's numbers
 *  over this section's rows. */
type GroupSection = { key: string; label: string; rows: ViewTable["rows"]; start: number; folded: boolean; summary?: ViewGroup["summary"] };

/** The sections of a grouped table, in display order: the engine's `groups`
 *  when the table carries them (option order, or newest bucket first, each
 *  with its own summary), narrowed to the rows on show — a search may have
 *  dropped some; else the same buckets computed here. `""` keys become `—`. */
function groupSections(table: ViewTable, groupField: string, groupCol: ViewColumn | undefined): { key: string; label: string; rows: ViewTable["rows"]; summary?: ViewGroup["summary"] }[] {
  if (table.groups && table.groups.length) {
    const byId = new Map(table.rows.map((r) => [r.id, r]));
    return table.groups
      .map((g) => ({ key: g.key || "—", label: g.label, rows: g.rowIds.map((id) => byId.get(id)).filter((r): r is ViewTable["rows"][number] => !!r), summary: g.summary }))
      .filter((g) => g.rows.length > 0);
  }
  const groups = new Map<string, ViewTable["rows"]>();
  for (const row of table.rows) {
    const key = toInput(row.cells[groupField]) || "—";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const optionOrder = groupCol?.schema?.options?.map((o) => o.name) ?? [];
  const present = [...groups.keys()];
  const keys = [
    ...optionOrder.filter((o) => groups.has(o)),
    ...present.filter((p) => p !== "—" && !optionOrder.includes(p)).sort(),
    ...(groups.has("—") ? ["—"] : []),
  ];
  return keys.map((k) => ({ key: k, label: k, rows: groups.get(k) ?? [] }));
}

/** Whether a `group:` is a date folded by `bucket:` — its keys are months or
 *  weeks, not values a new row could carry. */
function isBucketed(spec: string, groupCol: ViewColumn | undefined): boolean {
  return !!peek(spec, "bucket") && peek(spec, "bucket") !== "none" && (groupCol?.ty === "date" || groupCol?.ty === "date_range" || groupCol?.schema?.type === "date");
}

/** A bucket key's first day — what a row added to (or dropped into) a bucketed
 *  section gets for its date: `2026-09` → `2026-09-01`, `2026-Q3` → `2026-07-01`. */
function bucketStart(key: string): string {
  const q = key.match(/^(\d{4})-Q([1-4])$/);
  if (q) return `${q[1]}-${String((Number(q[2]) - 1) * 3 + 1).padStart(2, "0")}-01`;
  if (/^\d{4}$/.test(key)) return `${key}-01-01`;
  if (/^\d{4}-\d{2}$/.test(key)) return `${key}-01`;
  return key;
}

/** One section's summary as text: `Sum 15 · Checked 40%`. */
/** A group's totals, "Sum 1,292.19 · Count 5": the function's name quiet,
 *  the figure in the weight of a value — never a second heading beside the
 *  group's own. Nothing when the view sums nothing. */
function GroupSummary({ cols, funcs, values }: { cols: ViewColumn[]; funcs: Record<string, string> | undefined; values: ViewGroup["summary"] }) {
  if (!values || !funcs) return null;
  const parts = cols.filter((c) => funcs[c.key] && values[c.key] !== undefined);
  if (parts.length === 0) return null;
  return (
    <span className={styles.groupSummaryInline}>
      {parts.map((c, i) => (
        <span key={c.key}>
          {i > 0 && " · "}
          <span className={styles.groupSummaryFn}>{SUMMARY_FUNCTIONS.find((f) => f.value === funcs[c.key])?.label ?? funcs[c.key]}</span>{" "}
          <span className={styles.groupSummaryNum}>{formatSummary(c, funcs[c.key], values[c.key])}</span>
        </span>
      ))}
    </span>
  );
}

/** Whether a block sits inside a `::: columns` column (the editor's column
 *  block holds its content in its own block group). */
function inDashboardColumn(el: HTMLElement): boolean {
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (n.classList.contains("bn-block-outer")
      && n.querySelector(':scope > .bn-block > .bn-react-node-view-renderer > .bn-block-content[data-content-type="column"]')) return true;
  }
  return false;
}

export function DataTable({ table, spec, source, onChanged, onSpecChange, onFind, onShowColumns, gutter, quiet }: {
  table: ViewTable; spec: string; source: string; onChanged: () => void;
  /** The header's "N hidden" opens the view's properties list. */
  onShowColumns?: () => void;
  /** Lets the footer write a `summary:` pick back into the view spec. */
  onSpecChange?: (nextSpec: string) => void;
  /** mod+f while the table has focus: hand focus to the toolbar's search box. */
  onFind?: () => void;
  /** The select ticks may hang in the page's gutter, so the titles line up
   *  with the tabs and toolbar above (a database's own views, page-wide). */
  gutter?: boolean;
  /** Shown in another note (a dashboard, a row's page): the schema chrome —
   *  the add-property "+", the "N hidden" count — waits for the pointer or
   *  focus, so at rest the table is its rows. */
  quiet?: boolean;
}) {
  const hostTitle = useContext(NoteTitleContext);
  const hasNew = useContext(ViewHasNewContext);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Folded groups — a glance-state, kept in memory only.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  // Keyboard: one cell carries focus (a roving tabindex, like the sidebar);
  // `editKey` is the cell whose editor is open; a row we just made takes focus
  // once the reload brings it in.
  const tableRef = useRef<HTMLTableElement>(null);
  const [active, setActive] = useState<CellPos | null>(null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [pendingRowId, setPendingRowId] = useState<string | null>(null);
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const [templatesVersion, setTemplatesVersion] = useState(0);
  // Selected rows (by id) for a bulk action: a tick in the leading column,
  // shift-click for a range, `x` on the cursor's row. A glance-state, never
  // written; a row that leaves the table leaves the selection.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const selectAnchor = useRef<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  // Below the phone breakpoint the grid becomes a card list (one card per
  // row; a tap opens it) — a nine-column table is nothing to a thumb.
  const { isPhone } = useViewport();
  // Whether DOM focus is inside the table: a cell editor that closes because
  // the user clicked elsewhere must not pull focus back here.
  const focusWithin = useRef(false);
  // A row made from the footer button deserves focus even though the click was outside.
  const claimFocus = useRef(false);
  // The id of the row under the cursor, so the cursor follows it when rows
  // reorder (a reload) or the rows above it fold away.
  const activeRowId = useRef<string | null>(null);

  const allCols = table.columns;
  const schemaKey = collectionKey(source);
  const canOpen = source.startsWith("collections/");
  const decimals = useColumnDecimals(table);
  // The row open in the side peek is marked, so the pane reads as its.
  const peekedId = usePeekedRow(source);
  const statusKey = statusKeyOf(allCols);

  // ── Column widths: `widths: {field: px}` in the spec, set by dragging the
  // right edge of a header (double-click puts the default back). While a drag
  // is on, `live` is the column under the pointer, painted once a frame; the
  // width goes into the spec on release — and so into `_index.md` or the
  // fence, like a summary pick — and `live` lets go when the spec comes back.
  const specWidths = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(peekMap(spec, "widths"))) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) out[k] = n;
    }
    return out;
  }, [spec]);
  const [live, setLive] = useState<{ key: string; width: number } | null>(null);
  useEffect(() => { setLive(null); }, [spec]);
  const widthOf = (c: ViewColumn): number | undefined => (live?.key === c.key ? live.width : specWidths[c.key]);
  /** The width a column is drawn at: its own, or in a fitted table the one
   *  fitColumns gave it (the title, first, takes the rest). */
  const colWidth = (c: ViewColumn): number | undefined => {
    if (!fit) return widthOf(c);
    const i = cols.indexOf(c);
    return i > 0 ? fit.widths[i - 1] : undefined;
  };

  // In a dashboard column a table keeps its title readable and leaves out the
  // columns that do not fit, whole and from the end, instead of showing a
  // half-cut column at the edge; the header says how many are left out. So
  // does a page-wide table whose columns are all at their default widths and
  // would run past the edge: a column cut mid-word reads as broken. Once a
  // column has a width of its own, the user sized it past the edge, and the
  // table scrolls sideways (with an arrow saying so) instead. The widths fitColumns budgets
  // are the widths drawn: a fitted table is laid out fixed from its
  // <colgroup>, so neither the count nor a column can end up past the edge or
  // under the sticky title. The width is the table's own container's,
  // followed as it changes (a side peek opening narrows it).
  const [wrapRef, wrapWidth, wrapNode] = useElementWidth<HTMLDivElement>();
  // In a dashboard column the page's gutter is the neighbouring column's
  // room: the ticks count inside the table's width there instead of hanging.
  const [inColumn, setInColumn] = useState(false);
  useLayoutEffect(() => {
    const el = wrapNode.current;
    setInColumn(!!el && inDashboardColumn(el));
  }, [wrapWidth, wrapNode]);
  const hang = !!gutter && !inColumn;
  // The trailing column holds a row's actions and, in the header, the count:
  // as wide as the wider of the two, measured once drawn (an estimate before).
  const [measured, setMeasured] = useState({ actions: 0, chip: 0 });
  const fit = useMemo(() => {
    if (wrapWidth === 0 || allCols.length < 2) return null;
    // Ticks hung in the gutter take no room from the columns.
    const room = wrapWidth + (hang ? TICK_W : 0);
    const [first, ...rest] = allCols;
    // Each column as wide as what it holds (its own width when it has one),
    // and the title reserving what its names need, up to 40% of the room:
    // a column of short titles leaves its share to the columns after it.
    const sample = table.rows.slice(0, 100);
    const widths = rest.map((c) => (live?.key === c.key ? live.width : specWidths[c.key]) ?? fitWidth(c, sample, decimals[c.key]));
    const titleNeed = fitWidth(first, sample);
    const action = (hidden: number) => 2 * CELL_PAD + Math.max(
      measured.actions || (canOpen ? 66 : 26),
      hidden > 0 ? measured.chip || 14 + 7 * `${hidden} hidden`.length : 0,
    );
    const opts = (hidden: number) => ({
      reserved: TICK_W + action(hidden) + (schemaKey ? ADD_COL : 0),
      titleShare: 0,
      titleMin: specWidths[first.key] ?? Math.min(Math.max(titleNeed, 120), wrapWidth * 0.4),
    });
    if (wrapWidth >= FIT_BELOW) {
      if (Object.keys(specWidths).length > 0) return null;
      // Drawn at their natural widths (each column's floor or its content,
      // the title's strut or its names), do they all fit?
      const natural = TICK_W + Math.max(236, titleNeed) + rest.reduce((t, c) => t + naturalWidth(c, sample, decimals[c.key]), 0)
        + (schemaKey ? ADD_COL : 0) + action(0);
      if (natural <= room) return null;
    }
    let n = fitColumns(room, widths, opts(0));
    // The count takes room of its own, which may leave out one more.
    if (n < rest.length) n = fitColumns(room, widths, opts(rest.length - n));
    return { cols: [first, ...rest.slice(0, n)], widths: widths.slice(0, n), action: action(rest.length - n) };
  }, [allCols, table.rows, decimals, wrapWidth, specWidths, live, schemaKey, canOpen, measured, hang]);
  const cols = fit?.cols ?? allCols;
  const leftOut = allCols.filter((c) => !cols.includes(c));
  // In a dashboard column the title takes what the other columns leave,
  // whether or not some were left out.
  const fitted = fit !== null;
  useLayoutEffect(() => {
    const t = tableRef.current;
    if (!t) return;
    const w = (cls: string) => (t.querySelector(`.${cls}`) as HTMLElement | null)?.offsetWidth ?? 0;
    const actions = w(styles.rowActions) || measured.actions;
    const chip = w(styles.moreCols) || measured.chip;
    if (actions !== measured.actions || chip !== measured.chip) setMeasured({ actions, chip });
  });
  // A table wider than its column scrolls sideways: the end with more to show
  // fades, and once scrolled the sticky title casts an edge over what passes
  // under it — never a sliver of the next heading cut mid-letter.
  const scrollRef = useRef<HTMLDivElement>(null);
  const edges = useScrollFade(scrollRef, [cols, table.rows.length, isPhone, fitted], { maskStart: false });
  // A fitted table has nothing to scroll; an offset left from when it was
  // wider would slide its columns under the title.
  useEffect(() => {
    if (fitted && scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [fitted, wrapWidth]);
  const writeWidth = (key: string, width: number | null) => {
    if (!onSpecChange) return;
    commands.parseViewSpec(spec)
      .then((s) => {
        const next = { ...(s.widths ?? {}) };
        if (width) next[key] = width; else delete next[key];
        return commands.serializeViewSpec({ ...s, widths: next });
      })
      .then(onSpecChange)
      .catch((e) => { setErr(String(e)); setLive(null); });
  };
  const startResize = (e: React.PointerEvent<HTMLElement>, c: ViewColumn) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const handle = e.currentTarget;
    const th = handle.parentElement;
    if (!th) return;
    e.preventDefault();
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = Math.round(th.getBoundingClientRect().width);
    let width = startW;
    let frame = 0;
    const paint = () => { frame = 0; setLive({ key: c.key, width }); };
    const onMove = (ev: PointerEvent) => {
      width = clampColumnWidth(startW + ev.clientX - startX);
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = "";
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (width === startW || width === specWidths[c.key]) { setLive(null); return; }
      setLive({ key: c.key, width });
      writeWidth(c.key, width);
    };
    document.body.style.cursor = "col-resize";
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };
  /** Inline sizing for a column's header and cells: the width itself, and a
   *  `--col-w` the stylesheet turns into the clamp on the cell's content. */
  const sizeStyle = (c: ViewColumn, header: boolean): React.CSSProperties | undefined => {
    const w = colWidth(c);
    if (!w) return undefined;
    const vars = { "--col-w": `${w}px` } as React.CSSProperties;
    return header ? { ...vars, width: w, minWidth: w, maxWidth: w } : vars;
  };

  // ── Grouping: one section per value of `group:`, in the property's option
  // order, then other values, then the rows with none. Same buckets as the board.
  const groupField = peek(spec, "group");
  const groupCol = groupField ? allCols.find((c) => c.key === groupField) : undefined;
  // `rows` is the table as shown, top to bottom — group by group, a folded
  // group left out. The keyboard's row index is an index into this list, so
  // arrows, Tab and the focus effect see one flat grid across every <tbody>.
  const bucketed = isBucketed(spec, groupCol);
  const { groupKeys, sections, rows } = useMemo(() => {
    const base = groupField ? groupSections(table, groupField, groupCol) : [];
    const groupKeys = base.map((g) => g.key);
    const sections: GroupSection[] = [];
    let start = 0;
    for (const g of base) {
      const folded = collapsed.has(g.key);
      sections.push({ ...g, start, folded });
      if (!folded) start += g.rows.length;
    }
    const rows = groupField ? sections.flatMap((s) => (s.folded ? [] : s.rows)) : table.rows;
    return { groupKeys, sections, rows };
  }, [table, groupField, groupCol, collapsed]);
  const toggleGroup = (g: string) =>
    setCollapsed((prev) => { const next = new Set(prev); if (next.has(g)) next.delete(g); else next.add(g); return next; });
  // A computed group value can't be seeded into a new row.
  const canAddInGroup = !!groupField && !(groupCol && isComputedColumn(groupCol));
  /** What a row added to section `key` carries: the value, or a bucket's first day. */
  const groupSeed = (key: string): Record<string, string> =>
    groupField ? { [groupField]: key === "—" ? "" : bucketed ? bucketStart(key) : key } : {};
  // The tick column, the data columns, the add-property column, the row menu.
  const colCount = 1 + cols.length + (schemaKey ? 1 : 0) + 1;
  /** The group a section's add button names ("New task in Doing"): a value
   *  the row will carry, not a date bucket or the no-value section. */
  const groupLabel = (s: GroupSection): string | undefined => (s.key === "—" || bucketed ? undefined : displayName(s.label));
  /** The seed that lands a new row in the same group as `row`. */
  const groupSeedOf = (row: ViewTable["rows"][number] | undefined): Record<string, string> | undefined =>
    row && groupField && canAddInGroup && !bucketed ? { [groupField]: toInput(row.cells[groupField]) } : undefined;

  const cellKey = (p: CellPos) => `${rows[p.r]?.id}:${cols[p.c]?.key}`;

  const moveTo = (p: CellPos | null) => {
    activeRowId.current = p ? rows[p.r]?.id ?? null : null;
    setActive(p);
  };

  const focusCell = (r: number, c: number) => {
    if (rows.length === 0 || cols.length === 0) return;
    moveTo({ r: Math.max(0, Math.min(rows.length - 1, r)), c: Math.max(0, Math.min(cols.length - 1, c)) });
    setFocusTick((t) => t + 1);
  };

  // Put DOM focus on the active cell after each move (never while its editor
  // holds the focus — that would close the editor).
  useLayoutEffect(() => {
    if (!active || editKey || focusTick === 0) return;
    if (!focusWithin.current && !claimFocus.current) return;
    claimFocus.current = false;
    tableRef.current?.querySelector<HTMLElement>(`td[data-r="${active.r}"][data-c="${active.c}"]`)?.focus();
  }, [active, editKey, focusTick]);

  // The display order changed under us — a reload, or a group folded: land
  // on the row we just added, else follow the row the cursor was on (or the
  // nearest that still shows). A reload also puts DOM focus back on the cell.
  const lastRows = useRef(table.rows);
  useEffect(() => {
    const reloaded = lastRows.current !== table.rows;
    lastRows.current = table.rows;
    if (pendingRowId && reloaded) {
      const idx = rows.findIndex((r) => r.id === pendingRowId);
      setPendingRowId(null);
      if (idx >= 0) { claimFocus.current = true; focusCell(idx, 0); return; }
    }
    if (!active) return;
    let next: CellPos | null = active;
    const idx = activeRowId.current ? rows.findIndex((r) => r.id === activeRowId.current) : -1;
    if (idx >= 0) next = idx === active.r ? active : { r: idx, c: active.c };
    else if (active.r >= rows.length) next = rows.length ? { r: rows.length - 1, c: active.c } : null;
    // Never yank focus out of an editor the user opened with the mouse.
    const el = document.activeElement as HTMLElement | null;
    const typing = !!el && !!tableRef.current?.contains(el) && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
    if (next && reloaded && focusWithin.current && !editKey && !typing) {
      focusCell(next.r, next.c);
    } else if (next !== active) {
      moveTo(next);
    }
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (col: ViewTable["columns"][number], rowId: string, value: string, ty?: string) => {
    const key = `${rowId}:${col.key}`;
    setSavingKey(key);
    setErr(null);
    commands.setCell(source, rowId, col.key, value, ty ?? col.ty)
      .then(() => onChanged())
      .catch((e) => setErr(String(e)))
      .finally(() => setSavingKey(null));
  };

  const del = (rowId: string) => {
    if (!window.confirm("Delete this row?")) return;
    trashRow(source, rowId).then(onChanged).catch((e) => setErr(String(e)));
  };

  // ── Selection. `rows` is the display order, so a range reads top to bottom
  // across groups; a folded group's rows can't be reached by a range, only kept.
  useEffect(() => {
    const ids = new Set(table.rows.map((r) => r.id));
    setSelected((prev) => {
      if ([...prev].every((id) => ids.has(id))) return prev;
      return new Set([...prev].filter((id) => ids.has(id)));
    });
  }, [table.rows]);
  const clearSelection = () => { setSelected(new Set()); selectAnchor.current = null; };
  const setRowsSelected = (ids: string[], on: boolean) =>
    setSelected((prev) => { const next = new Set(prev); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; });
  /** Tick or untick one row; with `range`, every row between the anchor and it. */
  const toggleRow = (rowId: string, range = false) => {
    const here = rows.findIndex((r) => r.id === rowId);
    const from = selectAnchor.current ? rows.findIndex((r) => r.id === selectAnchor.current) : -1;
    if (range && from >= 0 && here >= 0) {
      const [a, b] = from < here ? [from, here] : [here, from];
      setRowsSelected(rows.slice(a, b + 1).map((r) => r.id), true);
      return;
    }
    setRowsSelected([rowId], !selected.has(rowId));
    selectAnchor.current = rowId;
  };
  const allShownSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const someShownSelected = rows.some((r) => selected.has(r.id));
  /** The header tick: everything on show, or nothing. */
  const toggleAll = () => {
    if (allShownSelected) clearSelection();
    else setRowsSelected(rows.map((r) => r.id), true);
  };
  /** Selected ids in the table's own order — the order a bulk action runs in. */
  const selectedIds = () => table.rows.filter((r) => selected.has(r.id)).map((r) => r.id);

  /** One action over every selected row, in order; the view reloads once at
   *  the end (also after a failure, so what did land shows). */
  const bulk = async (run: (id: string) => Promise<unknown>) => {
    const ids = selectedIds();
    if (ids.length === 0) return;
    setBulkBusy(true);
    setErr(null);
    try {
      for (const id of ids) await run(id);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBulkBusy(false);
      onChanged();
    }
  };
  const deleteSelected = () => {
    const n = selected.size;
    if (n === 0) return;
    if (!window.confirm(n === 1 ? "Delete this row?" : `Delete ${n} rows?`)) return;
    bulk((id) => trashRow(source, id)).then(clearSelection);
  };
  const duplicateSelected = () => {
    // Ids are time-based; a batch made in one tick needs a counter to stay apart.
    let i = 0;
    bulk((id) => commands.duplicateRow(source, id, `${newRowId()}-${(i++).toString(36)}`, today()));
  };
  const setSelectedCells = (col: ViewColumn, value: string, ty: string) =>
    bulk((id) => commands.setCell(source, id, col.key, value, ty));

  /** A blank row, seeded from the filter and (for a group's button, or `n`
   *  inside a group) the group's value; it takes focus when it arrives. */
  const addBlank = (extra?: Record<string, string>) => {
    const id = newRowId();
    setPendingRowId(id);
    commands.addRow(source, id, blankRowSeed(spec, extra, hostTitle)).then(onChanged).catch((e) => { setPendingRowId(null); setErr(String(e)); });
  };

  const duplicate = (rowId: string) => {
    const id = newRowId();
    setPendingRowId(id);
    commands.duplicateRow(source, rowId, id, today()).then(onChanged).catch((e) => { setPendingRowId(null); setErr(String(e)); });
  };

  const saveAsTemplate = (rowId: string) => {
    const name = window.prompt("Template name")?.trim();
    if (!name) return;
    commands.saveRowAsTemplate(source, rowId, name)
      .then(() => setTemplatesVersion((v) => v + 1))
      .catch((e) => setErr(String(e)));
  };

  const setColumnType = (col: ViewTable["columns"][number], type: PropType) => {
    if (!schemaKey) return;
    const { format, unit, min, max } = col.schema ?? {};
    commands.upsertProperty(schemaKey, { name: col.key, type, options: col.schema?.options ?? [], format, unit, min, max })
      .then(onChanged)
      .catch((e) => setErr(String(e)));
  };

  // Display settings for a number column. An untyped number column gets a
  // schema property on first use; an unset field is dropped, not sent as "".
  const setColumnFormat = (col: ViewTable["columns"][number], patch: Partial<PropertyDef>) => {
    if (!schemaKey) return;
    const base: PropertyDef = col.schema ?? { name: col.key, type: "number", options: [] };
    const next: PropertyDef = { ...base, ...patch };
    for (const k of ["format", "unit", "min", "max"] as const) {
      if (next[k] === undefined || next[k] === "") delete next[k];
    }
    commands.upsertProperty(schemaKey, next).then(onChanged).catch((e) => setErr(String(e)));
  };

  // What a property means, for whoever fills it in next — an agent most of
  // all. Only the description is sent (`describe_property`), so a unit or an
  // option changed a moment ago is not put back from this column's snapshot.
  const describeColumn = (col: ViewTable["columns"][number], text: string) => {
    if (!schemaKey || !col.schema) return;
    setErr(null);
    commands.describeProperty(schemaKey, col.key, text).then(onChanged).catch((e) => setErr(String(e)));
  };

  // Rename / delete rewrite the schema, every row and the views in one go
  // (`rename_property` / `delete_property`); the view re-runs, and the page's
  // own `_index.md` follows through the watcher.
  const renameColumn = (col: ViewTable["columns"][number], name: string) => {
    if (!schemaKey) return;
    setErr(null);
    commands.renameProperty(schemaKey, col.key, name).then(onChanged).catch((e) => setErr(String(e)));
  };
  const deleteColumn = (col: ViewTable["columns"][number]) => {
    if (!schemaKey) return;
    if (!window.confirm(`Delete "${col.key}" from every row of this collection?`)) return;
    setErr(null);
    commands.deleteProperty(schemaKey, col.key).then(onChanged).catch((e) => setErr(String(e)));
  };

  const isBool = (c: ViewColumn) => c.ty === "bool" || c.schema?.type === "checkbox";
  const isDate = (c: ViewColumn) => c.ty === "date" || c.schema?.type === "date";
  const cellEditable = (c: ViewColumn) => c.key !== "$body" && c.key !== "id" && !isComputedColumn(c);

  const renderCell = (c: ViewTable["columns"][number], row: ViewTable["rows"][number]) => {
    const key = `${row.id}:${c.key}`;
    const opening = editKey === key;
    const done = () => { setEditKey(null); setFocusTick((t) => t + 1); };
    // Computed columns — rollups, formulas, the reverse side of a relation — are read-only.
    if (isComputedColumn(c)) {
      return (
        <span className={`${styles.cellReadonly} ${hasValue(row.cells[c.key]) ? "" : styles.cellEmpty}`}>
          {displayCell(c, row.cells[c.key], decimals[c.key])}
        </span>
      );
    }
    if (isSelectColumn(c)) {
      const t = c.schema!.type;
      const multi = t === "multi_select" || t === "relation";
      // Person + relation options come from elsewhere (roster / target collection),
      // so they aren't editable inline like a regular select's options.
      const managed = t === "person" || t === "relation";
      return (
        <div className={styles.cellPills}>
        <SelectCell
          value={row.cells[c.key]}
          options={c.schema!.options ?? []}
          multi={multi}
          link={t === "relation"}
          editable={c.key !== "$body" && c.key !== "id"}
          placeholder={t === "person" ? "Unassigned" : t === "relation" ? "Link…" : "Empty"}
          quietPlaceholder
          forceOpen={opening}
          onClose={done}
          onChange={(next) => {
            const value = Array.isArray(next) ? next.join(", ") : next;
            commit(c, row.id, value, multi ? "list" : "text");
          }}
          onOptionsChange={schemaKey && !managed ? (opts) => {
            commands.upsertProperty(schemaKey, { name: c.key, type: c.schema!.type, options: opts })
              .then(onChanged).catch((e) => setErr(String(e)));
          } : undefined}
        />
        </div>
      );
    }
    if (isBool(c)) {
      return (
        <CheckboxCell
          value={row.cells[c.key]}
          editable={c.key !== "$body" && c.key !== "id"}
          saving={savingKey === key}
          onCommit={(v) => commit(c, row.id, v, "bool")}
        />
      );
    }
    const editable = c.key !== "$body" && c.key !== "id";
    if (isRangeColumn(c)) {
      return (
        <DateRangeCell
          value={row.cells[c.key]}
          editable={editable}
          saving={savingKey === key}
          onCommit={(v) => commit(c, row.id, v, "date_range")}
          forceOpen={opening}
          onDone={done}
        />
      );
    }
    if (c.schema?.type === "files") {
      return (
        <FilesInput
          value={row.cells[c.key]}
          editable={editable}
          compact
          onChange={(next) => commit(c, row.id, next.join(", "), "list")}
        />
      );
    }
    if (isDate(c)) {
      return (
        <DateCell
          value={row.cells[c.key]}
          editable={editable}
          saving={savingKey === key}
          onCommit={(v) => commit(c, row.id, v, "date")}
          forceOpen={opening}
          onDone={done}
          late={lateDays(c, row, statusKey)}
        />
      );
    }
    const fmt = numberFormat(c);
    // Stars are set by clicking one; every other format keeps the text editor.
    if (fmt === "stars") {
      return (
        <FormattedNumber
          value={row.cells[c.key]}
          schema={c.schema!}
          onSet={editable ? (n) => commit(c, row.id, String(n), "number") : undefined}
        />
      );
    }
    // A days-left count beside a due date already marked late stays plain:
    // one overdue signal to a row, not a red date and a red -1.
    return (
      <EditableCell
        value={row.cells[c.key]}
        editable={editable}
        saving={savingKey === key}
        onCommit={(v) => commit(c, row.id, v)}
        render={fmt ? (v) => <FormattedNumber value={v} schema={c.schema!} />
          : isPlainNumber(c) ? (v) => <PlainNumber value={v} decimals={decimals[c.key]} neutral={isDaysLeftField(cardInfo(c)) && cols.some((d) => isDate(d) && lateDays(d, row, statusKey) > 0)} /> : undefined}
        forceOpen={opening}
        onDone={done}
      />
    );
  };

  /** Enter on the focused cell: open its editor, or flip a checkbox. */
  const editActive = (p: CellPos) => {
    const c = cols[p.c], row = rows[p.r];
    if (!c || !row || !cellEditable(c)) return;
    if (isBool(c)) { const on = row.cells[c.key] === true || row.cells[c.key] === "true"; commit(c, row.id, on ? "false" : "true", "bool"); return; }
    if (c.schema?.format === "stars" || c.schema?.type === "files") return;
    setEditKey(cellKey(p));
  };

  /** Next / previous cell, reading order, wrapping across rows. */
  const step = (p: CellPos, dir: 1 | -1) => {
    let { r, c } = p;
    c += dir;
    if (c >= cols.length) { c = 0; r += 1; }
    if (c < 0) { c = cols.length - 1; r -= 1; }
    if (r < 0 || r >= rows.length) return;
    focusCell(r, c);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTableElement>) => {
    const target = e.target as HTMLElement;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const inField = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
    const activeRow = active ? rows[active.r] : undefined;
    // Ctrl+Enter opens the row from anywhere in it, even mid-edit.
    if (e.key === "Enter" && mod && activeRow && canOpen) {
      e.preventDefault(); e.stopPropagation();
      openRow(source, activeRow.id);
      return;
    }
    if (findKey(e, onFind)) return;
    if (inField) {
      // Tab commits what is being typed (editors commit on blur) and moves on.
      if (e.key === "Tab" && active) {
        e.preventDefault(); e.stopPropagation();
        setEditKey(null);
        step(active, e.shiftKey ? -1 : 1);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const cur = active ?? { r: 0, c: 0 };
    // Shift+↑/↓ (or J/K) grows the selection by the row the cursor steps onto.
    if (active && e.shiftKey && ["ArrowDown", "ArrowUp", "J", "K"].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      const dir = e.key === "ArrowDown" || e.key === "J" ? 1 : -1;
      const next = Math.max(0, Math.min(rows.length - 1, cur.r + dir));
      const ids = [rows[cur.r]?.id, rows[next]?.id].filter((id): id is string => !!id);
      setRowsSelected(ids, true);
      if (!selectAnchor.current) selectAnchor.current = rows[cur.r]?.id ?? null;
      focusCell(next, cur.c);
      return;
    }
    let handled = true;
    switch (e.key) {
      case "ArrowDown": case "j": focusCell(cur.r + (active ? 1 : 0), cur.c); break;
      case "ArrowUp": case "k": focusCell(cur.r - 1, cur.c); break;
      case "ArrowRight": case "l": focusCell(cur.r, cur.c + (active ? 1 : 0)); break;
      case "ArrowLeft": case "h": focusCell(cur.r, cur.c - 1); break;
      case "Home": focusCell(cur.r, 0); break;
      case "End": focusCell(cur.r, cols.length - 1); break;
      case "Tab": {
        // At either end the Tab leaves the table, as it would anywhere else.
        const last = cur.r === rows.length - 1 && cur.c === cols.length - 1;
        const first = cur.r === 0 && cur.c === 0;
        if (!active || (e.shiftKey ? first : last)) { handled = false; break; }
        step(cur, e.shiftKey ? -1 : 1);
        break;
      }
      case "Enter": if (active) editActive(active); break;
      case "o": if (activeRow && canOpen) openRow(source, activeRow.id); break;
      case "p": if (activeRow && canOpen) peekRow(source, activeRow.id); break;
      case " ": if (active && cols[active.c] && (isBool(cols[active.c]) || isSelectColumn(cols[active.c]))) editActive(active); break;
      // A new row lands in the cursor's group, so it shows up where the eye is.
      case "n": addBlank(groupSeedOf(activeRow)); break;
      case "x": if (activeRow) toggleRow(activeRow.id); break;
      case "Delete": case "Backspace":
        if (selected.size > 0) deleteSelected();
        else if (activeRow) del(activeRow.id);
        break;
      // Escape peels one layer at a time: the selection, then the table.
      case "Escape":
        setMenuRow(null);
        if (selected.size > 0) clearSelection(); else target.blur();
        break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  /** One row; `r` is its index in the display order (what the keyboard navigates). */
  const renderRow = (row: ViewTable["rows"][number], r: number) => (
    <tr key={row.id} className={`${active?.r === r ? styles.rowActive : ""} ${selected.has(row.id) ? styles.rowSelected : ""} ${peekedId === row.id ? styles.rowPeeked : ""}`.trim() || undefined}>
      <td className={styles.selectCol}>
        <SelectTick
          checked={selected.has(row.id)}
          title={selected.has(row.id) ? "Unselect row" : "Select row (shift-click for a range)"}
          onClick={(e) => toggleRow(row.id, e.shiftKey)}
        />
      </td>
      {cols.map((c, ci) => {
        const here = active?.r === r && active?.c === ci;
        return (
          <td
            key={c.key}
            data-r={r}
            data-c={ci}
            tabIndex={here || (!active && r === 0 && ci === 0) ? 0 : -1}
            className={`${here ? styles.cellActive : ""} ${alignsRight(c) ? styles.numRight : ""} ${colWidth(c) ? styles.sized : ""}`.trim() || undefined}
            style={sizeStyle(c, false)}
            onFocus={(e) => { if (e.target === e.currentTarget && !here) moveTo({ r, c: ci }); }}
            onMouseDown={() => { if (!here) moveTo({ r, c: ci }); }}
          >
            {renderCell(c, row)}
          </td>
        );
      })}
      {schemaKey && <td className={styles.addPropCol} />}
      <td className={styles.rowActionCol}>
        <div className={styles.rowActions}>
          {canOpen && (<>
            <button className={styles.rowOpen} title="Open to the side" tabIndex={-1} onClick={() => peekRow(source, row.id)}>
              <PanelRightIcon size={13} />
            </button>
            <button className={styles.rowOpen} title="Open note" tabIndex={-1} onClick={() => openRow(source, row.id)}>
              <OpenIcon size={13} />
            </button>
          </>)}
          <RowMenu
            open={menuRow === row.id}
            onToggle={() => setMenuRow((m) => (m === row.id ? null : row.id))}
            items={[
              ...(canOpen ? [{ label: "Open", run: () => openRow(source, row.id) }, { label: "Open to the side", run: () => peekRow(source, row.id) }] : []),
              { label: "Duplicate", run: () => duplicate(row.id) },
              ...(schemaKey ? [{ label: "Save as template…", run: () => saveAsTemplate(row.id) }] : []),
              { label: "Delete", run: () => del(row.id), danger: true },
            ]}
          />
        </div>
      </td>
    </tr>
  );

  // ── Summary row: functions from the spec, values from the engine.
  const summarySpec = peekMap(spec, "summary");
  const hasSummary = Object.keys(summarySpec).length > 0;
  const setSummary = (field: string, func: string | null) => {
    if (!onSpecChange) return;
    commands.parseViewSpec(spec)
      .then((s) => {
        const next = { ...(s.summary ?? {}) };
        if (func) next[field] = func; else delete next[field];
        return commands.serializeViewSpec({ ...s, summary: next });
      })
      .then(onSpecChange)
      .catch((e) => setErr(String(e)));
  };

  const footer = (
    <div className={styles.footer}>
      {selected.size > 0 && !isPhone ? (
        <BulkBar
          count={selected.size}
          busy={bulkBusy}
          columns={allCols.filter((c) => cellEditable(c) && !isRangeColumn(c) && c.schema?.type !== "files")}
          onSet={setSelectedCells}
          onDuplicate={duplicateSelected}
          onDelete={deleteSelected}
          onClear={clearSelection}
        />
      ) : hasNew ? <span /> : (
        <NewRowButton source={source} spec={spec} onAddBlank={() => addBlank()} onChanged={onChanged} onError={setErr} templatesVersion={templatesVersion} />
      )}
      <span className={styles.count}>
        {table.rows.length} row{table.rows.length === 1 ? "" : "s"}
        {groupField && groupKeys.length > 0 && ` · ${groupKeys.length} group${groupKeys.length === 1 ? "" : "s"}`}
        {err && <span className={styles.error}> · {err}</span>}
      </span>
    </div>
  );

  if (isPhone) {
    // The title with where the row stands (its status) beside it, then the
    // three most useful other fields that carry a value in this row — status,
    // priority and due before a derived count (lib/cardFields) — and how many
    // more the row's page holds. A grouped table's sections already say the
    // group, so it does not lead.
    const titleCol = allCols.find((c) => c.key === "title") ?? allCols.find((c) => c.key !== "$body" && c.key !== "id");
    const infos = allCols.filter((c) => c !== titleCol && c.key !== "$body" && c.key !== "id").map(cardInfo);
    const lead = leadField(infos, groupField);
    const ranked = rankCardFields(infos.filter((f) => f !== lead && f.key !== groupField));
    const CARD_LINES = 3;
    const renderCard = (row: ViewTable["rows"][number]) => {
      // A due date says how late it is, so a days-left count would repeat it.
      const dueShown = ranked.some((f) => isDueField(f) && hasValue(row.cells[f.key]));
      const filled = ranked.filter((f) => hasValue(row.cells[f.key]) && !(dueShown && isDaysLeftField(f)));
      const leadCol = lead && hasValue(row.cells[lead.key]) ? lead.col : null;
      return (
      <div key={row.id} className={`${styles.rowCard} ${peekedId === row.id ? styles.rowPeeked : ""}`} role="listitem">
        <div
          className={`${styles.rowCardMain} ${canOpen ? styles.rowCardOpen : ""}`}
          role={canOpen ? "button" : undefined}
          tabIndex={canOpen ? 0 : undefined}
          onClick={canOpen ? () => openRow(source, row.id) : undefined}
          onKeyDown={canOpen ? (e) => { if (e.key === "Enter") openRow(source, row.id); } : undefined}
        >
          <div className={styles.rowCardHead}>
            <div className={styles.rowCardTitle}>{(titleCol && formatCell(row.cells[titleCol.key])) || "Untitled"}</div>
            {leadCol && (
              <span className={styles.rowCardLead} title={displayName(leadCol.key)}>
                {isSelectColumn(leadCol)
                  ? <SelectCell value={row.cells[leadCol.key]} options={leadCol.schema!.options ?? []} multi={false} editable={false} onChange={() => {}} />
                  : formatCell(row.cells[leadCol.key])}
              </span>
            )}
          </div>
          {filled.slice(0, CARD_LINES).map(({ col: c }) => (
            <div key={c.key} className={styles.rowCardField}>
              <span className={styles.rowCardKey}>{displayName(c.key)}</span>
              {isSelectColumn(c)
                ? <SelectCell value={row.cells[c.key]} options={c.schema!.options ?? []} multi={c.schema!.type === "multi_select"} link={isRelation(c)} editable={false} onChange={() => {}} />
                : <span className={styles.rowCardValue}><DueValue c={c} row={row} statusKey={statusKey}>{displayCell(c, row.cells[c.key], decimals[c.key])}</DueValue></span>}
            </div>
          ))}
          {filled.length > CARD_LINES && (
            <div className={styles.rowCardMore}>
              {filled.length - CARD_LINES} more: {filled.slice(CARD_LINES).map((f) => displayName(f.key)).join(", ")}
            </div>
          )}
        </div>
        <RowMenu
          open={menuRow === row.id}
          onToggle={() => setMenuRow((m) => (m === row.id ? null : row.id))}
          items={[
            ...(canOpen ? [{ label: "Open", run: () => openRow(source, row.id) }, { label: "Open to the side", run: () => peekRow(source, row.id) }] : []),
            { label: "Duplicate", run: () => duplicate(row.id) },
            ...(schemaKey ? [{ label: "Save as template…", run: () => saveAsTemplate(row.id) }] : []),
            { label: "Delete", run: () => del(row.id), danger: true },
          ]}
        />
      </div>
      );
    };
    return (
      <div className={styles.tableWrap} ref={wrapRef}>
        <div className={styles.cardList} role="list" aria-label="Rows">
          {!groupField && rows.map(renderCard)}
          {groupField && sections.map((s) => (
            <div key={s.key} className={styles.cardGroup}>
              <button className={styles.groupToggle} onClick={() => toggleGroup(s.key)} aria-expanded={!s.folded}>
                <span className={`${styles.groupChevron} ${s.folded ? styles.groupChevronFolded : ""}`}><ChevronDownIcon size={12} /></span>
                <span className={styles.groupTitle}>{s.key === "—" ? `No ${inlineName(groupField)}` : s.label}</span>
                <span className={styles.groupCount}>{s.rows.length}</span>
                <GroupSummary cols={cols} funcs={table.summaryFunctions} values={s.summary} />
              </button>
              {!s.folded && s.rows.map(renderCard)}
              {!s.folded && canAddInGroup && (
                <NewRowButton
                  source={source} spec={spec} onChanged={onChanged} onError={setErr}
                  extra={groupSeed(s.key)}
                  group={groupLabel(s)}
                  onAddBlank={() => addBlank(groupSeed(s.key))}
                  templatesVersion={templatesVersion}
                  compact
                />
              )}
            </div>
          ))}
        </div>
        {footer}
      </div>
    );
  }

  return (
    <div className={`${styles.tableFrame} ${fitted ? styles.tableFitted : ""} ${hang ? styles.tableGutter : ""} ${quiet ? styles.tableQuiet : ""}`} ref={wrapRef}>
     <div
      className={`${styles.tableWrap} ${edges.ends.start ? styles.tableScrolled : ""}`}
      ref={scrollRef}
      onScroll={edges.onScroll}
      style={edges.style}
     >
      <table
        className={`${styles.table} ${selected.size > 0 ? styles.hasSelection : ""}`}
        ref={tableRef}
        onKeyDown={onKeyDown}
        onFocus={() => { focusWithin.current = true; }}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) focusWithin.current = false; }}
        aria-label={`Table — ${tableKeysHint()}`}
        data-find-scope={onFind ? "" : undefined}
      >
        {fit && (
          <colgroup>
            <col style={{ width: TICK_W }} />
            <col />
            {fit.widths.map((w, i) => <col key={cols[i + 1].key} style={{ width: w }} />)}
            {schemaKey && <col style={{ width: ADD_COL }} />}
            <col style={{ width: fit.action }} />
          </colgroup>
        )}
        <thead>
          <tr>
            <th className={styles.selectCol}>
              {rows.length > 0 && (
                <SelectTick
                  checked={allShownSelected ? true : someShownSelected ? "mixed" : false}
                  title={allShownSelected ? "Unselect all" : "Select all rows on show"}
                  onClick={toggleAll}
                />
              )}
            </th>
            {cols.map((c) => (
              <th
                key={c.key}
                className={`${colClass(c)} ${alignsRight(c) ? styles.numRight : ""} ${colWidth(c) ? styles.sized : ""}`.trim()}
                style={sizeStyle(c, true)}
              >
                <ColumnHeader
                  col={c}
                  canType={!!schemaKey && c.key !== "id" && c.key !== "$body"}
                  onSetType={(ty) => setColumnType(c, ty)}
                  onSetFormat={(patch) => setColumnFormat(c, patch)}
                  onDescribe={(text) => describeColumn(c, text)}
                  onRename={(name) => renameColumn(c, name)}
                  onDelete={() => deleteColumn(c)}
                />
                {onSpecChange && (
                  <span
                    className={`${styles.colResize} ${live?.key === c.key ? styles.colResizing : ""}`}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize column ${c.key}`}
                    title="Drag to resize · double-click to reset"
                    onPointerDown={(e) => startResize(e, c)}
                    onDoubleClick={(e) => { e.stopPropagation(); if (specWidths[c.key]) writeWidth(c.key, null); }}
                  />
                )}
              </th>
            ))}
            {schemaKey && (
              <th className={styles.addPropCol}>
                <AddPropertyHeader
                  columns={allCols}
                  onAdd={(prop) =>
                    commands.upsertProperty(schemaKey, prop)
                      .then(onChanged).catch((e) => setErr(String(e)))}
                />
              </th>
            )}
            <th className={styles.rowActionCol}>
              {leftOut.length > 0 && (onShowColumns ? (
                <button type="button" className={styles.moreCols} onClick={onShowColumns}
                  title={`Not shown at this width: ${leftOut.map((c) => displayName(c.key)).join(", ")} — click for the properties`}>
                  {leftOut.length} hidden
                </button>
              ) : (
                <span className={styles.moreCols} title={`Not shown at this width: ${leftOut.map((c) => displayName(c.key)).join(", ")}`}>
                  {leftOut.length} hidden
                </span>
              ))}
            </th>
          </tr>
        </thead>
        {!groupField && <tbody>{rows.map(renderRow)}</tbody>}
        {groupField && sections.map((s) => (
          <tbody key={s.key} className={styles.group}>
            <tr className={styles.groupRow}>
              <td colSpan={colCount}>
                <button className={styles.groupToggle} onClick={() => toggleGroup(s.key)} aria-expanded={!s.folded}>
                  <span className={`${styles.groupChevron} ${s.folded ? styles.groupChevronFolded : ""}`}><ChevronDownIcon size={12} /></span>
                  <span className={styles.groupTitle}>{s.key === "—" ? `No ${inlineName(groupField)}` : s.label}</span>
                  <span className={styles.groupCount}>{s.rows.length}</span>
                  {s.folded && <GroupSummary cols={cols} funcs={table.summaryFunctions} values={s.summary} />}
                </button>
              </td>
            </tr>
            {!s.folded && s.rows.map((row, i) => renderRow(row, s.start + i))}
            {!s.folded && canAddInGroup && (
              <tr className={styles.groupAddRow}>
                <td colSpan={colCount}>
                  <NewRowButton
                    source={source} spec={spec} onChanged={onChanged} onError={setErr}
                    extra={groupSeed(s.key)}
                    group={groupLabel(s)}
                    onAddBlank={() => addBlank(groupSeed(s.key))}
                    templatesVersion={templatesVersion}
                    compact
                  />
                </td>
              </tr>
            )}
            {!s.folded && s.summary && hasSummary && (
              <tr className={styles.groupSummaryRow}>
                <td className={styles.selectCol} />
                {cols.map((c) => (
                  <td key={c.key} className={alignsRight(c) ? styles.numRight : undefined}>
                    {summarySpec[c.key] && <SummaryCell col={c} func={summarySpec[c.key]} value={s.summary?.[c.key]} />}
                  </td>
                ))}
                {schemaKey && <td className={styles.addPropCol} />}
                <td className={styles.rowActionCol} />
              </tr>
            )}
          </tbody>
        ))}
        {(hasSummary || onSpecChange) && (
          <tfoot>
            <tr className={`${styles.summaryRow} ${hasSummary ? "" : styles.summaryIdle}`}>
              <td className={styles.selectCol} />
              {cols.map((c) => (
                <td key={c.key} className={alignsRight(c) ? styles.numRight : undefined}>
                  <SummaryCell
                    col={c}
                    func={summarySpec[c.key]}
                    value={table.summary?.[c.key]}
                    onPick={onSpecChange ? (f) => setSummary(c.key, f) : undefined}
                  />
                </td>
              ))}
              {schemaKey && <td className={styles.addPropCol} />}
              <td className={styles.rowActionCol} />
            </tr>
          </tfoot>
        )}
      </table>
     </div>
      {/* Columns sized past the edge: the fade says there is more, and this
          says which way and takes you there. */}
      {!fitted && edges.ends.end && (
        <button type="button" className={styles.scrollMore} title="Scroll right" aria-label="Scroll the table right"
          onClick={() => scrollRef.current?.scrollBy({ left: scrollRef.current.clientWidth * 0.6, behavior: "smooth" })}>
          <ChevronRightIcon size={14} />
        </button>
      )}
      {footer}
    </div>
  );
}

/** The tick that selects a row (or, in the header, every row on show). */
function SelectTick({ checked, title, onClick }: {
  checked: boolean | "mixed"; title: string; onClick: (e: React.MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      className={`${styles.checkbox} ${styles.selectTick} ${checked ? styles.checkboxOn : ""}`}
      title={title}
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.stopPropagation(); onClick(e); }}
    >
      {checked === "mixed" ? <MinusIcon size={11} /> : checked ? <CheckIcon size={11} /> : null}
    </button>
  );
}

/** What stands in for the "new row" button while rows are selected: the
 *  count, set a property on all of them, duplicate, delete, clear. */
function BulkBar({ count, busy, columns, onSet, onDuplicate, onDelete, onClear }: {
  count: number;
  busy: boolean;
  columns: ViewColumn[];
  onSet: (col: ViewColumn, value: string, ty: string) => Promise<void>;
  onDuplicate: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  const [field, setField] = useState<string>("");
  const [draft, setDraft] = useState<string | string[]>("");
  const col = columns.find((c) => c.key === field);
  const pick = (key: string) => { setField(key); setDraft(""); };
  const close = () => { setField(""); setDraft(""); };
  const t = col?.schema?.type;
  const multi = t === "multi_select" || t === "relation";
  const ty = !col ? "text" : multi ? "list" : t === "checkbox" || col.ty === "bool" ? "bool" : t === "date" || col.ty === "date" ? "date" : col.ty;
  const apply = () => {
    if (!col) return;
    const value = Array.isArray(draft) ? draft.join(", ") : draft;
    // An empty value empties that property on every selected row. Worth being
    // able to do — untagging a batch — and not worth doing by brushing past a
    // button, so it says what it is and how many rows it is about to do it to.
    if (!value.trim() && !window.confirm(`Clear ${col.key} on ${count} ${count === 1 ? "row" : "rows"}?`)) return;
    onSet(col, value, ty).then(close);
  };
  const emptying = !(Array.isArray(draft) ? draft.join("") : draft).trim();
  const applyKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); apply(); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  };

  let editor: ReactNode = null;
  if (col) {
    if (isSelectColumn(col)) {
      editor = (
        <div className={styles.bulkPills}>
          <SelectCell
            value={draft}
            options={col.schema!.options ?? []}
            multi={multi}
            link={t === "relation"}
            placeholder={t === "person" ? "Unassigned" : t === "relation" ? "Link…" : "Empty"}
            onChange={setDraft}
          />
        </div>
      );
    } else if (ty === "bool") {
      editor = (
        <Dropdown
          value={typeof draft === "string" ? draft : ""}
          options={[{ value: "true", label: "Checked" }, { value: "false", label: "Unchecked" }]}
          onChange={setDraft}
          placeholder="Value"
        />
      );
    } else if (ty === "date") {
      editor = (
        <div className={styles.cellDate}>
          <DatePicker value={typeof draft === "string" ? draft : ""} autoFocus inputClassName={styles.cellInput} onChange={setDraft} onCancel={close} />
        </div>
      );
    } else {
      editor = (
        <input
          className={styles.cellInput}
          autoFocus
          value={typeof draft === "string" ? draft : ""}
          placeholder={ty === "number" ? "0" : "Value (empty clears)"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={applyKey}
        />
      );
    }
  }

  return (
    <div className={styles.bulkBar} role="toolbar" aria-label="Selected rows">
      <span className={styles.bulkCount}>{count} selected</span>
      {columns.length > 0 && (
        <Dropdown
          value={field}
          options={columns.map((c) => ({ value: c.key, label: c.key }))}
          onChange={pick}
          placeholder="Set property…"
        />
      )}
      {col && (
        <>
          {editor}
          <button className="btn btn-secondary" disabled={busy} onClick={apply}>{emptying ? "Clear" : "Apply"}</button>
          <button className="btn btn-secondary" onClick={close} title="Cancel">Cancel</button>
        </>
      )}
      {!col && (
        <>
          <button className="btn btn-secondary" disabled={busy} onClick={onDuplicate}>Duplicate</button>
          <button className={`btn btn-secondary ${styles.bulkDanger}`} disabled={busy} onClick={onDelete}>Delete</button>
        </>
      )}
      <button className={styles.bulkClear} onClick={onClear} title="Clear selection (Esc)" aria-label="Clear selection">
        <CloseIcon size={12} />
      </button>
      {busy && <span className={styles.count}>…</span>}
    </div>
  );
}

/** The "⋯" at the end of a row: open, duplicate, save as template, delete. */
function RowMenu({ open, onToggle, items }: {
  open: boolean;
  onToggle: () => void;
  items: { label: string; run: () => void; danger?: boolean }[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onToggle(); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, onToggle]);
  return (
    <div className={styles.rowMenuWrap} ref={ref}>
      <button className={styles.rowMore} title="Row actions" tabIndex={-1} onClick={onToggle} aria-haspopup="menu" aria-expanded={open}>⋯</button>
      {open && (
        <div className={styles.rowMenu} role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={`${styles.newRowItem} ${it.danger ? styles.rowMenuDanger : ""}`}
              onClick={() => { onToggle(); it.run(); }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "New row" — a plain button, or a dropdown (Blank / templates / New template)
 *  when the collection has row templates. */
function NewRowButton({ source, spec, onAddBlank, onChanged, onError, extra, group, compact, templatesVersion = 0 }: {
  source: string; spec: string; onChanged: () => void; onError: (e: string) => void;
  /** Makes the blank row — the table's own, so the new row takes focus; a
   *  button without one (a view that is not a table) adds the row itself. */
  onAddBlank?: () => void;
  /** Fields seeded on top of the filter's — a table group's value, so the row lands in that section. */
  extra?: Record<string, string>;
  /** The group the row lands in, named on the button. */
  group?: string;
  /** The quieter in-group button. */
  compact?: boolean;
  /** Bumped when a template was saved elsewhere, so the list refreshes. */
  templatesVersion?: number;
}) {
  const hostTitle = useContext(NoteTitleContext);
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const collection = collectionKey(source);

  const loadTemplates = useCallback(() => {
    if (collection) commands.listRowTemplates(source).then(setTemplates).catch(() => {});
  }, [source, collection]);
  useEffect(() => { loadTemplates(); }, [loadTemplates, templatesVersion]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const seed = () => blankRowSeed(spec, extra, hostTitle);
  const addBlank = onAddBlank ?? (() => {
    commands.addRow(source, newRowId(), seed()).then(onChanged).catch((e) => onError(String(e)));
  });
  const btnClass = compact ? styles.groupAddBtn : `btn btn-ghost ${styles.newRowBtn}`;
  const addFromTemplate = (t: string) => {
    setOpen(false);
    commands.addRowFromTemplate(source, newRowId(), t, seed()).then(onChanged).catch((e) => onError(String(e)));
  };
  const newTemplate = async () => {
    setOpen(false);
    const name = window.prompt("Template name")?.trim();
    if (!name || !collection) return;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "template";
    const path = `collections/${collection}/_template-${slug}.md`;
    try {
      await commands.createNote(path, name, today());
      loadTemplates();
      // Open it so the user can fill in the default properties/body.
      window.dispatchEvent(new CustomEvent("cortex:open-note", { detail: { path } }));
    } catch (e) { onError(String(e)); }
  };

  const label = `+ ${newRowLabel(collection, group)}`;
  if (!collection) {
    return <button className={btnClass} onClick={addBlank}>{label}</button>;
  }

  // One control in two parts: the label adds a blank row, the chevron beside
  // it (joined to it, highlighted with it) offers the templates.
  return (
    <div className={`${styles.newRowWrap} ${compact ? styles.newRowCompact : ""}`} ref={ref}>
      <button className={btnClass} onClick={addBlank}>{label}</button>
      <button
        className={`${styles.newRowCaret} ${compact ? styles.newRowCaretCompact : ""}`}
        title={`New ${rowNoun(collection)} from a template`}
        aria-label={`New ${rowNoun(collection)} from a template`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDownIcon size={12} />
      </button>
      {open && (
        <div className={styles.newRowMenu}>
          <button className={styles.newRowItem} onClick={() => { setOpen(false); addBlank(); }}>Blank</button>
          {templates.map((t) => (
            <button key={t} className={styles.newRowItem} onClick={() => addFromTemplate(t)}>{t}</button>
          ))}
          <div className={styles.newRowSep} />
          <button className={styles.newRowItem} onClick={newTemplate}>＋ New template…</button>
        </div>
      )}
    </div>
  );
}

/** Keys every note carries that say nothing about the row on a card. */
const CARD_HIDDEN = new Set(["created", "updated", "modified", "tags", "type", "icon", "cover", "parent", "id", "$body", "pack"]);

/** A row's page icon (an emoji) before its title on a card, as a page icon
 *  sits before a page's name. It is not a field, so it stays out of the card's
 *  lines; a path or anything long is not an icon. */
function RowIcon({ value }: { value: unknown }) {
  // The raw value, not the cell text: an empty cell reads as "—", which is a
  // dash on every card of a collection whose rows have no icon.
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || [...text].length > 4 || /[/\\.]/.test(text)) return null;
  return <span className={styles.galleryIcon} aria-hidden>{text}</span>;
}

/** The properties a card shows under its title. A view that names `columns:`
 *  chose them, in its order; otherwise the most useful few (status, priority,
 *  due before derived counts and completion stamps — lib/cardFields), never
 *  the bookkeeping ones, so a card stays a card and not a copy of the row. */
function cardFields(table: ViewTable, spec: string, exclude: string[], max: number): ViewColumn[] {
  const chosen = !!peek(spec, "columns");
  const cols = table.columns.filter((c) => !exclude.includes(c.key) && !["$body", "id", "cover"].includes(c.key));
  if (chosen) return cols;
  return rankCardFields(cols.filter((c) => !CARD_HIDDEN.has(c.key)).map(cardInfo)).slice(0, max).map((f) => f.col);
}

/** A card's select-like values as one row of chips, each named in its
 *  tooltip: one inset and one gap, not a label column beside every pill. */
function CardChips({ cols, row }: { cols: ViewColumn[]; row: ViewTable["rows"][number] }) {
  if (cols.length === 0) return null;
  return (
    <div className={styles.cardChips}>
      {cols.map((c) => (
        <span key={c.key} className={styles.cardChip} title={displayName(c.key)}>
          <SelectCell value={row.cells[c.key]} options={c.schema!.options ?? []}
            multi={c.schema!.type === "multi_select" || c.schema!.type === "relation"} link={isRelation(c)} editable={false} onChange={() => {}} />
        </span>
      ))}
    </div>
  );
}

/** A share on a compact card ("Usage 96%"): the line's label and figure,
 *  over a bar the card's width — a 16px ring there could not be read. Past
 *  90% the bar warns. */
function CardMeter({ c, value }: { c: ViewColumn; value: number }) {
  const lo = c.schema?.min ?? 0, hi = c.schema?.max ?? 100;
  const pct = hi > lo ? ((value - lo) / (hi - lo)) * 100 : 0;
  return (
    <div className={styles.cardMeter}>
      <div className={`${styles.galleryField} ${styles.galleryLine}`}>
        <span className={styles.galleryKey}>{displayName(c.key)}</span>
        <span>{formatNumber(value, c.schema)}</span>
      </div>
      <div className={styles.meterTrack} role="meter" aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={value} aria-label={displayName(c.key)}>
        <div className={`${styles.meterFill} ${pct > 90 ? styles.meterHigh : ""}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </div>
    </div>
  );
}

/** Cards leave out what a row has no value for. */
function hasValue(v: unknown): boolean {
  return toInput(v).trim() !== "";
}

/** Whether a card shows a field: it has a value, and not one the card's
 *  title already says (a "Name" equal to the title). */
function cardShows(c: ViewColumn, row: ViewTable["rows"][number], titleField: string): boolean {
  const v = row.cells[c.key];
  return hasValue(v) && (c.key === titleField || formatCell(v).trim() !== formatCell(row.cells[titleField]).trim());
}

/** A card's labelled fields as one grid: the labels share a column as wide
 *  as the longest (capped), so every value starts at one x without a fixed
 *  third of the card spent on "Due". */
function CardFields({ cols, children }: { cols: ViewColumn[]; children: (c: ViewColumn) => ReactNode }) {
  if (cols.length === 0) return null;
  return (
    <div className={styles.cardFields}>
      {cols.map((c) => (
        <div key={c.key} className={styles.boardCardField}>
          <span className={styles.boardCardKey}>{displayName(c.key)}</span>
          <span>{children(c)}</span>
        </div>
      ))}
    </div>
  );
}

export function BoardView({ table, spec, source, onChanged }: {
  table: ViewTable;
  spec: string;
  source: string;
  onChanged: () => void;
}) {
  const hostTitle = useContext(NoteTitleContext);
  const peekedId = usePeekedRow(source);
  // Optimistic local rows so a dropped card jumps to its new column instantly,
  // before the write + reload round-trips.
  const [rows, setRows] = useState(table.rows);
  useEffect(() => { setRows(table.rows); }, [table.rows]);
  // A phone shows one lane per swipe: a card's actions sit behind one menu
  // (a bare "×" on every card reads as delete-on-touch), and the board is as
  // tall as the lane in view, not the longest one off to the side.
  const { isPhone } = useViewport();
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  useLaneHeight(boardRef, isPhone, rows);
  // A phone shows one lane at a time under a switcher naming every lane with
  // its count; the switcher follows a swipe, and a tap brings its lane in.
  const [lane, setLane] = useState(0);
  // The empty groups' disclosure — a glance-state, kept in memory only.
  const [foldOpen, setFoldOpen] = useState(false);
  // The switcher is one row that scrolls, fading where more lanes wait, and
  // keeps the lane in view whole.
  const laneRef = useRef<HTMLDivElement>(null);
  const laneFade = useScrollFade(laneRef, [isPhone, rows.length]);
  useEffect(() => {
    const strip = laneRef.current;
    const chip = strip?.children[lane] as HTMLElement | undefined;
    if (strip && chip) scrollIntoStrip(strip, chip);
  }, [lane]);
  const onBoardScroll = () => {
    const el = boardRef.current;
    if (!isPhone || !el) return;
    const left = el.getBoundingClientRect().left;
    let best = 0, dist = Infinity;
    [...el.children].forEach((c, i) => {
      const d = Math.abs(c.getBoundingClientRect().left - left);
      if (d < dist) { dist = d; best = i; }
    });
    setLane(best);
  };
  const goLane = (i: number) => {
    const el = boardRef.current;
    const target = el?.children[i];
    if (!el || !target) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: el.scrollLeft + target.getBoundingClientRect().left - el.getBoundingClientRect().left, behavior: still ? "auto" : "smooth" });
    setLane(i);
  };

  const groupField = peek(spec, "group");
  if (!groupField) {
    return <div className={styles.error}>Board view needs a <code>group:</code> field in the spec.</div>;
  }

  const groupCol = table.columns.find((c) => c.key === groupField);
  if (groupCol && isComputedColumn(groupCol)) {
    return <div className={styles.stub}>A board can't group by <code>{groupField}</code> — it is computed. Pick another property under Group.</div>;
  }

  // A date group folded by `bucket:` takes the engine's sections (newest
  // first, labelled `September 2026`); a card dropped there gets the bucket's
  // first day. Otherwise the board buckets by value here — the optimistic
  // `rows` move a dropped card before the reload.
  const bucketed = isBucketed(spec, groupCol);
  const groups = new Map<string, ViewTable["rows"]>();
  const labels = new Map<string, string>();
  let groupKeys: string[];
  if (bucketed) {
    for (const g of groupSections({ ...table, rows }, groupField, groupCol)) {
      groups.set(g.key, g.rows);
      labels.set(g.key, g.label);
    }
    groupKeys = [...groups.keys()];
  } else {
    for (const row of rows) {
      const key = toInput(row.cells[groupField]) || "—";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
    // Column order: the group property's defined options first — so a status board
    // reads in the workflow order you chose, not alphabetically — then any other
    // present values, then the "no value" column. Defined options always appear as
    // a column (even when empty) so they're valid drop targets.
    const optionOrder = groupCol?.schema?.options?.map((o) => o.name) ?? [];
    const present = [...groups.keys()];
    const extras = present.filter((p) => p !== "—" && !optionOrder.includes(p)).sort();
    const none = groups.has("—") ? ["—"] : [];
    groupKeys = [...new Set([...optionOrder, ...extras, ...none])];
  }

  // Groups with no rows fold into one strip at the end (still drop targets), so
  // a board of eight aisles with two items doesn't scroll past six empty
  // columns. With no rows at all the columns stay: they are how you start.
  const anyRows = rows.length > 0;
  const shown = anyRows ? groupKeys.filter((g) => (groups.get(g) ?? []).length > 0) : groupKeys;
  const folded = anyRows ? groupKeys.filter((g) => (groups.get(g) ?? []).length === 0) : [];
  const valueOf = (group: string) => group === "—" ? "" : bucketed ? bucketStart(group) : group;

  const titleField =
    table.columns.find((c) => c.key === "title")?.key ??
    table.columns.find((c) => c.key !== groupField && c.key !== "$body")?.key ??
    "id";
  const fieldCols = cardFields(table, spec, [groupField, titleField], 4);
  // A board grouped by status reads "done" off the lane.
  const statusKey = statusKeyOf(table.columns);

  const addToGroup = (value: string) => {
    const fields: Record<string, string> = {
      title: "Untitled",
      created: today(),
      ...seedFromFilter(spec, hostTitle),
      [groupField]: valueOf(value),
    };
    commands.addRow(source, newRowId(), fields).then(onChanged).catch((e) => window.alert(String(e)));
  };

  const del = (rowId: string) => {
    if (!window.confirm("Delete this row?")) return;
    trashRow(source, rowId).then(onChanged).catch((e) => window.alert(String(e)));
  };

  // Drop a card into a column → write its group field (e.g. status).
  const moveCard = (rowId: string, group: string) => {
    const value = valueOf(group);
    const row = rows.find((r) => r.id === rowId);
    if (!row || toInput(row.cells[groupField]) === value) return;
    setRows((rs) => rs.map((r) => (r.id === rowId ? { ...r, cells: { ...r.cells, [groupField]: value } } : r)));
    const ty = groupCol?.ty ?? "text";
    commands.setCell(source, rowId, groupField, value, ty)
      .then(onChanged)
      .catch((e) => { window.alert(String(e)); onChanged(); });
  };

  const canOpen = source.startsWith("collections/");
  const laneCount = shown.length + (folded.length > 0 ? 1 : 0);
  const switched = isPhone && laneCount > 1;
  const laneOn = Math.min(lane, laneCount - 1);

  return (
    <>
    {switched && (
      <div className={styles.laneSwitch} role="tablist" aria-label="Board columns" ref={laneRef} onScroll={laneFade.onScroll} style={laneFade.style}>
        {shown.map((g, i) => (
          <button key={g} type="button" role="tab" aria-selected={laneOn === i}
            className={`${styles.laneBtn} ${laneOn === i ? styles.laneOn : ""}`} onClick={() => goLane(i)}>
            {displayName(labels.get(g) ?? g)}<span className={styles.laneCount}>{(groups.get(g) ?? []).length}</span>
          </button>
        ))}
        {folded.length > 0 && (
          <button type="button" role="tab" aria-selected={laneOn === shown.length}
            className={`${styles.laneBtn} ${styles.laneEmpty} ${laneOn === shown.length ? styles.laneOn : ""}`} onClick={() => goLane(shown.length)}>
            {emptyGroupsLabel(folded.length)}
          </button>
        )}
      </div>
    )}
    <div className={`${styles.board} ${switched ? styles.boardSwitched : ""}`} ref={boardRef} onScroll={switched ? onBoardScroll : undefined}>
      {shown.map((g) => {
        // A lane of finished work ("Done") reads a step quieter than the
        // lanes still in play.
        const done = isDoneValue(labels.get(g) ?? g);
        return (
        <BoardColumn key={g} group={g} onDrop={(id) => moveCard(id, g)}>
          <div className={styles.boardColHeader}>
            <span className={styles.boardColTitle}>{labels.get(g) ?? g}</span>
            <span className={styles.boardColCount}>{(groups.get(g) ?? []).length}</span>
          </div>
          <div className={styles.boardCards}>
            {(groups.get(g) ?? []).map((row) => (
              <div
                key={row.id}
                className={`${styles.boardCard} ${peekedId === row.id ? styles.rowPeeked : ""}`}
                {...dragSource({ payload: row.id, label: formatCell(row.cells[titleField]) })}
              >
                <CardActions
                  menu={isPhone} open={menuRow === row.id}
                  onToggle={() => setMenuRow((m) => (m === row.id ? null : row.id))}
                  onOpen={canOpen ? () => openRow(source, row.id) : undefined}
                  onDelete={() => del(row.id)}
                />
                <div
                  className={`${canOpen ? styles.boardCardTitleOpen : styles.boardCardTitle} ${done ? styles.cardTitleDone : ""}`}
                  onClick={canOpen ? () => openRow(source, row.id) : undefined}
                  title={canOpen ? "Open note" : undefined}
                >
                  {formatCell(row.cells[titleField])}
                </div>
                <CardChips cols={fieldCols.filter((c) => isSelectColumn(c) && cardShows(c, row, titleField))} row={row} />
                <CardFields cols={fieldCols.filter((c) => !isSelectColumn(c) && cardShows(c, row, titleField))}>
                  {(c) => <DueValue c={c} row={row} statusKey={statusKey}>{displayCell(c, row.cells[c.key])}</DueValue>}
                </CardFields>
              </div>
            ))}
          </div>
          <button className={styles.boardAdd} onClick={() => addToGroup(g)}>+ {newRowLabel(collectionKey(source), g === "—" ? null : displayName(labels.get(g) ?? g))}</button>
        </BoardColumn>
        );
      })}
      {/* The groups with no cards: one quiet "2 empty groups" that opens to
          their chips (a tap adds a card there). A phone's lane is already
          its own place, so there they are open; while a card is dragged
          they open as drop targets. */}
      {folded.length > 0 && (
        <div className={`${styles.boardFolded} ${foldOpen || switched ? styles.boardFoldedOpen : ""}`}>
          {!switched && (
            <button type="button" className={styles.boardFoldedToggle} aria-expanded={foldOpen} onClick={() => setFoldOpen((o) => !o)}>
              <span className={`${styles.groupChevron} ${foldOpen ? "" : styles.groupChevronFolded}`}><ChevronDownIcon size={12} /></span>
              {emptyGroupsLabel(folded.length)}
            </button>
          )}
          <div className={styles.boardFoldedList}>
            {folded.map((g) => (
              <BoardFoldedChip key={g} group={g} addLabel={newRowLabel(collectionKey(source), displayName(labels.get(g) ?? g))} onAdd={() => addToGroup(g)} onDrop={(id) => moveCard(id, g)} />
            ))}
          </div>
        </div>
      )}
    </div>
    </>
  );
}

/** A board or gallery card's open and delete: two small buttons that show on
 *  hover, or — on a phone, where nothing hovers — one "⋯" menu holding both. */
function CardActions({ menu, open, onToggle, onOpen, onDelete }: {
  menu: boolean; open: boolean; onToggle: () => void; onOpen?: () => void; onDelete: () => void;
}) {
  return (
    <div className={styles.cardActions}>
      {menu ? (
        <RowMenu
          open={open}
          onToggle={onToggle}
          items={[...(onOpen ? [{ label: "Open", run: onOpen }] : []), { label: "Delete", run: onDelete, danger: true }]}
        />
      ) : (
        <>
          {onOpen && (
            <button className={styles.cardOpen} title="Open note" onClick={onOpen}>
              <OpenIcon size={12} />
            </button>
          )}
          <button className={styles.cardDelete} title="Delete row" onClick={onDelete}>
            <CloseIcon size={12} />
          </button>
        </>
      )}
    </div>
  );
}

/** "2 empty groups": the board's folded lanes, counted in words, so the
 *  count is not read as two cards in a group called "Empty". */
function emptyGroupsLabel(n: number): string {
  return `${n} empty group${n === 1 ? "" : "s"}`;
}

/** While `on`, keep a sideways-scrolling board as tall as the lane whose left
 *  edge is nearest its own — the lane in view on a phone — following scrolls,
 *  and lanes that grow or shrink. `deps` re-reads the lanes when cards move. */
function useLaneHeight(ref: React.RefObject<HTMLDivElement | null>, on: boolean, deps: unknown) {
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const fit = () => {
      frame = 0;
      const lanes = [...el.children] as HTMLElement[];
      if (!lanes.length) return;
      const left = el.getBoundingClientRect().left;
      let lane = lanes[0], best = Infinity;
      for (const l of lanes) {
        const d = Math.abs(l.getBoundingClientRect().left - left);
        if (d < best) { best = d; lane = l; }
      }
      el.style.height = `${lane.offsetHeight + 8}px`;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(fit); };
    fit();
    el.addEventListener("scroll", schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    for (const c of el.children) ro.observe(c);
    return () => {
      el.removeEventListener("scroll", schedule);
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
      el.style.height = "";
    };
  }, [ref, on, deps]);
}

/** One board column: a drop target for cards (pointer drag-and-drop, so a
 *  held finger moves a card too — see lib/pointerDrag.ts). */
function BoardColumn({ group, onDrop, children }: { group: string; onDrop: (rowId: string) => void; children: ReactNode }) {
  const dropRef = useDropTarget<HTMLDivElement>(onDrop);
  return <div ref={dropRef} className={styles.boardCol} data-group={group}>{children}</div>;
}

/** An empty group, folded to a chip: still a drop target, and a tap adds a row. */
function BoardFoldedChip({ group, addLabel, onAdd, onDrop }: { group: string; addLabel: string; onAdd: () => void; onDrop: (rowId: string) => void }) {
  const dropRef = useDropTarget<HTMLButtonElement>(onDrop);
  return (
    <button ref={dropRef} type="button" className={styles.boardFoldedChip} title={addLabel} onClick={onAdd}>
      <span>{group}</span><span className={styles.boardFoldedPlus}>+</span>
    </button>
  );
}

/** Resolve a cover value (vault path / data URI / URL) to a displayable src.
 *  A remote URL is fetched only when asked: an image in a row someone else
 *  wrote (a pack's seed) must not call home just because a view was opened. */
function AssetImg({ value, className }: { value: unknown; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [wanted, setWanted] = useState(false);
  const raw = typeof value === "string" ? value : "";
  const remote = /^https?:\/\//i.test(raw);
  useEffect(() => {
    let alive = true;
    setWanted(false);
    if (!raw || remote) { setSrc(null); return; }
    if (raw.startsWith("data:")) { setSrc(raw); return; }
    commands.readAsset(raw).then((d) => { if (alive) setSrc(d); }).catch(() => { if (alive) setSrc(null); });
    return () => { alive = false; };
  }, [raw, remote]);
  if (remote && !wanted) {
    let host = "";
    try { host = new URL(raw).host; } catch { /* shown as-is */ }
    return (
      <button type="button" className={styles.remoteImg} title={raw}
        onClick={(e) => { e.stopPropagation(); setWanted(true); }}>
        Load image from {host || "the web"}
      </button>
    );
  }
  const shown = remote ? raw : src;
  if (!shown) return null;
  return <img src={shown} className={className} alt="" />;
}

/** Pick the date field for a calendar: explicit `date:`, else a date column,
 *  else a conventional fallback. */
function dateFieldFor(table: ViewTable, spec: string): string {
  const declared = peek(spec, "date");
  if (declared) return declared;
  const dateCol = table.columns.find((c) => (c.ty === "date" || c.ty === "date_range") && c.key !== "$body");
  if (dateCol) return dateCol.key;
  for (const k of ["date", "created", "due"]) {
    if (table.columns.some((c) => c.key === k)) return k;
  }
  return "created";
}

/** Monday to Sunday: 1 Jan 2024 was a Monday, so its week names the days in
 *  the reader's language. */
const WEEK = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i));
const WEEKDAYS = WEEK.map((d) => formatWeekday(d, "short"));
const WEEKDAYS_NARROW = WEEK.map((d) => formatWeekday(d, "narrow"));

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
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
/** A cell's date as YYYY-MM-DD, or null when it is not one. */
function dateOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
/** A span written in one cell — `2026-09-01/2026-09-05` (also `..`, `–`, `→`, `to`). */
const RANGE_RE = /^(\d{4}-\d{2}-\d{2})\s*(?:\/|\.\.|–|—|->|→|to)\s*(\d{4}-\d{2}-\d{2})$/;
function spanOf(v: unknown): [string, string] | null {
  const m = typeof v === "string" ? v.trim().match(RANGE_RE) : null;
  return m ? [m[1], m[2]] : null;
}

/** The field that ends a span: `end:` in the spec, else the `end` column when
 *  rows are placed by `start`. Two unrelated date columns (`created`, `due`)
 *  are never paired on their own. */
function endFieldFor(table: ViewTable, spec: string, dateField: string): string | null {
  // Cells carry every field even when `columns:` hides some, so ask the source.
  const has = (k: string) => table.allColumns.includes(k) || table.columns.some((c) => c.key === k);
  const declared = peek(spec, "end");
  if (declared && declared !== dateField && has(declared)) return declared;
  return dateField === "start" && has("end") ? "end" : null;
}

export type CalendarMode = "month" | "week" | "day";
const CAL_MODES: { id: CalendarMode; label: string }[] = [
  { id: "month", label: "Month" }, { id: "week", label: "Week" }, { id: "day", label: "Day" },
];
function calendarMode(spec: string): CalendarMode {
  const m = peek(spec, "mode");
  return m === "week" || m === "day" ? m : "month";
}

interface CalEvent { id: string; title: string; start: string; end: string; color: string | null }

/** An event placed in one week's grid: 1-based column, span, lane (0 = first
 *  row under the day numbers), and whether it runs in from the week before or
 *  on past the weekend. */
interface Placed { ev: CalEvent; col: number; span: number; lane: number; before: boolean; after: boolean }

/** Lay one week's events out in lanes: earliest first, longer first among
 *  equals, each in the first lane where it fits. */
function placeWeek(events: CalEvent[], weekStart: Date): { placed: Placed[]; lanes: number } {
  const ws = ymd(weekStart), we = ymd(addDays(weekStart, 6));
  const inWeek = events
    .filter((e) => e.start <= we && e.end >= ws)
    .map((e) => {
      const col = e.start < ws ? 1 : daysBetween(weekStart, parseYmd(e.start)) + 1;
      const endCol = e.end > we ? 7 : daysBetween(weekStart, parseYmd(e.end)) + 1;
      return { ev: e, col, span: endCol - col + 1, before: e.start < ws, after: e.end > we };
    })
    .sort((a, b) => a.col - b.col || b.span - a.span || a.ev.title.localeCompare(b.ev.title));
  const laneEnds: number[] = [];
  const placed: Placed[] = inWeek.map((p) => {
    let lane = laneEnds.findIndex((end) => end < p.col);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(0); }
    laneEnds[lane] = p.col + p.span - 1;
    return { ...p, lane };
  });
  return { placed, lanes: laneEnds.length };
}

export function CalendarView({ table, spec, source, onChanged, onModeChange }: {
  table: ViewTable; spec: string; source: string; onChanged: () => void;
  /** Persist a picked mode (`mode: week`) into the view. */
  onModeChange?: (mode: CalendarMode) => void;
}) {
  const hostTitle = useContext(NoteTitleContext);
  const dateField = dateFieldFor(table, spec);
  const endField = endFieldFor(table, spec, dateField);
  const canOpen = source.startsWith("collections/");
  // A month grid needs the width; a phone gets one week as a strip of days
  // and the picked day's rows under it.
  const { isPhone } = useViewport();
  // Event colour: the first select/status property's option colour, as on the timeline.
  const colorCol = table.columns.find((c) => c.schema?.type === "select" || c.schema?.type === "status");

  // One event per row with a date: a `{start, end}` range property, a span
  // written in one cell, or a plain date plus `end:`. Rows with no usable
  // date are left out.
  const events = useMemo<CalEvent[]>(() => {
    const out: CalEvent[] = [];
    for (const row of table.rows) {
      const raw = row.cells[dateField];
      const span = spanOf(raw);
      const dr = span ? null : rangeOf(raw);
      const start = span ? span[0] : dr ? dr.start : dateOf(raw);
      if (!start) continue;
      let end = span ? span[1] : dr?.end ? rangeEnd(dr) : endField ? dateOf(row.cells[endField]) : null;
      if (!end || end < start) end = start;
      const val = colorCol ? toInput(row.cells[colorCol.key]) : "";
      const color = colorCol?.schema?.options?.find((o) => o.name === val)?.color ?? null;
      out.push({ id: row.id, title: formatCell(row.cells["title"] ?? row.id), start, end, color });
    }
    return out;
  }, [table.rows, dateField, endField, colorCol]);

  const specMode = calendarMode(spec);
  const [mode, setMode] = useState<CalendarMode>(specMode);
  useEffect(() => { setMode(specMode); }, [specMode]);
  // A phone has no room for a month grid or the mode control: it always
  // shows one week as a strip of days with the picked day's events under it.
  // The spec's mode is kept, so a wider window gets it back.
  const effMode: CalendarMode = isPhone ? "week" : mode;
  // The month grid opens on the month with the most rows, else today; the
  // week and day views open on today.
  const [anchor, setAnchor] = useState<Date>(() => {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    if (specMode !== "month") return t;
    const tally = new Map<string, number>();
    for (const e of events) tally.set(e.start.slice(0, 7), (tally.get(e.start.slice(0, 7)) ?? 0) + 1);
    const busiest = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return busiest ? parseYmd(`${busiest}-01`) : new Date(t.getFullYear(), t.getMonth(), 1);
  });
  const pickMode = (m: CalendarMode) => {
    if (m === mode) return;
    // Leaving the month grid: land on today when it is in view, else stay put.
    if (mode === "month") {
      const t = new Date();
      if (t.getFullYear() === anchor.getFullYear() && t.getMonth() === anchor.getMonth()) setAnchor(t);
    }
    setMode(m);
    onModeChange?.(m);
  };

  const step = (dir: 1 | -1) => setAnchor((a) =>
    effMode === "month" ? new Date(a.getFullYear(), a.getMonth() + dir, 1) : addDays(a, dir * (effMode === "week" ? 7 : 1)));
  const goToday = () => { const t = new Date(); t.setHours(0, 0, 0, 0); setAnchor(t); };

  const todayStr = ymd(new Date());
  const [picking, setPicking] = useState(false);
  const addOn = (day: string) =>
    commands.addRow(source, newRowId(), { ...blankRowSeed(spec, undefined, hostTitle), [dateField]: day })
      .then(onChanged).catch((e) => window.alert(String(e)));

  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  // The weeks on show: every week touching the month, one week, or none (day).
  const weekStarts: Date[] = [];
  if (effMode === "month") {
    const last = new Date(year, month + 1, 0);
    for (let w = mondayOf(new Date(year, month, 1)); w <= last; w = addDays(w, 7)) weekStarts.push(w);
  } else if (effMode === "week") {
    weekStarts.push(mondayOf(anchor));
  }

  const title = effMode === "month"
    ? formatMonth(anchor, "long")
    : effMode === "week"
      ? formatDateRange(weekStarts[0], addDays(weekStarts[0], 6))
      : formatDate(anchor, "long");

  const eventStyle = (e: CalEvent): React.CSSProperties | undefined =>
    e.color ? { "--bar-bg": `var(--tag-${e.color}-bg)`, "--bar-fg": tagText(e.color) } as React.CSSProperties : undefined;
  const eventTitle = (e: CalEvent) => `${e.title} · ${friendlyDateValue({ start: e.start, end: e.end })}`;

  const renderWeek = (weekStart: Date) => {
    const { placed, lanes } = placeWeek(events, weekStart);
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    // Rows: the day numbers, one per lane, then a stretch of empty cell. A
    // week with no events has no lane rows: `repeat(0, …)` is invalid and
    // would drop the whole template, leaving the gridline colour showing.
    const laneRows = lanes > 0 ? ` repeat(${lanes}, auto)` : "";
    const rows = `auto${laneRows} minmax(${effMode === "week" ? 120 : 24}px, 1fr)`;
    return (
      <div key={ymd(weekStart)} className={styles.calWeek} style={{ gridTemplateRows: rows }}>
        {days.map((d, i) => (
          <div key={`bg-${ymd(d)}`} className={styles.calCell} style={{ gridColumn: i + 1, gridRow: "1 / -1" }} />
        ))}
        {days.map((d, i) => {
          const key = ymd(d);
          const outside = effMode === "month" && d.getMonth() !== month;
          return (
            <div key={`day-${key}`} className={styles.calDayRow} style={{ gridColumn: i + 1, gridRow: 1 }}>
              <span className={`${styles.calDay} ${outside ? styles.calDayOutside : ""} ${key === todayStr ? styles.calDayToday : ""}`}>
                {effMode === "week" || d.getDate() === 1 ? formatDayMonth(d) : d.getDate()}
              </span>
              {canOpen && !outside && (
                <button className={styles.calAdd} title={`${newRowLabel(collectionKey(source))} on this day`} onClick={() => addOn(key)}>+</button>
              )}
            </div>
          );
        })}
        {placed.map((p) => (
          <button
            key={p.ev.id}
            type="button"
            className={`${canOpen ? styles.calEventOpen : styles.calEvent} ${p.before ? styles.calEventBefore : ""} ${p.after ? styles.calEventAfter : ""}`}
            style={{ ...eventStyle(p.ev), gridColumn: `${p.col} / span ${p.span}`, gridRow: p.lane + 2 }}
            title={eventTitle(p.ev)}
            onClick={canOpen ? () => openRow(source, p.ev.id) : undefined}
          >
            {p.ev.title}
          </button>
        ))}
      </div>
    );
  };

  // The picked day's events: the day view, and the list under the phone strip.
  const dayKey = ymd(anchor);
  const showDay = effMode === "day" || isPhone;
  const dayEvents = showDay ? events.filter((e) => e.start <= dayKey && e.end >= dayKey) : [];
  const dayList = showDay && (
    <div className={`${styles.calDayList} ${dayKey === todayStr ? styles.calDayListToday : ""}`}>
      {dayEvents.length === 0 && <EmptyState icon={<CalendarIcon size={15} />} title="Nothing on this day" />}
      {dayEvents.map((e) => (
        <button
          key={e.id}
          type="button"
          className={`${canOpen ? styles.calEventOpen : styles.calEvent} ${styles.calDayEvent}`}
          style={eventStyle(e)}
          title={eventTitle(e)}
          onClick={canOpen ? () => openRow(source, e.id) : undefined}
        >
          <span className={styles.calDayEventTitle}>{e.title}</span>
          {e.start !== e.end && <span className={styles.calDayEventSpan}>{friendlyDateValue({ start: e.start, end: e.end })}</span>}
        </button>
      ))}
      {canOpen && <button className={`btn btn-ghost ${styles.calAddDay}`} onClick={() => addOn(dayKey)}>+ {newRowLabel(collectionKey(source))}</button>}
    </div>
  );

  return (
    <div className={styles.calendar}>
      <div className={styles.calHeader}>
        <div className={styles.calNavGroup}>
          <button className={styles.calNav} onClick={() => step(-1)} aria-label="Previous">‹</button>
          <span className={styles.calTitle}>{title}</span>
          <button className={styles.calNav} onClick={() => step(1)} aria-label="Next">›</button>
        </div>
        <button className="btn btn-secondary" onClick={goToday}>Today</button>
        {!isPhone && (
          <div className={styles.calModes} role="tablist">
            {CAL_MODES.map((m) => (
              <button key={m.id} role="tab" aria-selected={mode === m.id}
                className={`${styles.calModeBtn} ${mode === m.id ? styles.calModeOn : ""}`} onClick={() => pickMode(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
        )}
        {/* Which date places a row, beside the controls that move through dates. */}
        <span className={styles.calField}>
          Dated by <strong>{displayName(dateField)}</strong>{endField && <> → <strong>{displayName(endField)}</strong></>}
        </span>
      </div>
      {isPhone ? (
        <>
          <div className={styles.weekStrip} role="tablist" aria-label="Days of the week">
            {Array.from({ length: 7 }, (_, i) => addDays(weekStarts[0], i)).map((d, i) => {
              const key = ymd(d);
              const n = events.filter((e) => e.start <= key && e.end >= key).length;
              return (
                <button
                  key={key}
                  role="tab"
                  aria-selected={key === dayKey}
                  aria-label={`${formatDate(d, "long")}${n > 0 ? `, ${n} row${n === 1 ? "" : "s"}` : ""}`}
                  className={`${styles.weekDay} ${key === dayKey ? styles.weekDaySelected : ""} ${key === todayStr ? styles.weekDayToday : ""}`}
                  onClick={() => setAnchor(d)}
                >
                  {/* One letter: seven three-letter names do not fit a phone's width. */}
                  <span className={styles.weekDayName}>{WEEKDAYS_NARROW[i]}</span>
                  <span className={styles.weekDayNum}>{d.getDate()}</span>
                  <span className={styles.weekDayCount}>{n > 0 ? n : ""}</span>
                </button>
              );
            })}
          </div>
          {dayList}
        </>
      ) : effMode !== "day" ? (
        <div className={styles.calGrid}>
          <div className={styles.calWeekdays}>
            {WEEKDAYS.map((w) => <div key={w} className={styles.calWeekday}>{w}</div>)}
          </div>
          {weekStarts.map(renderWeek)}
        </div>
      ) : dayList}
      {canOpen && (
        <div className={styles.calFooter}>
          {picking ? (
            <div className={styles.calNewRow}>
              <DatePicker
                value=""
                autoFocus
                placeholder={`Day for the ${newRowLabel(collectionKey(source)).toLowerCase()}…`}
                inputClassName={styles.cellInput}
                onChange={(d) => { setPicking(false); if (d) addOn(d); }}
                onCancel={() => setPicking(false)}
              />
            </div>
          ) : (
            <button className={`btn btn-ghost ${styles.newRowBtn}`} onClick={() => setPicking(true)}>+ {newRowLabel(collectionKey(source))}</button>
          )}
        </div>
      )}
    </div>
  );
}

export function GalleryView({ table, spec, source, onChanged }: {
  table: ViewTable; spec: string; source: string; onChanged: () => void;
}) {
  const hostTitle = useContext(NoteTitleContext);
  const hasNew = useContext(ViewHasNewContext);
  const canOpen = source.startsWith("collections/");
  const peekedId = usePeekedRow(source);
  // On a phone a card's actions sit behind one menu, as on the board.
  const { isPhone } = useViewport();
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const titleField = table.columns.find((c) => c.key === "title") ? "title" : "id";
  // `layout: compact` — a KPI card: no cover, one labelled line per shown
  // property, the first one large. `size:` picks the card width.
  const compact = peek(spec, "layout") === "compact";
  const size = peek(spec, "size");
  // Up to three non-title, non-cover fields shown under the card (every listed one in compact).
  const fieldCols = cardFields(table, spec, [titleField], compact ? 6 : 3);

  const del = (rowId: string) => {
    if (!window.confirm("Delete this row?")) return;
    trashRow(source, rowId).then(onChanged).catch((e) => window.alert(String(e)));
  };

  if (compact) {
    return (
      <div className={styles.galleryWrap}>
        <div
          className={`${styles.gallery} ${styles.galleryFit} ${size === "small" ? styles.gallerySmall : size === "large" ? styles.galleryLarge : ""}`}
          style={{ "--cards": table.rows.length } as React.CSSProperties}
        >
          {table.rows.map((row) => {
            const shown = fieldCols.filter((c) => cardShows(c, row, titleField));
            // The first field is the card's figure — unless it is a pill
            // ("daily"): then it joins the other pills on one row rather
            // than standing on a line of its own above them.
            const [first, ...others] = shown;
            const big = first && !isSelectColumn(first) ? first : undefined;
            const rest = big ? others : shown;
            return (
              <div key={row.id} className={`${styles.galleryCard} ${styles.galleryCompact} ${peekedId === row.id ? styles.rowPeeked : ""}`}>
                <CardActions
                  menu={isPhone} open={menuRow === row.id}
                  onToggle={() => setMenuRow((m) => (m === row.id ? null : row.id))}
                  onOpen={canOpen ? () => openRow(source, row.id) : undefined}
                  onDelete={() => del(row.id)}
                />
                <div className={styles.galleryBody}>
                  <div
                    className={`${styles.galleryKicker} ${canOpen ? styles.galleryTitleOpen : ""}`}
                    onClick={canOpen ? () => openRow(source, row.id) : undefined}
                  >
                    <RowIcon value={row.cells["icon"]} />
                    {formatCell(row.cells[titleField])}
                  </div>
                  {big && (
                    <div className={styles.galleryBig} title={big.key}>
                      {displayCell(big, row.cells[big.key])}
                    </div>
                  )}
                  <CardChips cols={rest.filter(isSelectColumn)} row={row} />
                  {rest.filter((c) => !isSelectColumn(c)).map((c) => numberFormat(c) === "ring" && toNumber(row.cells[c.key]) !== null ? (
                    <CardMeter key={c.key} c={c} value={toNumber(row.cells[c.key])!} />
                  ) : (
                    <div key={c.key} className={`${styles.galleryField} ${styles.galleryLine}`}>
                      <span className={styles.galleryKey}>{displayName(c.key)}</span>
                      <span>{displayCell(c, row.cells[c.key])}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        {!hasNew && (
          <button
            className={`btn btn-ghost ${styles.newRowBtn}`}
            onClick={() => commands.addRow(source, newRowId(), { title: "Untitled", created: today(), ...seedFromFilter(spec, hostTitle) })
              .then(onChanged).catch((e) => window.alert(String(e)))}
          >
            + {newRowLabel(collectionKey(source))}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className={styles.galleryWrap}>
      <div className={`${styles.gallery} ${size === "small" ? styles.gallerySmall : size === "large" ? styles.galleryLarge : ""}`}>
        {table.rows.map((row) => (
          <div key={row.id} className={`${styles.galleryCard} ${peekedId === row.id ? styles.rowPeeked : ""}`}>
            <CardActions
              menu={isPhone} open={menuRow === row.id}
              onToggle={() => setMenuRow((m) => (m === row.id ? null : row.id))}
              onOpen={canOpen ? () => openRow(source, row.id) : undefined}
              onDelete={() => del(row.id)}
            />
            <div
              className={`${styles.galleryCover} ${canOpen ? styles.galleryCoverOpen : ""}`}
              onClick={canOpen ? () => openRow(source, row.id) : undefined}
            >
              {row.cells["cover"]
                ? <AssetImg value={row.cells["cover"]} className={styles.galleryImg} />
                : <span className={styles.galleryNoCover}>{formatCell(row.cells["title"])?.slice(0, 1) || "—"}</span>}
            </div>
            <div className={styles.galleryBody}>
              <div
                className={canOpen ? styles.galleryTitleOpen : styles.galleryTitle}
                onClick={canOpen ? () => openRow(source, row.id) : undefined}
              >
                <RowIcon value={row.cells["icon"]} />
                {formatCell(row.cells[titleField])}
              </div>
              <CardChips cols={fieldCols.filter((c) => isSelectColumn(c) && cardShows(c, row, titleField))} row={row} />
              {fieldCols.filter((c) => !isSelectColumn(c) && cardShows(c, row, titleField)).map((c) => (
                <div key={c.key} className={styles.galleryField}>
                  <span className={styles.galleryKey}>{displayName(c.key)}</span>{displayCell(c, row.cells[c.key])}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {!hasNew && (
        <button
          className={`btn btn-ghost ${styles.newRowBtn}`}
          onClick={() => commands.addRow(source, newRowId(), { title: "Untitled", created: today(), ...seedFromFilter(spec) })
            .then(onChanged).catch((e) => window.alert(String(e)))}
        >
          + {newRowLabel(collectionKey(source))}
        </button>
      )}
    </div>
  );
}

/** One line per row: the title, up to three property chips, the row menu. No
 *  header, no cells to edit — the reading view of a collection. */
export function ListView({ table, spec, source, onChanged, onFind }: {
  table: ViewTable; spec: string; source: string; onChanged: () => void;
  /** mod+f while the list has focus: hand focus to the toolbar's search box. */
  onFind?: () => void;
}) {
  const canOpen = source.startsWith("collections/");
  const schemaKey = collectionKey(source);
  const peekedId = usePeekedRow(source);
  const hasNew = useContext(ViewHasNewContext);
  const titleField = table.columns.find((c) => c.key === "title") ? "title" : "id";
  // Three chips at most, whatever `columns:` lists — a line stays a line.
  // Pills and text first, then dates, numbers last: the numbers end every line
  // at the same edge, so a column of amounts reads down the right.
  const rank = (c: ViewColumn) => (alignsRight(c) ? 2 : isDateColumn(c) ? 1 : 0);
  // In a narrow column the title keeps 40% of the line and the fields that do
  // not fit beside it are left out, in reverse of their order, rather than
  // squeezing every name to "Almon…".
  const [listRef, listWidth] = useElementWidth<HTMLDivElement>();
  const fieldCols = useMemo(() => {
    const candidates = cardFields(table, spec, [titleField], 3).slice(0, 3);
    const n = fitColumns(listWidth, candidates.map(listFieldWidth), { reserved: LIST_ACTIONS + 16, titleMin: 96 });
    return candidates.slice(0, n).sort((a, b) => rank(a) - rank(b));
  }, [table, spec, titleField, listWidth]); // eslint-disable-line react-hooks/exhaustive-deps
  const numberCols = fieldCols.filter(alignsRight);
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [templatesVersion, setTemplatesVersion] = useState(0);
  // `group:` sections — the engine's, newest bucket first when `bucket:` folds a date.
  const groupField = peek(spec, "group");
  const groupCol = groupField ? table.columns.find((c) => c.key === groupField) : undefined;
  const sections = useMemo(() => (groupField ? groupSections(table, groupField, groupCol) : null), [table, groupField, groupCol]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const toggleGroup = (g: string) =>
    setCollapsed((prev) => { const next = new Set(prev); if (next.has(g)) next.delete(g); else next.add(g); return next; });

  const del = (rowId: string) => {
    if (!window.confirm("Delete this row?")) return;
    trashRow(source, rowId).then(onChanged).catch((e) => setErr(String(e)));
  };
  const duplicate = (rowId: string) =>
    commands.duplicateRow(source, rowId, newRowId(), today()).then(onChanged).catch((e) => setErr(String(e)));
  const saveAsTemplate = (rowId: string) => {
    const name = window.prompt("Template name")?.trim();
    if (!name) return;
    commands.saveRowAsTemplate(source, rowId, name)
      .then(() => setTemplatesVersion((v) => v + 1))
      .catch((e) => setErr(String(e)));
  };

  const renderRow = (row: ViewTable["rows"][number]) => (
        <div key={row.id} className={`${styles.listRow} ${peekedId === row.id ? styles.rowPeeked : ""}`}>
          {canOpen ? (
            <button type="button" className={styles.listTitleOpen} title="Open note" onClick={() => openRow(source, row.id)}>
              {formatCell(row.cells[titleField])}
            </button>
          ) : (
            <span className={styles.listTitle}>{formatCell(row.cells[titleField])}</span>
          )}
          <span className={styles.listChips}>
            {/* A number keeps its slot when empty, so a column of amounts lines up. */}
            {fieldCols.filter((c) => alignsRight(c) || hasValue(row.cells[c.key])).map((c) => (
              isSelectColumn(c)
                ? <span key={c.key} className={styles.listPills} title={displayName(c.key)}>
                    <SelectCell value={row.cells[c.key]} options={c.schema!.options ?? []}
                      multi={c.schema!.type === "multi_select"} link={isRelation(c)} editable={false} onChange={() => {}} />
                  </span>
                : alignsRight(c) || isDateColumn(c)
                  // A number or a date says what it is: no box, no label (it is in the tooltip).
                  ? <span key={c.key} className={alignsRight(c) ? styles.listNumber : styles.listDate} title={displayName(c.key)}>
                      {hasValue(row.cells[c.key]) && displayCell(c, row.cells[c.key])}
                    </span>
                  : <span key={c.key} className={styles.listChip} title={displayName(c.key)}>
                      <span className={styles.listChipKey}>{displayName(c.key)}</span>{displayCell(c, row.cells[c.key])}
                    </span>
            ))}
          </span>
          {/* One "⋯" (the title already opens the row): the numbers end close to
              the list's right edge instead of short of a strip of hover icons. */}
          <div className={styles.rowActions}>
            <RowMenu
              open={menuRow === row.id}
              onToggle={() => setMenuRow((m) => (m === row.id ? null : row.id))}
              items={[
                ...(canOpen ? [{ label: "Open", run: () => openRow(source, row.id) }, { label: "Open to the side", run: () => peekRow(source, row.id) }] : []),
                { label: "Duplicate", run: () => duplicate(row.id) },
                ...(schemaKey ? [{ label: "Save as template…", run: () => saveAsTemplate(row.id) }] : []),
                { label: "Delete", run: () => del(row.id), danger: true },
              ]}
            />
          </div>
        </div>
  );

  return (
    <div
      ref={listRef}
      className={styles.list}
      style={{ "--list-actions": `${LIST_ACTIONS}px` } as React.CSSProperties}
      data-find-scope={onFind ? "" : undefined}
      onKeyDown={(e) => { findKey(e, onFind); }}
    >
      {/* Numbers in a column get a heading, so "173" says what it counts. */}
      {numberCols.length > 0 && table.rows.length > 0 && (
        <div className={`${styles.listRow} ${styles.listHead}`} aria-hidden="true">
          <span className={styles.listHeadTitle}>{displayName(titleField)}</span>
          <span className={styles.listChips}>
            {numberCols.map((c) => <span key={c.key} className={styles.listNumber}>{displayName(c.key)}</span>)}
          </span>
          <span className={styles.rowActions} />
        </div>
      )}
      {!sections && table.rows.map(renderRow)}
      {sections && sections.map((s) => {
        const folded = collapsed.has(s.key);
        return (
          <div key={s.key} className={styles.listGroup}>
            <button className={styles.groupToggle} onClick={() => toggleGroup(s.key)} aria-expanded={!folded}>
              <span className={`${styles.groupChevron} ${folded ? styles.groupChevronFolded : ""}`}><ChevronDownIcon size={12} /></span>
              <span className={styles.groupTitle}>{s.key === "—" ? `No ${inlineName(groupField ?? "")}` : s.label}</span>
              <span className={styles.groupCount}>{s.rows.length}</span>
              <GroupSummary cols={table.columns} funcs={table.summaryFunctions} values={s.summary} />
            </button>
            {!folded && s.rows.map(renderRow)}
          </div>
        );
      })}
      <div className={styles.footer}>
        {hasNew ? <span /> : <NewRowButton source={source} spec={spec} onChanged={onChanged} onError={setErr} templatesVersion={templatesVersion} />}
        <span className={styles.count}>
          {table.rows.length} row{table.rows.length === 1 ? "" : "s"}
          {sections && ` · ${sections.length} group${sections.length === 1 ? "" : "s"}`}
          {err && <span className={styles.error}> · {err}</span>}
        </span>
      </div>
    </div>
  );
}

// ── View configuration helpers — keep the YAML spec out of the user's face ────

/** Set a top-level `key: value` in a spec, replacing the line or appending it. */
function specSet(spec: string, key: string, value: string): string {
  const lines = spec.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "");
  let found = false;
  const out = lines.map((l) => {
    if (l.replace(/\s/g, "").startsWith(`${key}:`)) { found = true; return `${key}: ${value}`; }
    return l;
  });
  if (!found) out.push(`${key}: ${value}`);
  return out.join("\n") + "\n";
}

/** Remove a top-level `key:` line from a spec. */
function specRemove(spec: string, key: string): string {
  const out = spec.split("\n").filter((l) => l.trim() !== "" && !l.replace(/\s/g, "").startsWith(`${key}:`));
  return out.length ? out.join("\n") + "\n" : "";
}

/** Best default group field for a board: a select/status column, else the first
 *  non-title property. */
function pickGroupField(table: ViewTable | null): string {
  const cols = table?.columns ?? [];
  const sel = cols.find((c) => isSelectColumn(c));
  if (sel) return sel.key;
  const other = cols.find((c) => !["title", "id", "$body", "created"].includes(c.key));
  return other?.key ?? "status";
}

/** Switch a view's type, pre-filling the config that type needs so it never
 *  lands in an error state. */
function specWithType(spec: string, newType: string, table: ViewTable | null): string {
  let s = specSet(spec, "type", newType);
  if (newType === "board" && !peek(s, "group")) s = specSet(s, "group", pickGroupField(table));
  if (newType === "chart" && !peek(s, "chartType")) s = specSet(s, "chartType", "line");
  if (newType === "stats" && !peek(s, "stats")) s = specSet(s, "stats", DEFAULT_STATS);
  if (newType === "tracker" && !peek(s, "range")) s = specSet(s, "range", "week");
  return s;
}

function sourceLabel(source: string): string {
  return collectionKey(source) ?? source.replace(/^data\//, "").replace(/\.csv$/, "");
}

/** Where a view's rows come from, as a menu of the vault's collections —
 *  switching one needs no `source:` line. A CSV source stays listed. */
function SourcePicker({ source, onPick }: { source: string; onPick: (source: string) => void }) {
  const collections = useCollections();
  const options = collections.map((c) => ({ value: `collections/${c}`, label: c }));
  if (!options.some((o) => o.value === source.replace(/\/$/, ""))) options.unshift({ value: source, label: sourceLabel(source) });
  return (
    <span className={styles.sourcePick} title="Where the rows come from">
      <Dropdown value={source.replace(/\/$/, "")} options={options} onChange={(v) => { if (v !== source) onPick(v); }} />
    </span>
  );
}

const VIEW_TYPE_OPTIONS: { type: string; label: string; render: (s: number) => ReactNode }[] = [
  { type: "table", label: "Table", render: (s) => <TableIcon size={s} /> },
  { type: "board", label: "Board", render: (s) => <BoardIcon size={s} /> },
  { type: "calendar", label: "Calendar", render: (s) => <CalendarIcon size={s} /> },
  { type: "gallery", label: "Gallery", render: (s) => <GalleryIcon size={s} /> },
  { type: "list", label: "List", render: (s) => <ListIcon size={s} /> },
  { type: "chart", label: "Chart", render: (s) => <ChartIcon size={s} /> },
  { type: "stats", label: "Stats", render: (s) => <StatsIcon size={s} /> },
  { type: "tracker", label: "Tracker", render: (s) => <TrackerIcon size={s} /> },
  { type: "timeline", label: "Timeline", render: (s) => <TimelineIcon size={s} /> },
];

/** A dropdown to pick the view type — current type shown, the rest tucked away
 *  in a menu (no `type:` editing, no wall of icons). */
function ViewTypeSwitcher({ current, onChange }: { current: string; onChange: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  const active = VIEW_TYPE_OPTIONS.find((o) => o.type === current) ?? VIEW_TYPE_OPTIONS[0];
  return (
    <div className={styles.viewType} ref={ref}>
      <button className={styles.viewTypeBtn} onClick={() => setOpen((o) => !o)} title="Change view type">
        {active.render(15)}
        <span className={styles.viewTypeLabel}>{active.label}</span>
        <span className={styles.viewTypeCaret}><ChevronDownIcon size={12} /></span>
      </button>
      {open && (
        <div className={styles.viewTypeMenu}>
          {VIEW_TYPE_OPTIONS.map((o) => (
            <button
              key={o.type}
              className={`${styles.viewTypeItem} ${o.type === current ? styles.viewTypeItemActive : ""}`}
              onClick={() => { setOpen(false); if (o.type !== current) onChange(o.type); }}
            >
              {o.render(15)} <span>{o.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Friendly "this board needs a group" state — pick a property, no YAML. */
export function BoardSetup({ table, onPick }: { table: ViewTable | null; onPick: (field: string) => void }) {
  const fields = (table?.columns ?? []).filter((c) => c.key !== "$body" && c.key !== "id");
  return (
    <div className={styles.setup}>
      <BoardIcon size={22} />
      <div className={styles.setupTitle}>Group cards by a property</div>
      {fields.length === 0
        ? <div className={styles.setupHint}>Add a property (like a Status) to this collection first.</div>
        : (
          <div className={styles.setupChips}>
            {fields.map((c) => (
              <button key={c.key} className="btn btn-secondary" onClick={() => onPick(c.key)}>{c.key}</button>
            ))}
          </div>
        )}
    </div>
  );
}

/** A chart block's options, read out of its spec for the settings panel. */
function chartOptions(spec: string): ChartOptions {
  const get = (key: string) => peek(spec, key) ?? "";
  return {
    x: get("x"),
    y: get("y"),
    agg: get("agg"),
    chartType: get("chartType") || "line",
    bucket: get("bucket"),
    series: get("series"),
    stack: get("stack"),
    labels: get("labels"),
    legend: get("legend"),
    height: get("height"),
  };
}

/** A view block: drawn when it comes near the screen (see Deferred). */
/** Under this width a view takes a phone's controls, on any screen: one view
 *  picker for the tabs (DataViews), one "View options" for the toolbar. A
 *  side peek opening beside a page, or a dashboard column, leaves about this
 *  much. */
export const COMPACT_BELOW = 640;

function CortexView({ block, editor }: { block: any; editor: any }) {
  const spec = String(block.props.spec ?? "");
  const type = peek(spec, "type") ?? (block.props.lang === "cortex-chart" ? "chart" : "table");
  // About the height it will take, so the page does not jump when it arrives.
  const estimate = type === "stats" ? 110 : type === "chart" ? 300 : type === "gallery" ? 180 : 240;
  return <Deferred minHeight={estimate}><CortexViewBody block={block} editor={editor} /></Deferred>;
}

function CortexViewBody({ block, editor }: { block: any; editor: any }) {
  const spec = String(block.props.spec ?? "");
  const lang = String(block.props.lang ?? "cortex-view");
  const declaredType = peek(spec, "type") ?? (lang === "cortex-chart" ? "chart" : "table");
  const source = peek(spec, "source") ?? "—";

  const isChart = declaredType === "chart" || lang === "cortex-chart";
  const isBoard = declaredType === "board";
  const isCalendar = declaredType === "calendar";
  const isGallery = declaredType === "gallery";
  const isList = declaredType === "list";
  const isTracker = declaredType === "tracker";
  const isTimeline = declaredType === "timeline";
  const isStats = declaredType === "stats";

  const [table, setTable] = useState<ViewTable | null>(null);
  const [stats, setStats] = useState<StatsResult | null>(null);
  // The toolbar's search: narrows the rows on show, client-side, never written.
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // The controls live behind the chrome's gear here; mod+f in the rows opens
  // them so the search box exists to take the focus.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // A table's "N hidden" pressed: the settings open on the properties list.
  const [showColumns, setShowColumns] = useState(false);
  const focusSearch = () => {
    setSettingsOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  };
  const shown = useMemo(() => (table ? searchRows(table, search) : null), [table, search]);
  const [chart, setChart] = useState<ChartResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(spec);

  // A stats view's tiles, read out of the spec: the tiles take their units
  // and which way is good from them, and the editor under the gear edits
  // them. What the editor writes comes straight back as the spec; that echo
  // is not re-read, so a tile being edited never jumps under the pointer.
  const [statEntries, setStatEntries] = useState<StatEntry[] | null>(null);
  // A chart's source properties, so X, Y and Series are picked, not typed.
  const chartFields = useSourceFields(isChart && settingsOpen ? source : undefined);
  const writtenSpec = useRef<string | null>(null);
  useEffect(() => {
    if (!isStats) return;
    if (statEntries && writtenSpec.current === spec) return;
    let live = true;
    commands.readStatsEntries(spec).then((e) => { if (live) setStatEntries(e); }).catch(() => { if (live) setStatEntries([]); });
    return () => { live = false; };
  }, [isStats, spec]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsGroup = isBoard && !peek(spec, "group");
  const needsChartFields = isChart && (!peek(spec, "x") || !peek(spec, "y"));

  // The page this view sits on: `@this` in its filter means that page, so a
  // page's own lists keep working when the page is renamed.
  const hostPath = useContext(NotePathContext);

  const reload = useCallback(() => {
    // A chart with no X/Y would error — wait for the inline config instead.
    if (isChart && (!peek(spec, "x") || !peek(spec, "y"))) {
      setChart(null);
      setError(null);
      return Promise.resolve();
    }
    // The tracker loads its own data (two collections, computed streaks).
    if (isTracker) { setTable(null); setChart(null); setError(null); return Promise.resolve(); }
    setLoading(true);
    setError(null);
    const query = hostPath && spec.includes("@this") ? `${spec.trimEnd()}\nthis: ${JSON.stringify(hostPath)}\n` : spec;
    const p = isChart
      ? commands.runChart(query).then((c) => { setChart(c); setTable(null); setStats(null); })
      : isStats
        ? commands.runStats(query).then((s) => { setStats(s); setTable(null); setChart(null); })
        : commands.runView(query).then((t) => { setTable(t); setChart(null); setStats(null); });
    return p
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [spec, isChart, isStats, isTracker, hostPath]);

  useEffect(() => { reload(); }, [reload]);

  const applySpec = (next: string) => editor.updateBlock(block, { props: { spec: next, lang } });

  // Re-run the query when a sync pulls teammate changes (Shell dispatches this).
  useEffect(() => {
    const onChanged = () => reload();
    window.addEventListener("cortex:data-changed", onChanged);
    return () => window.removeEventListener("cortex:data-changed", onChanged);
  }, [reload]);

  // What a block shows about itself at rest: nothing. The chrome — what kind
  // of view this is, where its rows come from, its settings, the raw spec —
  // floats in on hover, or stays while it is being used, so a page of views
  // reads as its data and not as ten toolbars.
  // Touch has no hover, so there the chrome shows only in these states.
  const chromeStuck = editing || settingsOpen || !!error || needsGroup || needsChartFields;
  const hasSettings = isChart || isStats || (!isTracker && !needsGroup);
  const shaped = !!peek(spec, "filter") || !!peek(spec, "sort") || !!search.trim();
  // The toolbar under the gear takes a phone's controls in a narrow column.
  const [cardRef, cardWidth] = useElementWidth<HTMLDivElement>();
  const { isPhone } = useViewport();

  return (
    <div className={`${styles.card} ${chromeStuck ? styles.cardActive : ""}`} contentEditable={false} {...BLOCK_CHROME} ref={cardRef}>
      <div className={styles.chrome}>
        <ViewTypeSwitcher current={declaredType} onChange={(t) => applySpec(specWithType(spec, t, table))} />
        <SourcePicker source={source} onPick={(next) => applySpec(specRemove(specSet(spec, "source", next), "columns"))} />
        {!editing && hasSettings && (
          <div className={styles.chromeCtl}>
            <button
              className={`${styles.chromeBtn} ${settingsOpen ? styles.chromeBtnOn : ""} ${!settingsOpen && shaped ? styles.chromeBtnShaped : ""}`}
              title={isChart ? "Chart settings" : isStats ? "Edit the tiles" : "Filter, sort, properties and search"}
              onClick={() => setSettingsOpen((o) => !o)}
            >
              <GearIcon size={13} />
            </button>
            {settingsOpen && isChart && (
              <ChartSettingsPanel
                value={chartOptions(spec)}
                fields={chartFields.names}
                onChange={(key, v) => applySpec(v ? specSet(spec, key, v) : specRemove(spec, key))}
              />
            )}
          </div>
        )}
        <button
          className={`${styles.editBtn} ${editing ? "" : styles.editBtnQuiet}`}
          title={editing ? "Close the YAML" : "Edit as YAML (advanced) — the gear edits it visually"}
          onClick={() => { setDraft(spec); setEditing((x) => !x); }}
        >
          {editing ? "Close" : "YAML"}
        </button>
      </div>

      {editing && (
        <div className={styles.editor}>
          <textarea
            className={styles.specInput}
            value={draft}
            spellCheck={false}
            rows={Math.max(4, draft.split("\n").length)}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className={styles.editActions}>
            <button className="btn btn-primary" onClick={() => { applySpec(draft); setEditing(false); }}>Save</button>
            <button className="btn btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}

      {!editing && settingsOpen && isStats && statEntries && (
        <StatsEditor
          entries={statEntries}
          defaultSource={source}
          onChange={(entries) => {
            setStatEntries(entries);
            const next = specReplaceKey(spec, "stats", statsBlock(entries));
            writtenSpec.current = next;
            applySpec(next);
          }}
        />
      )}

      {/* Per-type controls: table/board/calendar/gallery get the filter toolbar
          when the gear is on; a chart's settings are a panel under the gear. */}
      {!editing && isTracker && (
        <TrackerView
          spec={spec}
          source={source}
          onRangeChange={(r) => applySpec(specSet(spec, "range", r))}
          rangeMenu
          onLogChange={(l) => applySpec(specSet(spec, "log", l))}
        />
      )}
      {!editing && settingsOpen && !isChart && !isTracker && !isStats && !needsGroup && (
        <ViewToolbar
          spec={spec}
          fields={table?.allColumns ?? []}
          visibleColumns={table?.columns.map((c) => c.key).filter((k) => k !== "$body") ?? []}
          isBoard={isBoard}
          isTable={declaredType === "table"}
          onSpecChange={applySpec}
          search={search}
          onSearchChange={setSearch}
          searchRef={searchRef}
          compact={isPhone || (cardWidth > 0 && cardWidth < COMPACT_BELOW)}
          showColumns={showColumns}
          onColumnsShown={() => setShowColumns(false)}
        />
      )}

      {/* Friendly setup states replace cryptic spec errors. */}
      {!editing && needsGroup && (
        <BoardSetup table={table} onPick={(f) => applySpec(specSet(spec, "group", f))} />
      )}
      {!editing && needsChartFields && (
        <EmptyState size="block" icon={<ChartIcon size={18} />} title="Pick what to plot" hint="Name the X and Y fields in the chart's settings." action={{ label: "Chart settings", onClick: () => setSettingsOpen(true) }} />
      )}

      {!editing && error && (missingCollection(error)
        ? <MissingCollection name={missingCollection(error)!} />
        : <div className={styles.errorSoft}>{error}</div>)}

      {/* Keep the last-loaded data mounted across a refresh so add/remove/drag
          update in place instead of flashing a "Loading…" stub. */}
      {!editing && !error && isStats && (stats ? <StatsView stats={stats} entries={statEntries} source={source} /> : loading ? <div className={styles.stub}>Loading…</div> : null)}
      {!editing && !error && !needsGroup && !needsChartFields && !isTracker && !isStats && (isChart
        ? (chart
            ? (chart.points.length === 0
                ? <EmptyState size="block" icon={<ChartIcon size={18} />} title="No data points yet" hint="Rows with a value for the chart's fields show here." />
                : <MiniChart chart={chart} source={source} series={peek(spec, "series")} />)
            : loading ? <div className={styles.stub}>Loading…</div> : null)
        : (table && shown
            ? (table.rows.length === 0 && !isCalendar
                ? <EmptyView source={source} spec={spec} onChanged={reload} />
                : shown.rows.length === 0 && !isCalendar
                  ? <NoMatch query={search} onClear={() => setSearch("")} />
                : isBoard
                  ? <BoardView table={shown} spec={spec} source={source} onChanged={reload} />
                  : isCalendar
                    ? <CalendarView table={shown} spec={spec} source={source} onChanged={reload} onModeChange={(m) => applySpec(specSet(spec, "mode", m))} />
                    : isGallery
                      ? <GalleryView table={shown} spec={spec} source={source} onChanged={reload} />
                      : isList
                        ? <ListView table={shown} spec={spec} source={source} onChanged={reload} onFind={focusSearch} />
                      : isTimeline
                        ? <TimelineView table={shown} spec={spec} source={source} onStartChange={(f) => applySpec(specSet(spec, "start", f))} />
                        : <DataTable table={shown} spec={spec} source={source} onChanged={reload} onSpecChange={applySpec} onFind={focusSearch} gutter quiet
                            onShowColumns={() => { setSettingsOpen(true); setShowColumns(true); }} />)
            : loading ? <div className={styles.stub}>Loading…</div> : null))}
    </div>
  );
}

/** A view with no rows: "No milestones yet", or "No tasks match these
 *  filters" when its filter is what leaves it empty — one line in the
 *  rows' own words — and the first row offered right there ("add a row
 *  below" with nothing below to press is a dead end). */
export function EmptyView({ source, spec, onChanged }: { source: string; spec: string; onChanged: () => void }) {
  const hostTitle = useContext(NoteTitleContext);
  const canAdd = source.startsWith("collections/");
  const add = () =>
    commands.addRow(source, newRowId(), { title: "Untitled", created: today(), ...seedFromFilter(spec, hostTitle) })
      .then(onChanged).catch((e) => window.alert(String(e)));
  const collection = collectionKey(source);
  return (
    <EmptyState
      icon={<TableIcon size={15} />}
      title={emptyViewTitle(collection, filterNarrows(peek(spec, "filter"), hostTitle))}
      action={canAdd ? { label: <><PlusIcon size={13} />{newRowLabel(collection)}</>, onClick: add } : undefined}
    />
  );
}

/** A search that finds no rows: say what was searched, and the way back. */
export function NoMatch({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <EmptyState
      icon={<SearchIcon size={15} />}
      title={<>No rows match “{query.trim()}”</>}
      hint="Try fewer words, or another property's value."
      action={{ label: "Clear search", onClick: onClear }}
    />
  );
}

/** The collection named by a "Collection not found: x" error, else null. A
 *  pack's row template may embed another pack's collection that isn't here. */
export function missingCollection(err: string | null): string | null {
  const m = err?.match(/Collection not found:?\s*["'`]?([^"'`\s]+)/);
  return m ? m[1] : null;
}

/** Quiet stand-in for a view over a collection that isn't installed. */
export function MissingCollection({ name }: { name: string }) {
  return (
    <EmptyState
      icon={<DatabaseIcon size={15} />}
      title={<>Collection “{name}” is not installed here</>}
      hint="Install a pack that provides it, or remove this block."
    />
  );
}

export const cortexViewSpec = createReactBlockSpec(
  {
    type: "cortexView",
    propSchema: {
      spec: { default: "" },
      lang: { default: "cortex-view" },
    },
    content: "none",
  },
  {
    render: (props) => <CortexView block={props.block} editor={props.editor} />,
  },
)();

/** Editor schema = all default blocks + our in-memory view block. */

/** Slash-menu items that insert a starter data block at the cursor. */
export function cortexSlashItems(editor: any): DefaultReactSuggestionItem[] {
  const insert = (spec: string, lang: string) =>
    insertOrUpdateBlockForSlashMenu(editor, { type: "cortexView", props: { spec, lang } } as never);
  return [
    {
      title: "Data view",
      subtext: "Filtered table from a collection or CSV",
      aliases: ["table", "view", "data", "cortex"],
      group: "Data",
      onItemClick: () => insert(STARTER_VIEW_SPEC, "cortex-view"),
    },
    {
      title: "Board",
      subtext: "Group rows into columns by a field",
      aliases: ["board", "kanban", "group"],
      group: "Data",
      onItemClick: () => insert(STARTER_BOARD_SPEC, "cortex-view"),
    },
    {
      title: "Calendar",
      subtext: "Rows on a month, week or day grid by a date field",
      aliases: ["calendar", "month", "week", "day", "schedule", "date"],
      group: "Data",
      onItemClick: () => insert(STARTER_CALENDAR_SPEC, "cortex-view"),
    },
    {
      title: "Gallery",
      subtext: "Cards with cover images from a collection",
      aliases: ["gallery", "cards", "grid", "cover"],
      group: "Data",
      onItemClick: () => insert(STARTER_GALLERY_SPEC, "cortex-view"),
    },
    {
      title: "List",
      subtext: "One line per row: title and a few properties",
      aliases: ["list", "rows", "compact"],
      group: "Data",
      onItemClick: () => insert(STARTER_LIST_SPEC, "cortex-view"),
    },
    {
      title: "Chart",
      subtext: "Line or bar chart from a CSV",
      aliases: ["chart", "graph", "plot"],
      group: "Data",
      onItemClick: () => insert(STARTER_CHART_SPEC, "cortex-chart"),
    },
    {
      title: "Tracker",
      subtext: "Habits × days with streaks, from a collection and its daily log",
      aliases: ["tracker", "habit", "habits", "streak", "heatmap"],
      group: "Data",
      onItemClick: () => insert(STARTER_TRACKER_SPEC, "cortex-view"),
    },
    {
      title: "Timeline",
      subtext: "Bars from a start date to an end date on a week axis",
      aliases: ["timeline", "gantt", "roadmap", "schedule"],
      group: "Data",
      onItemClick: () => insert(STARTER_TIMELINE_SPEC, "cortex-view"),
    },
  ];
}

// ── Boundary translation (block-level, deterministic) ─────────────────────────

function inlineText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : ""))
    .join("");
}

/** Markdown → blocks: turn `cortex-view`/`cortex-chart` code blocks into live view blocks. */
export function inflateViewBlocks(blocks: any[]): any[] {
  return blocks.map((b) => {
    if (b?.type === "codeBlock" && VIEW_LANGUAGES.includes(b?.props?.language)) {
      return {
        type: "cortexView",
        props: { spec: inlineText(b.content), lang: b.props.language },
      };
    }
    if (Array.isArray(b?.children) && b.children.length) {
      return { ...b, children: inflateViewBlocks(b.children) };
    }
    return b;
  });
}

/** Blocks → markdown: collapse live view blocks back to standard code fences. */
export function flattenViewBlocks(blocks: any[]): any[] {
  // A fence cannot hold children: blocks nested under a view (Tab in the
  // editor) are hoisted after it rather than lost on save.
  return blocks.flatMap((b) => {
    if (b?.type === "cortexView") {
      const fence = {
        type: "codeBlock",
        props: { language: String(b.props?.lang ?? "cortex-view") },
        content: [{ type: "text", text: String(b.props?.spec ?? ""), styles: {} }],
      };
      return [fence, ...flattenViewBlocks(Array.isArray(b.children) ? b.children : [])];
    }
    if (Array.isArray(b?.children) && b.children.length) {
      return [{ ...b, children: flattenViewBlocks(b.children) }];
    }
    return [b];
  });
}

export const SAMPLE_VIEW_SPEC = `source: collections/books
type: table
filter: status == 'reading'
columns: [title, author, rating]`;
