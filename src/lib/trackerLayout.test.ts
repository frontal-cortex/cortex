import test from "node:test";
import assert from "node:assert/strict";
import { dayGridLayout, majorDay, heatLevel, markFill } from "./trackerLayout.ts";

test("a dashboard column keeps a real name column and fits a month without scrolling", () => {
  const l = dayGridLayout(500, 31, { month: true, touch: false });
  assert.equal(l.nameW, 108);
  assert.equal(l.streakCol, false);
  assert.equal(l.scroll, false);
  assert.ok(l.dayW >= 12);
  assert.ok(l.nameW + 31 * l.dayW <= 500, "the days never slide under the name");
  assert.equal(l.allNumbers, false);
});

test("a full page month shows every day number and the streak", () => {
  const l = dayGridLayout(1100, 31, { month: true, touch: false });
  assert.equal(l.streakCol, true);
  assert.equal(l.allNumbers, true);
  assert.equal(l.scroll, false);
});

test("a phone month scrolls with thumb-sized days rather than shrinking", () => {
  const l = dayGridLayout(340, 31, { month: true, touch: true });
  assert.equal(l.scroll, true);
  assert.equal(l.dayW, 28);
  assert.equal(l.minWidth, l.nameW + 31 * 28);
  assert.equal(l.allNumbers, true);
});

test("a phone week fits seven square cells with one-letter heads", () => {
  const l = dayGridLayout(340, 7, { month: false, touch: true });
  assert.equal(l.scroll, false);
  assert.ok(l.dayW >= 28);
  assert.equal(l.dow, "short");
  assert.equal(l.weekCol, false);
  assert.ok(l.markSize >= 20 && l.markSize <= l.dayW);
  assert.ok(l.nameW > 108, "room the days do not need goes to the names");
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
