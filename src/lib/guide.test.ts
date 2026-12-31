import { test } from "node:test";
import assert from "node:assert/strict";
import { collectionOf, guidePath, isGuide } from "./guide.ts";
import { isCollectionRow } from "./rows.ts";

test("a collection's guide sits beside its page and is not a row", () => {
  assert.equal(guidePath("backlog"), "collections/backlog/_agents.md");
  assert.equal(isGuide("collections/backlog/_agents.md"), true);
  assert.equal(isGuide("collections/backlog/_index.md"), false);
  assert.equal(isGuide("notes/_agents.md"), false);
  assert.equal(isCollectionRow("collections/backlog/_agents.md"), false);
});

test("the collection of a page, a row and a guide; none outside collections/", () => {
  assert.equal(collectionOf("collections/backlog/_index.md"), "backlog");
  assert.equal(collectionOf("collections/backlog/first-task.md"), "backlog");
  assert.equal(collectionOf("collections/backlog/_agents.md"), "backlog");
  assert.equal(collectionOf("notes/backlog/first-task.md"), null);
  assert.equal(collectionOf("collections/backlog"), null);
});
