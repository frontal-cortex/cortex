import test from "node:test";
import assert from "node:assert/strict";
import { plainNumber, percentNumber, numberFormat } from "./numberFormat.ts";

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
