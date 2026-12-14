// Whether the page a view sits on already has a button that adds a row to
// this collection: a dashboard's "Quick add · New project" (ButtonBlock marks
// its root `data-creates="<collection>"`). Then the view's own primary "New
// project" would be a second, louder way to the same thing, so the view
// drops it and keeps its quieter "+ New" footer and "…" menu.
//
// The page is the editor the view is in (BlockNote's `.bn-editor`, one per
// open note — the main page and a side peek each have their own), watched
// for blocks coming and going as the note is edited.

import { useEffect, useState, type RefObject } from "react";

export function usePageCreates(ref: RefObject<HTMLElement | null>, collection: string | null | undefined): boolean {
  const [creates, setCreates] = useState(false);
  useEffect(() => {
    const el = ref.current;
    const page = el?.closest(".bn-editor");
    if (!el || !page || !collection) { setCreates(false); return; }
    const selector = `[data-creates="${CSS.escape(collection)}"]`;
    const check = () => setCreates(!!page.querySelector(selector));
    check();
    const mo = new MutationObserver(check);
    mo.observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-creates"] });
    return () => mo.disconnect();
  }, [ref, collection]);
  return creates;
}
