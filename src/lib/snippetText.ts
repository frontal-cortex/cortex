// ── Snippet text ─────────────────────────────────────────────────────────────
// Search hits and backlink excerpts are cut from a note's Markdown source, so
// they arrived as `## Notes`, `**When:**`, `- [x] Pull the notes`,
// `![[Second Brain]]`. A snippet is for reading at a glance: this takes the
// syntax out and leaves what the line says — `[[Note|alias]]` reads `alias`,
// `[text](url)` reads `text`, `{{title}}` reads `title`.
//
// The backend marks matches with `<mark>…</mark>`; those survive (they are
// swapped for private-use characters while the rest is rewritten). Pure, so
// node's test runner covers it.

import { parseWikiLink, wikiLinkLabel } from "./wikiLink.ts";

const OPEN = "";
const CLOSE = "";
const M = `[${OPEN}${CLOSE}]*`; // a match marker may sit anywhere in the syntax

/** Line-start syntax: heading hashes, quote and callout markers, list
 *  bullets and task boxes. */
function stripLineStart(line: string): string {
  return line
    .replace(new RegExp(`^(\\s*${M})(?:>\\s?)+`), "$1")
    .replace(new RegExp(`^(\\s*${M})\\[![\\w-]+\\][+-]?\\s*`), "$1")
    .replace(new RegExp(`^(\\s*${M})#{1,6}\\s+`), "$1")
    .replace(new RegExp(`^(\\s*${M})(?:[-*+]|\\d{1,9}[.)])\\s+`), "$1")
    .replace(new RegExp(`^(\\s*${M})\\[[ xX]\\]\\s+`), "$1")
    .replace(/^\s+/, "");
}

/** Block syntax in the middle of a line. A search hit arrives flattened
 *  onto one line (the backend joins its lines with spaces), so a heading or a
 *  task that began a line in the note sits mid-text: `…notes/ - [x] Delete
 *  the old app ## Notes…`. Only the unambiguous marks go — heading hashes
 *  between spaces, a bullet with a task box, a callout's tag — each setting
 *  off what follows with a middle dot. A lone ` - ` or ` > ` stays: in the
 *  middle of a line it is as likely to be prose as a bullet or a quote. */
function stripMidLine(line: string): string {
  const mark = (re: string) => new RegExp(`(^|[\\s…])(${M})${re}(?=\\S)`, "g");
  const dot = (_: string, before: string, marker: string) =>
    before === "" || before === "…" ? before + marker : ` · ${marker}`;
  return line
    .replace(mark(`#{1,6}\\s+`), dot)
    .replace(mark(`[-*+]\\s+\\[[ xX]\\]\\s+`), dot)
    .replace(mark(`>\\s?\\[![\\w-]+\\][+-]?\\s*`), dot);
}

/** Inline syntax, wherever it is in the text. */
function stripInline(s: string): string {
  return s
    // `![[embed]]` and `[[link|alias]]` read as what they show.
    .replace(/!?\[\[([^\]\n]+)\]\]/g, (_, inner: string) => {
      const plain = inner.replace(/[]/g, "");
      const label = wikiLinkLabel(parseWikiLink(plain));
      // Keep a match marker on the label when the link held one.
      return inner === plain ? label : `${OPEN}${label}${CLOSE}`;
    })
    // `![alt](src)` and `[text](url)` read as their text.
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    // `{{placeholder}}` reads as its name.
    .replace(/\{\{\s*([^}\n]*?)\s*\}\}/g, "$1")
    // HTML tags (underline, line breaks, details…).
    .replace(/<\/?[a-zA-Z][^<>\n]*>/g, "")
    // Emphasis, strike-through, highlight and code markers.
    .replace(/(\*\*|__|~~|==)(?=\S)([^\n]*?\S)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1$2")
    .replace(/`+([^`\n]*)`+/g, "$1")
    // Bold markers cut in half at the snippet's edge.
    .replace(/\*\*/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~=])/g, "$1");
}

/** Does this source line start a block (heading, list item, quote)? */
function startsBlock(line: string): boolean {
  return new RegExp(`^\\s*${M}(?:#{1,6}\\s|>|(?:[-*+]|\\d{1,9}[.)])\\s)`).test(line);
}

/** A snippet (with `<mark>` around matches) → the same, without Markdown.
 *  Lines of one paragraph run on with a space; a heading, list item or quote
 *  is set off from its neighbours with a middle dot. */
export function plainSnippet(snippet: string): string {
  const marked = snippet.replace(/<mark>/g, OPEN).replace(/<\/mark>/g, CLOSE);
  let out = "";
  let prevBlock = false;
  for (const line of marked.split("\n")) {
    const text = stripInline(stripMidLine(stripLineStart(line))).trim();
    if (!text.replace(/[\uE010\uE011]/g, "")) { prevBlock = true; continue; }
    const block = startsBlock(line);
    if (out) out += block || prevBlock ? " · " : " ";
    out += text;
    prevBlock = block;
  }
  return out
    .replace(/\s*·(?:\s*·)+\s*/g, " · ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\uE010/g, "<mark>").replace(/\uE011/g, "</mark>");
}

/** A snippet (with `<mark>`s) whose first match may sit late in the text,
 *  started a little before that match, so the match lands on the line or
 *  two a result row shows rather than past where it is cut off. The cut
 *  falls on a word boundary and is marked with an ellipsis. */
export function leadToMatch(snippet: string, lead = 30): string {
  const at = snippet.indexOf("<mark>");
  if (at <= lead) return snippet;
  const from = at - lead;
  const space = snippet.indexOf(" ", from);
  const start = space !== -1 && space < at ? space + 1 : from;
  return `…${snippet.slice(start).replace(/^[\s·…]+/, "")}`;
}
