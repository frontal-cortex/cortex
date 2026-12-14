import test from "node:test";
import assert from "node:assert/strict";
import { dayGridLayout, yearLayout, weekLevel, nameWidth, majorDay, heatLevel, dayLevel, monthColumns, yearFirstWeek, YEAR_MIN_WEEKS, visibleDays, markFill, HEAT_MIN } from "./trackerLayout.ts";

test("a dashboard column month scrolls under a whole name rather than shrinking its days", () => {
  const l = dayGridLayout(500, 31, { month: true, touch: false, nameChars: 11 });
  assert.equal(l.nameW, nameWidth(11));
  assert.ok(l.nameW >= nameWidth(12), "twelve characters: Sleep by 11 is read whole");
  assert.equal(l.streakCol, false);
  assert.equal(l.scroll, true);
  assert.equal(l.dayW, 18);
  assert.equal(l.markSize, 12);
  assert.equal(l.minWidth, l.nameW + l.edge + 31 * 18 + l.edgeEnd);
  assert.equal(l.allNumbers, false);
});

test("a scrolled grid shows whole days between its edge bands", () => {
  for (const [width, touch] of [[500, false], [517, false], [340, true], [390, true]] as const) {
    const l = dayGridLayout(width, 31, { month: true, touch, nameChars: 11 });
    assert.equal(l.scroll, true);
    assert.equal(l.nameW + l.edge + l.perView * l.dayW + l.edgeEnd, width, "the days in view fill the band between the fades");
    assert.ok(l.dayW >= l.minDay);
    assert.ok(l.edge >= 12 && l.edgeEnd >= l.edge && l.edgeEnd < l.edge + l.perView);
  }
});

test("the stat columns go before a grid scrolls", () => {
  // 31 days at 18px and a name fit 700px, but not with the streak beside them.
  const l = dayGridLayout(700, 31, { month: true, touch: false, nameChars: 11 });
  assert.equal(l.scroll, false);
  assert.equal(l.streakCol, false);
  assert.equal(l.edge, 0);
});

test("a full page month shows every day number and the streak", () => {
  const l = dayGridLayout(1100, 31, { month: true, touch: false });
  assert.equal(l.streakCol, true);
  assert.equal(l.allNumbers, true);
  assert.equal(l.scroll, false);
  assert.ok(l.dayW >= 18);
  assert.equal(l.markSize, 16, "big enough to carry its tick");
  assert.ok(l.nameW + 31 * l.dayW + 56 <= 1100, "the days never slide under the name");
});

test("a phone month scrolls with thumb-sized days rather than shrinking", () => {
  const l = dayGridLayout(340, 31, { month: true, touch: true });
  assert.equal(l.scroll, true);
  assert.ok(l.dayW >= 30);
  assert.equal(l.minWidth, l.nameW + l.edge + 31 * l.dayW + l.edgeEnd);
  assert.ok(l.nameW <= 340 * 0.4, "a pinned name leaves most of the view to the days");
  assert.equal(l.allNumbers, true);
});

test("a phone week fits seven square cells with one-letter heads", () => {
  const l = dayGridLayout(340, 7, { month: false, touch: true });
  assert.equal(l.scroll, false);
  assert.ok(l.dayW >= 30, "a fingertip per day");
  assert.equal(l.dow, "short");
  assert.equal(l.weekCol, false);
  assert.ok(l.markSize >= 20 && l.markSize <= l.dayW);
  assert.ok(l.nameW >= nameWidth(12), "the names keep twelve characters");
});

test("a wide week spells the weekdays and shows both stat columns", () => {
  const l = dayGridLayout(800, 7, { month: false, touch: false });
  assert.equal(l.dow, "long");
  assert.equal(l.streakCol, true);
  assert.equal(l.weekCol, true);
  assert.equal(l.markSize, 28);
  assert.equal(l.nameW, 220);
});

test("the major day numbers skip the neighbours of today", () => {
  assert.equal(majorDay(1, false, 14), true);
  assert.equal(majorDay(15, false, 14), false);
  assert.equal(majorDay(14, true, 14), true);
  assert.equal(majorDay(10, false, 14), true);
  assert.equal(majorDay(7, false, -9), false);
});

test("heat levels run 0–4 and an unexpected day is 0", () => {
  assert.equal(heatLevel(0, 0), 0);
  assert.equal(heatLevel(0, 3), 0);
  assert.equal(heatLevel(1, 3), 2);
  assert.equal(heatLevel(3, 3), 4);
  assert.equal(heatLevel(5, 3), 4);
});

test("a habit's colour fills its marks from the chart series", () => {
  assert.equal(markFill("green"), "var(--chart-3)");
  assert.equal(markFill("gray"), "var(--chart-10)");
  assert.equal(markFill("chartreuse"), null);
  assert.equal(markFill(null), null);
});

test("a name column asks for its longest title, within bounds", () => {
  assert.equal(nameWidth(3), nameWidth(12));
  assert.ok(nameWidth(20) > nameWidth(12));
  assert.equal(nameWidth(200), 220);
});

test("a year fills a page with square weeks, and scrolls on a phone", () => {
  const wide = yearLayout(1070, 53, 11);
  assert.equal(wide.scroll, false);
  assert.ok(wide.nameW + 53 * wide.cell + 52 * wide.gap <= 1070);
  assert.ok(wide.cell >= 12);
  const phone = yearLayout(350, 53, 11);
  assert.equal(phone.scroll, true);
  assert.equal(phone.cell, HEAT_MIN);
});

test("a habit's week in the year strip", () => {
  assert.equal(weekLevel(["future", "future"], 7), "future");
  assert.equal(weekLevel(["off", "off", "future"], 7), "off");
  assert.equal(weekLevel(["missed", "missed", "off"], 7), 0);
  assert.equal(weekLevel(["done", "missed", "missed", "missed", "missed", "missed", "missed"], 7), 1);
  assert.equal(weekLevel(["done", "done", "off"], 2), 4);
});

test("a year day that asked for nothing is not scheduled, not missed", () => {
  assert.equal(dayLevel(0, 0), "off");
  assert.equal(dayLevel(0, 3), 0);
  assert.equal(dayLevel(3, 3), 4);
  assert.equal(dayLevel(1, 0), 4, "logged anyway on a free day");
});

test("a month is named over the week its 1st falls in", () => {
  // From Monday 29 Dec 2025: the 1st of January is in the first week, the
  // 1st of February (a Sunday) in the fifth.
  const days: string[] = [];
  const d = new Date(2025, 11, 29);
  for (let i = 0; i < 42; i++) {
    days.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    d.setDate(d.getDate() + 1);
  }
  assert.deepEqual(monthColumns(days), [{ col: 0, month: 0 }, { col: 4, month: 1 }]);
});

test("a span opening mid-month names that month over its first column when there is room", () => {
  const from = (y: number, m: number, d0: number, n: number) => {
    const out: string[] = [];
    const d = new Date(y, m, d0);
    for (let i = 0; i < n; i++) {
      out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
      d.setDate(d.getDate() + 1);
    }
    return out;
  };
  // Monday 7 Sep 2026: October's 1st is in the fourth week, so September
  // gets the first column.
  assert.deepEqual(monthColumns(from(2026, 8, 7, 63)).slice(0, 2), [{ col: 0, month: 8 }, { col: 3, month: 9 }]);
  // Monday 22 Dec 2025: January is named in the second week, no room for December.
  assert.deepEqual(monthColumns(from(2025, 11, 22, 21))[0], { col: 1, month: 0 });
});

test("a young tracker's year opens at its first log, never under three months", () => {
  const year = (firstLog: number) => Array.from({ length: 52 * 7 }, (_, i) => (firstLog >= 0 && i >= firstLog ? 1 : 0));
  // Six weeks of logs: the last three months.
  assert.equal(yearFirstWeek(year(46 * 7)), 52 - YEAR_MIN_WEEKS);
  // Logs since week 20: from week 20.
  assert.equal(yearFirstWeek(year(20 * 7 + 3)), 20);
  // A full year, and nothing at all: every week.
  assert.equal(yearFirstWeek(year(0)), 0);
  assert.equal(yearFirstWeek(year(-1)), 0);
  // A range shorter than three months is shown whole.
  assert.equal(yearFirstWeek(Array.from({ length: 70 }, (_, i) => (i > 50 ? 1 : 0))), 0);
});

test("a scrolled month knows which days are in view", () => {
  // 18px days, 380px beside the names, opened three days in.
  assert.deepEqual(visibleDays(54, 380, 18, 31), { first: 3, last: 23 });
  assert.deepEqual(visibleDays(0, 380, 18, 31), { first: 0, last: 20 });
  assert.deepEqual(visibleDays(10000, 380, 18, 31), { first: 30, last: 30 });
  assert.deepEqual(visibleDays(31 * 18 - 380, 380, 18, 31), { first: 10, last: 30 });
});
