import test from "node:test";
import assert from "node:assert/strict";
import { rankNotes, rankByLabel, matchRange, textTier, Tier, folderLabel, withoutTemplates, isTemplatePath, noteName, mergeResults, groupHeading, sharedTag, folderHints, commandGroup, byCommandGroup, templateName } from "./results.ts";

const note = (title: string, path: string, tags: string[] = []) => ({ title, path, tags });

test("title matches outrank tag and path matches", () => {
  const notes = [
    note("Books", "collections/books/_index.md", ["tour"]),
    note("Reading list", "notes/tour/reading.md"),
    note("Tour: Writing", "notes/tour/writing.md"),
    note("Detour notes", "notes/ideas/detour.md"),
    note("Tour: Linking", "notes/tour/linking.md"),
  ];
  const ranked = rankNotes(notes, "tour");
  assert.deepEqual(ranked.map((r) => r.item.title), [
    "Tour: Writing", "Tour: Linking", // title prefix, in the given order
    "Detour notes",                   // title substring
    "Books",                          // by tag
    "Reading list",                   // by path
  ]);
  assert.equal(ranked[3].tag, "tour", "a tag hit says which tag matched");
});

test("tiers: exact, prefix, word prefix, substring", () => {
  assert.equal(textTier("Tour", "tour"), Tier.Exact);
  assert.equal(textTier("Tour: Writing", "tour"), Tier.Prefix);
  assert.equal(textTier("Tour: Writing", "writ"), Tier.WordPrefix);
  assert.equal(textTier("Detour", "tour"), Tier.Substring);
  assert.equal(textTier("Books", "tour"), null);
  assert.equal(textTier("Books", "  "), null);
});

test("commands rank by label, then by description", () => {
  const items = [
    { label: "Toggle sidebar", d: "" },
    { label: "Import…", d: "a CSV file into a collection" },
    { label: "New collection", d: "" },
  ];
  assert.deepEqual(
    rankByLabel(items, "coll", (i) => i.label, (i) => i.d).map((i) => i.label),
    ["New collection", "Import…"],
  );
  assert.equal(rankByLabel(items, "", (i) => i.label).length, 3, "an empty query keeps everything");
});

test("the highlight prefers a word start", () => {
  assert.deepEqual(matchRange("Detour: tour notes", "tour"), [8, 12]);
  assert.deepEqual(matchRange("Detour", "TOUR"), [2, 6]);
  assert.equal(matchRange("Books", "tour"), null);
});

test("a result's folder drops the notes/ root", () => {
  assert.equal(folderLabel("notes/tour/writing.md"), "tour");
  assert.equal(folderLabel("notes/a.md"), "");
  assert.equal(folderLabel("collections/books/dune.md"), "collections / books");
});

test("templates are left out unless the query asks for them by path", () => {
  const notes = [{ path: "notes/a.md" }, { path: "templates/daily.md" }];
  assert.deepEqual(withoutTemplates(notes, "daily").map((n) => n.path), ["notes/a.md"]);
  assert.deepEqual(withoutTemplates(notes, "templates/da").length, 2);
  assert.deepEqual(withoutTemplates(notes, "path:templates").length, 2);
  assert.equal(isTemplatePath("templates/x.md"), true);
  assert.equal(isTemplatePath("notes/templates/x.md"), false);
});

test("a note's name: its title, or words from the file when the title is not a name", () => {
  assert.equal(noteName({ title: "Weekly review", path: "notes/weekly.md" }), "Weekly review");
  assert.equal(noteName({ title: "{{title}}", path: "templates/daily-with-habits.md" }), "Daily with habits");
  assert.equal(noteName({ title: "{{date}} sitting", path: "templates/meeting.md" }), "Meeting");
  assert.equal(noteName({ title: "AGENTS", path: "AGENTS.md" }), "Agents");
  assert.equal(noteName({ title: "VAULT", path: "VAULT.md" }), "Vault");
  // An acronym someone typed as the title stays theirs.
  assert.equal(noteName({ title: "NASA", path: "notes/space.md" }), "NASA");
  assert.equal(noteName({ title: "", path: "notes/untitled-2026-01-02.md" }), "Untitled");
});

test("mergeResults orders title, tag, path, then body hits, without repeats", () => {
  const notes = [
    note("Tour: Linking", "notes/tour/linking.md", ["tour/linking"]),
    note("Welcome", "notes/welcome.md", ["tour"]),
    note("Other", "notes/tour/other.md"),
  ];
  const ranked = rankNotes(notes, "tour");
  const body = [{ title: "Welcome", path: "notes/welcome.md", tags: [] }, { title: "Ideas", path: "notes/ideas.md", tags: [] }];
  const rows = mergeResults(ranked, body);
  assert.deepEqual(rows.map((r) => [r.item.path, r.group]), [
    ["notes/tour/linking.md", "title"],
    ["notes/welcome.md", "tag"],
    ["notes/tour/other.md", "path"],
    ["notes/ideas.md", "body"],
  ]);
  assert.equal(rows[1].tag, "tour");
  assert.deepEqual(rows.map((_, i) => groupHeading(rows, i)), ["Titles", "Tagged #tour", "Folders", "In the text"]);
  assert.equal(mergeResults(ranked, body, 0).length, 3, "body hits can be capped");
});

test("a list from one group has no section labels", () => {
  const rows = mergeResults(rankNotes([note("Alpha", "a.md"), note("Alps", "b.md")], "al"), []);
  assert.equal(groupHeading(rows, 0), null);
  assert.equal(groupHeading(rows, 1), null);
});

test("the tag group names its tag only when its notes share one", () => {
  const rows = mergeResults(rankNotes([note("Alpha", "a.md"), note("B", "b.md", ["alpha"]), note("C", "c.md", ["alphabet"])], "alpha"), []);
  assert.equal(sharedTag(rows), null);
  assert.equal(groupHeading(rows, 1), "Tagged");
  const one = mergeResults(rankNotes([note("Alpha", "a.md"), note("B", "b.md", ["alpha"])], "alpha"), []);
  assert.equal(groupHeading(one, 1), "Tagged #alpha");
});

test("a folder hint repeated down a whole group is dropped", () => {
  const rows = mergeResults(rankNotes([
    note("Tour: A", "notes/tour/a.md"), note("Tour: B", "notes/tour/b.md"), note("Books", "collections/books/_index.md", ["tour"]),
  ], "tour"), []);
  assert.deepEqual(folderHints(rows), ["", "", "collections / books"]);
  const mixed = mergeResults(rankNotes([note("Tour: A", "notes/tour/a.md"), note("Tour: B", "notes/ideas/b.md")], "tour"), []);
  assert.deepEqual(folderHints(mixed), ["tour", "ideas"]);
});

test("palette commands list by section, in order within each", () => {
  assert.equal(commandGroup("button:0:Log"), "On this page");
  assert.equal(commandGroup("tpl:daily.md"), "Templates");
  assert.equal(commandGroup("something-new"), "Vault");
  const ids = ["sync", "graph", "new-note", "toggle-sidebar", "today", "button:0:Go"].map((id) => ({ id }));
  assert.deepEqual(byCommandGroup(ids).map((c) => c.id), ["button:0:Go", "new-note", "today", "graph", "toggle-sidebar", "sync"]);
});

test("templates go by their title, never their slug", () => {
  const notes = [
    { title: "Meeting", path: "templates/meeting.md" },
    { title: "{{date}}", path: "templates/daily-with-habits.md" },
  ];
  assert.equal(templateName("meeting.md", notes), "Meeting");
  assert.equal(templateName("daily-with-habits.md", notes), "Daily with habits");
  assert.equal(templateName("weekly_review.md", []), "Weekly review");
});
