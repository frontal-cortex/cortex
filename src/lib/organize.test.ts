import test from "node:test";
import assert from "node:assert/strict";
import {
  age,
  automatic,
  blankProfile,
  canPropose,
  eligible,
  feedback,
  prepare,
  query,
  rank,
  type Candidate,
  type Capture,
  type Finding,
} from "./organize.ts";

test("legacy counts do not cross projects, hidden episodes reset cleanly", () => {
  const f = { kind: "Topic", score: 54 } as Finding;
  const p = blankProfile();
  const less = feedback(feedback(p, f.kind, "dismissed", "a"), f.kind, "dismissed", "b");
  assert.equal(rank(f, less), rank(f, p));
  assert.equal(eligible(less, "a"), false);
  assert.equal(eligible(less, "changed"), true);
  assert.equal(rank(f, blankProfile()), 54);
  assert.equal(rank(f, feedback(p, f.kind, "accepted")), 54);
});
test("manual modes never run automatic changes, and query scopes paused projects", () => {
  const p = blankProfile();
  p.paused = ["notes/projects/book.md"];
  p.context.Focus = "notes/focus.md";
  assert.deepEqual(query(p).paused, p.paused);
  assert.deepEqual(query(p).context, [p.context.Focus]);
  assert.equal(canPropose(p), false);
  p.mode = "propose";
  assert.equal(canPropose(p), true);
  assert.equal(automatic(p), false);
  p.mode = "automatic";
  assert.equal(automatic(p), true);
});
test("ambiguous person stays blank, source and relative date are preserved", () => {
  const cap = { id: "anchor", revision: "rev", path: "notes/journal/2026-12-11.md" } as Capture;
  const item = {
    id: "item",
    people: ["alex", "alex2"],
    projects: ["book"],
    evidence: "Ask Alex.",
    due: null,
  } as Candidate;
  const a = prepare(cap, item);
  assert.equal(a.person, "");
  assert.equal(a.project, "book");
  assert.equal(a.due, null);
  assert.equal(a.anchor, "anchor");
  assert.equal(a.quote, item.evidence);
  assert.equal(age("2026-12-11", new Date(2026, 11, 14, 9)), 3);
});
