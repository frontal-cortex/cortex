import test from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  deadlineChanges,
  day,
  exposure,
  remindersDue,
  refreshHidden,
  reminderKey,
  stampBlocks,
  parsePreferences,
  reviewEnd,
  schedule,
  suppressed,
  type Brief,
  type BriefItem,
} from "./brief.ts";

const date = "2026-12-14";
const queue: BriefItem[] = ["a", "b", "c", "d", "e"].map((id) => ({
  id,
  path: "notes/work/" + id + ".md",
  title: id,
  date,
  kind: "checkbox",
  priority: 4,
  occurrence: 1,
  reason: "Due today",
}));
const report: Brief = {
  date,
  monday: date,
  queue,
  completed: [],
  remaining: [],
  followups: [],
  captures: [],
  reviews: [],
  skipped: 0,
};

test("exposures survive restart, dismissal, completion, snooze and midnight", () => {
  const p = defaults();
  const report = {
    date,
    monday: date,
    queue: queue.map((i) => ({ ...i, kind: "insight" as const })),
    completed: [],
    remaining: [],
    followups: [],
    captures: [],
    reviews: [],
    skipped: 0,
  };
  p.seen[date] = exposure(report, p).ids;
  assert.deepEqual(p.seen[date], ["a", "b", "c"]);
  p.hidden.a = "dismissed";
  p.hidden.b = "2026-12-15";
  const restored = parsePreferences(JSON.stringify(p));
  assert.deepEqual(
    exposure(report, restored)
      .insights.filter((i) => restored.seen[date].includes(i.id))
      .map((i) => i.id),
    ["c"],
  );
  assert.equal(
    exposure({ ...report, queue: report.queue.filter((i) => i.id !== "c") }, restored).insights.filter((i) =>
      restored.seen[date].includes(i.id),
    ).length,
    0,
  );
  assert.deepEqual(exposure({ ...report, date: "2026-12-15" }, restored).ids, ["b", "c", "d"]);
  delete restored.hidden.a;
  assert.equal(suppressed(queue[0], restored, date), false);
  restored.folders = ["notes/work/"];
  assert.equal(exposure(report, restored).visible.length, 0);
  restored.folders = ["notes/workshop/"];
  assert.equal(exposure(report, restored).visible.length, 4);
  restored.muted = ["insight"];
  assert.equal(exposure(report, restored).visible.length, 0);
});

test("one catch-up after sleep, including a Sunday missed across Monday", () => {
  const p = { ...defaults(), enabled: true, lastWeekly: "2026-11-29" };
  const morning = new Date(2026, 11, 14, 8, 0);
  const plan = schedule(morning, p);
  assert.equal(plan.weekly, "2026-12-13");
  assert.equal(plan.morning, true);
  assert.equal(schedule(morning, { ...p, lastWeekly: plan.weekly! }).weekly, null);
  assert.equal(schedule(morning, { ...p, lastMorning: date }).morning, false);
  assert.equal(schedule(morning, { ...p, paused: true }).weekly, null);
  assert.equal(schedule(new Date(2026, 11, 14, 7, 59), p).morning, false);
  assert.equal(schedule(morning, { ...defaults(), enabled: true }).weekly, null);
  assert.equal(schedule(morning, { ...p, weekday: 1 }).weekly, date);
  assert.equal(reviewEnd(date), "2026-12-13");
  assert.equal(reviewEnd("2026-12-13"), "2026-12-13");
  assert.equal(reviewEnd("2026-01-01"), "2025-12-28");
});

test("calendar dates survive daylight saving and damaged preferences fail closed", () => {
  assert.equal(day(new Date(2026, 2, 29, 0, 30), 1), "2026-03-30");
  assert.equal(day(new Date(2026, 9, 25, 23, 45), -1), "2026-10-24");
  for (const raw of ["{", '{"enabled":true,"seen":null}', '{"enabled":"yes"}', '{"muted":{}}']) {
    assert.deepEqual(parsePreferences(raw), defaults());
  }
});

test("late arrivals displace stale work but never the user's focus or another deadline", () => {
  const old = Array.from({ length: 30 }, (_, n) => ({ ...queue[0], id: "old" + n, date: "2026-10-10" }));
  const today = Array.from({ length: 20 }, (_, n) => ({
    ...queue[0],
    id: "now" + n,
    priority: n === 0 ? 1 : 4,
  }));
  const data = {
    ...report,
    queue: [...old, ...today],
    remaining: [{ ...queue[0], id: "focus", date: null }],
  };
  const p = { ...defaults(), focus: "focus", seen: { [date]: ["x", "y", "z"] } };
  const shown = exposure(data, p, ["now18", "now19"]);
  assert.deepEqual(
    shown.cards.map((i) => i.id),
    ["focus", "now0", "now18"],
  );
  assert.equal(shown.overdue.length, 30);
  assert.equal(shown.overflow.length, 18);
  assert.equal(shown.visible.length, 51);
  const synced = parsePreferences(JSON.stringify(p));
  synced.hidden.now0 = "dismissed";
  synced.hidden.now18 = "2026-12-15";
  const fresh = exposure(data, synced);
  assert.equal(fresh.cards.length, 3);
  assert.equal(fresh.overflow.length, 16);
  assert.equal(fresh.cards[0].id, "focus");
  assert.ok(!fresh.cards.some((i) => i.id.startsWith("old")));
});
test("private reminder checks local date, quiet hours, snooze, completion, permissions and deduplication", () => {
  const now = new Date(2026, 11, 14, 9, 30);
  const p = { ...defaults(), enabled: true };
  const settings = { enabled: true, start: "22:00", end: "07:00", lead: 1 };
  const b = { ...report, queue: [queue[0]], upcoming: [{ ...queue[1], date: "2026-12-15" }] };
  assert.deepEqual(
    remindersDue(b, p, settings, now, {}).map((i) => i.id),
    ["a", "b"],
  );
  assert.equal(remindersDue(b, p, settings, new Date(2026, 11, 14, 23), {}).length, 0);
  assert.equal(remindersDue(b, p, settings, new Date(2026, 11, 15, 9), {}).length, 0);
  assert.equal(remindersDue(b, p, { ...settings, enabled: false }, now, {}).length, 0);
  assert.equal(remindersDue({ ...b, queue: [] }, p, settings, now, { b: date }).length, 0);
  p.hidden.a = "2026-12-16";
  assert.equal(remindersDue(b, p, settings, now, { b: date }).length, 0);
});
test("only toggled checkboxes gain a completion stamp and due date survives reopening", () => {
  const line = {
    id: "a",
    type: "checkListItem",
    content: [{ type: "text", text: "Call @due(2026-12-14)" }],
    children: [],
  };
  const checked = stampBlocks([line], new Map([["a", date]]))[0];
  assert.equal(checked.content[1].text, " @completed(2026-12-14)");
  assert.deepEqual(stampBlocks([checked], new Map([["a", ""]])), [line]);
  assert.deepEqual(stampBlocks([line], new Map()), [line]);
});
test("an unsent deadline gets a week of catch-up after sleep or snooze", () => {
  const now = new Date(2026, 11, 15, 9);
  const p = { ...defaults(), enabled: true, hidden: refreshHidden({ a: "2026-12-15" }, day(now)) };
  const settings = { enabled: true, start: "21:00", end: "06:00", lead: 0 };
  const b = { ...report, date: day(now), queue: [queue[0], { ...queue[1], date: "2026-12-11" }] };
  assert.deepEqual(
    remindersDue(b, p, settings, now, {}).map((i) => i.id),
    ["a", "b"],
  );
  assert.deepEqual(
    remindersDue(b, p, settings, now, { [reminderKey(queue[0], p, b.date)]: date, "b:due": date }),
    [],
  );
});
test("rescheduling the chosen action keeps it first, without transferring its snooze", () => {
  const p = { ...defaults(), focus: "stable", hidden: { old: "dismissed" } };
  const moved = { ...queue[0], thread: "stable", id: "new", date: "2027-01-02" };
  assert.equal(exposure({ ...report, upcoming: [moved] }, p).cards[0].id, "new");
});

test("imminent arrivals survive time in a note and restart until acknowledged", () => {
  const home = deadlineChanges(null, ["old"]);
  const back = deadlineChanges(JSON.stringify(home), ["old", "new"]);
  assert.deepEqual(back.pending, ["new"]);
  const restart = deadlineChanges(JSON.stringify(back), ["old", "new", "second"]);
  assert.deepEqual(restart.pending, ["second", "new"]);
  assert.deepEqual(deadlineChanges(JSON.stringify(restart), restart.ids, "new").pending, ["second"]);
  assert.deepEqual(deadlineChanges(JSON.stringify(restart), ["old"]).pending, []);
});

test("an early reminder, due day and snooze returns each fire once across restarts", () => {
  const settings = { enabled: true, start: "21:00", end: "06:00", lead: 2 };
  const p = defaults();
  p.enabled = true;
  const item = { ...queue[0], date: "2026-12-16" };
  const sent: Record<string, string> = {};
  function check(d: number) {
    const now = new Date(2026, 11, d, 9),
      today = day(now);
    const due = remindersDue(
      { ...report, queue: [item], date: today },
      p,
      settings,
      now,
      JSON.parse(JSON.stringify(sent)),
    );
    for (const i of due) sent[reminderKey(i, p, today)] = item.date;
    return due.length;
  }
  assert.equal(check(14), 1);
  assert.equal(check(14), 0);
  assert.equal(check(15), 0);
  assert.equal(check(16), 1);
  assert.equal(check(16), 0);
  p.hidden[item.id] = "2026-12-17";
  assert.equal(check(16), 0);
  assert.equal(check(17), 1);
  assert.equal(check(17), 0);
});

test("an explicit snooze return is honored even for a deadline missed weeks ago", () => {
  const now = new Date(2026, 11, 14, 9);
  const p = { ...defaults(), enabled: true, hidden: { a: date } };
  const b = { ...report, queue: [{ ...queue[0], date: "2026-10-10" }] };
  const settings = { enabled: true, start: "21:00", end: "06:00", lead: 0 };
  assert.equal(remindersDue(b, p, settings, now, {}).length, 1);
  const sent = { [reminderKey(b.queue[0], p, date)]: date };
  assert.equal(remindersDue(b, p, settings, now, sent).length, 0);
  assert.equal(
    remindersDue({ ...b, date: day(now, 8) }, p, settings, new Date(2026, 11, 22, 9), {}).length,
    0,
  );
});
