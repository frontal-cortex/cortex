// Run with `npm run test:lib` (node's built-in runner; no bundler needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree, parseExplorerSort, formatExplorerSort, sortNotes, folderNotePath, displayTitle, isJournalDay, withoutJournalDays } from "./fileTree.ts";
import type { NoteEntry } from "./commands.ts";

const note = (path: string, title: string, extra: Partial<NoteEntry> = {}): NoteEntry => ({
  path, title, note_type: null, tags: [], modified: 0, created: null, icon: null, parent: null, ...extra,
});

const notes = [
  note("notes/b.md", "Beta", { modified: 20, created: "2024-02-01", note_type: "meeting" }),
  note("notes/a.md", "Alpha", { modified: 30, created: "2024-03-01" }),
  note("notes/c.md", "Gamma", { modified: 10, created: null, note_type: "note" }),
  note("notes/sub/d.md", "Delta", { modified: 40 }),
];

const titles = (sort: string) =>
  buildTree(notes, "notes/", [], parseExplorerSort(sort)).map((n) => n.name);

test("parse tolerates bare fields, case and junk", () => {
  assert.deepEqual(parseExplorerSort("modified-desc"), { field: "modified", dir: "desc" });
  assert.deepEqual(parseExplorerSort("Created"), { field: "created", dir: "asc" });
  assert.deepEqual(parseExplorerSort("size-desc"), { field: "name", dir: "asc" });
  assert.deepEqual(parseExplorerSort(undefined), { field: "name", dir: "asc" });
  assert.equal(formatExplorerSort({ field: "type", dir: "desc" }), "type-desc");
});

test("folders stay first and alphabetical whatever the sort", () => {
  assert.deepEqual(titles("name-asc"), ["sub", "Alpha", "Beta", "Gamma"]);
  assert.deepEqual(titles("name-desc"), ["sub", "Gamma", "Beta", "Alpha"]);
  assert.deepEqual(titles("modified-desc"), ["sub", "Alpha", "Beta", "Gamma"]);
  assert.deepEqual(titles("modified-asc"), ["sub", "Gamma", "Beta", "Alpha"]);
});

test("missing created / type sort last in both directions", () => {
  assert.deepEqual(titles("created-asc"), ["sub", "Beta", "Alpha", "Gamma"]);
  assert.deepEqual(titles("created-desc"), ["sub", "Alpha", "Beta", "Gamma"]);
  assert.deepEqual(titles("type-asc"), ["sub", "Beta", "Gamma", "Alpha"]);
  assert.deepEqual(titles("type-desc"), ["sub", "Gamma", "Beta", "Alpha"]);
});

test("name breaks ties so the order is stable", () => {
  const same = [note("notes/y.md", "Y", { modified: 5 }), note("notes/x.md", "X", { modified: 5 })]
    .map((n) => ({ note: n, name: n.title }));
  assert.deepEqual(sortNotes(same, { field: "modified", dir: "desc" }).map((s) => s.name), ["X", "Y"]);
});

// ── Folder notes ──────────────────────────────────────────────────────────────

test("a folder's _index.md is the folder's page, not a note inside it", () => {
  const tree = buildTree([
    note("notes/work/_index.md", "Work 🚀"),
    note("notes/work/a.md", "Alpha"),
    note("notes/loose.md", "Loose"),
  ], "notes/");
  const work = tree[0];
  assert.equal(work.type, "dir");
  if (work.type !== "dir") return;
  assert.equal(work.name, "Work 🚀", "the page's title names the folder");
  assert.equal(work.note?.path, "notes/work/_index.md");
  assert.deepEqual(work.children.map((n) => n.name), ["Alpha"], "the page is not listed among the folder's notes");
});

test("an untitled folder page keeps the folder's name, and Obsidian's folder/folder.md counts too", () => {
  const tree = buildTree([
    note("notes/work/_index.md", "Untitled"),
    note("notes/ideas/ideas.md", "Ideas"),
    note("notes/ideas/one.md", "One"),
    note("notes/plain/x.md", "X"),
  ], "notes/");
  const [ideas, plain, work] = tree;
  assert.equal(work.type === "dir" && work.name, "work");
  assert.equal(work.type === "dir" && work.note?.path, "notes/work/_index.md");
  assert.equal(ideas.type === "dir" && ideas.note?.path, "notes/ideas/ideas.md");
  assert.deepEqual(ideas.type === "dir" ? ideas.children.map((n) => n.name) : [], ["One"]);
  assert.equal(plain.type === "dir" && plain.note, null);
});

test("_index.md prevails when a folder has both conventions", () => {
  const tree = buildTree([
    note("notes/work/work.md", "Old style"),
    note("notes/work/_index.md", "New style"),
  ], "notes/");
  const work = tree[0];
  assert.equal(work.type === "dir" && work.note?.path, "notes/work/_index.md");
  assert.deepEqual(work.type === "dir" ? work.children.map((n) => n.name) : [], ["Old style"]);
});

test("folderNotePath and displayTitle agree on what a folder page is called", () => {
  assert.equal(folderNotePath("notes/work/"), "notes/work/_index.md");
  assert.equal(folderNotePath("notes/work"), "notes/work/_index.md");
  assert.equal(displayTitle(note("notes/work/_index.md", "")), "work");
  assert.equal(displayTitle(note("notes/my-stuff/_index.md", "Untitled")), "my stuff");
  assert.equal(displayTitle(note("notes/untitled-2026-09-27.md", "")), "Untitled");
});

test("a day's note is one named for a date under a journal folder", () => {
  assert.equal(isJournalDay("notes/journal/2026-12-27.md"), true);
  assert.equal(isJournalDay("notes/journal/sam/2026-12-27.md"), true);
  assert.equal(isJournalDay("notes/Journal/2026-12-27.md"), true);
  assert.equal(isJournalDay("notes/journal/how-i-journal.md"), false);
  assert.equal(isJournalDay("notes/2026-12-27.md"), false);
  assert.equal(isJournalDay("notes/journal/2026-12-27-trip.md"), false);
});

test("the tree leaves the days' notes to the calendar, and a folder of nothing else with them", () => {
  const all = [
    note("notes/journal/2026-12-26.md", "2026-12-26"),
    note("notes/journal/sam/2026-12-27.md", "2026-12-27"),
    note("notes/plan.md", "Plan"),
  ];
  const dirs = ["notes/journal/", "notes/journal/sam/", "notes/empty/"];
  const left = withoutJournalDays(all, dirs);
  assert.deepEqual(left.notes.map((n) => n.path), ["notes/plan.md"]);
  assert.deepEqual(left.dirs, ["notes/empty/"]);
  assert.deepEqual(buildTree(left.notes, "notes/", left.dirs).map((n) => n.name), ["empty", "Plan"]);
});

test("a journal folder holding something else stays, without its days", () => {
  const all = [
    note("notes/journal/2026-12-26.md", "2026-12-26"),
    note("notes/journal/how-i-journal.md", "How I journal"),
  ];
  const left = withoutJournalDays(all, ["notes/journal/"]);
  assert.deepEqual(left.dirs, ["notes/journal/"]);
  const [journal] = buildTree(left.notes, "notes/", left.dirs);
  assert.deepEqual(journal.type === "dir" ? journal.children.map((n) => n.name) : [], ["How I journal"]);
});

test("a vault with no journal is handed back as it came", () => {
  const all = [note("notes/plan.md", "Plan")];
  const dirs = ["notes/empty/"];
  const left = withoutJournalDays(all, dirs);
  assert.equal(left.notes, all);
  assert.equal(left.dirs, dirs);
});
