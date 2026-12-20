import test from "node:test";
import assert from "node:assert/strict";
import { homeAgenda, homeDatabases, databaseSummary, jumpBackIn, greeting } from "./home.ts";

const n = (
  path: string,
  extra: Partial<{ title: string; note_type: string; modified: number; parent: string }> = {},
) => ({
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
  ...Array.from({ length: 8 }, (_, i) =>
    n(`collections/db${i}/_index.md`, { title: `Db ${i}`, note_type: "database" }),
  ),
  n("notes/ideas/second-brain.md", { modified: 30 }),
  n("notes/tour/writing.md", { modified: 50 }),
  n("templates/daily.md", { modified: 99 }),
];

test("home lists every top-level database, with rows and nested databases", () => {
  const dbs = homeDatabases(vault);
  assert.equal(dbs.length, 11, "no cap: all of them");
  assert.deepEqual(
    dbs.slice(0, 3).map((d) => d.note.title),
    ["Books", "Budget", "Db 0"],
  );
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
  assert.deepEqual(
    jumpBackIn(vault, [], ["notes/tour/writing.md"]).map((x) => x.path),
    ["notes/ideas/second-brain.md"],
  );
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

import { defaults, exposure, type BriefItem } from "./brief.ts";

test("a new vault never offers generated instructions as writing to continue", () => {
  const files = [n("AGENTS.md"), n("VAULT.md")];
  assert.deepEqual(jumpBackIn(files, [], []), []);
  assert.deepEqual(
    jumpBackIn(
      files,
      files.map((n) => n.path),
      [],
    ),
    [],
  );
  assert.equal(jumpBackIn([...files, n("notes/Agents.md")], [], []).length, 1);
});

const today = "2026-12-16";
const item = (id: string, date: string | null, priority = 3): BriefItem => ({
  id,
  title: id,
  priority,
  date,
  path: id + ".md",
  kind: "checkbox",
  reason: "",
  occurrence: 1,
});
function agenda(queue: BriefItem[], focus?: string, hidden: Record<string, string> = {}) {
  const shown = exposure(
    {
      queue,
      date: today,
      monday: "2026-12-14",
      completed: [],
      followups: [],
      captures: [],
      reviews: [],
      skipped: 0,
      remaining: [],
    },
    { ...defaults(), focus, hidden },
  );
  return homeAgenda(shown, today, focus);
}
test("a more urgent late task leads ahead of today's routine work, but never overrides a chosen focus", () => {
  const queue = [item("email", today), item("bill", "2026-12-14", 1), item("draft", null)];
  assert.equal(agenda(queue).first?.id, "bill");
  assert.equal(agenda(queue, "draft").first?.id, "draft");
  assert.equal(agenda(queue, "draft", { draft: "dismissed", bill: "2026-12-17" }).first?.id, "email");
});
test("Home counts the whole day, groups dates and keeps a late task in a short list", () => {
  const queue = [
    ...Array.from({ length: 6 }, (_, i) => item(String(i), today)),
    item("late", "2026-12-14", 4),
    item("later", "2026-12-17"),
  ];
  const { first, rows, remaining } = agenda(queue);
  assert.equal(first?.id, "0");
  assert.deepEqual(
    rows.map((r) => r.id),
    ["late", "1", "2"],
  );
  assert.deepEqual(
    remaining.map((r) => r.id),
    ["3", "4", "5", "later"],
  );
  assert.equal(agenda([item("late", "2026-12-14"), item("now", today)]).first.id, "late");
});
test("tomorrow cannot displace late work, even without anything due today", () => {
  const result = agenda([item("later", "2026-12-17", 1), item("late", "2026-12-10")]);
  assert.equal(result.first?.id, "late");
  assert.equal(agenda([]).first, undefined);
  assert.deepEqual(agenda([]).rows, []);
});
