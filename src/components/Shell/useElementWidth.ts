// An element's content width, following resizes (a dashboard column, a
// window, a side panel opening). 0 until the first measurement, which
// ResizeObserver delivers before the first paint. The ref is a callback, so
// an element swapped for another (a table that becomes a card list) is
// followed too.

import { useCallback, useRef, useState } from "react";

export function useElementWidth<T extends HTMLElement>(): [(el: T | null) => void, number, React.RefObject<T | null>] {
  const node = useRef<T | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const [width, setWidth] = useState(0);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    node.current = el;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    observer.current = ro;
  }, []);
  return [ref, width, node];
}
