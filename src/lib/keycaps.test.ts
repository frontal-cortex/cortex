import test from "node:test";
import assert from "node:assert/strict";
import { chordCaps, keyCaps } from "./keycaps.ts";

test("a chord is one cap per key", () => {
  assert.deepEqual(chordCaps("Ctrl+Shift+P"), ["Ctrl", "Shift", "P"]);
  assert.deepEqual(chordCaps("Ctrl+,"), ["Ctrl", ","]);
  assert.deepEqual(chordCaps("Ctrl++"), ["Ctrl", "+"]);
  assert.deepEqual(chordCaps("Enter"), ["Enter"]);
  assert.deepEqual(chordCaps("Escape"), ["Esc"], "named as keyboards print it");
  assert.deepEqual(chordCaps("Shift+Delete"), ["Shift", "Del"]);
});

test("mac glyphs run together are split into caps", () => {
  assert.deepEqual(chordCaps("⌘⇧K"), ["⌘", "⇧", "K"]);
  assert.deepEqual(chordCaps("⌘Enter"), ["⌘", "Enter"]);
  assert.deepEqual(chordCaps("⇧"), ["⇧"]);
});

test("keys pressed in turn and alternatives", () => {
  assert.deepEqual(keyCaps("↑ ↓ / j k"), [["↑", "↓"], ["j", "k"]]);
  assert.deepEqual(keyCaps("Tab / Shift+Tab"), [["Tab"], ["Shift", "Tab"]]);
  assert.deepEqual(keyCaps("Shift+↑ ↓"), [["Shift", "↑", "↓"]]);
  assert.deepEqual(keyCaps("/"), [["/"]]);
  assert.deepEqual(keyCaps("?"), [["?"]]);
});
