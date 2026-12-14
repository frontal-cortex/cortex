// ── Page sections ────────────────────────────────────────────────────────────
// What the editor reads off a page's blocks to lay it out, without changing
// it: where a collection page's description starts, whether a note is still
// blank, and which section the reader is in. Pure, so it is tested here and
// the editor only measures and draws.

/** The block shape these read: BlockNote's, loosely. */
export interface PageBlock {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: PageBlock[];
}

/** The prose after a collection page's own views block: its "About" text. */
export interface AboutSection {
  /** The block it follows: the views, or the last data block after them. */
  afterId: string;
  /** The block that stays in sight while the section is folded. */
  leadId: string;
  /** Every block in the section, nested ones included. */
  ids: string[];
}

/** Has the block anything in it — text, an inline link or mention, a table,
 *  an image, or a child that does? */
export function hasContent(b: PageBlock): boolean {
  if ((b.children ?? []).some(hasContent)) return true;
  if (Array.isArray(b.content)) {
    return b.content.some((c) => {
      if (!c || typeof c !== "object") return false;
      const item = c as { type?: string; text?: unknown };
      return item.type !== "text" || String(item.text ?? "").trim() !== "";
    });
  }
  // `content: "none"` blocks (an image, a view, an embed) and tables are content.
  return !["paragraph", "heading", "quote", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "codeBlock"].includes(b.type);
}

/** Blocks that lay out data or controls rather than say something: a
 *  dashboard's views, columns and buttons are never folded away as text. */
const DATA_BLOCKS = new Set(["collectionViews", "cortexView", "columnList", "column", "cortexButton", "webEmbed"]);

/** The prose that closes a collection page, after its own views block (a
 *  `collectionViews` block naming this collection, or none — the bound one)
 *  and after any dashboard blocks that follow them, so a dashboard laid out
 *  under the views stays in sight. Null when nothing but blank lines is
 *  left. The lead is the first block of text in it, a heading only when
 *  there is nothing else: folded, the section's label already heads it. */
export function aboutSection(blocks: PageBlock[], collection: string): AboutSection | null {
  const views = blocks.findIndex((b) => {
    if (b.type !== "collectionViews") return false;
    const own = String(b.props?.collection ?? "").trim();
    return !own || own === collection;
  });
  if (views === -1) return null;
  let at = views;
  for (let i = views + 1; i < blocks.length; i++) if (DATA_BLOCKS.has(blocks[i].type)) at = i;
  const after = blocks.slice(at + 1);
  const filled = after.filter(hasContent);
  if (!filled.length) return null;
  const lead = filled.find((b) => b.type !== "heading") ?? filled[0];
  const ids: string[] = [];
  const walk = (bs: PageBlock[]) => { for (const b of bs) { ids.push(b.id); walk(b.children ?? []); } };
  walk(after);
  return { afterId: blocks[at].id, leadId: lead.id, ids };
}

/** Same section, same blocks: no new layout pass for a keystroke inside it. */
export function sameSection(a: AboutSection | null, b: AboutSection | null): boolean {
  if (!a || !b) return a === b;
  return a.afterId === b.afterId && a.leadId === b.leadId && a.ids.join() === b.ids.join();
}

/** A note with nothing written in it yet (blank lines only). */
export function isBlankDocument(blocks: PageBlock[]): boolean {
  return !blocks.some(hasContent);
}

/** The section being read when the caret is not in sight: the last heading
 *  whose top has reached `line` (a little under the top of the pane), in
 *  document order. Above the first heading no section is current. `top` is
 *  null for a heading that is not laid out (folded away). */
export function sectionAtLine(headings: { id: string; top: number | null }[], line: number): string | null {
  let id: string | null = null;
  for (const h of headings) {
    if (h.top === null) continue;
    if (h.top > line) break;
    id = h.id;
  }
  return id;
}
