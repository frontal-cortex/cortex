// A strip that scrolls sideways (view tabs, a phone's toolbar, a wide table)
// fades out at whichever end has more to show, so a word cut at the edge
// reads as "there is more this way" rather than as a glitch. Nothing is
// masked while the strip fits. A table keeps its start unmasked (its title
// column is sticky there) and draws its own cue from `ends.start`.

import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from "react";

const FADE = 28;

type Ends = { start: boolean; end: boolean };

export function useScrollFade<T extends HTMLElement>(
  ref: RefObject<T | null>,
  deps: unknown[] = [],
  { maskStart = true }: { maskStart?: boolean } = {},
): { style: CSSProperties | undefined; onScroll: () => void; ends: Ends } {
  const [ends, setEnds] = useState<Ends>({ start: false, end: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 2;
    const end = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    setEnds((f) => (f.start === start && f.end === end ? f : { start, end }));
  }, [ref]);
  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    return () => ro.disconnect();
  }, [measure, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = ends.start && maskStart;
  if (!start && !ends.end) return { style: undefined, onScroll: measure, ends };
  const mask = `linear-gradient(to right, ${start ? `transparent, #000 ${FADE}px` : "#000"}, ${ends.end ? `#000 calc(100% - ${FADE}px), transparent` : "#000"})`;
  return { style: { maskImage: mask, WebkitMaskImage: mask }, onScroll: measure, ends };
}

/** Scroll `el` within its sideways-scrolling `strip` so it sits whole in
 *  view, with `pad` pixels of the strip beside it — the neighbour's edge,
 *  under the fade, says the strip goes on. */
export function scrollIntoStrip(strip: HTMLElement, el: HTMLElement, pad = 32): void {
  const s = strip.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const left = r.left - s.left + strip.scrollLeft;
  const right = left + r.width;
  if (left - pad < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - pad);
  else if (right + pad > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right + pad - strip.clientWidth;
}
