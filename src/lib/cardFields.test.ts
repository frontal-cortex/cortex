import test from "node:test";
import assert from "node:assert/strict";
import { rankCardFields, leadField, isOverdue } from "./cardFields.ts";

const task = [
  { key: "title" },
  { key: "area", type: "select" },
  { key: "days_left", type: "formula", computed: true },
  { key: "completed", type: "date", date: true },
  { key: "due", type: "date", date: true },
  { key: "project", type: "text" },
  { key: "priority", type: "select" },
  { key: "status", type: "status" },
];

test("status, then priority and due, then the rest; derived and completion last", () => {
  assert.deepEqual(
    rankCardFields(task).map((f) => f.key),
    ["status", "priority", "due", "area", "title", "project", "days_left", "completed"],
  );
});

test("fields of one kind keep the view's order", () => {
  const f = [{ key: "b", type: "text" }, { key: "a", type: "text" }];
  assert.deepEqual(rankCardFields(f).map((x) => x.key), ["b", "a"]);
});

test("the lead is the status, unless the view is grouped by it", () => {
  assert.equal(leadField(task)?.key, "status");
  assert.equal(leadField(task, "status"), null);
  assert.equal(leadField([{ key: "area", type: "select" }]), null);
  // An untyped `status` column still leads; a `status` that is a date does not.
  assert.equal(leadField([{ key: "status" }])?.key, "status");
  assert.equal(leadField([{ key: "status", type: "date", date: true }]), null);
});

test("a past due day is overdue until the row is done", () => {
  assert.equal(isOverdue("2026-12-13", "2026-12-14"), true);
  assert.equal(isOverdue("2026-12-14", "2026-12-14"), false);
  assert.equal(isOverdue("2026-12-13", "2026-12-14", "done"), false);
  assert.equal(isOverdue("2026-12-13", "2026-12-14", "Doing"), true);
  assert.equal(isOverdue("", "2026-12-14"), false);
});
