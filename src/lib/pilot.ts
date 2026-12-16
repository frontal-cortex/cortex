// An opt-in personal pilot: the same few questions about days before and during
// 30 days of real use, with the keep and stop rules fixed before it starts.
//
// Nothing here listens to the app. Answers exist only because the user tapped
// them. Optional organizer counts are read from records those features already
// keep, after separate consent, and nothing is copied until the pilot closes.
import { day } from "./brief.ts";
import {
  accessible,
  growth as decisionGrowth,
  load,
  validDay,
  week,
  weekCost,
  type Store,
} from "./decisions.ts";
import { learned } from "./learning.ts";
import type { Profile, Source } from "./organize.ts";

export const USE_DAYS = 30;
export const BASELINE_DAYS = 7;
const MIN_BEFORE = 5;
const MIN_DURING = 10;
const MIN_KEEP = 15; // half the days, since unanswered days may be the bad ones
const MAX_CHANGE = 300;

export type Measure = "next" | "slip" | "drag";
export type Question = Measure | "used";
export type Check = Partial<Record<Question, boolean>>;
export type Growth = "helped" | "tried" | "no";
/** `good` is the answer that counts in favour. The wording is identical before and during. */
export const measures: Record<Measure, { ask: string; label: string; good: boolean }> = {
  next: { ask: "Did you know what to do next without searching?", label: "Knew what to do next", good: true },
  slip: { ask: "Did something you committed to slip?", label: "A commitment slipped", good: false },
  drag: {
    ask: "Did planning or reminders get in the way?",
    label: "Planning got in the way",
    good: false,
  },
};
export const MEASURES = Object.keys(measures) as Measure[];

export interface Counts {
  suggestions: number;
  corrected: number;
  undone: number;
  results: number; // outcomes recorded on decisions
  chains: number; // later decisions that followed an observed result
  improved: number; // of those, the ones that then helped
  prompts: number;
  answered: number;
  seconds: number;
}
export type Periods = { before: Counts; during: Counts };
export interface Pilot {
  v: 1;
  started: string;
  using: string | null; // first day of the 30
  goal: Measure; // chosen before any answer, so the target cannot move
  counts: boolean;
  before: Growth | null;
  checks: Record<string, Check>;
  closed: null | {
    at: string;
    choice: "keep" | "stop";
    change: string;
    growth: Growth | null;
    counts: Periods | null;
  };
}

const addDays = (at: string, n: number) => day(new Date(at + "T12:00:00"), n);
const elapsed = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const isGrowth = (v: unknown) => v === null || ["helped", "tried", "no"].includes(v as string);
const countKeys = [
  "suggestions",
  "corrected",
  "undone",
  "results",
  "chains",
  "improved",
  "prompts",
  "answered",
  "seconds",
];
const isCounts = (v: unknown) =>
  isObject(v) && countKeys.every((k) => Number.isFinite(v[k]) && (v[k] as number) >= 0);

export const storageKey = (vault: string, login: string | null | undefined) =>
  JSON.stringify(["cortex.pilot.v1", vault, login ?? null]);

/** Null when absent, "damaged" when present but unreadable. Damaged data is never overwritten. */
export function parse(raw: string | null): Pilot | null | "damaged" {
  if (raw === null) return null;
  try {
    const p = JSON.parse(raw);
    const c = p.closed;
    const ok =
      p.v === 1 &&
      validDay(p.started) &&
      (p.using === null || (validDay(p.using) && p.using >= p.started)) &&
      MEASURES.includes(p.goal) &&
      typeof p.counts === "boolean" &&
      isGrowth(p.before) &&
      isObject(p.checks) &&
      Object.entries(p.checks).every(
        ([d, check]) =>
          validDay(d) &&
          isObject(check) &&
          Object.entries(check).every(
            ([q, v]) => (q === "used" || MEASURES.includes(q as Measure)) && typeof v === "boolean",
          ),
      ) &&
      (c === null ||
        (isObject(c) &&
          validDay(c.at) &&
          ["keep", "stop"].includes(c.choice as string) &&
          typeof c.change === "string" &&
          isGrowth(c.growth) &&
          (c.counts === null ||
            (isObject(c.counts) && isCounts(c.counts.before) && isCounts(c.counts.during)))));
    return ok ? p : "damaged";
  } catch {
    return "damaged";
  }
}

export function start(
  o: { goal: Measure; counts?: boolean; before?: Growth | null; baseline?: boolean },
  today: string,
): Pilot {
  return {
    v: 1,
    started: today,
    using: o.baseline === false ? today : null,
    goal: o.goal,
    counts: !!o.counts,
    before: o.before ?? null,
    checks: {},
    closed: null,
  };
}
const answered = (c?: Check) => !!c && Object.keys(c).length > 0;

/** An answer already given today belongs to the usual routine, so use starts tomorrow. */
export function beginUse(p: Pilot, today: string): Pilot {
  if (p.using || p.closed) return p;
  return { ...p, using: answered(p.checks[today]) ? addDays(today, 1) : today };
}
export type Phase = "baseline" | "use" | "review" | "closed";
export function phase(p: Pilot, today: string): Phase {
  if (p.closed) return "closed";
  if (!p.using || today < p.using) return "baseline";
  return elapsed(p.using, today) >= USE_DAYS ? "review" : "use";
}
export const dayNumber = (p: Pilot, today: string) =>
  p.using && today >= p.using ? elapsed(p.using, today) + 1 : elapsed(p.started, today) + 1;

const end = (p: Pilot) => (p.using ? addDays(p.using, USE_DAYS - 1) : null);
export const duringUse = (p: Pilot, at: string) => !!p.using && at >= p.using;

/** Only yesterday and today. Anything older would be a reconstruction. */
export function answerable(p: Pilot, today: string): string[] {
  if (p.closed) return [];
  const last = end(p);
  return [addDays(today, -1), today].filter((d) => d >= p.started && (!last || d <= last));
}
/** The single nudge: a finished day with no answer. It expires by itself. */
export function nudge(p: Pilot, today: string): string | null {
  const yesterday = addDays(today, -1);
  return answerable(p, today).includes(yesterday) && !answered(p.checks[yesterday]) ? yesterday : null;
}
/** Giving the same answer twice takes it back. */
export function answer(p: Pilot, at: string, q: Question, value: boolean, today: string): Pilot {
  if (!answerable(p, today).includes(at) || (q === "used" && !duringUse(p, at))) return p;
  const check = { ...p.checks[at] };
  if (check[q] === value) delete check[q];
  else check[q] = value;
  const checks = { ...p.checks, [at]: check };
  if (!answered(check)) delete checks[at];
  return { ...p, checks };
}

// Comparison

export interface Share {
  yes: number;
  n: number;
}
function wilson({ yes, n }: Share): [number, number] {
  const z = 1.959964;
  const rate = yes / n;
  const mid = rate + (z * z) / (2 * n);
  const half = z * Math.sqrt((rate * (1 - rate)) / n + (z * z) / (4 * n * n));
  const scale = 1 + (z * z) / n;
  return [(mid - half) / scale, (mid + half) / scale];
}
/** Change in share with a 95% Newcombe interval. Usable at small counts and at 0 or 100%. */
export function change(before: Share, during: Share) {
  const a = before.yes / before.n;
  const b = during.yes / during.n;
  const [aLow, aHigh] = wilson(before);
  const [bLow, bHigh] = wilson(during);
  return {
    by: b - a,
    low: b - a - Math.hypot(b - bLow, aHigh - a),
    high: b - a + Math.hypot(bHigh - b, a - aLow),
  };
}
export type Verdict = "better" | "worse" | "unclear" | "few";
export interface Result {
  measure: Measure;
  before: Share;
  during: Share;
  range: ReturnType<typeof change> | null;
  verdict: Verdict;
}
function share(p: Pilot, q: Question, use: boolean): Share {
  const last = end(p);
  const rows = Object.entries(p.checks).filter(
    ([d, c]) => c[q] !== undefined && duringUse(p, d) === use && d >= p.started && (!last || d <= last),
  );
  return { yes: rows.filter(([, c]) => c[q]).length, n: rows.length };
}
export function compare(p: Pilot): Result[] {
  return MEASURES.map((measure) => {
    const before = share(p, measure, false);
    const during = share(p, measure, true);
    if (before.n < MIN_BEFORE || during.n < MIN_DURING)
      return { measure, before, during, range: null, verdict: "few" };
    const range = change(before, during);
    const up = range.low > 0;
    const down = range.high < 0;
    const verdict = !up && !down ? "unclear" : up === measures[measure].good ? "better" : "worse";
    return { measure, before, during, range, verdict };
  });
}
export const usage = (p: Pilot) => share(p, "used", true);
export function response(p: Pilot, today: string) {
  const dates = Object.keys(p.checks);
  const upTo = p.closed?.at ?? today;
  return {
    baseline: dates.filter((d) => !duringUse(p, d)).length,
    use: dates.filter((d) => duringUse(p, d)).length,
    days: p.using && upTo >= p.using ? Math.min(USE_DAYS, elapsed(p.using, upTo) + 1) : 0,
  };
}

export interface Advice {
  suggest: "keep" | "stop" | "unclear";
  why: string;
}
/** The published rules. They advise. Only the user keeps or stops anything. */
export function advise(p: Pilot, today: string): Advice {
  const results = compare(p);
  const worse = results.find((r) => r.verdict === "worse");
  if (worse) return { suggest: "stop", why: `Looks worse · ${measures[worse.measure].label}.` };
  const used = usage(p);
  if (used.n >= MIN_DURING && used.yes * 2 < used.n)
    return { suggest: "stop", why: `Used on ${used.yes} of ${used.n} answered days.` };
  const goal = results.find((r) => r.measure === p.goal)!;
  if (goal.verdict === "few")
    return {
      suggest: "unclear",
      why:
        goal.before.n < MIN_BEFORE
          ? `Only ${goal.before.n} answers from before, so there is nothing sound to compare with.`
          : `Only ${goal.during.n} answers during use.`,
    };
  if (goal.verdict === "unclear")
    return { suggest: "unclear", why: "The change you care about could be chance." };
  const paired = Object.entries(p.checks).filter(
    ([date, c]) => date <= today && duringUse(p, date) && c.used === true && c[p.goal] !== undefined,
  ).length;
  if (paired < MIN_KEEP)
    return {
      suggest: "unclear",
      why: `Goal answers with confirmed use cover only ${paired} of ${USE_DAYS} days. At least ${MIN_KEEP} are needed.`,
    };
  return { suggest: "keep", why: `Looks better · ${measures[p.goal].label}.` };
}
/** Keeping needs a change the user can name. Stopping never needs a reason. */
export function close(
  p: Pilot,
  o: { choice: "keep" | "stop"; change?: string; growth?: Growth | null; counts?: Periods | null },
  today: string,
): Pilot {
  const text = (o.change ?? "").trim().slice(0, MAX_CHANGE);
  if (p.closed || !p.using || today < p.using || (o.choice === "keep" && !text)) return p;
  return {
    ...p,
    closed: {
      at: today,
      choice: o.choice,
      change: text,
      growth: o.growth ?? null,
      counts: p.counts ? (o.counts ?? null) : null,
    },
  };
}

// Optional counts

/** Whole days from `from` through `to`. Reads existing records and returns totals only. */
export function tally(
  profile: Pick<Profile, "learning" | "decisions">,
  sources: Source[] | undefined,
  from: string,
  to: string,
): Counts {
  const inside = (d: string) => d >= from && d <= to;
  const l = learned(profile as Profile);
  const rows = l.outcomes.filter((o) => inside(day(new Date(o.at))));
  const applied = rows.filter((o) => o.state === "applied");
  // The record holds the original suggestion. A saved default may have changed it
  // before the user saw it, and accepting that is not a correction.
  const corrected = applied.filter((o) =>
    Object.entries(o.fields).some(([field, pair]) => {
      const [base, final] = pair!;
      const preset = l.defaults.some(
        (d) =>
          d.state === "on" &&
          d.at < o.at &&
          d.project === o.project &&
          d.field === field &&
          (field === "folder" || d.from === base) &&
          d.to === final,
      );
      return base !== final && !preset;
    }),
  );
  const store: Store = profile.decisions;
  const all = load(store).all.filter((d) => accessible(d, sources));
  const chains = decisionGrowth(all, sources).chains.filter((c) => inside(c.to.created));
  const cost = { prompts: 0, answered: 0, seconds: 0 };
  if (from <= to)
    for (let at = week(from); at <= to; at = addDays(at, 7)) {
      const c = weekCost(store, at);
      if (c) for (const k of ["prompts", "answered", "seconds"] as const) cost[k] += c[k];
    }
  return {
    suggestions: applied.length,
    corrected: corrected.length,
    undone: rows.filter((o) => o.state === "undone").length,
    results: all.reduce(
      (n, d) =>
        n + d.history.filter((e) => ["helped", "not", "unknown"].includes(e.kind) && inside(e.date)).length,
      0,
    ),
    chains: chains.length,
    improved: chains.filter((c) => c.result?.kind === "helped" && c.result.date <= to).length,
    ...cost,
  };
}
export function tallies(
  p: Pilot,
  profile: Pick<Profile, "learning" | "decisions">,
  sources: Source[] | undefined,
  today: string,
): Periods | null {
  if (!p.counts || !p.using) return null;
  const last = end(p)!;
  return {
    before: tally(profile, sources, p.started, addDays(p.using, -1)),
    during: tally(profile, sources, p.using, today < last ? today : last),
  };
}

/** Counts and answers by day number. No dates, vault, account or written text. */
export function report(p: Pilot, _counts: Periods | null, today: string) {
  return {
    format: "cortex-pilot",
    version: 1,
    phase: phase(p, today),
    goal: p.goal,
    baselineDays: p.using ? elapsed(p.started, p.using) : elapsed(p.started, today) + 1,
    useDays: response(p, today).days,
    answers: Object.entries(p.checks)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([d, c]) => ({
        period: duringUse(p, d) ? "use" : "baseline",
        day: elapsed(duringUse(p, d) ? p.using! : p.started, d) + 1,
        ...c,
      })),
    comparison: p.closed ? compare(p) : undefined,
    used: p.closed ? usage(p) : undefined,
    growth: { before: p.before, during: p.closed?.growth ?? null },
    counts: p.closed && p.counts ? p.closed.counts : undefined,
    advice: p.closed ? advise(p, p.closed.at) : undefined,
    choice: p.closed?.choice ?? null,
    namedChange: !!p.closed?.change,
  };
}
