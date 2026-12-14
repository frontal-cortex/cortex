// Run with `npm run test:lib` (node's built-in runner; no bundler needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { joinSoftBreaks, trimBreakIndent } from "./softBreaks.ts";

const same = (md: string) => assert.equal(joinSoftBreaks(md), md);

test("a wrapped paragraph becomes one line", () => {
  assert.equal(
    joinSoftBreaks("This is your vault: a folder of Markdown files. The app\nis a lens on those files. Open the folder\nin any editor.\n"),
    "This is your vault: a folder of Markdown files. The app is a lens on those files. Open the folder in any editor.\n",
  );
});

test("paragraphs stay apart; indent and stray spaces are dropped at the seam", () => {
  assert.equal(joinSoftBreaks("one\n   two\n\nthree \nfour"), "one two\n\nthree four");
});

test("hard breaks stay: two trailing spaces or a backslash", () => {
  same("Roses are red  \nviolets are blue");
  same("Roses are red\\\nviolets are blue");
  // An escaped backslash is not a break.
  assert.equal(joinSoftBreaks("a path C:\\\\\nnext"), "a path C:\\\\ next");
  // After a hard break the next pair still joins.
  assert.equal(joinSoftBreaks("a  \nb\nc"), "a  \nb c");
});

test("fenced code is left alone, both fence kinds and cortex fences", () => {
  same("```js\nconst a = 1;\nconst b = 2;\n```\n");
  same("~~~\nline one\nline two\n~~~\n");
  same("```cortex-view\nsource: collections/books\ntype: table\n```\n");
  same("```cortex-button\nlabel: Log today\naction: add-row\n```\n");
  // A longer fence is only closed by one at least as long.
  same("````\n```\ninner\n```\nstill code\n````\n");
  // Text after the fence joins again.
  assert.equal(joinSoftBreaks("```\nx\n```\nafter\nthis"), "```\nx\n```\nafter this");
});

test("a paragraph line never swallows the fence or heading below it", () => {
  same("Code blocks are highlighted:\n```rust\nfn main() {}\n```");
  same("Some text\n# Heading\nMore text");
});

test("display maths is left alone", () => {
  same("$$\n\\int_0^1 x^2 \\, dx\n= \\frac{1}{3}\n$$\n");
  same("Before\n$$ E = mc^2 $$\nAfter");
  assert.equal(
    joinSoftBreaks("Equations render with KaTeX, or inline like\n$e^{i\\pi} + 1 = 0$:\n\n$$\na\nb\n$$"),
    "Equations render with KaTeX, or inline like $e^{i\\pi} + 1 = 0$:\n\n$$\na\nb\n$$",
  );
});

test("tables are left alone", () => {
  same("| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n");
  same("a | b\n--|--\n1 | 2\n");
  same("Intro\n| a | b |\n|---|---|\n| 1 | 2 |");
});

test("HTML blocks are left alone, pre up to its closing tag", () => {
  same("<details><summary>Toggle me</summary>\n\n* child one\n* child two\n\n</details>\n");
  same("<div>\nline one\nline two\n</div>\n");
  same("<pre>\nkeep\n\nthese lines\n</pre>");
  same('<img src="assets/x.png" alt="pic" width="480">\nCaption below');
});

test("headings and thematic breaks keep their lines", () => {
  same("## Notes\nFirst line");
  same("Para\n\n---\n\nNext");
  same("***\nafter rule");
});

test("list items: each item keeps its line, continuations join", () => {
  same("- one\n- two\n* three\n+ four\n1. five\n2) six\n");
  same("- [ ] [[Tour: Writing]] — the editor\n- [x] [[Tour: Linking]] — wiki links\n");
  assert.equal(joinSoftBreaks("- an item that\n  wraps here\n- next"), "- an item that wraps here\n- next");
  assert.equal(joinSoftBreaks("1. a step that\n   wraps\n2. b"), "1. a step that wraps\n2. b");
  assert.equal(joinSoftBreaks("- [ ] a task that\n      wraps"), "- [ ] a task that wraps");
  // Lazy continuation (no indent) is the same item in Markdown.
  assert.equal(joinSoftBreaks("- item\ncontinued"), "- item continued");
  // A nested list stays nested.
  same("- parent\n  - child\n  - child two");
  assert.equal(joinSoftBreaks("- parent\n  - child that\n    wraps"), "- parent\n  - child that wraps");
});

test("a paragraph does not join onto the list item above it after a blank", () => {
  same("- item\n\nParagraph");
});

test("blockquote continuations join; the callout's title line stays", () => {
  assert.equal(joinSoftBreaks("> quoted text that\n> wraps\n> here"), "> quoted text that wraps here");
  assert.equal(
    joinSoftBreaks("> [!tip] Keyboard first\n> `Ctrl+K` jumps to any note, `Ctrl+/` lists\n> every shortcut."),
    "> [!tip] Keyboard first\n> `Ctrl+K` jumps to any note, `Ctrl+/` lists every shortcut.",
  );
  same("> [!note]\n> Body");
  // A blank quote line is a paragraph break inside the quote.
  same("> one\n>\n> two");
  // Different depths do not join.
  same("> outer\n> > inner");
  assert.equal(joinSoftBreaks("> > a\n> > b"), "> > a b");
  // A list inside a quote.
  same("> - one\n> - two");
  assert.equal(joinSoftBreaks("> - one that\n>   wraps"), "> - one that wraps");
  // Text after a quote starts its own paragraph (no lazy join).
  same("> quote\nnot quote");
  same("Para\n> quote");
});

test("lines that are blocks in this app stay on their own", () => {
  same("See this:\n![[Second Brain]]\nand more");
  same("Watch:\n<https://www.youtube.com/watch?v=x>\nthen");
  same("A paragraph that is only a link becomes a card:\n[Cortex on GitHub](https://github.com/x/y)\nnext");
  same("Look:\n![pic](assets/x.png)\nnext");
  same("::: columns 1 2\nleft\n:::\nright\n::: end");
  same("[1]: https://example.com\n[2]: https://example.org");
  // A link inside a sentence is just text.
  assert.equal(joinSoftBreaks("See [Rust](https://rust-lang.org)\nnow."), "See [Rust](https://rust-lang.org) now.");
});

test("indented code after a blank stays", () => {
  same("Para\n\n    code line\n    more code\n\nafter");
});

test("wiki links and inline syntax pass through untouched", () => {
  assert.equal(
    joinSoftBreaks("useful — they are ordinary notes. [[Second Brain]] is a short note on why\nlinking beats filing; it stays."),
    "useful — they are ordinary notes. [[Second Brain]] is a short note on why linking beats filing; it stays.",
  );
});

test("CRLF files keep their line endings", () => {
  assert.equal(joinSoftBreaks("one\r\ntwo\r\n\r\nthree\r\n"), "one two\r\n\r\nthree\r\n");
});

test("idempotent", () => {
  const md = "Para one\nwraps\n\n- a\n  b\n\n> [!tip] T\n> x\n> y\n\n```\nq\nr\n```\n";
  assert.equal(joinSoftBreaks(joinSoftBreaks(md)), joinSoftBreaks(md));
});

const text = (t: string, styles: Record<string, unknown> = {}) => ({ type: "text", text: t, styles });

test("trimBreakIndent drops the space after a hard break", () => {
  const blocks = [
    { type: "quote", content: [text("[!tip] Keyboard first\n"), text(" "), text("Ctrl+K", { code: true }), text(" jumps")], children: [] },
    { type: "paragraph", content: [text("a\n b\n c")], children: [{ type: "paragraph", content: [text("x\n y")], children: [] }] },
  ];
  const out = trimBreakIndent(blocks);
  assert.deepEqual(out[0].content, [text("[!tip] Keyboard first\n"), text("Ctrl+K", { code: true }), text(" jumps")]);
  assert.deepEqual(out[1].content, [text("a\nb\nc")]);
  assert.deepEqual((out[1].children[0] as any).content, [text("x\ny")]);
});

test("trimBreakIndent reaches into links and leaves other text alone", () => {
  const blocks = [{
    type: "paragraph",
    content: [text("a\n"), { type: "link", href: "https://x.y", content: [text(" b")] }, text("  two spaces stay")],
    children: [],
  }];
  const out = trimBreakIndent(blocks);
  assert.deepEqual(out[0].content, [text("a\n"), { type: "link", href: "https://x.y", content: [text("b")] }, text("  two spaces stay")]);
  // Untouched blocks keep their identity-free shape.
  const plain = [{ type: "paragraph", content: [text("no breaks here")], children: [] }];
  assert.deepEqual(trimBreakIndent(plain), plain);
});

test("trimBreakIndent leaves code alone: a code block's indentation and inline code", () => {
  const blocks = [
    { type: "codeBlock", props: { language: "rust" }, content: [text("fn main() {\n    x();\n}")], children: [] },
    { type: "paragraph", content: [text("a\n"), text(" b", { code: true })], children: [] },
  ];
  assert.deepEqual(trimBreakIndent(blocks), blocks);
});
