// ── Soft line breaks ─────────────────────────────────────────────────────────
// In Markdown a single newline inside a paragraph is a soft break: the reader
// sees a space, so a file hard-wrapped at 72 columns still reads as flowing
// paragraphs. BlockNote's parser turns every one into a hard break instead
// (and the HTML step leaves a space after it), so a wrapped note showed
// ragged lines, each continuation indented by one space.
//
// `joinSoftBreaks` runs on the body before anything else parses it and joins
// those lines with a space: paragraph lines, list-item continuations and
// blockquote continuations. Everything whose line structure means something is
// left exactly as written: fenced code, `$$` maths, tables, HTML, headings,
// list-item starts, a callout's `> [!type] Title` line, lines this app reads
// as a block of their own (`![[embed]]`, `<https://…>`, a lone `[title](url)`
// bookmark, a lone image, `:::` column markers), thematic breaks, and real
// hard breaks (two trailing spaces or a trailing backslash).
//
// The pass is in memory only: a note that is opened and not edited is never
// written (the editor's hydration guard). One that is edited is saved with
// each paragraph on one line, which is the exporter's form anyway.
//
// `trimBreakIndent` then drops the space the parser leaves after each hard
// break that remains (a callout's title line, a real `  ` break).
//
// Pure and DOM-free, so node's test runner covers it.

/** Marker of a code fence (``` or ~~~) opening or closing on this line. */
function fenceMarker(line: string): string | null {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
  return m ? m[1] : null;
}

const HEADING_RE = /^ {0,3}#{1,6}(\s|$)/;
const THEMATIC_RE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const SETEXT_RE = /^ {0,3}(=+|-+)\s*$/;
const LIST_RE = /^\s*([-*+]|\d{1,9}[.)])(\s|$)/;
const QUOTE_RE = /^ {0,3}>/;
const MATH_OPEN_RE = /^ {0,3}\$\$/;
const HTML_RE = /^ {0,3}<(\/?[a-zA-Z][a-zA-Z0-9-]*[\s/>]|\/?[a-zA-Z][a-zA-Z0-9-]*$|!--|\?|![A-Z]|!\[CDATA\[)/;
/** HTML blocks that may hold blank lines and run to their closing tag. */
const RAW_HTML_RE = /^ {0,3}<(pre|script|style|textarea)(\s|>|$)/i;
const CALLOUT_RE = /^\[!\w+\]/;
const DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A line that is a block on its own in this app: never joined to a neighbour. */
function isStandalone(t: string): boolean {
  return (
    /^!\[\[[^\]]+\]\]$/.test(t) || // note embed
    /^<[a-z][a-z0-9+.-]*:[^\s<>]*>$/i.test(t) || // autolink: web embed
    /^!?\[[^\]]*\]\(\S*\)$/.test(t) || // bookmark, image
    /^:::/.test(t) || // column markers
    /^\[[^\]]+\]:\s/.test(t) // link reference definition, footnote
  );
}

/** Starts a block of its own, so it never continues the line above. */
function startsBlock(line: string): boolean {
  return (
    HEADING_RE.test(line) ||
    THEMATIC_RE.test(line) ||
    SETEXT_RE.test(line) ||
    LIST_RE.test(line) ||
    QUOTE_RE.test(line) ||
    MATH_OPEN_RE.test(line) ||
    HTML_RE.test(line) ||
    fenceMarker(line) !== null ||
    /^\s*\|/.test(line) ||
    isStandalone(line.trim())
  );
}

/** A line ending in a hard break: two or more spaces, or an unescaped `\`. */
function endsWithHardBreak(line: string): boolean {
  return / {2,}$/.test(line) || /(^|[^\\])(\\\\)*\\$/.test(line);
}

/** Lines that belong to a table: a delimiter row, the header above it, and
 *  the rows below it up to a blank line or a line with no pipe. */
function tableLines(lines: string[]): Set<number> {
  const out = new Set<number>();
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.includes("-") || !DELIMITER_RE.test(l)) continue;
    if (!l.includes("|") && !lines[i - 1].includes("|")) continue;
    if (!lines[i - 1].trim()) continue;
    out.add(i - 1);
    out.add(i);
    for (let j = i + 1; j < lines.length && lines[j].trim() && lines[j].includes("|"); j++) out.add(j);
  }
  return out;
}

/** A blockquote line split into its `>` markers (depth) and its content. */
function splitQuote(line: string): { depth: number; prefix: string; content: string } {
  const m = line.match(/^((?: {0,3}> ?)+)/)!;
  return { depth: (m[1].match(/>/g) ?? []).length, prefix: m[1], content: line.slice(m[1].length) };
}

/** Where the line above can take a continuation: nowhere, in a paragraph or
 *  list item, or inside a quote at some depth. */
type Open = { kind: "none" } | { kind: "text" } | { kind: "quote"; depth: number };

/** Markdown → Markdown with soft-wrapped lines joined by a space. */
export function joinSoftBreaks(md: string): string {
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const lines = md.split(/\r?\n/);
  const tables = tableLines(lines);
  const out: string[] = [];
  let open = { kind: "none" } as Open; // `keep` reassigns it
  let fence: string | null = null; // marker of the code fence we are inside
  let math = false; // inside a `$$` block
  let html: RegExp | null = null; // inside an HTML block: what ends it

  const keep = (line: string, next: Open = { kind: "none" }) => { out.push(line); open = next; };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fence) {
      const m = fenceMarker(line);
      if (m && m[0] === fence[0] && m.length >= fence.length && line.trim() === m) fence = null;
      keep(line);
      continue;
    }
    if (math) {
      const t = line.trim();
      if (t.endsWith("$$") && !t.endsWith("\\$$")) math = false;
      keep(line);
      continue;
    }
    if (html) {
      if (html.test(line)) html = null;
      keep(line);
      continue;
    }
    if (!line.trim()) { keep(line); continue; }

    const opening = fenceMarker(line);
    if (opening) { fence = opening; keep(line); continue; }
    if (MATH_OPEN_RE.test(line)) {
      const t = line.trim();
      // `$$ x $$` on one line closes itself; otherwise read to the closing `$$`.
      math = !(t.length >= 4 && t.endsWith("$$") && !t.endsWith("\\$$"));
      keep(line);
      continue;
    }
    if (open.kind === "none" && HTML_RE.test(line) && !isStandalone(line.trim())) {
      const raw = line.match(RAW_HTML_RE);
      html = raw ? new RegExp(`</${raw[1]}>`, "i") : /^\s*$/;
      // A one-line raw block closes on the line it opens.
      if (raw && html.test(line)) html = null;
      keep(line);
      continue;
    }
    if (tables.has(i)) { keep(line); continue; }

    const prev = out.length ? out[out.length - 1] : "";
    const broken = endsWithHardBreak(prev);

    if (QUOTE_RE.test(line)) {
      const q = splitQuote(line);
      const body = q.content;
      const t = body.trim();
      const plain = !!t && !CALLOUT_RE.test(t) && !startsBlock(body) && !/^( {4}|\t)/.test(body);
      if (open.kind === "quote" && open.depth === q.depth && plain && !broken) {
        out[out.length - 1] = `${prev.replace(/[ \t]+$/, "")} ${t}`;
        continue;
      }
      // What this quote line can take after it: text and list items do; a
      // callout's title line, a heading or a fence inside the quote do not.
      const item = LIST_RE.test(body) && !THEMATIC_RE.test(body);
      keep(line, plain || item ? { kind: "quote", depth: q.depth } : { kind: "none" });
      continue;
    }

    if (startsBlock(line)) {
      // A list item's text takes continuation lines; any other block start
      // (heading, rule, embed…) does not.
      const isItem = LIST_RE.test(line) && !THEMATIC_RE.test(line);
      const rest = isItem ? line.replace(LIST_RE, "").replace(/^\[[ xX]\]\s*/, "").trim() : "";
      keep(line, isItem && rest && !isStandalone(rest) ? { kind: "text" } : { kind: "none" });
      continue;
    }

    // Plain text. After a blank or a block, four spaces of indent is code.
    if (open.kind !== "text") {
      keep(line, /^( {4}|\t)/.test(line) ? { kind: "none" } : { kind: "text" });
      continue;
    }
    if (broken) { keep(line, { kind: "text" }); continue; }
    out[out.length - 1] = `${prev.replace(/[ \t]+$/, "")} ${line.trim()}`;
  }
  return out.join(eol);
}

type Inline = { type?: string; text?: string; content?: unknown; [k: string]: unknown };

/** Drop the space the parser leaves after each hard break (`\n` in a text
 *  node): the start of a line in the editor, not part of the text. */
function trimInline(nodes: Inline[], state: { afterBreak: boolean }): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    if (n?.type === "text" && typeof n.text === "string" && !(n.styles as { code?: boolean } | undefined)?.code) {
      let t = n.text.replace(/\n /g, "\n");
      if (state.afterBreak) t = t.replace(/^ /, "");
      if (t) state.afterBreak = t.endsWith("\n");
      if (t) out.push(t === n.text ? n : { ...n, text: t });
    } else if (n?.type === "link" && Array.isArray(n.content)) {
      out.push({ ...n, content: trimInline(n.content as Inline[], state) });
    } else {
      state.afterBreak = false;
      out.push(n);
    }
  }
  return out;
}

/** Blocks (as parsed) → the same blocks with no indent after hard breaks.
 *  A code block's lines are its own: their indentation is the code's. */
export function trimBreakIndent<B>(blocks: B[]): B[] {
  return blocks.map((block) => {
    const b = block as Inline & { children?: unknown };
    let next = b;
    if (Array.isArray(b.content) && b.type !== "codeBlock") {
      const content = trimInline(b.content as Inline[], { afterBreak: false });
      next = { ...next, content };
    }
    if (Array.isArray(b.children) && b.children.length) {
      next = { ...next, children: trimBreakIndent(b.children as unknown[]) };
    }
    return next as B;
  });
}
