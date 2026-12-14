import test from "node:test";
import assert from "node:assert/strict";
import { runLength } from "./blockRun.ts";

const blocks = [
  { id: "h", type: "heading" },
  { id: "a", type: "cortexButton" },
  { id: "b", type: "cortexButton" },
  { id: "c", type: "cortexButton" },
  { id: "p", type: "paragraph" },
  { id: "d", type: "cortexButton" },
];
const at = (id: string, step: number) => blocks[blocks.findIndex((b) => b.id === id) + step];
const prev = (id: string) => at(id, -1);
const next = (id: string) => at(id, 1);

test("every button of a run sees the whole run", () => {
  for (const id of ["a", "b", "c"]) assert.equal(runLength(id, "cortexButton", prev, next), 3);
});

test("a button alone, or broken off by another block, is a run of one", () => {
  assert.equal(runLength("d", "cortexButton", prev, next), 1);
});
