import test from "node:test";
import assert from "node:assert/strict";
import {
  CONSENT,
  PATTERNS,
  accessible,
  adjustment,
  advance,
  blank,
  commit,
  conflict,
  costs,
  deferrals,
  decode,
  diff,
  due,
  dailyReview,
  priorResults,
  restoreRecords,
  editDraft,
  finishWeek,
  forget,
  forgetAll,
  growth,
  itemKey,
  load,
  pausedExperiment,
  alternatives,
  recall,
  staleCommitment,
  successor,
  undo,
  validDay,
  week,
  weekCost,
  type Draft,
  type Outcome,
  type Step,
  type Store,
} from "./decisions.ts";
import type { Capture, Source } from "./organize.ts";

const today = "2026-12-15";
const src = (path: string, extra: Partial<Source> = {}): Source => ({
  path,
  title: path,
  kind: "note",
  revision: "r",
  status: "",
  tags: [],
  date: null,
  project: "",
  ...extra,
});
const sources = [
  src("notes/a.md"),
  src("notes/b.md", { tags: ["Focus"], project: "[[Book]]" }),
  src("notes/projects/book.md", { title: "Book", kind: "project" }),
];
const start: Store = { [CONSENT]: "2026-11-01", finding: "dismissed" };
function ok(r: Outcome): Store {
  assert.ok("store" in r, "error" in r ? r.error : "");
  return r.store;
}
const fails = (r: Outcome, match: RegExp) => assert.match("error" in r ? r.error : "saved", match);
const save = (store: Store, fields: Partial<Draft>, at = today) => {
  const draft = blank(at, { title: "Write before meetings", ...fields });
  return { id: draft.id, store: ok(commit(store, draft, sources, at)) };
};
const get = (store: Store, id: string) => load(store).all.find((d) => d.id === id)!;
const step = (store: Store, id: string, s: Step, at = today) => ok(advance(store, id, s, sources, at));

test("saves only with consent, a title and links in scope; retries create one record", () => {
  const draft = blank(today, { title: " Write first ", source: "notes/a.md", tags: ["#Focus", "focus"] });
  fails(commit({}, draft, sources, today), /Turn on/);
  fails(commit(start, { ...draft, title: " " }, sources, today), /Write the decision/);
  fails(commit(start, { ...draft, review: "2026-02-30" }, sources, today), /valid review/);
  fails(commit(start, { ...draft, title: "x".repeat(201) }, sources, today), /Shorten/);
  fails(commit(start, { ...draft, source: "notes/private.md" }, sources, today), /unavailable or excluded/);
  fails(commit(start, draft, undefined, today), /unavailable or excluded/);
  const once = ok(commit(start, draft, sources, today));
  assert.deepEqual(ok(commit(once, draft, sources, today)), once);
  assert.equal(get(once, draft.id).title, "Write first");
  assert.deepEqual(get(once, draft.id).tags, ["focus"]);
  assert.equal(once.finding, "dismissed");
  assert.equal(get(once, draft.id).review, "2026-12-22");
});

test("full storage is refused before the host would drop it", () => {
  fails(commit({ ...start, x: "é".repeat(800_000) }, blank(today, { title: "x" }), sources, today), /full/);
});

test("damaged records are skipped and counted, never trusted", () => {
  const { id, store } = save(start, {});
  const raw = JSON.parse(store[itemKey(id)]);
  for (const bad of [
    { review: "soon" },
    { status: "x" },
    { history: [null] },
    { previous: id },
    { id: "other" },
    { tags: [1] },
  ])
    assert.equal(decode(JSON.stringify({ ...raw, ...bad }), id), null);
  assert.equal(decode("null", id), null);
  const all = load({ ...store, [itemKey("broken")]: "{" });
  assert.equal(all.all.length, 1);
  assert.deepEqual(all.damaged, [itemKey("broken")]);
  assert.equal(validDay("2026-02-29"), false);
});

test("revocation withholds linked decisions from every surface and every write", () => {
  const { id, store } = save(start, { source: "notes/a.md", review: today });
  const { all } = load(store);
  assert.equal(due(all, sources, today).length, 1);
  assert.equal(recall(all, sources, "notes/a.md", [], today).direct.length, 1);
  for (const scope of [undefined, sources.slice(1)]) {
    assert.equal(accessible(all[0], scope), false);
    assert.equal(due(all, scope, today).length, 0);
    assert.equal(recall(all, scope, "notes/a.md", [], today).direct.length, 0);
    fails(advance(store, id, { kind: "helped" }, scope, today), /unavailable/);
  }
  const moved = ok(advance(store, id, { kind: "relink", path: "notes/b.md" }, sources.slice(1), today));
  assert.equal(get(moved, id).source, "notes/b.md");
  fails(advance(store, id, { kind: "relink", path: "notes/private.md" }, sources, today), /available/);
});

test("a withheld or conflicting successor never revives older advice", () => {
  const first = save(start, {});
  const draft = successor(get(first.store, first.id), "revises", today);
  const store = ok(commit(first.store, { ...draft, source: "notes/a.md" }, sources, today));
  fails(
    commit(store, successor(get(first.store, first.id), "revises", today), sources, today),
    /already changed/,
  );
  // A second device raced: the old record came back active.
  const raced = { ...store, [itemKey(first.id)]: first.store[itemKey(first.id)] };
  const all = load(raced).all;
  assert.equal(conflict(get(raced, first.id), all), true);
  assert.equal(due(all, sources.slice(1), "2027-01-10").length, 0);
  // Both devices saved a successor. Neither is recommended, nor their descendants.
  const rival = { ...get(store, draft.id), id: "rival" };
  const both = { ...store, [itemKey("rival")]: JSON.stringify(rival) };
  assert.equal(due(load(both).all, sources, "2027-01-10").length, 0);
  const child = { ...rival, id: "child", previous: "rival" };
  const deep = load({ ...both, [itemKey("child")]: JSON.stringify(child) }).all;
  assert.equal(
    conflict(
      deep.find((d) => d.id === "child")!,
      deep,
    ),
    true,
  );
  const settled = step(both, "rival", { kind: "stopped" });
  assert.deepEqual(
    due(load(settled).all, sources, "2027-01-10").map((d) => d.id),
    [draft.id],
  );
  // Cycles in damaged data terminate.
  const loop = [
    { ...rival, id: "x", previous: "y" },
    { ...rival, id: "y", previous: "x" },
  ];
  assert.equal(conflict(loop[0], loop), true);
});

test("reversal and undo restore the previous decision only when safe", () => {
  const first = save(start, {});
  const draft = successor(get(first.store, first.id), "replaces", today);
  assert.equal(draft.title, "");
  const store = ok(commit(first.store, { ...draft, title: "Protect Tuesday" }, sources, today));
  assert.equal(get(store, first.id).status, "superseded");
  assert.deepEqual(ok(undo(store, diff(first.store, store))), first.store);
  const later = step(store, draft.id, { kind: "upheld" });
  fails(undo(later, diff(first.store, store)), /Newer changes/);
  fails(advance(store, first.id, { kind: "reinstated" }, sources, today), /later decision/);
  const stopped = step(store, draft.id, { kind: "stopped" });
  const back = step(stopped, first.id, { kind: "reinstated" });
  assert.equal(get(back, first.id).status, "active");
  assert.equal(conflict(get(back, first.id), load(back).all), false);
  const replaced = ok(
    commit(back, { ...successor(get(back, first.id), "replaces", today), title: "Third" }, sources, today),
  );
  fails(advance(replaced, draft.id, { kind: "reinstated" }, sources, today), /follows the same/);
});

test("reviews close, postpone and keep later dates; edits detect other devices", () => {
  const { id, store } = save(start, { review: "2027-06-01" });
  assert.equal(due(load(store).all, sources, "2027-05-31").length, 0);
  assert.equal(due(load(store).all, sources, "2027-06-01").length, 1);
  assert.equal(get(step(store, id, { kind: "upheld" }), id).review, "2027-06-01");
  assert.equal(get(step(store, id, { kind: "helped", note: " 2 drafts " }), id).history[0].note, "2 drafts");
  assert.equal(get(step(store, id, { kind: "ended" }), id).review, null);
  assert.equal(get(step(store, id, { kind: "unknown" }), id).review, "2026-12-22");
  fails(advance(store, id, { kind: "postponed", until: today }, sources, today), /later date/);
  const edit = { ...editDraft(get(store, id), store), reason: "Fresh mind" };
  const edited = ok(commit(store, edit, sources, today));
  assert.equal(get(edited, id).reason, "Fresh mind");
  fails(commit(step(store, id, { kind: "helped" }), edit, sources, today), /changed elsewhere/);
  fails(commit(forget(store, id), edit, sources, today), /changed elsewhere/);
});

test("recall uses explicit links, then one unique shared match, and abstains on ties", () => {
  const tag = save(start, { tags: ["focus"] });
  let all = load(tag.store).all;
  assert.equal(recall(all, sources, "notes/b.md", [], today).inferred?.id, tag.id);
  assert.equal(recall(all, sources, "notes/a.md", [], today).inferred, null);
  const tie = save(tag.store, { project: "notes/projects/book.md" });
  assert.deepEqual(recall(load(tie.store).all, sources, "notes/b.md", [], today), {
    direct: [],
    inferred: null,
    tied: 2,
    alternatives: load(tie.store).all,
  });
  const both = save(tie.store, { project: "notes/projects/book.md", tags: ["focus"] });
  all = load(both.store).all;
  assert.equal(recall(all, sources, "notes/b.md", [], today).inferred?.id, both.id);
  assert.equal(recall(all, sources, "notes/b.md", ["notes/projects/book.md"], today).inferred, null);
  const wrong = step(both.store, both.id, { kind: "unlinked", path: "notes/b.md" });
  assert.equal(recall(load(wrong).all, sources, "notes/b.md", [], today).tied, 2);
  assert.equal(growth(load(wrong).all, sources).incorrect, 1);
  // Two projects share a name: the project match is ambiguous.
  const twins = [...sources, src("notes/projects/old/book.md", { title: "Book", kind: "project" })];
  assert.equal(recall(load(tie.store).all, twins, "notes/b.md", [], today).inferred?.id, tag.id);
  const direct = save(both.store, { source: "notes/b.md" });
  assert.deepEqual(
    recall(load(direct.store).all, sources, "notes/b.md", [], today).direct.map((d) => d.id),
    [direct.id],
  );
});

test("one experiment after four consenting weeks, three deferrals and no rejection", () => {
  let { id, store } = save(start, {}, "2026-11-01");
  store = step(store, id, { kind: "postponed", until: "2026-11-08" }, "2026-11-02");
  assert.equal(deferrals(get(store, id)).length, 0);
  for (const [at, until] of [
    ["2026-11-08", "2026-11-15"],
    ["2026-11-15", "2026-11-22"],
    ["2026-11-22", "2026-12-20"],
  ])
    store = step(store, id, { kind: "postponed", until }, at);
  const offer = (s: Store, at = today) => adjustment(load(s).all, sources, s, at)?.id;
  assert.equal(offer(store), undefined);
  store[PATTERNS] = "2026-11-18";
  assert.equal(offer(store), undefined);
  assert.equal(offer(store, "2026-12-16"), id);
  store[PATTERNS] = "2026-11-01";
  assert.equal(offer(store), id);
  assert.equal(deferrals(get(store, id)).length, 3);
  assert.equal(offer(step(store, id, { kind: "offer", answer: "declined" })), undefined);
  assert.equal(offer(step(store, id, { kind: "helped" })), undefined);
});

test("experiments pause after 30 days unless a useful change is named", () => {
  const { id, store } = save(start, { experiment: true, review: "2026-12-01" }, "2026-11-01");
  assert.equal(pausedExperiment(get(store, id), "2026-11-30"), false);
  assert.equal(pausedExperiment(get(store, id), "2026-12-01"), true);
  assert.equal(due(load(store).all, sources, today).length, 1);
  const alternate = { ...store, ["decision/conflict/" + id + "/abc"]: store["decision/item/" + id] };
  assert.equal(alternatives(alternate, sources).length, 1);
  assert.equal(alternatives(forget(alternate, id), sources).length, 0);
  assert.equal(adjustment(load(store).all, sources, store, today)?.id, id);
  fails(advance(store, id, { kind: "kept", note: " " }, sources, today), /Name one/);
  const negative = step(store, id, { kind: "not", note: "No improvement" });
  assert.equal(adjustment(load(negative).all, sources, negative, today), null);
  assert.equal(
    adjustment(load(store).all, sources, { ...store, ["decision/asked/" + id]: today }, today),
    null,
  );
  const kept = step(store, id, { kind: "kept", note: "Two drafts a week" });
  assert.equal(due(load(kept).all, sources, today).length, 1);
});

test("growth follows an observed result into a later action and its own result", () => {
  const first = save(start, { baseline: "No drafts" }, "2026-11-01");
  const plain = ok(
    commit(first.store, successor(get(first.store, first.id), "revises", today), sources, today),
  );
  assert.equal(growth(load(plain).all, sources).chains.length, 0);
  const judged = step(first.store, first.id, { kind: "not", note: "One draft" }, "2026-11-08");
  const draft = successor(get(judged, first.id), "revises", "2026-11-08");
  assert.equal(draft.baseline, "One draft");
  let store = ok(commit(judged, { ...draft, source: "notes/a.md" }, sources, "2026-11-08"));
  assert.deepEqual(
    [growth(load(store).all, sources).judged, growth(load(store).all, sources).improved],
    [0, 0],
  );
  store = step(store, draft.id, { kind: "helped" });
  assert.equal(growth(load(store).all, sources).improved, 1);
  assert.equal(growth(load(store).all, sources.slice(1)).chains.length, 0);
});

test("weekly state, costs and stale commitments stay bounded", () => {
  assert.equal(week("2026-12-20"), "2026-12-14");
  assert.equal(week("2026-12-14"), "2026-12-14");
  let store = finishWeek(start, "2026-08-01", { prompts: 1, answered: 1, seconds: 1 });
  store = finishWeek(store, "2026-12-08", { prompts: 2, answered: 1, seconds: 40 });
  store = finishWeek(store, today, { prompts: 3, answered: 0, seconds: 0 });
  assert.equal(weekCost(store, "2026-08-01"), null);
  assert.deepEqual(weekCost(store, "2026-12-20"), { prompts: 3, answered: 0, seconds: 0 });
  assert.equal(weekCost(store, "2026-12-21"), null);
  assert.deepEqual(costs(store, today), { prompts: 5, answered: 1, seconds: 40 });
  const loop = (id: string, date: string | null, due: string | null = null) =>
    ({
      id,
      path: "notes/a.md",
      date,
      candidates: [{ id, kind: "task", title: id, due, state: "" }],
    }) as unknown as Capture;
  const loops = [
    loop("new", "2026-12-10"),
    loop("old", "2026-11-01"),
    loop("older", "2026-10-01"),
    loop("dated", "2026-09-01", today),
    loop("none", null),
  ];
  assert.equal(staleCommitment(loops, {}, today)?.item.id, "older");
  assert.equal(staleCommitment(loops, { older: "dismissed" }, today)?.item.id, "old");
  assert.deepEqual(forgetAll(store), { finding: "dismissed" });
});

test("requested decision follow-up surfaces months later, respects revoked scope and leaves room after an answer", () => {
  const a = save(start, { review: today, source: "notes/a.md", remind: true }, "2026-09-01");
  assert.equal(dailyReview(a.store, sources, "2026-12-14"), undefined);
  assert.equal(dailyReview(a.store, [], today), undefined);
  assert.equal(dailyReview(a.store, sources, today)?.id, a.id);
  assert.equal(editDraft(get(a.store, a.id), a.store).remind, true);
  const b = save(a.store, { review: "2026-12-14", remind: true });
  assert.equal(dailyReview(b.store, sources, today)?.id, a.id);
  const answered = step(b.store, a.id, { kind: "helped" });
  assert.equal(dailyReview(answered, sources, today), undefined);
  assert.equal(dailyReview(answered, sources, "2026-12-16")?.id, b.id);
  const silent = save(start, { review: today, showToday: false });
  assert.equal(dailyReview(silent.store, sources, today), undefined);
});

test("Today carries evidence forward and offers a later check without granting alerts", () => {
  const a = save(start, { review: today, baseline: "0 drafts", source: "notes/a.md" });
  assert.equal(dailyReview(a.store, sources, today)?.id, a.id);
  assert.ok(!get(a.store, a.id).remind);
  const answered = step(a.store, a.id, { kind: "helped", note: "2 drafts", revisit: true });
  const d = get(answered, a.id);
  assert.equal(d.review, "2027-03-15");
  assert.equal(successor(d, "revises", today).baseline, "2 drafts");
  const draft = blank(today, { source: "notes/a.md" });
  assert.equal(priorResults(draft, [d], sources, [])[0]?.id, a.id);
  assert.equal(priorResults(draft, [d], [], [])[0], undefined);
  assert.equal(priorResults(draft, [d], sources, ["notes/a.md"])[0], undefined);
});

test("restore preserves history without granting reminders or overwriting another profile", () => {
  const a = save(start, { source: "notes/a.md", remind: true });
  const rows = load(step(a.store, a.id, { kind: "helped", note: "two drafts" })).all;
  const restored = ok(restoreRecords(start, rows, sources));
  assert.deepEqual(get(restored, a.id).history, rows[0].history);
  assert.equal(get(restored, a.id).remind, false);
  fails(restoreRecords(start, rows, []), /unavailable/);
  const missing = ok(restoreRecords(start, rows, [], true));
  assert.equal(accessible(get(missing, a.id), []), false);
  fails(restoreRecords(restored, rows, sources), /empty/);
  fails(restoreRecords(start, rows.concat(rows), sources), /duplicate/);
});

test("an unanswered reminder rotates tomorrow and stopped failures stay available as evidence", () => {
  const a = save(start, { title: "Late", review: today, remind: true, source: "notes/a.md" });
  const b = save(a.store, { review: today, remind: true, source: "notes/a.md" });
  const first = dailyReview(b.store, sources, today)!;
  const sent = { ["review:" + first.id + ":" + today]: today };
  assert.equal(dailyReview(b.store, sources, today, [], sent)?.id, first.id);
  assert.notEqual(dailyReview(b.store, sources, "2026-12-16", [], sent)?.id, first.id);
  const stopped = step(step(b.store, a.id, { kind: "not", note: "0 drafts" }), a.id, { kind: "stopped" });
  const history = load(step(stopped, b.id, { kind: "helped" })).all;
  const results = priorResults(blank(today, { title: "Late", source: "notes/a.md" }), history, sources, []);
  assert.deepEqual(
    results.map((x) => x.id),
    [a.id, b.id],
  );
});

test("routine feedback never evicts outcomes and the keep decision across restore", () => {
  const a = save(start, { source: "notes/a.md", experiment: true }, "2026-01-01");
  let s = step(a.store, a.id, { kind: "helped", note: "two drafts" }, "2026-01-07");
  s = step(s, a.id, { kind: "kept", note: "more writing" }, "2026-01-08");
  for (let n = 0; n < 205; n++)
    s = step(
      s,
      a.id,
      { kind: "used", note: "saved work" },
      new Date(Date.UTC(2026, 1, n + 1)).toISOString().slice(0, 10),
    );
  const history = load(ok(restoreRecords(start, load(s).all, sources))).all;
  assert.equal(history[0].history.length, 202);
  assert.equal(history[0].history[0].note, "two drafts");
  assert.equal(recall(history, sources, "notes/a.md", [], today).direct.length, 1);
});
