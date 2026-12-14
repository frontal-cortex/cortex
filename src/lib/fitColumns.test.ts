import test from "node:test";
import assert from "node:assert/strict";
import { fitColumns, balancedColumns, contentWidth } from "./fitColumns.ts";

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

test("a table in a pane narrowed by the side peek: what fits, fits whole", () => {
  // The Projects "Open" table at 511px: tick 28, add-property 36, the row
  // actions or "4 hidden" 81; priority, status (selects), deadline, days left.
  const widths = [112, 112, 104, 84];
  const reserved = 28 + 81 + 36;
  const n = fitColumns(511, widths, { reserved, titleMin: 160 });
  assert.equal(n, 1);
  const title = 511 - reserved - widths.slice(0, n).reduce((a, b) => a + b, 0);
  // The title keeps at least 40%, and the drawn columns add up to the width.
  assert.ok(title >= 511 * 0.4);
  assert.equal(reserved + title + widths.slice(0, n).reduce((a, b) => a + b, 0), 511);
});

test("stat tiles: a 255px dashboard column takes one to a row, a phone two", () => {
  assert.equal(balancedColumns(255, 4, 132, 12), 1);
  assert.equal(balancedColumns(350, 6, 132, 12), 2);
  assert.equal(balancedColumns(1072, 6, 132, 12), 6);
});

test("a column is as wide as its widest value or its header, within bounds", () => {
  const author = contentWidth([["Donella H. Meadows"], ["Susanna Clarke"]], "text", "Author");
  assert.ok(author >= 18 * 7 + 16, `the full name fits (${author})`);
  const prio = contentWidth([["p1"], ["p3"]], "pill", "Priority");
  assert.ok(prio < 90, `a short pill column stays narrow (${prio})`);
  assert.ok(prio >= 8 * 6.6 + 14 + 16, "but its header fits");
  assert.equal(contentWidth([["x".repeat(200)]], "text", "Notes", { max: 280 }), 280);
  assert.equal(contentWidth([], "text", "", { min: 56 }), 56);
  const multi = contentWidth([["work", "home"]], "pill", "Area");
  assert.ok(multi > contentWidth([["work"]], "pill", "Area"));
});
