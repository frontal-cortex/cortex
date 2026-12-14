import test from "node:test";
import assert from "node:assert/strict";
import { splitHint } from "./settingsHint.ts";

test("a short hint is shown whole", () => {
  assert.deepEqual(splitHint("Lean the page a little, or set it in italic."), { lead: "Lean the page a little, or set it in italic.", rest: null });
});

test("a long hint keeps its first sentence and folds the rest", () => {
  const h = "Once you have been typing this long the sidebar steps aside. It comes back on the toggle, on Escape, when the pointer reaches the left edge, or when you click away.";
  assert.deepEqual(splitHint(h), {
    lead: "Once you have been typing this long the sidebar steps aside.",
    rest: "It comes back on the toggle, on Escape, when the pointer reaches the left edge, or when you click away.",
  });
});

test("dots inside words and abbreviations don't end the sentence", () => {
  const h = "A colors.toml in Omarchy's shape, e.g. the one your desktop writes (~ expands) to its state folder. Empty = use Theme, which is what most people want here.";
  assert.equal(splitHint(h).lead, "A colors.toml in Omarchy's shape, e.g. the one your desktop writes (~ expands) to its state folder.");
});

test("a tail too short to be worth a More stays inline", () => {
  const h = "Panels slide and controls fade in, and the sidebar glides when it hides or comes back again. Off = instant.";
  assert.equal(splitHint(h).rest, null);
});

test("one long sentence is shown whole", () => {
  const h = "Which packs are installed, at which version, with a hash per file so update and remove can tell your edits from the originals";
  assert.equal(splitHint(h).rest, null);
});
