import test from "node:test";
import assert from "node:assert/strict";
import { tagStyle, tagText } from "./colors.ts";

test("a pill's text is its theme's tag foreground", () => {
  assert.equal(tagText("red"), "var(--tag-red-fg)");
  assert.equal(tagStyle("red").color, tagText("red"));
  assert.equal(tagStyle("red").backgroundColor, "var(--tag-red-bg)");
});

test("an unknown colour name renders neutral", () => {
  assert.equal(tagText("chartreuse"), tagText("gray"));
  assert.equal(tagText(undefined), tagText("gray"));
});
