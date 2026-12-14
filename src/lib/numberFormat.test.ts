import test from "node:test";
import assert from "node:assert/strict";
import { plainNumber, percentNumber, numberFormat, numberTone, columnDecimals, fixedNumber } from "./numberFormat.ts";

test("a plain number is grouped with at most two decimals", () => {
  assert.equal(plainNumber(1549.094), numberFormat(0, 2).format(1549.09));
  assert.equal(plainNumber(12), numberFormat(0, 0).format(12));
  assert.equal(plainNumber(0.25), numberFormat(2, 2).format(0.25));
  assert.equal(plainNumber(Infinity), "—");
});

test("a share keeps one decimal", () => {
  assert.equal(percentNumber(51.634), `${numberFormat(1, 1).format(51.6)}%`);
  assert.equal(percentNumber(96), "96%");
  assert.equal(percentNumber(NaN), "—");
});

test("formatters are made once per option set", () => {
  assert.equal(numberFormat(0, 2), numberFormat(0, 2));
});

test("a number's tone: negative warns, zero is quiet", () => {
  assert.equal(numberTone(-1), "negative");
  assert.equal(numberTone(0), "zero");
  assert.equal(numberTone(3), null);
  assert.equal(numberTone(null), null);
  assert.equal(numberTone(NaN), null);
});

test("a column's decimals follow its most precise value, at most two", () => {
  assert.equal(columnDecimals([1, 2, "3"]), 0);
  assert.equal(columnDecimals([12.5, 3]), 1);
  assert.equal(columnDecimals([12.5, "3.25", null, ""]), 2);
  assert.equal(columnDecimals([3.14159]), 2);
  assert.equal(columnDecimals(["n/a", undefined]), 0);
});

test("a fixed number keeps whole numbers whole and ungrouped", () => {
  assert.equal(fixedNumber(2024, 0), "2024");
  assert.equal(fixedNumber(12.5, 2), "12.50");
  assert.equal(fixedNumber(-1, 0), "-1");
});
