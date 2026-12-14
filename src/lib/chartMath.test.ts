import test from "node:test";
import assert from "node:assert/strict";
import { niceTicks, compactNumber, fullNumber, allIntegers, xLabel, sortXs, orderSeries, toggleSelection, plotLayout, fillTimeGaps, timeAxis, timeBucket, measureLabel, BAND_MAX, countTicks, foldSlivers, barAxis } from "./chartMath.ts";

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
  assert.equal(xLabel("2026-07", { locale: "en-GB" }), "Jul 2026");
  assert.equal(xLabel("2026-12-14", { locale: "en-GB", now: new Date(2026, 0, 1) }), "14 Dec");
  assert.equal(xLabel("2026-12-14", { locale: "en-US", now: new Date(2026, 0, 1) }), "Dec 14");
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
  assert.deepEqual(niceTicks(0, 1, 4, "zero", true), [0, 1], "a count of one tops out at one");
  assert.deepEqual(niceTicks(0, 2, 4, "zero", true), [0, 1, 2]);
  assert.deepEqual(niceTicks(0, 3, 4, "zero", true), [0, 1, 2, 3]);
  assert.deepEqual(niceTicks(0, 7, 4, "zero", true), [0, 2, 4, 6, 8]);
  assert.deepEqual(niceTicks(0, 9, 4, "zero", true), [0, 5, 10]);
  assert.deepEqual(niceTicks(0, 38, 4, "zero", true), [0, 10, 20, 30, 40]);
  assert.deepEqual(countTicks(0, 1), [0, 1], "a count of one tops out at one");
  assert.deepEqual(countTicks(0, 4), [0, 1, 2, 3, 4]);
  assert.deepEqual(countTicks(0, 5), niceTicks(0, 5, 4, "zero", true));
  assert.deepEqual(countTicks(0, 0), [0, 1]);
  assert.deepEqual(countTicks(0, 7), niceTicks(0, 7, 4, "zero", true), "a larger count takes the round steps");
  assert.deepEqual(countTicks(-2, 3), niceTicks(-2, 3, 4, "zero", true));
  assert.ok(niceTicks(0, 0, 4, "zero", true).every(Number.isInteger));
  assert.equal(allIntegers([0, 2, 5]), true);
  assert.equal(allIntegers([0, 2.5]), false);
});

test("a small fraction keeps its second decimal", () => {
  assert.equal(compactNumber(0.25), "0.25");
  assert.equal(compactNumber(0.5), "0.5");
  assert.equal(compactNumber(7.5), "7.5");
});

test("the top tick is the first round number at or past the data", () => {
  assert.deepEqual(niceTicks(0, 1500), [0, 500, 1000, 1500], "no step of headroom on top");
  assert.deepEqual(niceTicks(0, 1, 4, "zero", true).at(-1), 1);
  for (const [lo, hi, int] of [[0, 1, true], [0, 7, true], [0, 0.4, false], [5, 5, false], [0, 1549, false]] as const) {
    const t = niceTicks(lo, hi, 4, "zero", int);
    assert.ok(t.length >= 2 && t.at(-1)! >= hi, `${lo}..${hi} reaches the data`);
    assert.ok(t.at(-2)! < hi || hi === 0, `${lo}..${hi} stops at the first tick past it`);
  }
});

test("the plot fills its width; bars stay marks, centred in equal slots", () => {
  const two = plotLayout(1070, 2);
  assert.equal(two.plotW, 1070, "two values still span the view");
  assert.equal(two.slot, 535);
  assert.equal(two.bw, BAND_MAX, "a bar never grows into a slab");
  assert.equal(plotLayout(300, 2).plotW, 300);
  const many = plotLayout(1070, 40);
  assert.ok(Math.abs(many.slot - 1070 / 40) < 1e-9);
  assert.ok(many.bw < many.slot, "air between neighbours");
  // Side-by-side series share a band: each bar is narrower than one alone.
  assert.ok(plotLayout(400, 4, 3).bw < plotLayout(400, 4, 1).bw);
});

test("a sparse time series runs on to now, at least a few periods long", () => {
  // Two weeks with tasks done, today a Monday later: four weeks ending this one.
  const weeks = timeAxis(["2026-12-07", "2026-12-14"], "2026-12-16");
  assert.equal(weeks.length, 4);
  assert.equal(weeks.at(-1), "2026-12-14", "ends at the current week (its Monday)");
  assert.equal(weeks[0], "2026-11-23");
  assert.deepEqual(timeAxis(["2026-11", "2026-12"], "2026-12-14"), ["2026-09", "2026-10", "2026-11", "2026-12"], "four months");
  assert.equal(timeAxis(["2026-12-10"], "2026-12-14").length, 7, "a week of days");
  assert.deepEqual(timeAxis(["2026-12-10"], "2026-12-14").slice(-1), ["2026-12-14"]);
  assert.deepEqual(timeAxis(["2026-Q4"], "2026-12-14"), ["2026-Q1", "2026-Q2", "2026-Q3", "2026-Q4"]);
  assert.deepEqual(timeAxis(["2026-09"], "2026-12-14").slice(-4), ["2026-09", "2026-10", "2026-11", "2026-12"], "empty months up to now");
  // A long series keeps its own start; planned dates past today keep their end.
  const long = timeAxis(["2026-01", "2026-12"], "2026-12-14");
  assert.equal(long.length, 12);
  assert.equal(timeAxis(["2027-03"], "2026-12-14").at(-1), "2027-03");
  // Data years back does not stretch to today past the cap.
  assert.equal(timeAxis(["2019-01-01", "2019-01-03"], "2026-12-14").at(-1), "2019-01-03");
  assert.deepEqual(timeAxis(["Dining", "Housing"], "2026-12-14"), ["Dining", "Housing"], "categories are left alone");
});

test("a bar chart starts at its first bucket with a value", () => {
  const months = ["2026-01", "2026-02", "2026-03", "2026-10", "2026-11", "2026-12"];
  const live = new Set(["2026-11", "2026-12"]);
  assert.deepEqual(barAxis(months, (x) => live.has(x), "2026-12-14"), ["2026-09", "2026-10", "2026-11", "2026-12"],
    "empty months before the data go, down to the shortest run");
  assert.equal(barAxis(months, () => true, "2026-12-14").length, 12, "a series with values from January keeps them");
  assert.equal(barAxis(months, () => false, "2026-12-14")[0], "2026-01", "all empty: nothing to trim to");
  assert.deepEqual(barAxis(["Dining", "Housing"], () => false, "2026-12-14"), ["Dining", "Housing"]);
});

test("a run of Mondays is weeks, other dates are days", () => {
  assert.equal(timeBucket(["2026-12-07", "2026-12-21"]), "week");
  assert.equal(timeBucket(["2026-12-07", "2026-12-08"]), "day");
  assert.equal(timeBucket(["2026-07", "2026-08"]), "month");
  assert.equal(timeBucket(["Groceries"]), null);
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

test("the y axis is captioned with what it measures", () => {
  assert.equal(measureLabel("amount"), "Amount");
  assert.equal(measureLabel("title"), "Count", "a title is only ever counted");
  assert.equal(measureLabel("days_left"), "Days left");
  assert.equal(measureLabel("amount", "Total amount"), "Total amount");
});

test("a donut folds two or more slivers into Other, and keeps a lone one", () => {
  const pts = [{ x: "Housing", y: 1150 }, { x: "Groceries", y: 159.3 }, { x: "Dining", y: 3.8 }, { x: "Subscriptions", y: 10.99 }, { x: "Transport", y: 45 }];
  assert.deepEqual(foldSlivers(pts).map((p) => p.x), ["Housing", "Groceries", "Transport", "Other"]);
  assert.equal(foldSlivers(pts).at(-1)!.y, 3.8 + 10.99);
  const one = [{ x: "A", y: 100 }, { x: "B", y: 1 }];
  assert.deepEqual(foldSlivers(one), one);
});
