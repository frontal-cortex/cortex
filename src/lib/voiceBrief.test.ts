import test from "node:test";
import assert from "node:assert/strict";
import type { BriefItem } from "./brief.ts";
import { sessionPrompt, speakable, spokenBrief, startSession, step } from "./voiceBrief.ts";

const today = "2026-12-16";
const item = (title: string, date: string | null = today): BriefItem => ({
  id: title,
  title,
  date,
  path: "notes/private/x.md",
  kind: "task",
  priority: 1,
  occurrence: 1,
  reason: "",
});
const empty = { today, hour: 8, cards: [], imminent: [], overdue: [], upcoming: [] };
const lines = (b: ReturnType<typeof spokenBrief>) => b.items.map((i) => i.line);

test("an empty scope is said calmly", () => {
  assert.equal(spokenBrief({ ...empty, scope: "today" }).intro, "Good morning. Nothing is due today.");
  assert.equal(
    spokenBrief({ ...empty, scope: "overdue", hour: 14 }).intro,
    "Good afternoon. Nothing is overdue.",
  );
  const week = spokenBrief({ ...empty, scope: "week", hour: 20 });
  assert.equal(week.intro, "Good evening. Nothing is due this week.");
  assert.deepEqual(week.items, []);
  assert.ok(week.outro);
});
test("items read like a person would", () => {
  const cards = [
    item("Send Alex the contract."),
    item("Renew the domain", "2026-12-14"),
    item("Call the supplier", "2026-12-17"),
  ];
  const b = spokenBrief({
    ...empty,
    scope: "today",
    cards,
    imminent: [cards[0], cards[2]],
    overdue: [cards[1]],
  });
  assert.equal(b.intro, "Good morning. 1 thing is due today and 1 is overdue.");
  assert.deepEqual(lines(b), [
    "First: Send Alex the contract, due today.",
    "Overdue since Monday: Renew the domain.",
    "Tomorrow: Call the supplier.",
  ]);
  assert.equal(b.items[0].item, cards[0]);
  assert.equal(b.outro, "That’s everything.");
  assert.ok(!JSON.stringify([b.intro, lines(b), b.outro]).includes("notes/"));
});
test("seven items read five and count the rest", () => {
  const many = Array.from({ length: 7 }, (_, i) => item("Task " + i));
  const b = spokenBrief({ ...empty, scope: "today", cards: many.slice(0, 3), imminent: many });
  assert.equal(b.items.length, 5);
  assert.equal(b.intro, "Good morning. 7 things are due today.");
  assert.equal(b.outro, "And 2 more in All tasks.");
  const late = many.map((i) => ({ ...i, date: "2026-12-10" }));
  const o = spokenBrief({ ...empty, scope: "overdue", overdue: late });
  assert.equal(o.intro, "Good morning. 7 things are overdue.");
  assert.equal(o.outro, "And 2 more in All tasks.");
});
test("the week covers seven days and names each once", () => {
  const b = spokenBrief({
    ...empty,
    scope: "week",
    imminent: [item("a")],
    upcoming: [item("b", "2026-12-22"), item("c", "2026-12-23")],
  });
  assert.deepEqual(lines(b), ["First: a, due today.", "Tuesday: b."]);
});
test("an undated focus is read without inventing a date", () => {
  const b = spokenBrief({ ...empty, scope: "today", cards: [item("Plan", null), item("What now?", null)] });
  assert.deepEqual(lines(b), ["First: Plan.", "Next: What now?"]);
  assert.match(b.intro, /Nothing is due today/);
});
test("speakable leaves only words", () => {
  for (const [raw, said] of [
    ["**Send** the _draft_ to `Alex`", "Send the draft to Alex"],
    ["See [[notes/work/Atlas#Plan]]", "See Atlas"],
    ["See [[notes/a|the plan]]", "See the plan"],
    ["Read [this page](https://example.com/a)", "Read this page"],
    ["Read https://example.com/a?b=1.", "Read link."],
    ["- [ ] Call Sam @due(2026-01-01)", "Call Sam"],
    ["## Plan 🎉👩‍💻", "Plan"],
    ["R&D  &  sales", "R and D and sales"],
    ["Fix notes/work/a.md", "Fix file"],
    ["Pay #bills for snake_case", "Pay bills for snake_case"],
    ["", ""],
  ])
    assert.equal(speakable(raw), said);
  const long = speakable("word ".repeat(100));
  assert.ok(long.length <= 200 && long.endsWith("word"));
  assert.equal(speakable("x".repeat(300)).length, 200);
});
test("each command moves the session once", () => {
  const at = (index: number) => ({ ...startSession, index });
  assert.deepEqual(step(startSession, "next", 3), { session: at(1), effect: "speak-current" });
  assert.deepEqual(step(startSession, "repeat", 3), { session: startSession, effect: "speak-current" });
  assert.deepEqual(step(startSession, "done", 3), { session: at(1), effect: "finish-current" });
  assert.deepEqual(step(startSession, "snooze", 3), { session: at(1), effect: "snooze-current" });
  const open = step(startSession, "open", 3);
  assert.equal(open.effect, "open-current");
  assert.ok(open.session.ended);
  assert.deepEqual(step(at(1), "stop", 3), { session: { ...at(1), ended: true }, effect: "end" });
  assert.equal(startSession.index, 0);
});
test("the last item ends the session without losing its write", () => {
  const last = { ...startSession, index: 1 };
  assert.deepEqual(step(last, "next", 2), {
    session: { ...startSession, index: 2, ended: true },
    effect: "end",
  });
  const done = step(last, "done", 2);
  assert.equal(done.effect, "finish-current");
  assert.ok(done.session.ended);
  assert.equal(step(done.session, "done", 2).effect, "end");
  assert.equal(step(startSession, "repeat", 0).effect, "end");
});
test("back rereads the previous item and stops at the first", () => {
  const at = (index: number) => ({ ...startSession, index });
  assert.deepEqual(step(at(2), "back", 3), { session: at(1), effect: "speak-current" });
  assert.deepEqual(step(at(0), "back", 3), { session: at(0), effect: "speak-current" });
  assert.equal(step({ ...at(1), ended: true }, "back", 3).effect, "end");
  assert.equal(sessionPrompt(), "Done, snooze, open, next or stop?");
});
test("the opening counts nothing, one and many", () => {
  const some = (n: number, date: string) => Array.from({ length: n }, (_, i) => item(date + i, date));
  const intro = (due: number, late: number) =>
    spokenBrief({ ...empty, scope: "today", imminent: some(due, today), overdue: some(late, "2026-12-10") }).intro;
  for (const [due, late, said] of [
    [0, 0, "Nothing is due today."],
    [0, 1, "Nothing is due today. 1 thing is overdue."],
    [0, 2, "Nothing is due today. 2 things are overdue."],
    [1, 0, "1 thing is due today."],
    [1, 2, "1 thing is due today and 2 are overdue."],
    [3, 1, "3 things are due today and 1 is overdue."],
  ] as const)
    assert.equal(intro(due, late), "Good morning. " + said);
});
