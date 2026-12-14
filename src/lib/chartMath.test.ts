import test from "node:test";
import assert from "node:assert/strict";
import { niceTicks, compactNumber, fullNumber, allIntegers, xLabel, sortXs, orderSeries, toggleSelection, plotLayout, fillTimeGaps, BAND_MAX, PLOT_MIN } from "./chartMath.ts";

test("axis ticks land on round numbers past the maximum", () => {
  assert.deepEqual(niceTicks(0, 6900), [0, 2000, 4000, 6000, 8000]);
  assert.deepEqual(niceTicks(0, 7512.1), [0, 2000, 4000, 6000, 8000]);
  assert.deepEqual(niceTicks(0, 38), [0, 10, 20, 30, 40]);
  assert.deepEqual(niceTicks(-50, 100), [-50, 0, 50, 100]);
  assert.deepEqual(niceTicks(0, 0), [0, 0.25, 0.5, 0.75, 1]);
});

test("values on bars are short, values in tooltips are full", () => {
  assert.equal(compactNumber(950), "950");
  assert.equal(compactNumber(1549.09), "1.5k");
  assert.equal(compactNumber(6900), "6.9k");
  assert.equal(compactNumber(12345), "12k");
  assert.equal(compactNumber(3400000), "3.4M");
  assert.equal(compactNumber(12.5), "12.5");
  assert.equal(compactNumber(2000), "2k");
  assert.equal(fullNumber(1549.09), "1,549.09");
});

test("bucketed x values read as months and days", () => {
  assert.equal(xLabel("2026-07"), "Jul 2026");
  assert.equal(xLabel("2026-09-14"), "14 Sep");
  assert.equal(xLabel("Groceries"), "Groceries");
  assert.deepEqual(sortXs(["2026-09", "2026-07", "2026-08", "2026-07"]), ["2026-07", "2026-08", "2026-09"]);
  assert.deepEqual(sortXs(["10", "9", "100"]), ["9", "10", "100"]);
});

test("the biggest series stacks first", () => {
  const s = orderSeries([
    { name: "Dining", points: [{ x: "a", y: 10 }] },
    { name: "Housing", points: [{ x: "a", y: 1150 }, { x: "b", y: 1150 }] },
    { name: "Bank fees", points: [{ x: "a", y: 10 }] },
  ]);
  assert.deepEqual(s.map((x) => x.name), ["Housing", "Bank fees", "Dining"]);
});

test("clicking isolates a series, clicking again shows all, a modifier adds", () => {
  assert.deepEqual(toggleSelection([], "Food", false), ["Food"]);
  assert.deepEqual(toggleSelection(["Food"], "Food", false), []);
  assert.deepEqual(toggleSelection(["Food"], "Rent", false), ["Rent"]);
  assert.deepEqual(toggleSelection(["Food"], "Rent", true), ["Food", "Rent"]);
  assert.deepEqual(toggleSelection(["Food", "Rent"], "Food", true), ["Rent"]);
});

test("a line fits its data; a bar keeps its zero", () => {
  // Seven weigh-ins between 86.7 and 87.8 kg: from zero this is a flat line.
  const fit = niceTicks(86.7, 87.8, 4, "fit");
  assert.ok(fit[0] >= 86, `fits the data, starts at ${fit[0]}`);
  assert.ok(fit[fit.length - 1] <= 89, `and stops near it, ends at ${fit[fit.length - 1]}`);
  assert.equal(niceTicks(86.7, 87.8)[0], 0, "the default is still a zero baseline");
  assert.equal(niceTicks(86.7, 87.8, 4, "zero")[0], 0);
});

test("a fitted axis with one point still has a range", () => {
  const ticks = niceTicks(72, 72, 4, "fit");
  assert.ok(ticks.length >= 2, "never a zero-height axis");
  assert.ok(ticks[0] <= 72 && ticks[ticks.length - 1] >= 72, "and the point is on it");
});

test("a count axis steps by whole numbers", () => {
  assert.deepEqual(niceTicks(0, 1, 4, "zero", true), [0, 1, 2], "never just 0 and 1");
  assert.deepEqual(niceTicks(0, 3, 4, "zero", true), [0, 1, 2, 3]);
  assert.deepEqual(niceTicks(0, 7, 4, "zero", true), [0, 2, 4, 6, 8]);
  assert.deepEqual(niceTicks(0, 9, 4, "zero", true), [0, 5, 10]);
  assert.deepEqual(niceTicks(0, 38, 4, "zero", true), [0, 10, 20, 30, 40]);
  assert.ok(niceTicks(0, 0, 4, "zero", true).every(Number.isInteger));
  assert.equal(allIntegers([0, 2, 5]), true);
  assert.equal(allIntegers([0, 2.5]), false);
});

test("a small fraction keeps its second decimal", () => {
  assert.equal(compactNumber(0.25), "0.25");
  assert.equal(compactNumber(0.5), "0.5");
  assert.equal(compactNumber(7.5), "7.5");
});

test("an axis has at least three ticks", () => {
  for (const [lo, hi, int] of [[0, 1, true], [0, 2, true], [0, 0, true], [0, 0.4, false], [5, 5, false]] as const) {
    assert.ok(niceTicks(lo, hi, 4, "zero", int).length >= 3, `${lo}..${hi}`);
  }
});

test("a few bars sit near their axis; many share the width", () => {
  const two = plotLayout(1070, 2);
  assert.equal(two.plotW, PLOT_MIN, "two bars get a short plot, not 1070px");
  assert.ok(two.bw <= BAND_MAX);
  assert.equal(plotLayout(300, 2).plotW, 300, "never wider than there is room for");
  const many = plotLayout(1070, 40);
  assert.equal(many.plotW, 1070);
  assert.ok(Math.abs(many.slot - 1070 / 40) < 1e-9);
  assert.ok(plotLayout(1070, 8).plotW >= 8 * 80 - 1e-9);
  // Side-by-side series share a band: each bar is narrower than one alone.
  assert.ok(plotLayout(1070, 4, 3).bw < plotLayout(1070, 4, 1).bw);
});

test("empty time buckets between data are put back", () => {
  assert.deepEqual(fillTimeGaps(["2026-11-23", "2026-12-07"]), ["2026-11-23", "2026-11-30", "2026-12-07"], "weeks (Mondays)");
  assert.deepEqual(fillTimeGaps(["2026-12-07", "2026-12-14"]), ["2026-12-07", "2026-12-14"]);
  assert.deepEqual(fillTimeGaps(["2026-12-08", "2026-12-10"]), ["2026-12-08", "2026-12-09", "2026-12-10"], "days");
  assert.deepEqual(fillTimeGaps(["2026-11", "2027-02"]), ["2026-11", "2026-12", "2027-01", "2027-02"], "months across a year");
  assert.deepEqual(fillTimeGaps(["2026-Q3", "2027-Q1"]), ["2026-Q3", "2026-Q4", "2027-Q1"]);
  assert.deepEqual(fillTimeGaps(["2024", "2026"]), ["2024", "2025", "2026"]);
  assert.deepEqual(fillTimeGaps(["Dining", "Housing"]), ["Dining", "Housing"], "categories are left alone");
  assert.deepEqual(fillTimeGaps(["1", "5"]), ["1", "5"], "so are plain numbers");
  const far = ["2020-01-01", "2026-01-01"];
  assert.deepEqual(fillTimeGaps(far), far, "a span too long to fill stays as it is");
});
