import test from "node:test";
import assert from "node:assert/strict";
import {
  blankProfile,
  eligible,
  query,
  rank,
  type Action,
  type Candidate,
  type Finding,
  type Profile,
  type Source,
} from "./organize.ts";
import * as l from "./learning.ts";

const BOOK = "notes/projects/book.md";
const SITE = "notes/projects/site.md";
const DAY = 86400000;
const start = new Date(2026, 0, 5, 9).getTime();
const at = (d: number, hours = 0) => new Date(start + d * DAY + hours * 3600000);
const source = (path: string, kind: string, title = path, project = "", status = ""): Source => ({
  path,
  kind,
  title,
  project,
  status,
  revision: "r",
  tags: [],
  date: null,
});
const sources = [
  source(BOOK, "project", "Book"),
  source(SITE, "project", "Site"),
  source("notes/people/alex-a.md", "person", "Alex"),
  source("notes/people/alex-b.md", "person", "Alex"),
  source("notes/task.md", "task", "Draft", "[[Book]]", "todo"),
];
const candidate = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  id,
  kind: "note",
  title: id,
  evidence: "SECRET " + id,
  due: null,
  uncertainty: "",
  people: [],
  projects: [BOOK],
  tags: [],
  mentions: [],
  existing: [],
  state: "open",
  ...over,
});
const base = (c: Candidate): Action => ({
  kind: c.kind,
  title: c.title,
  folder: "notes/filed",
  person: c.people.length === 1 ? c.people[0] : "",
  project: c.projects.length === 1 ? c.projects[0] : "",
});
const finding = (id: string, project: string, kind = "Topic"): Finding => ({
  id,
  kind,
  project,
  title: "",
  reason: "",
  source: "",
  revision: "",
  evidence: "",
  other: "",
  related: {},
  score: 60,
});
/** Apply one item with the given edits, in the way the app does. */
function apply(p: Profile, tip: string, c: Candidate, edit: Partial<Action>, now: Date) {
  const b = base(c);
  const final = { ...b, ...l.prefill(p, c, b, b.project!, sources, now), ...edit };
  p = l.record(p, tip, [l.observe(c, b, final)], now);
  return l.settle(p, "agent/cortex-ai-" + tip, true);
}
function taught(now = at(0)) {
  let p = blankProfile();
  for (let i = 0; i < 3; i++) p = apply(p, "t" + i, candidate("c" + i), { kind: "idea" }, now);
  return p;
}
const fill = (p: Profile, c: Candidate, now: Date) =>
  l.prefill(p, c, base(c), base(c).project!, sources, now);

test("feedback waits for apply, survives restart, counts once and reverses on undo", () => {
  const c = candidate("c");
  const b = base(c);
  let p = l.record(blankProfile(), "aaa", [l.observe(c, b, { ...b, kind: "idea" })], at(0));
  const state = () => l.learned(p).outcomes.map((o) => o.state);
  assert.deepEqual(state(), ["pending"]);
  assert.equal(l.contextual(p, finding("x", BOOK, "note"), at(0)), 0);
  p = JSON.parse(JSON.stringify(p));
  // Another window applied it, so settle never ran here.
  const applied = { tip: "aaa", inverse_of: null };
  p = l.tidy(p, [applied], sources, at(1));
  p = l.settle(p, "agent/cortex-ai-aaa", true);
  assert.deepEqual(state(), ["applied"]);
  assert.equal(l.tidy(p, [applied], sources, at(1)), p, "a second pass changes nothing");
  assert.equal(l.contextual(p, finding("x", BOOK, "note"), at(0)), 3);
  const undo = { tip: "bbb", inverse_of: "aaa" };
  p = l.tidy(p, [undo, applied], sources, at(2));
  assert.deepEqual(state(), ["undone"]);
  assert.equal(l.contextual(p, finding("x", BOOK, "note"), at(0)), 0);
  p = l.tidy(p, [{ tip: "ccc", inverse_of: "bbb" }, undo, applied], sources, at(3));
  assert.deepEqual(state(), ["applied"], "undoing the undo restores it");
  assert.deepEqual(l.tidy(p, [], sources, at(4)), p, "limited history is not evidence of removal");
  const q = l.settle(
    l.record(blankProfile(), "ddd", [l.observe(c, b, b)], at(0)),
    "agent/cortex-ai-ddd",
    false,
  );
  assert.deepEqual(q, blankProfile(), "discard leaves nothing");
  assert.ok(!JSON.stringify(p).includes("SECRET"));
});

test("three consistent changes suggest a default that needs approval, and forgetting is complete", () => {
  let p = apply(
    apply(blankProfile(), "t0", candidate("a"), { kind: "idea" }, at(0)),
    "t1",
    candidate("b"),
    { kind: "idea" },
    at(1),
  );
  assert.deepEqual(l.repeated(p, at(2)), []);
  assert.deepEqual(
    l.repeated(apply(p, "t2", candidate("b"), { kind: "idea" }, at(2)), at(2)),
    [],
    "same item twice is one",
  );
  assert.deepEqual(
    l.repeated(apply(p, "t2", candidate("c"), {}, at(2)), at(2)),
    [],
    "an unchanged item breaks the run",
  );
  p = apply(p, "t2", candidate("c"), { kind: "idea" }, at(2));
  const [offer] = l.repeated(p, at(2));
  assert.deepEqual(offer, { project: BOOK, field: "kind", from: "note", to: "idea", count: 3 });
  assert.deepEqual(fill(p, candidate("n"), at(2)), {}, "nothing changes before approval");
  assert.deepEqual(l.repeated(l.decline(p, offer), at(2)), [], "declined offers stay declined");
  p = l.remember(p, BOOK, "kind", "note", "idea", at(2));
  assert.deepEqual(fill(p, candidate("n"), at(3)), { kind: "idea" });
  assert.deepEqual(fill(p, candidate("n", { projects: [SITE] }), at(3)), {});
  assert.deepEqual(fill(p, candidate("n", { projects: [BOOK, SITE] }), at(3)), {}, "ambiguous project");
  p = l.forgetDefault(p, l.learned(p).defaults[0]);
  assert.deepEqual(fill(p, candidate("n"), at(3)), {});
  assert.deepEqual(l.repeated(p, at(3)), []);
});

test("two contrary edits or 90 unused days suspend, and undo lifts the suspension", () => {
  let p = l.remember(blankProfile(), BOOK, "kind", "note", "idea", at(0));
  const d = () => l.learned(p).defaults[0];
  assert.equal(l.status(p, d(), at(89)), "active");
  assert.equal(l.status(p, d(), at(90)), "unused");
  p = apply(p, "u", candidate("u"), {}, at(60));
  assert.equal(l.status(p, d(), at(90)), "active", "use renews it");
  p = apply(p, "x", candidate("x"), { kind: "note" }, at(61));
  assert.equal(l.status(p, d(), at(62)), "active");
  p = apply(p, "y", candidate("y"), { kind: "question" }, at(62));
  assert.equal(l.status(p, d(), at(63)), "contrary");
  assert.deepEqual(fill(p, candidate("n"), at(63)), {});
  const undone = l.tidy(p, [{ tip: "z", inverse_of: "y" }], sources, at(63));
  assert.equal(l.status(undone, l.learned(undone).defaults[0], at(63)), "active");
  p = l.tidy(p, [], sources, at(300));
  assert.equal(l.learned(p).outcomes.length, 0);
  assert.equal(l.status(p, d(), at(300)), "contrary", "expired evidence does not revive it");
});

test("ambiguous and excluded people are never prefilled", () => {
  const [a, b] = ["notes/people/alex-a.md", "notes/people/alex-b.md"];
  let p = l.remember(blankProfile(), BOOK, "person", a, b, at(0));
  assert.deepEqual(fill(p, candidate("n", { people: [a] }), at(1)), { person: b });
  assert.deepEqual(fill(p, candidate("n", { people: [a, b] }), at(1)), {});
  p = l.remember(p, BOOK, "person", "", b, at(0));
  assert.deepEqual(fill(p, candidate("n", { people: [a, b] }), at(1)), {});
  const visible = sources.filter((s) => s.path !== b);
  const c = candidate("n");
  assert.deepEqual(l.prefill(p, c, base(c), BOOK, visible, at(1)), {});
  assert.ok(!JSON.stringify(l.tidy(p, [], visible, at(1))).includes(b), "revoked references are purged");
  assert.equal(l.tidy(p, [], undefined, at(1)), p, "an incomplete read purges nothing");
});

test("ranking: dismissal hides one episode, less like this stays in its project and fades", () => {
  const f = finding("one", BOOK);
  let p = blankProfile();
  p.hidden.one = "dismissed";
  assert.equal(eligible(p, "one"), false);
  assert.equal(rank(finding("two", BOOK), p, at(0)), 60);
  p = l.lessLikeThis(l.lessLikeThis(p, f, at(0)), f, at(0));
  assert.equal(rank(finding("two", BOOK), p, at(0)), 48, "repeating one choice counts once");
  assert.equal(rank(finding("two", BOOK), p, at(30)), 54);
  assert.equal(rank(finding("two", SITE), p, at(0)), 60);
  assert.equal(rank(finding("two", BOOK, "Person"), p, at(0)), 60);
  assert.equal(rank(finding("two", ""), p, at(0)), 60);
  const shown = l.unhide(p);
  assert.equal(eligible(shown, "one"), true);
  assert.equal(rank(finding("two", BOOK), shown, at(0)), 48);
  const legacy = {
    ...blankProfile(),
    filed: { "notes/x": 9 },
    feedback: { note: { accepted: 9, edited: 9, dismissed: 0 } },
  };
  assert.deepEqual(l.repeated(legacy, at(0)), [], "old global counters are not project evidence");
});

test("focus switches and expires at once, without touching approved defaults", () => {
  let p = l.setFocus(taught(), BOOK, "2026-01-20", at(0));
  assert.equal(l.prompt(p, sources, at(0))?.type, "default");
  assert.ok(query(p, at(0)).context.includes(BOOK));
  assert.equal(l.activeFocus(p, at(40)), null);
  assert.ok(!query(p, at(40)).context.includes(BOOK));
  p = l.remember(p, SITE, "folder", "*", "notes/site", at(0));
  p = l.setFocus(p, SITE, null, at(1));
  assert.equal(l.prompt(p, sources, at(1)), null);
  assert.equal(l.contextual(p, finding("x", BOOK), at(1)), 0);
  assert.equal(l.contextual(p, finding("x", SITE), at(1)), 8);
  assert.deepEqual(fill(p, candidate("n", { projects: [SITE] }), at(1)), { folder: "notes/site" });
});

test("growth prompts need consent, four weeks and an open task, one at a time", () => {
  const path = "notes/task.md";
  const put = (p: Profile, days: number[]) => days.reduce((q, d) => l.defer(q, path, at(d)), p);
  assert.deepEqual(put(blankProfile(), [1, 2, 3]), blankProfile(), "nothing is recorded without consent");
  let p = put(l.setPatterns(blankProfile(), true, at(0)), [1, 1, 2]);
  assert.equal(l.learned(p).deferrals.length, 2, "one per day");
  p = put(p, [3]);
  assert.equal(l.prompt(p, sources, at(20)), null);
  assert.equal(l.prompt(p, sources, at(20), true)?.type, "deferral");
  assert.equal(l.prompt(p, sources, at(28))?.type, "deferral");
  const closed = sources.map((s) => (s.path === path ? { ...s, status: "done" } : s));
  assert.equal(l.prompt(p, closed, at(28)), null);
  const skipped = l.skip(p, at(28));
  assert.equal(l.prompt(skipped, sources, at(30)), null);
  assert.equal(l.prompt(skipped, sources, at(35))?.type, "deferral");
  assert.equal(l.prompt(l.declineTrial(p, path, at(28)), sources, at(90)), null);
  const day14 = "2026-02-16";
  p = l.startTrial(p, { text: "First step", until: day14, path, why: "big" }, at(28));
  assert.equal(l.prompt(p, sources, at(30)), null);
  const review = l.prompt(p, sources, at(60));
  assert.ok(review?.type === "review" && review.before === 3 && review.since === 0);
  assert.equal(l.updateTrial(p, review.trial, { state: "kept" }), p, "keeping needs a named change");
  const extension = l.updateTrial(
    p,
    review.trial,
    { result: "helped", note: "two drafts", until: "2026-03-26" },
    at(60),
  );
  const later = l.updateTrial(
    extension,
    l.learned(extension).trials[0],
    { result: "no", note: "only one", state: "stopped" },
    at(74),
  );
  assert.deepEqual(
    l.learned(later).trials[0].reviews?.map((r) => [r.result, r.note]),
    [
      ["helped", "two drafts"],
      ["no", "only one"],
    ],
  );
  const kept = l.updateTrial(p, review.trial, { state: "kept", note: "Two drafts", result: "helped" });
  assert.equal(l.prompt(kept, sources, at(60)), null);
  const purged = l.tidy(
    p,
    [],
    sources.filter((s) => s.path !== path),
    at(40),
  );
  assert.equal(l.learned(purged).trials[0].text, "First step");
  assert.equal(l.learned(purged).trials[0].until, day14);
  assert.ok(!JSON.stringify(purged).includes(path));
  assert.equal(l.learned(l.setPatterns(p, false)).deferrals.length, 0);
});

test("project names resolve only when unique", () => {
  const twin = [
    ...sources,
    source("notes/projects/b2.md", "project", "Book"),
    source("n1", "note", "n", "[[Site|x]]"),
    source("n2", "note", "n", BOOK),
  ];
  const of = l.projects(twin);
  assert.equal(of("notes/task.md"), "");
  assert.equal(l.projects(sources)("notes/task.md"), BOOK);
  assert.equal(of("n1"), SITE);
  assert.equal(of("n2"), BOOK);
  assert.equal(of("missing"), "");
});

// The merge the host runs for string maps, with its retry check. Mirrors personal.rs.
class Host {
  state: Record<string, string> = {};
  seen = new Set<string>();
  sync(before: Record<string, string>, after: Record<string, string>, ticket: string) {
    if (!this.seen.has(ticket)) {
      this.seen.add(ticket);
      for (const k of Object.keys(before))
        if (!(k in after) && this.state[k] === before[k]) delete this.state[k];
      for (const [k, v] of Object.entries(after)) if (before[k] !== v) this.state[k] = v;
    }
    return { ...this.state };
  }
}
test("90-day synthetic replay with two users, two projects and a focus change", () => {
  const PRIVATE = "notes/private/diary.md";
  const all = [...sources, source(PRIVATE, "project", "Diary")];
  // Each user's real choice, unknown to the code under test.
  const habits: Record<string, (c: Candidate) => Partial<Action>> = {
    ana: (c) => (c.projects[0] === BOOK ? { kind: "idea", folder: "notes/book" } : {}),
    ben: (c) => (c.projects[0] === SITE ? { folder: "notes/site" } : {}),
  };
  const run = (user: string, learn: boolean) => {
    const host = new Host();
    let p = l.setLearning(l.setPatterns(blankProfile(), true, at(0)), learn);
    p = l.setFocus(p, BOOK, null, at(0));
    host.sync({}, p.learning, "init");
    const receipts: { tip: string; inverse_of: string | null }[] = [];
    let corrections = 0;
    let asked = 0;
    for (let d = 0; d < 90; d++) {
      const now = at(d);
      // The private project is readable until day 30.
      const visible = d < 30 ? all : sources;
      if (d === 45) {
        const previous = p.learning;
        p = l.setFocus(p, SITE, null, now);
        host.sync(previous, p.learning, "focus");
      }
      if (d >= 45) {
        assert.equal(l.activeFocus(p, now)?.project, SITE);
        const ask = l.prompt(p, visible, now);
        assert.ok(ask?.type !== "default" || ask.pattern.project === SITE, "old focus suggested nothing");
      }
      const project = d < 30 && d % 10 === 9 ? PRIVATE : d % 2 ? SITE : BOOK;
      const people = d % 5 ? [] : ["notes/people/alex-a.md", "notes/people/alex-b.md"];
      const c = candidate(`${user}-${d}`, { projects: [project], people });
      const b = base(c);
      const pre = l.prefill(p, c, b, project, visible, now);
      assert.equal(pre.person, undefined, "two people named Alex");
      const want = { ...b, ...habits[user](c) };
      const draft = { ...b, ...pre };
      if (draft.kind !== want.kind || draft.folder !== want.folder) corrections++;
      const tip = `${user}${d}x`;
      const before = p.learning;
      p = l.record(p, tip, [l.observe(c, b, want)], now);
      const recorded = p.learning;
      // Every fourth proposal is applied elsewhere. Offline tickets arrive twice and late.
      if (d % 4) p = l.settle(p, "agent/cortex-ai-" + tip, true);
      receipts.unshift({ tip, inverse_of: null });
      host.sync(before, recorded, tip + "1");
      host.sync(recorded, p.learning, tip + "2");
      host.sync(before, recorded, tip + "1");
      if (d % 3 === 0) p = { ...blankProfile(), learning: JSON.parse(JSON.stringify(host.state)) };
      if (d % 20 === 19) receipts.unshift({ tip: tip + "-undo", inverse_of: tip });
      const last = p.learning;
      p = l.tidy(p, receipts, visible, at(d, 1));
      host.sync(last, p.learning, tip + "3");
      const ask = l.prompt(p, visible, now);
      if (ask?.type === "default") {
        asked++;
        const previous = p.learning;
        const { project, field, from, to } = ask.pattern;
        p = l.remember(p, project, field, from, to, at(d, 2));
        host.sync(previous, p.learning, tip + "4");
      }
    }
    assert.deepEqual(host.state, p.learning);
    return { p, corrections, asked };
  };
  const score = (user: string, p: Profile, project: string) => {
    let right = 0;
    let filled = 0;
    for (let i = 0; i < 40; i++) {
      const c = candidate("held" + i, { projects: [project] });
      const b = base(c);
      const got = { ...b, ...l.prefill(p, c, b, project, sources, at(90)) };
      const want = { ...b, ...habits[user](c) };
      for (const f of ["kind", "folder"] as const) {
        if (got[f]) filled++;
        if (got[f] === want[f]) right++;
      }
    }
    return { right, filled };
  };
  for (const [user, own, other] of [
    ["ana", BOOK, SITE],
    ["ben", SITE, BOOK],
  ]) {
    const on = run(user, true);
    const off = run(user, false);
    const [a, b] = [score(user, on.p, own), score(user, off.p, own)];
    assert.equal(a.filled, b.filled, "equal coverage");
    assert.ok(a.right > b.right, `${user}: ${a.right} against ${b.right}`);
    assert.deepEqual(score(user, on.p, other), score(user, off.p, other), "the other project is unchanged");
    assert.ok(on.corrections < off.corrections, `${user}: ${on.corrections} against ${off.corrections}`);
    assert.ok(on.asked <= 2 && off.asked === 0);
    const data = JSON.stringify(on.p);
    assert.ok(!data.includes("private") && !data.includes("SECRET"));
    assert.ok(data.length < 60000, String(data.length));
    const undone = l.learned(on.p).outcomes.filter((o) => o.state === "undone");
    assert.deepEqual(undone.map((o) => o.tip).sort(), [39, 59, 79].map((d) => `${user}${d}x`).sort());
    const reset = l.resetLearning(on.p);
    assert.deepEqual(reset.learning, {});
    assert.deepEqual(score(user, reset, own), score(user, blankProfile(), own));
    assert.deepEqual(
      l.tidy(reset, [{ tip: user + "88x", inverse_of: null }], sources, at(90)),
      reset,
      "history does not restore it",
    );
    console.log(
      `# ${user}: held-out fields ${a.right}/80 with learning, ${b.right}/80 without; corrections ${on.corrections} and ${off.corrections} over 90 days`,
    );
  }
});

test("three different checkboxes in one note do not imply procrastination", () => {
  const path = "notes/task.md";
  let p = l.setPatterns(blankProfile(), true, at(0));
  for (let n = 1; n < 4; n++) p = l.defer(p, path, at(n), "item" + n);
  assert.equal(l.prompt(p, sources, at(30)), null);
  p = l.defer(l.defer(p, path, at(4), "item1"), path, at(5), "item1", "rescheduled");
  assert.equal(l.prompt(p, sources, at(30))?.type, "deferral");
  assert.equal(l.prompt(p, sources, at(30), false, new Set(["item2"])), null);
  assert.equal(l.prompt(p, sources, at(30), false, new Set(["item1"]))?.type, "deferral");
  p = l.tidy(p, [{ tip: "undo", inverse_of: "rescheduled" }], sources, at(30));
  assert.equal(l.prompt(p, sources, at(30)), null);
});
