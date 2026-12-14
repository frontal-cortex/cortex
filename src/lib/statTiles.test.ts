import test from "node:test";
import assert from "node:assert/strict";
import { deltaOf, deltaSense, isChangeLabel, statUnits, unitSide } from "./statTiles.ts";

test("a comparison is a change; the entry can say which way is good", () => {
  assert.ok(isChangeLabel("vs last month"));
  assert.ok(isChangeLabel("Weight change"));
  assert.ok(isChangeLabel("Δ weight"));
  assert.ok(!isChangeLabel("Saved"));
  assert.ok(!isChangeLabel("Versatility"));
  assert.equal(deltaSense(undefined, "vs last month"), "up");
  assert.equal(deltaSense({ delta: "invert" }, "vs last month"), "down");
  assert.equal(deltaSense({ delta: "false" }, "vs last month"), null);
  assert.equal(deltaSense({ delta: "true" }, "Net"), "up");
  assert.equal(deltaSense({}, "Net"), null);
});

test("a rise is good or bad by the tile's sense", () => {
  assert.deepEqual(deltaOf(34.7, "up"), { glyph: "▲", tone: "good" });
  assert.deepEqual(deltaOf(34.7, "down"), { glyph: "▲", tone: "bad" });
  assert.deepEqual(deltaOf(-3, "down"), { glyph: "▼", tone: "good" });
  assert.deepEqual(deltaOf(0, "up"), { glyph: "", tone: "flat" });
});

test("a currency symbol goes before, a word after", () => {
  assert.equal(unitSide("€"), "prefix");
  assert.equal(unitSide("$"), "prefix");
  assert.equal(unitSide("kg"), "suffix");
  assert.equal(unitSide("kcal"), "suffix");
});

test("units come from the entry, the schema, or the tiles a formula adds up", () => {
  const entries = [
    { label: "Spent", field: "amount", source: "collections/expenses" },
    { label: "Earned", field: "amount", source: "collections/income", format: "currency" },
    { label: "Net", expr: "Earned - Spent", format: "currency" },
    { label: "Saved", expr: "net / earned * 100", format: "percent" },
    { label: "Weight", field: "kg", unit: "kg" },
  ];
  const schema = (source: string, field: string) => (field === "amount" ? "€" : undefined);
  const formats = new Map([["Spent", "currency"], ["Earned", "currency"], ["Net", "currency"]]);
  const units = statUnits(entries, schema, "collections/expenses", (l) => formats.get(l));
  assert.equal(units.get("Spent"), "€");
  assert.equal(units.get("Net"), "€");
  assert.equal(units.get("Saved"), undefined);
  assert.equal(units.get("Weight"), "kg");
});
