// Run with `npm run test:lib` (node's built-in runner; no bundler needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { aboutSection, hasContent, isBlankDocument, sameSection, sectionAtLine, type PageBlock } from "./pageSections.ts";

const p = (id: string, text = "", children: PageBlock[] = []): PageBlock =>
  ({ id, type: "paragraph", content: text ? [{ type: "text", text, styles: {} }] : [], children });
const h = (id: string, text: string): PageBlock => ({ id, type: "heading", content: [{ type: "text", text, styles: {} }] });
const views = (id: string, collection = ""): PageBlock => ({ id, type: "collectionViews", props: { collection } });

test("blank lines are not content; text, links, tables and images are", () => {
  assert.equal(hasContent(p("a")), false);
  assert.equal(hasContent(p("a", "   ")), false);
  assert.equal(hasContent(p("a", "hi")), true);
  assert.equal(hasContent({ id: "l", type: "paragraph", content: [{ type: "link", href: "x", content: [] }] }), true);
  assert.equal(hasContent({ id: "t", type: "table", content: { type: "tableContent", rows: [] } }), true);
  assert.equal(hasContent({ id: "i", type: "image", props: { url: "x" } }), true);
  assert.equal(hasContent(p("a", "", [p("b", "nested")])), true);
});

test("the about section is the text after the page's own views", () => {
  const doc = [h("t", "Intro"), views("v"), p("e"), h("h", "How"), p("a", "One row per task."), p("b", "More."), p("z")];
  assert.deepEqual(aboutSection(doc, "tasks"), { afterId: "v", leadId: "a", ids: ["e", "h", "a", "b", "z"] });
});

test("a dashboard under the views stays in sight: the section is the prose after it", () => {
  const cols: PageBlock = { id: "c", type: "columnList", children: [{ id: "c1", type: "column", children: [p("x", "Your habits")] }] };
  const doc = [views("v"), cols, h("h", "Charts"), { id: "w", type: "cortexView" }, p("a", "Every habit is a row."), p("b", "Tick one.")];
  assert.deepEqual(aboutSection(doc, "habits"), { afterId: "w", leadId: "a", ids: ["a", "b"] });
  assert.equal(aboutSection([views("v"), p("a", "intro"), { id: "w", type: "cortexView" }], "habits"), null);
});

test("views naming this collection count; another collection's do not", () => {
  assert.equal(aboutSection([views("v", "books"), p("a", "x")], "tasks"), null);
  assert.equal(aboutSection([views("v", "tasks"), p("a", "x")], "tasks")?.leadId, "a");
});

test("no section when only blank lines follow the views, or there are none", () => {
  assert.equal(aboutSection([p("a", "x"), views("v"), p("z")], "tasks"), null);
  assert.equal(aboutSection([p("a", "x")], "tasks"), null);
});

test("a section of headings only leads with its heading", () => {
  assert.equal(aboutSection([views("v"), h("h", "Notes")], "tasks")?.leadId, "h");
});

test("nested blocks belong to the section", () => {
  assert.deepEqual(aboutSection([views("v"), p("a", "x", [p("c", "y")])], "tasks")?.ids, ["a", "c"]);
});

test("sameSection compares the blocks, not the object", () => {
  const doc = [views("v"), p("a", "x")];
  assert.equal(sameSection(aboutSection(doc, "t"), aboutSection(doc, "t")), true);
  assert.equal(sameSection(aboutSection(doc, "t"), aboutSection([...doc, p("b", "y")], "t")), false);
  assert.equal(sameSection(null, null), true);
  assert.equal(sameSection(null, aboutSection(doc, "t")), false);
});

test("a blank document has nothing but empty lines", () => {
  assert.equal(isBlankDocument([p("a")]), true);
  assert.equal(isBlankDocument([p("a"), p("b", " ")]), true);
  assert.equal(isBlankDocument([p("a"), p("b", "x")]), false);
  assert.equal(isBlankDocument([{ id: "c", type: "checkListItem", content: [] }]), true);
});

test("the current section is the last heading past the line, none above the first", () => {
  const hs = [{ id: "a", top: 300 }, { id: "b", top: 900 }, { id: "c", top: 1500 }];
  assert.equal(sectionAtLine(hs, 100), null);
  assert.equal(sectionAtLine(hs, 300), "a");
  assert.equal(sectionAtLine(hs, 1000), "b");
  assert.equal(sectionAtLine(hs, 5000), "c");
  assert.equal(sectionAtLine([{ id: "a", top: null }, { id: "b", top: 50 }], 100), "b");
});
