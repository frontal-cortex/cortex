// ── Collection guides ────────────────────────────────────────────────────────
// A collection speaks to two readers. Its page (`_index.md`) is the owner's
// dashboard; what an agent needs to know to work there — how a status moves,
// what must be filled in, what a script expects — is the collection's guide,
// `collections/<name>/_agents.md`, a `_` file like the page and the row
// templates and so never a row. What each property means is not here either:
// it is the `description` in the schema, shown as the column's tooltip.
// (`cortex_core::guide` is the same convention on the engine's side.)

const GUIDE_FILE = "_agents.md";

/** `collections/<name>/_agents.md`. */
export function guidePath(collection: string): string {
  return `collections/${collection}/${GUIDE_FILE}`;
}

/** The collection a note belongs to — its page, a row, its guide, a row
 *  template — or null for a note outside `collections/`. */
export function collectionOf(path: string): string | null {
  return path.match(/^collections\/([^/]+)\/[^/]+$/)?.[1] ?? null;
}

/** Whether `path` is a collection's guide. */
export function isGuide(path: string): boolean {
  const collection = collectionOf(path);
  return !!collection && path === guidePath(collection);
}

/** What a new guide starts with: the three things worth writing down, each
 *  with a line saying what belongs under it. */
export const GUIDE_STARTER = `Notes for agents working in this collection. The collection's page stays your dashboard; what a row and each property mean goes in the property descriptions (a column's menu → Description…).

## Lifecycle

How a row moves from one status to the next, and who moves it.

## Rules

What must be filled in, how rows are named, what is never changed or deleted.

## Automation

Scripts or schedules that read or write these rows, and what they expect.
`;
