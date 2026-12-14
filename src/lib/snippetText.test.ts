// Run with `npm run test:lib` (node's built-in runner; no bundler needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { plainSnippet } from "./snippetText.ts";

test("line-start syntax goes: headings, bullets, tasks, quotes, callouts", () => {
  assert.equal(plainSnippet("## <mark>Notes</mark>"), "<mark>Notes</mark>");
  assert.equal(plainSnippet("- [x] Delete the old app"), "Delete the old app");
  assert.equal(plainSnippet("- [ ] Draft the brief"), "Draft the brief");
  assert.equal(plainSnippet("1. First step"), "First step");
  assert.equal(plainSnippet("> [!tip] Keyboard first"), "Keyboard first");
  assert.equal(plainSnippet("> quoted"), "quoted");
});

test("a multi-line search hit reads as one line, blocks set off by a dot", () => {
  assert.equal(
    plainSnippet("…files into `<mark>notes</mark>/`\n- [x] Delete the old app\n## <mark>Notes</mark>\nFinished a week…"),
    "…files into <mark>notes</mark>/ · Delete the old app · <mark>Notes</mark> · Finished a week…",
  );
  // Lines of one paragraph run on.
  assert.equal(plainSnippet("a wrapped\nparagraph"), "a wrapped paragraph");
  // Blank lines vanish.
  assert.equal(plainSnippet("one\n\ntwo"), "one · two");
});

test("emphasis, code, strike and highlight lose their markers", () => {
  assert.equal(plainSnippet("**When:** {{date}} {{time}} **Who:**"), "When: date time Who:");
  assert.equal(plainSnippet("**Linked from** lists this page"), "Linked from lists this page");
  assert.equal(plainSnippet("some *soft* and _quiet_ words"), "some soft and quiet words");
  assert.equal(plainSnippet("~~gone~~ and ==lit== and `code`"), "gone and lit and code");
  // Bold cut in half by the snippet's edge.
  assert.equal(plainSnippet("…a **bold start"), "…a bold start");
});

test("wiki links, embeds and Markdown links read as what they show", () => {
  assert.equal(plainSnippet("See <mark>[[Second Brain]]</mark>."), "See <mark>Second Brain</mark>.");
  assert.equal(plainSnippet("![[Second Brain]]"), "Second Brain");
  assert.equal(plainSnippet("[[Second Brain|the note on linking]]"), "the note on linking");
  assert.equal(plainSnippet("[[Second Brain#Why links matter]]"), "Second Brain › Why links matter");
  // A match inside the brackets marks the whole label.
  assert.equal(plainSnippet("[[<mark>Plan</mark>|the plan]]"), "<mark>the plan</mark>");
  assert.equal(plainSnippet("See [Rust](https://rust-lang.org) and ![pic](assets/x.png)"), "See Rust and pic");
});

test("ordinary text is left alone", () => {
  assert.equal(plainSnippet("if a == b and c == d"), "if a == b and c == d");
  assert.equal(plainSnippet("days_left and snake_case_names"), "days_left and snake_case_names");
  assert.equal(plainSnippet("2 * 3 * 4"), "2 * 3 * 4");
  assert.equal(plainSnippet("C# and F# — fine"), "C# and F# — fine");
  assert.equal(plainSnippet("a - b"), "a - b");
  assert.equal(plainSnippet("#tag stays"), "#tag stays");
});

test("HTML tags go, their text stays", () => {
  assert.equal(plainSnippet("Some <u>underlined</u> text"), "Some underlined text");
  assert.equal(plainSnippet("<details><summary>Toggle</summary>"), "Toggle");
});
