// After the user picks a view, the view should be where they are looking. On
// a dashboard page the database's tabs sit under a screenful of widgets, and a
// pick there changed something off the bottom of the screen. Pure, so it is
// tested without a DOM (reveal.test.ts).

interface Span { top: number; bottom: number }

/** How far to scroll `pane` so the bar (a view's tabs) comes to its top,
 *  `margin` below the edge — or 0 when the bar already shows with at least
 *  `room` pixels of the view under it. Both rects are in viewport pixels. */
export function revealDelta(bar: Span, pane: Span, room: number, margin = 12): number {
  const above = bar.top < pane.top;
  const tooLow = pane.bottom - bar.bottom < room;
  return above || tooLow ? Math.round(bar.top - pane.top - margin) : 0;
}

/** The pixels of view a pick should leave in sight under its tabs: about
 *  three rows under the toolbar, or less of a short pane. */
export function revealRoom(paneHeight: number): number {
  return Math.min(280, Math.round(paneHeight * 0.45));
}
