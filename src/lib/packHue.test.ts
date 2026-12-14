import test from "node:test";
import assert from "node:assert/strict";
import { packHue, PACK_HUES } from "./packHue.ts";

test("a pack's hue is stable and one of the allowed chart colours", () => {
  assert.equal(packHue("tasks"), packHue("tasks"));
  const allowed = new Set(PACK_HUES.map((n) => `var(--chart-${n})`));
  for (const id of ["tasks", "daily-note", "habit-tracker", ""]) assert.ok(allowed.has(packHue(id)), id);
});

test("the featured packs spread across the hues", () => {
  const featured = ["daily-note", "weekly-review", "meeting-notes", "one-on-one", "para-index", "tasks", "project-tracker", "reading-list", "habit-tracker"];
  const counts = new Map<string, number>();
  for (const id of featured) counts.set(packHue(id), (counts.get(packHue(id)) ?? 0) + 1);
  assert.ok(counts.size >= 5, `only ${counts.size} hues`);
  assert.ok(Math.max(...counts.values()) <= 2);
});
