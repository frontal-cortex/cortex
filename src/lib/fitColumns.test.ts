import test from "node:test";
import assert from "node:assert/strict";
import { fitColumns, balancedColumns } from "./fitColumns.ts";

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

test("tiles even out across rows instead of leaving one alone", () => {
  // 4 tiles where 3 fit: two rows of two.
  assert.equal(balancedColumns(400, 4, 120, 12), 2);
  // 6 tiles where 4 fit: two rows of three.
  assert.equal(balancedColumns(540, 6, 120, 12), 3);
  // 5 tiles where 4 fit: three and two.
  assert.equal(balancedColumns(540, 5, 120, 12), 3);
  // Room for all of them: one row.
  assert.equal(balancedColumns(1100, 6, 120, 12), 6);
});

test("a narrow column stacks tiles; an unmeasured one keeps them on one row", () => {
  assert.equal(balancedColumns(200, 4, 120, 12), 1);
  assert.equal(balancedColumns(0, 4, 120, 12), 4);
  assert.equal(balancedColumns(500, 0, 120, 12), 1);
});
