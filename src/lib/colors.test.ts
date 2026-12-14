import test from "node:test";
import assert from "node:assert/strict";
import { tagStyle, tagText, optionColors, markColor, autoColor } from "./colors.ts";

test("a pill's text is its theme's tag foreground", () => {
  assert.equal(tagText("red"), "var(--tag-red-fg)");
  assert.equal(tagStyle("red").color, tagText("red"));
  assert.equal(tagStyle("red").backgroundColor, "var(--tag-red-bg)");
});

test("an unknown colour name renders neutral", () => {
  assert.equal(tagText("chartreuse"), tagText("gray"));
  assert.equal(tagText(undefined), tagText("gray"));
});

test("a chart takes a select field's option colours when they tell its categories apart", () => {
  const opts = [{ name: "work", color: "green" }, { name: "learning", color: "red" }, { name: "home" }];
  const m = optionColors(["work", "learning"], opts);
  assert.equal(m?.get("work"), markColor("green"));
  assert.equal(m?.get("learning"), markColor("red"));
  assert.equal(optionColors(["work", "home"], opts)?.get("home"), markColor(autoColor("home")), "an uncoloured option is drawn as its pill is");
  assert.equal(optionColors(["work", "Other"], opts), null, "a category that is no option keeps the chart palette");
  assert.equal(optionColors(["a", "b"], [{ name: "a", color: "blue" }, { name: "b", color: "blue" }]), null, "two of one colour would be one slice");
  assert.equal(optionColors(["a"], []), null);
});
