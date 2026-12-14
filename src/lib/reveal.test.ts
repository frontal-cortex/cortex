import test from "node:test";
import assert from "node:assert/strict";
import { revealDelta, revealRoom } from "./reveal.ts";

const pane = { top: 40, bottom: 900 };

test("a bar with room under it stays where it is", () => {
  assert.equal(revealDelta({ top: 180, bottom: 210 }, pane, 280), 0);
});

test("a bar near the bottom comes up to the top of the pane", () => {
  assert.equal(revealDelta({ top: 670, bottom: 700 }, pane, 280), 670 - 40 - 12);
});

test("a bar below the fold comes up too", () => {
  assert.equal(revealDelta({ top: 1300, bottom: 1330 }, pane, 200), 1300 - 40 - 12);
});

test("a bar scrolled above the pane comes back down", () => {
  assert.equal(revealDelta({ top: -100, bottom: -70 }, pane, 200), -100 - 40 - 12);
});

test("the room is three rows, less in a short pane", () => {
  assert.equal(revealRoom(860), 280);
  assert.equal(revealRoom(300), 135);
});
