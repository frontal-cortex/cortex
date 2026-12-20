import test from "node:test";
import assert from "node:assert/strict";
import * as pilot from "./pilot.ts";
import { day } from "./brief.ts";
import type { Profile } from "./organize.ts";

const add = (at: string, n: number) => day(new Date(at + "T12:00:00"), n);
const start = "2026-12-01";
type Days = (pilot.Check | null)[];
/** Answers each day on that day. `before` fills the baseline, `during` the 30 days. */
function run(before: Days, during: Days, goal: pilot.Measure = "next") {
  let p = pilot.start({ goal }, start);
  const fill = (from: string, days: Days) =>
    days.forEach((c, i) => {
      const at = add(from, i);
      for (const [q, v] of Object.entries(c ?? {})) p = pilot.answer(p, at, q as pilot.Question, v!, at);
    });
  fill(start, before);
  p = pilot.beginUse(p, add(start, before.length));
  const using = p.using!;
  fill(using, during);
  return { p, using, last: add(using, 29), after: add(using, 30) };
}
const days = (n: number, yes: number, q: pilot.Question = "next"): pilot.Check[] =>
  Array.from({ length: n }, (_, i) => ({ [q]: i < yes }));

test("phases follow local days, across daylight saving and year end", () => {
  let p = pilot.start({ goal: "next" }, "2026-03-25");
  assert.equal(pilot.phase(p, "2026-05-01"), "baseline"); // never switches by itself
  p = pilot.beginUse(p, "2026-03-28");
  assert.equal(pilot.dayNumber(p, "2026-03-28"), 1);
  assert.equal(pilot.phase(p, "2026-04-26"), "use");
  assert.equal(pilot.dayNumber(p, "2026-04-26"), 30);
  assert.equal(pilot.phase(p, "2026-04-27"), "review");
  assert.equal(pilot.beginUse(p, "2026-04-01").using, "2026-03-28");
});

test("only yesterday and today take answers, inside the pilot", () => {
  const { p, last, after } = run(days(7, 3), []);
  assert.deepEqual(pilot.answerable(pilot.start({ goal: "slip" }, start), start), [start]);
  assert.deepEqual(pilot.answerable(p, after), [last]);
  assert.deepEqual(pilot.answerable(p, add(after, 1)), []);
  assert.equal(pilot.answer(p, start, "next", false, last), p);
  assert.equal(pilot.answer(p, add(last, 1), "next", true, last), p);
});

test("one finished unanswered day is offered, then expires", () => {
  const p = pilot.start({ goal: "next" }, start);
  assert.equal(pilot.nudge(p, start), null);
  assert.equal(pilot.nudge(p, add(start, 1)), start);
  assert.equal(pilot.nudge(p, add(start, 5)), add(start, 4));
  assert.equal(pilot.nudge(pilot.answer(p, start, "slip", false, start), add(start, 1)), null);
});

test("repeating an answer removes it and the empty day", () => {
  const p = pilot.start({ goal: "next" }, start);
  const once = pilot.answer(p, start, "next", true, start);
  assert.deepEqual(pilot.answer(once, start, "next", false, start).checks[start], { next: false });
  assert.deepEqual(pilot.answer(once, start, "next", true, start).checks, {});
  assert.equal(pilot.answer(p, start, "used", true, start), p); // not a baseline question
});

test("a day already answered as usual routine is not relabelled as use", () => {
  let p = pilot.answer(pilot.start({ goal: "next" }, start), start, "next", false, start);
  p = pilot.beginUse(p, start);
  assert.equal(p.using, add(start, 1));
  assert.equal(pilot.phase(p, start), "baseline");
  assert.equal(pilot.compare({ ...p }).find((r) => r.measure === "next")!.before.n, 1);
});

test("intervals match a published Newcombe example and stay usable at the edges", () => {
  // Newcombe 1998, 56/70 against 48/80: 0.0524 to 0.3339
  const c = pilot.change({ yes: 48, n: 80 }, { yes: 56, n: 70 });
  assert.ok(Math.abs(c.low - 0.0524) < 0.0005 && Math.abs(c.high - 0.3339) < 0.0005);
  const edge = pilot.change({ yes: 0, n: 5 }, { yes: 10, n: 10 });
  assert.ok(edge.low > 0 && edge.low < 1 && edge.high <= 1);
});

test("direction depends on the question", () => {
  const fell = run(days(7, 7, "slip"), days(30, 3, "slip"), "slip").p;
  const rose = run(days(7, 0, "slip"), days(30, 28, "slip"), "slip").p;
  const verdict = (p: pilot.Pilot) => pilot.compare(p).find((r) => r.measure === "slip")!.verdict;
  assert.equal(verdict(fell), "better");
  assert.equal(verdict(rose), "worse");
});

test("sparse, missing or noisy evidence stays inconclusive", () => {
  const few = run(days(4, 0), days(30, 30));
  assert.equal(pilot.advise(few.p, few.after).suggest, "unclear");
  const skipped = pilot.start({ goal: "next", baseline: false }, start);
  assert.match(pilot.advise(skipped, start).why, /Only 0 answers from before/);
  const modest = run(days(7, 4), days(30, 21)); // 57% to 70%
  assert.match(pilot.advise(modest.p, modest.after).why, /chance/);
  const thin = run(
    days(7, 0),
    days(12, 12).map((c) => ({ ...c, used: true })),
  );
  assert.match(pilot.advise(thin.p, thin.after).why, /12 of 30/);
});

test("keep evidence needs the chosen goal, harm or disuse on any measure says stop", () => {
  const noUse = run(days(7, 0), [...days(10, 10), ...days(5, 0, "used")]);
  assert.equal(pilot.advise(noUse.p, noUse.after).suggest, "unclear");
  const noOverlap = run(days(7, 0), [...days(15, 15), ...days(15, 15, "used")]);
  assert.equal(pilot.advise(noOverlap.p, noOverlap.after).suggest, "unclear");
  const good = run(
    days(7, 1),
    days(30, 28).map((c) => ({ ...c, used: true })),
  );
  assert.equal(pilot.advise(good.p, good.after).suggest, "keep");
  const other = pilot.advise({ ...good.p, goal: "slip" }, good.after);
  assert.equal(other.suggest, "unclear");
  const mixed = run(
    days(7, 1).map((c) => ({ ...c, drag: false })),
    days(30, 28).map((c) => ({ ...c, drag: true })),
  );
  assert.equal(pilot.advise(mixed.p, mixed.after).suggest, "stop");
  const unused = run(
    days(7, 1),
    days(30, 28).map((c, i) => ({ ...c, used: i < 10 })),
  );
  assert.match(pilot.advise(unused.p, unused.after).why, /Used on 10 of 30/);
});

test("with no real change the rules rarely claim one", () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const draw = (n: number, rate: number) => ({
    yes: Array.from({ length: n }, random).filter((x) => x < rate).length,
    n,
  });
  for (const rate of [0.2, 0.5, 0.8]) {
    let wrong = 0;
    for (let i = 0; i < 4000; i++) {
      const c = pilot.change(draw(7, rate), draw(30, rate));
      if (c.low > 0 || c.high < 0) wrong++;
    }
    assert.ok(wrong / 4000 < 0.07, `${rate}: ${wrong / 4000}`);
  }
});

test("keeping needs a named change, stopping does not, and either is final", () => {
  const { p, after } = run(days(7, 1), days(30, 28));
  assert.equal(pilot.close(p, { choice: "keep", change: "  " }, after), p);
  const kept = pilot.close(p, { choice: "keep", change: " Mornings start sooner " }, after);
  assert.equal(kept.closed!.change, "Mornings start sooner");
  assert.equal(pilot.close(kept, { choice: "stop" }, after), kept);
  assert.deepEqual(pilot.answerable(kept, after), []);
  assert.equal(pilot.close(p, { choice: "stop" }, after).closed!.choice, "stop");
  const base = pilot.start({ goal: "next" }, start);
  assert.equal(pilot.close(base, { choice: "stop" }, start), base);
});

test("saved data round-trips and damage is never mistaken for an empty start", () => {
  const { p, after } = run(days(7, 1), days(30, 28));
  const kept = pilot.close(p, { choice: "keep", change: "x" }, after);
  assert.deepEqual(pilot.parse(JSON.stringify(kept)), kept);
  assert.equal(pilot.parse(null), null);
  for (const bad of [
    "",
    "null",
    "[]",
    "{",
    JSON.stringify({ ...p, goal: "toString" }),
    JSON.stringify({ ...p, using: "2020-01-01" }),
    JSON.stringify({ ...p, checks: { "2026-02-31": {} } }),
    JSON.stringify({ ...p, checks: { [start]: { next: "yes" } } }),
    JSON.stringify({ ...p, closed: {} }),
  ])
    assert.equal(pilot.parse(bad), "damaged", bad);
  assert.notEqual(pilot.storageKey("/a", "x"), pilot.storageKey("/a", "y"));
});

const at = (d: string) => new Date(d + "T12:00:00").getTime();
function records(): Pick<Profile, "learning" | "decisions"> {
  const outcome = (tip: string, d: string, from: string, to: string, state = "applied") => [
    `@learn/outcome/${JSON.stringify([tip, "i" + tip])}`,
    JSON.stringify({ state, at: at(d), kind: "task", project: "p.md", fields: { kind: [from, to] } }),
  ];
  const decision = (id: string, o: object) => [
    "decision/item/" + id,
    JSON.stringify({
      id,
      title: "Secret plan",
      reason: "",
      expected: "",
      baseline: "",
      created: start,
      review: null,
      source: null,
      project: null,
      tags: [],
      status: "active",
      previous: null,
      relation: null,
      history: [],
      unlinked: [],
      experiment: false,
      offer: "",
      ...o,
    }),
  ];
  return {
    learning: Object.fromEntries([
      outcome("a", "2026-12-02", "task", "promise"),
      outcome("b", "2026-12-12", "task", "task"),
      outcome("c", "2026-12-13", "task", "promise"),
      outcome("d", "2026-12-13", "task", "promise", "undone"),
      outcome("e", "2026-12-13", "task", "promise", "pending"),
      outcome("f", "2026-12-20", "waiting", "promise"),
      [
        `@learn/default/${JSON.stringify(["p.md", "kind", "waiting"])}`,
        JSON.stringify({ to: "promise", at: at("2026-12-14"), state: "on" }),
      ],
    ]),
    decisions: Object.fromEntries([
      decision("one", { history: [{ date: "2026-12-10", kind: "not", note: "" }] }),
      decision("two", {
        created: "2026-12-11",
        previous: "one",
        relation: "revises",
        history: [{ date: "2026-12-18", kind: "helped", note: "" }],
      }),
      decision("hidden", { source: "gone.md", history: [{ date: "2026-12-12", kind: "helped", note: "" }] }),
      ["decision/week/2026-12-14", JSON.stringify({ prompts: 3, answered: 2, seconds: 90 })],
    ]),
  };
}

test("optional totals read existing records, skip undone, pending and withheld ones", () => {
  const c = pilot.tally(records(), [], "2026-12-08", "2027-01-06");
  assert.deepEqual(c, {
    suggestions: 3,
    corrected: 1,
    undone: 1,
    results: 2,
    chains: 1,
    improved: 1,
    prompts: 3,
    answered: 2,
    seconds: 90,
  });
  assert.equal(pilot.tally(records(), [], start, "2026-12-07").corrected, 1);
  // The later result had not happened yet.
  assert.equal(pilot.tally(records(), [], "2026-12-08", "2026-12-15").improved, 0);
  assert.equal(pilot.tally(records(), [], "2026-12-08", "2026-12-07").prompts, 0);
});

test("totals stay off without consent, and consent withdrawn drops them at close", () => {
  const { p, after } = run(days(7, 1), days(30, 28));
  assert.equal(pilot.tallies(p, records(), [], after), null);
  const on = { ...p, counts: true };
  const counts = pilot.tallies(on, records(), [], after)!;
  assert.equal(pilot.close(p, { choice: "stop", counts }, after).closed!.counts, null);
  const closed = pilot.close(on, { choice: "stop", counts }, after);
  assert.deepEqual(closed.closed!.counts, counts);
  assert.deepEqual(pilot.parse(JSON.stringify(closed)), closed);
});

test("export holds counts and day numbers, never dates or written text", () => {
  const { p, after } = run(days(7, 1), days(30, 28));
  const on = { ...p, counts: true };
  const counts = pilot.tallies(on, records(), [], after);
  const closed = pilot.close(on, { choice: "keep", change: "Private words", counts }, after);
  const early = JSON.stringify(pilot.report(on, counts, after));
  assert.doesNotMatch(early, /"advice"|"comparison"|"counts"/);
  const out = pilot.report(closed, null, after);
  const text = JSON.stringify(out);
  assert.doesNotMatch(text, /Private words|Secret plan|p\.md|\d{4}-\d\d-\d\d/);
  assert.equal(out.namedChange, true);
  assert.deepEqual(out.answers[0], { period: "baseline", day: 1, next: true });
  assert.deepEqual(out.answers.at(-1), { period: "use", day: 30, next: false });
  assert.deepEqual(out.counts, counts);
});
