import test from "node:test";
import assert from "node:assert/strict";
import { fitColumns } from "./fitColumns.ts";

test("columns fit in order while there is room beside the title", () => {
  // 500 wide: the title keeps 200, 300 left for 100-wide columns.
  assert.equal(fitColumns(500, [100, 100, 100, 100]), 3);
  assert.equal(fitColumns(500, [100, 100, 100, 100], { reserved: 60 }), 2);
});

test("a column that does not fit ends the run, so the order stays the priority", () => {
  assert.equal(fitColumns(500, [100, 250, 50]), 1);
});

test("a narrow column keeps the title's minimum", () => {
  assert.equal(fitColumns(200, [60, 60], { titleMin: 120 }), 1);
  assert.equal(fitColumns(100, [60], { titleMin: 120 }), 0);
});

test("unmeasured shows everything", () => {
  assert.equal(fitColumns(0, [100, 100]), 2);
});
