// Project-scoped learning for the organizer. Everything here is a pure function
// over the personal profile, so a replay can run it without a host.
//
// The host accepts a fixed set of preference fields and merges string maps key
// by key. Learning therefore lives in `learning` under a reserved prefix, one key
// per event. Retries, restarts and a second device write the same key again and
// cannot count twice. Entries hold paths, ids and field values, never excerpts.
import type { Action, Candidate, Finding, Profile, Receipt, Source } from "./organize.ts";
import { day } from "./brief.ts";

export const PREFIX = "@learn/";
const DAY = 86400000;
const REPEAT = 3;
const HALF_LIFE = 30;
const UNUSED = 90;
const RETAIN = 180;
const MAX_OUTCOMES = 400;
const FOLLOW_UP = ["task", "waiting", "promise", "revisit"];

export type Field = "kind" | "person" | "folder";
export const fieldNames: Record<Field, string> = { kind: "type", person: "person", folder: "folder" };

/** What was suggested and what the user applied, for the fields that can become a default. */
export interface Observation {
  item: string;
  kind: string;
  project: string;
  fields: Partial<Record<Field, [string, string]>>;
}
export interface Outcome extends Observation {
  key: string;
  tip: string;
  state: "pending" | "applied" | "undone";
  at: number;
}
export interface Default {
  key: string;
  project: string;
  field: Field;
  from: string;
  to: string;
  at: number;
  state: "on" | "off" | "paused";
}
export type DefaultStatus = "active" | "declined" | "contrary" | "unused";
export interface Pattern {
  project: string;
  field: Field;
  from: string;
  to: string;
  count: number;
}
export interface Focus {
  project: string;
  at: number;
  until: string | null;
}
export type Why = "blocked" | "big" | "low" | "other";
export interface Trial {
  thread?: string;
  key: string;
  state: "active" | "kept" | "stopped" | "declined";
  text: string;
  at: number;
  until: string;
  path?: string;
  why?: Why;
  reviews?: { date: string; result: "helped" | "no" | "unknown"; note: string }[];
  result?: "helped" | "no" | "unknown";
  note?: string;
}
export interface Deferral {
  thread: string;
  tip: string;
  key: string;
  path: string;
  at: number;
}
export interface Less {
  key: string;
  kind: string;
  project: string;
  at: number;
}
export interface Learned {
  off: boolean;
  patterns: number | null; // when private pattern detection was enabled
  quiet: string; // no offers before this day
  focus: Focus | null;
  outcomes: Outcome[];
  defaults: Default[];
  less: Less[];
  deferrals: Deferral[];
  trials: Trial[];
}

const id = (kind: string, ...parts: string[]) => PREFIX + kind + "/" + JSON.stringify(parts);
const parts = (key: string): string[] => JSON.parse(key.slice(key.indexOf("/", PREFIX.length) + 1));
const isText = (v: unknown): v is string => typeof v === "string";

// Profiles are replaced, never mutated, so the parsed form can follow the map.
const cache = new WeakMap<object, Learned>();
export function learned(p: Profile): Learned {
  const known = cache.get(p.learning);
  if (known) return known;
  const out: Learned = {
    off: false,
    patterns: null,
    quiet: "",
    focus: null,
    outcomes: [],
    defaults: [],
    less: [],
    deferrals: [],
    trials: [],
  };
  for (const [key, raw] of Object.entries(p.learning)) {
    if (!key.startsWith(PREFIX)) continue;
    try {
      const v = JSON.parse(raw);
      if (key === PREFIX + "off") out.off = true;
      else if (key === PREFIX + "patterns") out.patterns = Number(v) || null;
      else if (key === PREFIX + "quiet") out.quiet = String(v);
      else if (key === PREFIX + "focus") {
        if (isText(v.project)) out.focus = v;
      } else {
        const [type] = key.slice(PREFIX.length).split("/", 1);
        const k = parts(key);
        if (type === "outcome")
          out.outcomes.push({ ...v, key, tip: k[0], item: k[1], fields: v.fields ?? {} });
        else if (type === "default")
          out.defaults.push({ ...v, key, project: k[0], field: k[1] as Field, from: k[2] });
        else if (type === "less") out.less.push({ key, kind: k[0], project: k[1], at: v });
        else if (type === "defer")
          out.deferrals.push({ key, path: k[0], at: v, thread: k[2] ?? "", tip: k[3] ?? "" });
        else if (type === "trial") out.trials.push({ ...v, key });
      }
    } catch {
      // A damaged entry is no evidence.
    }
  }
  out.outcomes.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  cache.set(p.learning, out);
  return out;
}
function put(p: Profile, entries: Record<string, unknown>): Profile {
  const hidden = { ...p.learning };
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) delete hidden[key];
    else hidden[key] = JSON.stringify(value);
  }
  return { ...p, learning: hidden };
}
const bare = <T extends object>(value: T, ...drop: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== "key" && !drop.includes(k)));

// Scope

/** Resolve a note to one project. Two projects with the same name resolve to none. */
export function projects(sources: Source[]) {
  const byPath = new Map(sources.map((s) => [s.path, s]));
  const names = new Map<string, string[]>();
  for (const s of sources)
    if (s.kind === "project" || s.kind === "goal") {
      const name = s.title.trim().toLowerCase();
      names.set(name, [...(names.get(name) ?? []), s.path]);
    }
  return (path: string): string => {
    const s = byPath.get(path);
    if (!s) return "";
    if (s.kind === "project" || s.kind === "goal") return s.path;
    const link = (s.project ?? "")
      .trim()
      .replace(/^\[\[|\]\]$/g, "")
      .split("|")[0]
      .trim();
    const target = byPath.get(link) ?? byPath.get(link + ".md");
    if (target) return target.kind === "project" || target.kind === "goal" ? target.path : "";
    const matches = names.get(link.toLowerCase()) ?? [];
    return matches.length === 1 ? matches[0] : "";
  };
}

// Defaults

const context = (field: Field, base: Action) => (field === "folder" ? "*" : ((base[field] as string) ?? ""));
function fieldsFor(item: Candidate, kind: string): Field[] {
  const fields: Field[] = ["kind"];
  // Two people matched the name. A habit must not settle who was meant.
  if (item.people.length < 2) fields.push("person");
  if (!FOLLOW_UP.includes(kind)) fields.push("folder");
  return fields;
}
export function observe(item: Candidate, base: Action, final: Action): Observation {
  const fields: Observation["fields"] = {};
  if (final.project)
    for (const f of fieldsFor(item, final.kind))
      fields[f] = [(base[f] as string) ?? "", (final[f] as string) ?? ""];
  return { item: item.id, kind: item.kind, project: final.project ?? "", fields };
}
const matching = (l: Learned, project: string, field: Field, from: string) =>
  l.outcomes.filter((o) => {
    const pair = o.fields[field];
    return o.state === "applied" && o.project === project && pair && (field === "folder" || pair[0] === from);
  });

export function status(p: Profile, d: Default, now = new Date()): DefaultStatus {
  if (d.state === "off") return "declined";
  if (d.state === "paused") return "contrary";
  let contrary = 0;
  let used = d.at;
  for (const o of matching(learned(p), d.project, d.field, d.from)) {
    if (o.at <= d.at) continue;
    if (o.fields[d.field]![1] === d.to) used = Math.max(used, o.at);
    else contrary++;
  }
  if (contrary >= 2) return "contrary";
  return now.getTime() - used >= UNUSED * DAY ? "unused" : "active";
}
export function prefill(
  p: Profile,
  item: Candidate,
  base: Action,
  project: string,
  sources: Source[],
  now = new Date(),
): Partial<Record<Field, string>> {
  const l = learned(p);
  const out: Partial<Record<Field, string>> = {};
  if (l.off || !project) return out;
  const pick = (field: Field) => {
    const d = l.defaults.find(
      (d) => d.project === project && d.field === field && d.from === context(field, base),
    );
    if (!d || status(p, d, now) !== "active") return;
    if (field === "person" && !sources.some((s) => s.path === d.to)) return;
    if (d.to !== base[field]) out[field] = d.to;
  };
  pick("kind");
  for (const f of fieldsFor(item, out.kind ?? base.kind)) if (f !== "kind") pick(f);
  return out;
}
export function remember(
  p: Profile,
  project: string,
  field: Field,
  from: string,
  to: string,
  now = new Date(),
): Profile {
  if (!project || !to) return p;
  return put(p, { [id("default", project, field, from)]: { to, at: now.getTime(), state: "on" } });
}
export function decline(p: Profile, o: Pattern, now = new Date()): Profile {
  return put(p, {
    [id("default", o.project, o.field, o.from)]: { to: o.to, at: now.getTime(), state: "off" },
  });
}
/** Corrections the user made by hand that could be remembered now. */
export function rememberable(p: Profile, item: Candidate, base: Action, final: Action, now = new Date()) {
  const l = learned(p);
  const project = final.project;
  if (l.off || !project) return [];
  return fieldsFor(item, final.kind).flatMap((field) => {
    const to = (final[field] as string) ?? "";
    const from = context(field, base);
    const d = l.defaults.find((d) => d.project === project && d.field === field && d.from === from);
    if (!to || to === base[field] || (d?.to === to && status(p, d, now) === "active")) return [];
    return [{ project, field, from, to }];
  });
}
/** The last three applied items agree on one change to one field in one project. */
export function repeated(p: Profile, now = new Date()): Pattern[] {
  const l = learned(p);
  if (l.off) return [];
  const focus = activeFocus(p, now);
  const seen = new Set<string>();
  const out: Pattern[] = [];
  for (const o of [...l.outcomes].reverse()) {
    if (o.state !== "applied" || !o.project || (focus && o.project !== focus.project)) continue;
    for (const [name, [base, to]] of Object.entries(o.fields)) {
      const field = name as Field;
      const from = field === "folder" ? "*" : base;
      const key = id("default", o.project, field, from);
      if (seen.has(key)) continue;
      seen.add(key);
      const d = l.defaults.find((d) => d.key === key);
      if (d && (d.state === "off" || d.to === to || status(p, d, now) === "active")) continue;
      const items = new Map(
        matching(l, o.project, field, from).map((o) => [o.item, o.fields[field]!] as const),
      );
      const run = [...items.values()].reverse();
      let count = 0;
      while (run[count] && run[count][1] === to && run[count][0] !== to) count++;
      if (to && count >= REPEAT) out.push({ project: o.project, field, from, to, count });
    }
  }
  return out;
}
/** Forgetting removes the evidence too, or the same offer would return at once. */
export function forgetDefault(p: Profile, d: Pick<Default, "project" | "field" | "from">): Profile {
  const l = learned(p);
  const entries: Record<string, unknown> = { [id("default", d.project, d.field, d.from)]: undefined };
  for (const o of matching(l, d.project, d.field, d.from)) {
    const fields = { ...o.fields };
    delete fields[d.field];
    entries[o.key] = bare({ ...o, fields }, "tip", "item");
  }
  return put(p, entries);
}
/** Counts only. Small samples never claim a result. */
export function measure(p: Profile, d: Default) {
  const rows = matching(learned(p), d.project, d.field, d.from);
  const before = rows.filter((o) => o.at <= d.at);
  const after = rows.filter((o) => o.at > d.at);
  const result = {
    before: {
      n: before.length,
      changed: before.filter((o) => o.fields[d.field]![0] !== o.fields[d.field]![1]).length,
    },
    after: { n: after.length, changed: after.filter((o) => o.fields[d.field]![1] !== d.to).length },
  };
  const enough = before.length >= 5 && after.length >= 5;
  const gain = enough ? result.before.changed / before.length - result.after.changed / after.length : 0;
  return { ...result, verdict: !enough ? "inconclusive" : gain > 0 ? "fewer" : "not fewer" };
}

// Outcomes

export function record(p: Profile, tip: string, rows: Observation[], now = new Date()): Profile {
  if (learned(p).off) return p;
  const entries: Record<string, unknown> = {};
  for (const o of rows) {
    const key = id("outcome", tip, o.item);
    if (o.project && !p.learning[key])
      entries[key] = {
        state: "pending",
        at: now.getTime(),
        kind: o.kind,
        project: o.project,
        fields: o.fields,
      };
  }
  return Object.keys(entries).length ? put(p, entries) : p;
}
export function settle(p: Profile, branch: string, accepted: boolean): Profile {
  const entries: Record<string, unknown> = {};
  for (const o of learned(p).outcomes)
    if (o.state === "pending" && branch.endsWith("-" + o.tip))
      entries[o.key] = accepted ? { ...bare(o, "tip", "item"), state: "applied" } : undefined;
  return Object.keys(entries).length ? put(p, entries) : p;
}
/**
 * Bring stored evidence in line with the vault. Git history is the authority on
 * what was applied or reversed, including work done in another window. A missing
 * receipt proves nothing, since history is limited. Pass `sources` only from a
 * complete read: a reference missing from it was deleted or excluded.
 */
export function tidy(
  p: Profile,
  receipts: Pick<Receipt, "tip" | "inverse_of">[],
  sources?: Source[],
  now = new Date(),
): Profile {
  const l = learned(p);
  const entries: Record<string, unknown> = {};
  const applied = new Set(receipts.map((r) => r.tip));
  const reversed = new Map(receipts.flatMap((r) => (r.inverse_of ? [[r.inverse_of, r.tip] as const] : [])));
  const live = (tip: string, depth = 0): boolean => {
    const undo = reversed.get(tip);
    return !undo || depth > 100 || !live(undo, depth + 1);
  };
  const stale = (at: number, days: number) => now.getTime() - at > days * DAY;
  const outcomes = l.outcomes.filter((o, i) => {
    if (stale(o.at, o.state === "pending" ? 30 : RETAIN) || l.outcomes.length - i > MAX_OUTCOMES) {
      entries[o.key] = undefined;
      return false;
    }
    return true;
  });
  for (const o of outcomes) {
    if (!applied.has(o.tip) && !reversed.has(o.tip)) continue;
    const state = live(o.tip) ? "applied" : "undone";
    if (state !== o.state) entries[o.key] = { ...bare(o, "tip", "item"), state };
  }
  for (const v of l.less) if (stale(v.at, RETAIN)) entries[v.key] = undefined;
  for (const v of l.deferrals) if (stale(v.at, RETAIN) || (v.tip && !live(v.tip))) entries[v.key] = undefined;
  if (l.focus?.until && l.focus.until < day(now)) entries[PREFIX + "focus"] = undefined;
  if (sources) {
    const known = new Set(sources.map((s) => s.path));
    const note = (v: string) => !v || known.has(v);
    for (const o of outcomes) {
      const person = o.fields.person;
      if (!note(o.project)) entries[o.key] = undefined;
      else if (person && !person.every(note)) {
        const row = (entries[o.key] ?? bare(o, "tip", "item")) as Partial<Outcome>;
        const fields = { ...o.fields };
        delete fields.person;
        entries[o.key] = { ...row, fields };
      }
    }
    for (const d of l.defaults)
      if (!note(d.project) || (d.field === "person" && !(note(d.from) && note(d.to))))
        entries[d.key] = undefined;
    for (const v of l.less) if (!note(v.project)) entries[v.key] = undefined;
    for (const v of l.deferrals) if (!note(v.path)) entries[v.key] = undefined;
    if (l.focus && !note(l.focus.project)) entries[PREFIX + "focus"] = undefined;
    for (const t of l.trials)
      if (t.path && !note(t.path)) {
        entries[t.key] = undefined;
        // Keep what the user wrote and the review date, without the reference.
        if (t.state !== "declined") entries[id("trial", "own", String(t.at))] = bare(t, "path");
      }
  }
  if (!Object.keys(entries).length) return p;
  let next = put(p, entries);
  // Expired evidence must not bring a suspended default back.
  for (const d of learned(next).defaults)
    if (status(p, d, now) === "contrary" && status(next, d, now) !== "contrary") {
      const evidenceExpired = l.outcomes.some(
        (o) => o.project === d.project && o.at > d.at && o.fields[d.field] && stale(o.at, RETAIN),
      );
      if (evidenceExpired) next = put(next, { [d.key]: { to: d.to, at: d.at, state: "paused" } });
    }
  return next;
}

// Ranking

/** Adjustment for one finding from this project's own evidence and focus. */
export function contextual(p: Profile, f: Pick<Finding, "kind" | "project">, now = new Date()): number {
  if (!f.project) return 0;
  const l = learned(p);
  const weight = (at: number) => 0.5 ** (Math.max(0, now.getTime() - at) / DAY / HALF_LIFE);
  const focus = activeFocus(p, now)?.project === f.project ? 8 : 0;
  if (l.off) return focus;
  const sum = (rows: { at: number }[]) => rows.reduce((total, r) => total + weight(r.at), 0);
  const same = (r: { kind: string; project: string }) => r.kind === f.kind && r.project === f.project;
  const useful = Math.min(12, 3 * sum(l.outcomes.filter((o) => o.state === "applied" && same(o))));
  const less = Math.min(35, 12 * sum(l.less.filter(same)));
  return Math.round(focus + useful - less);
}
export function lessLikeThis(p: Profile, f: Finding, now = new Date()): Profile {
  if (!f.project || learned(p).off) return p;
  return put(p, { [id("less", f.kind, f.project, f.id)]: now.getTime() });
}

// Focus

export function activeFocus(p: Profile, now = new Date()): Focus | null {
  const f = learned(p).focus;
  return f && (!f.until || f.until >= day(now)) ? f : null;
}
export function setFocus(p: Profile, project: string, until: string | null, now = new Date()): Profile {
  return put(p, { [PREFIX + "focus"]: project ? { project, at: now.getTime(), until } : undefined });
}

// Growth trials

export function setPatterns(p: Profile, on: boolean, now = new Date()): Profile {
  const entries: Record<string, unknown> = { [PREFIX + "patterns"]: on ? now.getTime() : undefined };
  if (!on) for (const d of learned(p).deferrals) entries[d.key] = undefined;
  return put(p, entries);
}
export function setLearning(p: Profile, on: boolean): Profile {
  return put(p, { [PREFIX + "off"]: on ? undefined : true });
}
/** One deferral per commitment and day, however many devices report it. */
export function defer(p: Profile, path: string, now = new Date(), thread = "", tip = ""): Profile {
  const key = id("defer", path, day(now), thread, tip);
  if (
    learned(p).deferrals.some(
      (v) => v.path === path && v.thread === thread && day(new Date(v.at)) === day(now),
    )
  )
    return p;
  return learned(p).patterns && path && !p.learning[key] ? put(p, { [key]: now.getTime() }) : p;
}
export type Prompt =
  | { type: "review"; trial: Trial; before: number; since: number }
  | { type: "default"; pattern: Pattern }
  | { type: "deferral"; path: string; thread: string; dates: string[] };

const CLOSED = ["done", "complete", "completed", "cancelled", "canceled", "archived", "closed"];
/**
 * At most one prompt. A due review comes first, because the user chose that
 * date. Nothing else appears while prompts are skipped or a trial is running.
 */
export function prompt(
  p: Profile,
  sources: Source[],
  now = new Date(),
  early = false,
  openThreads?: ReadonlySet<string>,
): Prompt | null {
  const l = learned(p);
  const today = day(now);
  const active = l.trials.filter((t) => t.state === "active").sort((a, b) => a.until.localeCompare(b.until));
  const due = active.find((t) => t.until <= today);
  if (due) {
    const same = l.deferrals.filter((d) => d.path === due.path && d.thread === (due.thread ?? ""));
    const span = Math.max(DAY, now.getTime() - due.at);
    return {
      type: "review",
      trial: due,
      before: same.filter((d) => d.at < due.at && d.at >= due.at - span).length,
      since: same.filter((d) => d.at >= due.at).length,
    };
  }
  if (active.length || (!early && l.quiet > today)) return null;
  const pattern = repeated(p, now).find((r) => sources.some((s) => s.path === r.project));
  if (pattern) return { type: "default", pattern };
  if (!l.patterns || (!early && now.getTime() - l.patterns < 28 * DAY)) return null;
  const focus = activeFocus(p, now);
  const scope = projects(sources);
  for (const s of sources) {
    const matching = l.deferrals.filter(
      (d) =>
        d.path === s.path &&
        (!d.thread || !openThreads || openThreads.has(d.thread)) &&
        !p.learning[id("trial", "defer", s.path, d.thread)],
    );
    const rows =
      matching
        .map((d) => matching.filter((v) => v.thread === d.thread))
        .find((group) => group.length >= REPEAT) ?? [];
    if (rows.length < REPEAT || CLOSED.includes(s.status.toLowerCase())) continue;
    const project = scope(s.path);
    if ((focus && project !== focus.project) || p.paused.includes(project)) continue;

    return {
      type: "deferral",
      path: s.path,
      thread: rows[0].thread,
      dates: rows.map((d) => day(new Date(d.at))).sort(),
    };
  }
  return null;
}
export function skip(p: Profile, now = new Date()): Profile {
  return put(p, { [PREFIX + "quiet"]: day(now, 7) });
}
export function startTrial(
  p: Profile,
  t: Pick<Trial, "text" | "until" | "path" | "why" | "thread">,
  now = new Date(),
): Profile {
  const key = t.path
    ? id("trial", "defer", t.path, t.thread ?? "")
    : id("trial", "own", String(now.getTime()));
  return put(p, { [key]: { ...t, text: t.text.trim().slice(0, 300), at: now.getTime(), state: "active" } });
}
export function declineTrial(p: Profile, path: string, now = new Date(), thread = ""): Profile {
  return put(p, {
    [id("trial", "defer", path, thread)]: {
      thread,
      state: "declined",
      path,
      text: "",
      at: now.getTime(),
      until: "",
    },
  });
}
export function updateTrial(p: Profile, t: Trial, patch: Partial<Trial>, now = new Date()): Profile {
  // A trial is kept for a named benefit, never by default.
  if (patch.state === "kept" && !(patch.note ?? t.note)?.trim()) return p;
  const latest = learned(p).trials.find((x) => x.key === t.key);
  if (!latest || latest.state !== "active" || latest.until !== t.until) return p;
  const reviews =
    latest.reviews ?? (latest.result ? [{ date: "", result: latest.result, note: latest.note ?? "" }] : []);
  if (patch.result)
    return put(p, {
      [t.key]: bare({
        ...latest,
        ...patch,
        reviews: [...reviews, { date: day(now), result: patch.result, note: patch.note ?? "" }],
      }),
    });
  return put(p, { [t.key]: bare({ ...latest, ...patch, reviews }) });
}

export const forget = (p: Profile, ...keys: string[]) =>
  put(p, Object.fromEntries(keys.map((key) => [key, undefined])));
export function resetLearning(p: Profile): Profile {
  return {
    ...forget(
      p,
      ...Object.keys(p.learning).filter(
        (k) => k.startsWith(PREFIX) && !k.startsWith(PREFIX + "trial/") && k !== PREFIX + "off",
      ),
    ),
    feedback: {},
    filed: {},
    defaultFolder: undefined,
  };
}
/** Show hidden items again without losing what was learned. */
export function unhide(p: Profile): Profile {
  return { ...p, hidden: {} };
}
