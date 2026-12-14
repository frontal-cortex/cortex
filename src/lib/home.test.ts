import test from "node:test";
import assert from "node:assert/strict";
import { homeDatabases, databaseSummary, jumpBackIn, greeting } from "./home.ts";

const n = (path: string, extra: Partial<{ title: string; note_type: string; modified: number; parent: string }> = {}) => ({
  path,
  title: extra.title ?? path.split("/").slice(-2).join(" "),
  note_type: extra.note_type ?? null,
  modified: extra.modified ?? 0,
  parent: extra.parent ?? null,
});

const vault = [
  n("collections/tasks/_index.md", { title: "Tasks", note_type: "database" }),
  n("collections/tasks/a.md"),
  n("collections/tasks/b.md"),
  n("collections/tasks/_template-tasks.md"),
  n("collections/budget/_index.md", { title: "Budget", note_type: "database" }),
  n("collections/accounts/_index.md", { title: "Accounts", note_type: "database", parent: "budget" }),
  n("collections/accounts/x.md"),
  n("collections/books/_index.md", { title: "Books", note_type: "database" }),
  ...Array.from({ length: 8 }, (_, i) => n(`collections/db${i}/_index.md`, { title: `Db ${i}`, note_type: "database" })),
  n("notes/ideas/second-brain.md", { modified: 30 }),
  n("notes/tour/writing.md", { modified: 50 }),
  n("templates/daily.md", { modified: 99 }),
];

test("home lists every top-level database, with rows and nested databases", () => {
  const dbs = homeDatabases(vault);
  assert.equal(dbs.length, 11, "no cap: all of them");
  assert.deepEqual(dbs.slice(0, 3).map((d) => d.note.title), ["Books", "Budget", "Db 0"]);
  const tasks = dbs.find((d) => d.note.title === "Tasks")!;
  assert.deepEqual([tasks.rows, tasks.children], [2, 0], "templates are not rows");
  const budget = dbs.find((d) => d.note.title === "Budget")!;
  assert.deepEqual([budget.rows, budget.children], [0, 1]);
  assert.ok(!dbs.some((d) => d.note.title === "Accounts"), "nested databases stay under their parent");
});

test("a database's summary line", () => {
  assert.equal(databaseSummary({ rows: 2, children: 0 }), "2 rows");
  assert.equal(databaseSummary({ rows: 1, children: 0 }), "1 row");
  assert.equal(databaseSummary({ rows: 0, children: 3 }), "3 databases");
  assert.equal(databaseSummary({ rows: 4, children: 1 }), "1 database · 4 rows");
  assert.equal(databaseSummary({ rows: 0, children: 0 }), "Empty");
  assert.equal(databaseSummary({ rows: 4, children: 1 }, "short"), "4 rows");
  assert.equal(databaseSummary({ rows: 0, children: 7 }, "short"), "7 databases");
  assert.equal(databaseSummary({ rows: 0, children: 0 }, "short"), "Empty");
  assert.equal(databaseSummary({ rows: 3, children: 0 }, "short"), "3 rows");
});

test("jump back in: opened notes first, else the latest changed pages", () => {
  assert.deepEqual(
    jumpBackIn(vault, ["notes/ideas/second-brain.md", "gone.md"], []).map((x) => x.path),
    ["notes/ideas/second-brain.md"],
  );
  assert.deepEqual(
    jumpBackIn(vault, [], []).map((x) => x.path),
    ["notes/tour/writing.md", "notes/ideas/second-brain.md"],
    "no rows, database pages or templates",
  );
  assert.deepEqual(jumpBackIn(vault, [], ["notes/tour/writing.md"]).map((x) => x.path), ["notes/ideas/second-brain.md"]);
  const blank = n("notes/untitled-3.md", { title: "Untitled", modified: 99 });
  assert.deepEqual(
    jumpBackIn([...vault, blank], [blank.path, "notes/ideas/second-brain.md"], []).map((x) => x.path),
    ["notes/ideas/second-brain.md"],
    "an untitled page is not somewhere to jump back to",
  );
});

test("greeting by hour", () => {
  assert.equal(greeting(8), "Good morning");
  assert.equal(greeting(14), "Good afternoon");
  assert.equal(greeting(21), "Good evening");
  assert.equal(greeting(2), "Good evening");
});
