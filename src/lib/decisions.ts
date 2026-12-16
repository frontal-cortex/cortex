// User-authored decisions. Records live in the signed-in profile on the host,
// one JSON string per key of the organizer's `decisions` map, so two devices
// merge per decision. Linked records are readable only while every note they
// refer to is in the organizer's current scope.
import { day } from "./brief.ts";
import type { Candidate, Capture, Source } from "./organize.ts";

export type Result = "helped" | "not" | "unknown";
export type EntryKind =
  Result | "upheld" | "postponed" | "ended" | "used" | "unlinked" | "stopped" | "reinstated" | "kept";
export interface Entry {
  date: string;
  kind: EntryKind;
  note: string;
}
export interface Decision {
  id: string;
  title: string;
  reason: string;
  expected: string;
  baseline: string;
  created: string;
  review: string | null;
  remind?: boolean;
  showToday?: boolean;
  source: string | null;
  project: string | null;
  tags: string[];
  status: "active" | "superseded" | "stopped";
  previous: string | null;
  relation: "revises" | "replaces" | null;
  history: Entry[];
  unlinked: string[];
  experiment: boolean;
  offer: "" | "tried" | "declined";
}
export type Store = Record<string, string>;
export type Draft = Pick<
  Decision,
  | "id"
  | "title"
  | "reason"
  | "expected"
  | "baseline"
  | "review"
  | "remind"
  | "showToday"
  | "source"
  | "project"
  | "tags"
  | "previous"
  | "relation"
  | "experiment"
> & { base: string | null };
export type Outcome = { store: Store } | { error: string };

export const PREFIX = "decision/";
export const CONSENT = PREFIX + "consent";
export const PATTERNS = PREFIX + "patterns";
const ITEM = PREFIX + "item/";
const WEEK = PREFIX + "week/";
export const itemKey = (id: string) => ITEM + id;
const LIMITS = { title: 200, reason: 2000, expected: 2000, baseline: 2000 };
// The host rejects a section above 2 MB, and a rejected change is dropped.
const MAX_BYTES = 1_500_000;

const results = ["helped", "not", "unknown"];
const kinds = [
  ...results,
  "upheld",
  "postponed",
  "ended",
  "used",
  "unlinked",
  "stopped",
  "reinstated",
  "kept",
];
export function validDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\d$/.test(v)) return false;
  const d = new Date(v + "T12:00:00");
  return !Number.isNaN(d.getTime()) && day(d) === v;
}
const addDays = (at: string, n: number) => day(new Date(at + "T12:00:00"), n);
const elapsed = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
export const week = (at: string) => {
  const d = new Date(at + "T12:00:00");
  return day(d, -((d.getDay() + 6) % 7));
};
export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
export const cleanTags = (text: string) => [
  ...new Set(
    text
      .split(",")
      .map((t) => t.trim().replace(/^#/, "").toLowerCase())
      .filter(Boolean),
  ),
];

export function decode(raw: string, id: string): Decision | null {
  try {
    const d = JSON.parse(raw);
    const text = (v: unknown) => typeof v === "string";
    const ref = (v: unknown) => v === null || (typeof v === "string" && v !== "");
    const list = (v: unknown) => Array.isArray(v) && v.every(text);
    const ok =
      d &&
      d.id === id &&
      [d.title, d.reason, d.expected, d.baseline].every(text) &&
      d.title.trim() &&
      validDay(d.created) &&
      (d.showToday === undefined || typeof d.showToday === "boolean") &&
      (d.remind === undefined || typeof d.remind === "boolean") &&
      (d.review === null || validDay(d.review)) &&
      [d.source, d.project, d.previous].every(ref) &&
      d.previous !== id &&
      [null, "revises", "replaces"].includes(d.relation) &&
      ["active", "superseded", "stopped"].includes(d.status) &&
      ["", "tried", "declined"].includes(d.offer) &&
      typeof d.experiment === "boolean" &&
      list(d.tags) &&
      list(d.unlinked) &&
      Array.isArray(d.history) &&
      d.history.every((e: Entry) => e && validDay(e.date) && kinds.includes(e.kind) && text(e.note));
    return ok ? d : null;
  } catch {
    return null;
  }
}
export function load(store: Store) {
  const all: Decision[] = [];
  const damaged: string[] = [];
  for (const [key, raw] of Object.entries(store)) {
    if (!key.startsWith(ITEM)) continue;
    const d = decode(raw, key.slice(ITEM.length));
    if (d) all.push(d);
    else damaged.push(key);
  }
  all.sort((a, b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id));
  return { all, damaged };
}
export const consented = (store: Store) => validDay(store[CONSENT]);

// No source list means access is unknown, which withholds linked records.
/** Restore an export into an empty profile without transferring notification consent. */
export function restoreRecords(
  store: Store,
  rows: unknown,
  sources?: Source[],
  keepUnavailable = false,
): Outcome {
  if (
    !consented(store) ||
    Object.keys(store).some((k) => k.startsWith(ITEM) || k.startsWith(PREFIX + "conflict/"))
  )
    return { error: "Restore requires an empty decision history with decisions turned on." };
  if (!Array.isArray(rows) || !rows.length) return { error: "Choose a decision export." };
  const next = { ...store };
  const parents = new Map<string, string | null>();
  for (const row of rows) {
    const id = row?.id;
    const d = typeof id === "string" && /^[a-f0-9]{32}$/.test(id) && decode(JSON.stringify(row), id);
    if (!d || parents.has(id) || (d.previous && !/^[a-f0-9]{32}$/.test(d.previous)))
      return { error: "Invalid or duplicate decision. No changes made." };
    if (!keepUnavailable && !accessible(d, sources))
      return { error: "A linked note is unavailable. Check Organizer access and the vault first." };
    parents.set(id, d.previous);
    next[itemKey(id)] = JSON.stringify({ ...d, showToday: d.showToday ?? !!d.remind, remind: false });
  }
  const done = new Set<string>();
  for (const id of parents.keys()) {
    const seen = new Set<string>();
    for (let k: string | null | undefined = id; k && !done.has(k); k = parents.get(k)) {
      if (seen.has(k)) return { error: "Invalid decision chain." };
      seen.add(k);
    }
    for (const k of seen) done.add(k);
  }
  return fit(next);
}

export function accessible(d: Pick<Decision, "source" | "project">, sources?: Source[]) {
  return [d.source, d.project].every((path) => !path || !!sources?.some((s) => s.path === path));
}

// Records from two devices can both follow the same decision. A stopped one
// no longer competes. Withheld successors count, so stale advice never returns.
const following = (id: string, all: Decision[]) =>
  all.filter((d) => d.previous === id && d.status !== "stopped");
export function conflict(d: Decision, all: Decision[]) {
  if (following(d.id, all).length) return true;
  const seen = new Set<string>();
  for (let at: Decision | undefined = d; at?.previous && !seen.has(at.id);) {
    seen.add(at.id);
    const previous: string = at.previous;
    if (following(previous, all).length > 1) return true;
    at = all.find((x) => x.id === previous);
  }
  return false;
}
export const pausedExperiment = (d: Decision, today: string) =>
  d.experiment &&
  d.status === "active" &&
  elapsed(d.created, today) >= 30 &&
  !d.history.some((e) => e.kind === "kept");
const current = (d: Decision, all: Decision[], today: string) =>
  d.status === "active" && !conflict(d, all) && !pausedExperiment(d, today);

export function due(all: Decision[], sources: Source[] | undefined, today: string) {
  return all
    .filter(
      (d) =>
        d.review && d.review <= today && accessible(d, sources) && d.status === "active" && !conflict(d, all),
    )
    .sort((a, b) => a.review!.localeCompare(b.review!) || a.id.localeCompare(b.id));
}

/** Only user-requested reviews enter Today. After an answer, leave the
 * rest in Browse until tomorrow. Never expose an unresolved sync conflict. */
export function dailyReview(
  store: Store,
  sources: Source[] | undefined,
  today: string,
  muted: string[] = [],
  sent: Record<string, string> = {},
) {
  if (!consented(store)) return;
  const { all } = load(store);
  if (
    all.some(
      (d) =>
        (d.showToday ?? d.remind) &&
        d.history.some(
          (e) =>
            e.date === today && ["helped", "not", "unknown", "postponed", "ended", "upheld"].includes(e.kind),
        ),
    )
  )
    return;
  const conflicts = Object.keys(store).filter((k) => k.startsWith(PREFIX + "conflict/"));
  const candidates = due(all, sources, today)
    .reverse()
    .filter(
      (d) =>
        (d.showToday ?? d.remind) && !conflicts.some((k) => k.startsWith(PREFIX + "conflict/" + d.id + "/")),
    );
  const alerts = candidates.filter(
    (d) =>
      d.remind &&
      d.review! >= addDays(today, -7) &&
      ![d.source, d.project].some((path) => path && muted.some((folder) => path.startsWith(folder))),
  );
  const when = (d: Decision) => sent["review:" + d.id + ":" + d.review];
  return alerts.find((d) => when(d) === today) ?? alerts.find((d) => !when(d)) ?? candidates[0];
}

function projectPath(name: string, sources: Source[]) {
  const key = name
    .trim()
    .replace(/^\[\[|\]\]$/g, "")
    .split("|")[0]
    .toLowerCase();
  if (!key) return null;
  const named = sources.filter((s) => {
    const path = s.path.toLowerCase().replace(/\.md$/, "");
    return (
      ["project", "goal"].includes(s.kind) &&
      [path, path + ".md", path.split("/").pop(), s.title.toLowerCase()].includes(key)
    );
  });
  return named.length === 1 ? named[0].path : null;
}
/** Explicit links first. Otherwise one best shared project/tag match, never a tie. */
export function recall(
  all: Decision[],
  sources: Source[] | undefined,
  path: string,
  paused: string[],
  today: string,
) {
  const note = sources?.find((s) => s.path === path);
  if (!sources || !note) return { direct: [], inferred: null, tied: 0 };
  const project = ["project", "goal"].includes(note.kind) ? path : projectPath(note.project, sources);
  if (paused.includes(path) || (project && paused.includes(project)))
    return { direct: [], inferred: null, tied: 0 };
  const open = all.filter(
    (d) =>
      accessible(d, sources) &&
      current(d, all, today) &&
      !d.unlinked.includes(path) &&
      !(d.project && paused.includes(d.project)),
  );
  const direct = open.filter((d) => d.source === path);
  if (direct.length) return { direct, inferred: null, tied: 0 };
  const tags = cleanTags(note.tags.join(","));
  const scored = open
    .map((d) => ({
      d,
      score: +(!!project && d.project === project) + d.tags.filter((t) => tags.includes(t)).length,
    }))
    .filter((x) => x.score > 0);
  const best = Math.max(0, ...scored.map((x) => x.score));
  const top = scored.filter((x) => x.score === best);
  return {
    direct,
    inferred: top.length === 1 ? top[0].d : null,
    tied: top.length > 1 ? top.length : 0,
    alternatives: top.length > 1 ? top.map((x) => x.d) : [],
  };
}

/** Dates this follow-up was put off since it last got an answer. */
export function deferrals(d: Decision) {
  const last = d.history
    .map((e) => ["helped", "not", "upheld", "reinstated"].includes(e.kind))
    .lastIndexOf(true);
  return d.history
    .slice(last + 1)
    .filter((e) => e.kind === "postponed" || e.kind === "unknown")
    .map((e) => e.date);
}
/** At most one, only after four weeks of separately enabled detection. */
export function adjustment(all: Decision[], sources: Source[] | undefined, store: Store, today: string) {
  const seen = all.filter((d) => accessible(d, sources) && !conflict(d, all));
  const expired = seen
    .filter(
      (d) =>
        pausedExperiment(d, today) &&
        !store[PREFIX + "asked/" + d.id] &&
        !d.history.some((e) => ["helped", "not", "ended", "upheld"].includes(e.kind)),
    )
    .sort((a, b) => a.created.localeCompare(b.created))[0];
  if (expired) return expired;
  const since = store[PATTERNS];
  if (!validDay(since) || elapsed(since, today) < 28) return null;
  return (
    seen
      .filter((d) => current(d, all, today) && !d.offer && deferrals(d).length >= 3)
      .sort((a, b) => deferrals(b).length - deferrals(a).length || a.created.localeCompare(b.created))[0] ??
    null
  );
}
/** One open undated commitment at least two weeks old, oldest first. */
export function staleCommitment(loops: Capture[], hidden: Store, today: string) {
  let found: { item: Candidate; capture: Capture } | null = null;
  for (const capture of loops) {
    if (!capture.date || elapsed(capture.date, today) < 14) continue;
    for (const item of capture.candidates)
      if (
        !item.due &&
        item.state !== "resolved" &&
        ["task", "promise", "waiting", "revisit"].includes(item.kind) &&
        (!hidden[item.id] || hidden[item.id] <= today) &&
        (!found || capture.date < found.capture.date!)
      )
        found = { item, capture };
  }
  return found;
}

export function lastResult(d: Decision): Entry | null {
  return d.history.filter((e) => results.includes(e.kind)).pop() ?? null;
}
/** Observed result → later decision → its own result. Nothing is inferred from volume. */
export function growth(all: Decision[], sources: Source[] | undefined) {
  const seen = all.filter((d) => accessible(d, sources));
  const chains = seen.flatMap((to) => {
    const from = seen.find((d) => d.id === to.previous);
    const evidence = from?.history
      .filter((e) => (e.kind === "helped" || e.kind === "not") && e.date <= to.created)
      .pop();
    return from && evidence ? [{ from, evidence, to, result: lastResult(to) }] : [];
  });
  const count = (kind: EntryKind) =>
    seen.reduce((n, d) => n + d.history.filter((e) => e.kind === kind).length, 0);
  return {
    chains,
    improved: chains.filter((c) => c.result?.kind === "helped").length,
    judged: chains.filter((c) => c.result && c.result.kind !== "unknown").length,
    used: count("used"),
    incorrect: count("unlinked"),
  };
}

export interface Cost {
  prompts: number;
  answered: number;
  seconds: number;
}
export function weekCost(store: Store, at: string): Cost | null {
  try {
    const c = JSON.parse(store[WEEK + week(at)] ?? "null");
    return c && [c.prompts, c.answered, c.seconds].every((n) => Number.isInteger(n) && n >= 0) ? c : null;
  } catch {
    return null;
  }
}
export function finishWeek(store: Store, today: string, cost: Cost): Store {
  const oldest = WEEK + week(addDays(today, -84));
  return {
    ...Object.fromEntries(Object.entries(store).filter(([k]) => !k.startsWith(WEEK) || k >= oldest)),
    [WEEK + week(today)]: JSON.stringify(cost),
  };
}
export function costs(store: Store, today: string) {
  const total = { prompts: 0, answered: 0, seconds: 0 };
  for (let i = 0; i < 4; i++) {
    const c = weekCost(store, addDays(today, -7 * i));
    if (c) for (const k of ["prompts", "answered", "seconds"] as const) total[k] += c[k];
  }
  return total;
}

export function blank(today: string, fields: Partial<Draft> = {}): Draft {
  return {
    id: newId(),
    base: null,
    title: "",
    reason: "",
    expected: "",
    baseline: "",
    review: addDays(today, 7),
    showToday: true,
    source: null,
    project: null,
    tags: [],
    previous: null,
    relation: null,
    experiment: false,
    ...fields,
  };
}
/** Past observations are evidence, including failures the user stopped. */
export function priorResults(d: Draft, all: Decision[], sources: Source[] | undefined, paused: string[]) {
  if (
    d.previous ||
    d.base ||
    !accessible(d, sources) ||
    [d.source, d.project].some((path) => path && paused.includes(path))
  )
    return [];
  const exact = (x: Decision) => x.title.trim().toLowerCase() === d.title.trim().toLowerCase();
  return all
    .filter(
      (x) =>
        accessible(x, sources) &&
        lastResult(x) &&
        !conflict(x, all) &&
        ![x.source, x.project].some((path) => path && paused.includes(path)) &&
        !(d.source && x.unlinked.includes(d.source)) &&
        (exact(x) ||
          (d.source && x.source === d.source) ||
          (d.project && d.project === x.project) ||
          d.tags.some((tag) => x.tags.some((t) => t.toLowerCase() === tag.toLowerCase()))),
    )
    .sort(
      (a, b) => Number(exact(b)) - Number(exact(a)) || lastResult(b)!.date.localeCompare(lastResult(a)!.date),
    )
    .slice(0, 3);
}

export function successor(d: Decision, relation: "revises" | "replaces", today: string): Draft {
  const result = lastResult(d);
  return blank(today, {
    title: relation === "revises" ? d.title : "",
    reason: relation === "revises" ? d.reason : "",
    expected: d.expected,
    // The next result is judged against what was last observed.
    baseline: result?.note || d.baseline,
    source: d.source,
    project: d.project,
    tags: d.tags,
    previous: d.id,
    relation,
  });
}
export function editDraft(d: Decision, store: Store): Draft {
  const {
    id,
    title,
    reason,
    expected,
    baseline,
    review,
    remind,
    showToday,
    source,
    project,
    tags,
    previous,
    relation,
    experiment,
  } = d;
  return {
    id,
    title,
    reason,
    expected,
    baseline,
    review,
    remind,
    showToday,
    source,
    project,
    tags,
    previous,
    relation,
    experiment,
    base: store[itemKey(id)],
  };
}

const fit = (store: Store): Outcome =>
  new TextEncoder().encode(JSON.stringify(store)).length > MAX_BYTES
    ? { error: "Decision storage is full. Export and forget older decisions first." }
    : { store };

export function commit(store: Store, draft: Draft, sources: Source[] | undefined, today: string): Outcome {
  if (!consented(store)) return { error: "Turn on decisions before saving." };
  const title = draft.title.trim();
  if (!title) return { error: "Write the decision first." };
  for (const [field, max] of Object.entries(LIMITS))
    if (draft[field as keyof typeof LIMITS].length > max)
      return { error: `Shorten the ${field} to ${max} characters.` };
  if (draft.review !== null && !validDay(draft.review)) return { error: "Choose a valid review date." };
  if (!accessible(draft, sources))
    return {
      error: "A linked note is unavailable or excluded. Remove the link or try again when it returns.",
    };
  const key = itemKey(draft.id);
  const raw = store[key];
  if (draft.base === null && raw !== undefined) return { store }; // A retry after a successful save.
  if (draft.base !== null && raw !== draft.base)
    return { error: "This decision changed elsewhere. Discard this edit and open the current version." };
  const old = raw === undefined ? null : decode(raw, draft.id);
  if (draft.base !== null && !old) return { error: "This decision can no longer be read." };
  const { base: _, ...fields } = draft;
  const next: Store = { ...store };
  if (!old && draft.previous) {
    const { all } = load(store);
    const from = all.find((d) => d.id === draft.previous);
    if (!from || from.status !== "active" || following(from.id, all).length)
      return { error: "The earlier decision already changed. Review its current version first." };
    if (!accessible(from, sources))
      return { error: "The earlier decision’s note is unavailable or excluded." };
    next[itemKey(from.id)] = JSON.stringify({ ...from, status: "superseded", review: null });
  }
  next[key] = JSON.stringify({
    ...(old ?? { created: today, status: "active", history: [], unlinked: [], offer: "" }),
    ...fields,
    title,
    tags: cleanTags(draft.tags.join(",")),
  });
  return fit(next);
}

export type Step =
  | { kind: Result | "upheld" | "ended" | "stopped" | "reinstated"; note?: string; revisit?: boolean }
  | { kind: "used" | "kept"; note: string }
  | { kind: "postponed"; until: string }
  | { kind: "unlinked"; path: string }
  | { kind: "offer"; answer: "tried" | "declined" }
  | { kind: "relink"; path: string };
export function advance(
  store: Store,
  id: string,
  step: Step,
  sources: Source[] | undefined,
  today: string,
): Outcome {
  const { all } = load(store);
  const d = all.find((x) => x.id === id);
  if (!consented(store) || !d) return { error: "This decision is no longer available." };
  const next = structuredClone(d);
  if (step.kind === "relink") {
    if (!sources?.some((s) => s.path === step.path)) return { error: "Choose an available note." };
    // Replace only what is missing. A revoked project is dropped, not guessed.
    if (!accessible({ source: d.source, project: null }, sources)) next.source = step.path;
    if (!accessible({ source: null, project: d.project }, sources)) next.project = null;
    next.source ??= step.path;
    return fit({ ...store, [itemKey(id)]: JSON.stringify(next) });
  }
  if (!accessible(d, sources)) return { error: "A linked note is unavailable or excluded." };
  if (d.status !== "active" && step.kind !== "reinstated")
    return { error: "This decision already changed. Review its current version." };
  let note = ("note" in step && step.note?.trim().slice(0, 2000)) || "";
  switch (step.kind) {
    case "offer":
      next.offer = step.answer;
      return fit({ ...store, [itemKey(id)]: JSON.stringify(next) });
    case "helped":
    case "not":
    case "ended":
      next.review = step.revisit && step.kind !== "ended" ? addDays(today, 90) : null;
      break;
    case "unknown":
      next.review = addDays(today, 7);
      break;
    case "upheld":
      if (next.review && next.review <= today) next.review = null;
      break;
    case "postponed":
      if (!validDay(step.until) || step.until <= today) return { error: "Choose a later date." };
      next.review = step.until;
      // Planning ahead is not a deferral. Only a review already due counts.
      if (!d.review || d.review > today) return fit({ ...store, [itemKey(id)]: JSON.stringify(next) });
      break;
    case "unlinked":
      next.unlinked = [...new Set([...next.unlinked, step.path])];
      break;
    case "kept":
      if (!note) return { error: "Name one useful change to keep this experiment." };
      break;
    case "stopped":
      next.status = "stopped";
      next.review = null;
      break;
    case "reinstated":
      if (d.status === "active") return { store };
      if (following(id, all).length) return { error: "A later decision is still current. Stop it first." };
      next.status = "active";
      if (
        conflict(
          next,
          all.map((x) => (x.id === id ? next : x)),
        )
      )
        return { error: "Another decision now follows the same one. Stop it first." };
      break;
  }
  next.history = [...next.history, { date: today, kind: step.kind, note }];
  // Only routine use events rotate. Outcomes and deliberate choices survive.
  let routine = 0;
  next.history = next.history
    .reverse()
    .filter((e) => e.kind !== "used" || ++routine <= 200)
    .reverse();
  return fit({ ...store, [itemKey(id)]: JSON.stringify(next) });
}
export function alternatives(store: Store, sources?: Source[]) {
  return Object.entries(store).flatMap(([key, raw]) => {
    if (!key.startsWith(PREFIX + "conflict/")) return [];
    const id = key.split("/")[2];
    const other = decode(raw, id);
    const saved = decode(store[itemKey(id)], id);
    return other && saved && accessible(other, sources) && accessible(saved, sources)
      ? [{ key, other, saved }]
      : [];
  });
}
export function forget(store: Store, id: string): Store {
  const next = { ...store };
  delete next[itemKey(id)];
  delete next[PREFIX + "asked/" + id];
  for (const key of Object.keys(next)) if (key.startsWith(PREFIX + "conflict/" + id + "/")) delete next[key];
  return next;
}
export const forgetAll = (store: Store): Store =>
  Object.fromEntries(Object.entries(store).filter(([key]) => !key.startsWith(PREFIX)));

export type Change = [key: string, before: string | undefined, after: string | undefined][];
export const diff = (before: Store, after: Store): Change =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => k.startsWith(PREFIX) && before[k] !== after[k])
    .map((k) => [k, before[k], after[k]]);
/** Undo only if nothing touched the same records since, here or on another device. */
export function undo(store: Store, change: Change): Outcome {
  if (change.some(([key, , after]) => store[key] !== after))
    return { error: "Newer changes exist, so this can’t be undone." };
  const next = { ...store };
  for (const [key, before] of change) {
    if (before === undefined) delete next[key];
    else next[key] = before;
  }
  return { store: next };
}
