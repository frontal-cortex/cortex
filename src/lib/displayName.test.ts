import test from "node:test";
import assert from "node:assert/strict";
import { displayName, inlineName } from "./displayName.ts";

test("a snake or kebab key reads as a sentence", () => {
  assert.equal(displayName("days_left"), "Days left");
  assert.equal(displayName("next_milestone"), "Next milestone");
  assert.equal(displayName("monthly-budget"), "Monthly budget");
  assert.equal(displayName("open__tasks"), "Open tasks");
  assert.equal(displayName("title"), "Title");
});

test("a label wins, and a key someone cased keeps its casing", () => {
  assert.equal(displayName("days_left", "Days to go"), "Days to go");
  assert.equal(displayName("days_left", "  "), "Days left");
  assert.equal(displayName("ISBN"), "ISBN");
  assert.equal(displayName("Due date"), "Due date");
  assert.equal(displayName("dueDate"), "DueDate");
});

test("nothing to say is the key itself", () => {
  assert.equal(displayName(""), "");
  assert.equal(displayName("_"), "_");
});

test("mid-sentence a name keeps the key's casing", () => {
  assert.equal(inlineName("due_date"), "due date");
  assert.equal(inlineName("ISBN"), "ISBN");
  assert.equal(inlineName("due_date", "Deadline"), "Deadline");
});

test("a collection's row is named in the singular", async () => {
  const { rowNoun, newRowLabel } = await import("./displayName.ts");
  assert.equal(rowNoun("tasks"), "task");
  assert.equal(rowNoun("milestones"), "milestone");
  assert.equal(rowNoun("goal-milestones"), "goal milestone");
  assert.equal(rowNoun("categories"), "category");
  assert.equal(rowNoun("people"), "person");
  assert.equal(rowNoun("expenses"), "expense");
  assert.equal(rowNoun("boxes"), "box");
  assert.equal(rowNoun("habit-log"), "habit log entry");
  assert.equal(rowNoun("journal"), "journal entry");
  assert.equal(rowNoun("status"), "status");
  assert.equal(newRowLabel("tasks"), "New task");
  assert.equal(newRowLabel("tasks", "Doing"), "New task in Doing");
  assert.equal(newRowLabel(null), "New row");
});
