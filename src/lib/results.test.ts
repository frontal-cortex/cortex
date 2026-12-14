import test from "node:test";
import assert from "node:assert/strict";
import { rankNotes, rankByLabel, matchRange, textTier, Tier, folderLabel } from "./results.ts";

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
