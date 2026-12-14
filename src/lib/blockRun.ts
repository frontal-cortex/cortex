// How many blocks of one type sit side by side with a block among its
// siblings. Consecutive button blocks lay out as one row, and how that row
// wraps depends on how many share it (styles in ButtonBlock.module.css).

type Sibling = { id: string; type: string };

/** The length of the run of `type` blocks through `id` (1 when alone). The
 *  lookups are the editor's previous / next sibling. */
export function runLength(
  id: string,
  type: string,
  prev: (id: string) => Sibling | undefined,
  next: (id: string) => Sibling | undefined,
): number {
  let n = 1;
  for (let b = prev(id); b && b.type === type; b = prev(b.id)) n++;
  for (let b = next(id); b && b.type === type; b = next(b.id)) n++;
  return n;
}
