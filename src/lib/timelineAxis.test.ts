import test from "node:test";
import assert from "node:assert/strict";
import { monthSpans, monthLabel, barLabelInside, labelWidth, openingScroll, offSide, clippedEnds, spanLabel } from "./timelineAxis.ts";

test("months are cut to the axis at both ends and cover every day once", () => {
  const spans = monthSpans(new Date(2026, 10, 23), 56); // Mon 23 Nov, eight weeks
  assert.deepEqual(spans.map((s) => [s.start, s.days, s.month, s.year]), [[0, 8, 10, 2026], [8, 31, 11, 2026], [39, 17, 0, 2027]]);
  assert.equal(spans.reduce((n, s) => n + s.days, 0), 56);
});

test("a month is named as fully as its width allows", () => {
  assert.equal(monthLabel(11, 2026, 31 * 18), "December 2026");
  assert.equal(monthLabel(11, 2026, 31 * 3), "Dec 2026");
  assert.equal(monthLabel(10, 2026, 8 * 4), "Nov");
  assert.equal(monthLabel(10, 2026, 4), "");
});

test("a bar carries its title only when the title fits", () => {
  assert.equal(barLabelInside(200, "Move flat"), true);
  assert.equal(barLabelInside(40, "Move flat"), false);
  assert.equal(barLabelInside(18, "M"), false);
});

test("the label column follows the longest title within its bounds", () => {
  assert.equal(labelWidth([]), 120);
  assert.equal(labelWidth(["Move flat"]), 120);
  assert.equal(labelWidth(["A rather long project title for the timeline"]), 200);
  const mid = labelWidth(["Website relaunch"]);
  assert.ok(mid > 120 && mid < 200);
});

test("the axis opens on the earlier bars when today stays in view", () => {
  // Everything since the first bar fits: start just before it.
  assert.equal(openingScroll(600, 200, 900), 176);
  // The first bar is long past: today no further right than the last quarter.
  assert.equal(openingScroll(2000, 100, 800), 1400);
  // Nothing earlier than today: today a third of the way in.
  assert.equal(openingScroll(1200, 1500, 900), 900);
  assert.equal(openingScroll(100, 0, 900), 0);
});

test("a bar wholly outside the visible stretch says which side it is on", () => {
  assert.equal(offSide(0, 100, 200, 800), "left");
  assert.equal(offSide(900, 1000, 200, 800), "right");
  assert.equal(offSide(150, 250, 200, 800), null);
  assert.equal(offSide(100, 900, 200, 800), null);
});

test("a bar running past the visible stretch is cued at that end only", () => {
  assert.deepEqual(clippedEnds(500, 1200, 0, 900), { start: false, end: true });
  assert.deepEqual(clippedEnds(-50, 300, 0, 900), { start: true, end: false });
  assert.deepEqual(clippedEnds(-50, 1200, 0, 900), { start: true, end: true });
  assert.deepEqual(clippedEnds(100, 300, 0, 900), { start: false, end: false });
  assert.deepEqual(clippedEnds(1000, 1200, 0, 900), { start: false, end: false }, "wholly off: the edge hint's job");
});

test("a bar names its dates as briefly as they allow", () => {
  assert.equal(spanLabel("2026-11-09", "2026-11-16"), "9 – 16 Nov");
  assert.equal(spanLabel("2026-11-23", "2027-01-14"), "23 Nov – 14 Jan");
  assert.equal(spanLabel("2026-12-14", "2026-12-14"), "14 Dec");
  assert.equal(spanLabel("2026-11-09", "2027-11-16"), "9 Nov – 16 Nov");
});
