// Which row is open in the side peek, so the view it came from can mark it:
// the row and the pane beside it read as one thing, as in Notion. The shell
// says so with `cortex:peek` ({ path }, null when the peek closes) whenever
// the peeked note changes. The last word is kept here, outside any view, so
// a view that mounts while a row is already open (a tab switched to) marks
// it too.

import { useEffect, useState } from "react";

let peeked: string | null = null;
const listeners = new Set<(path: string | null) => void>();

if (typeof window !== "undefined") {
  window.addEventListener("cortex:peek", (e) => {
    const path = (e as CustomEvent<{ path?: string | null }>).detail?.path;
    peeked = typeof path === "string" && path ? path : null;
    for (const l of listeners) l(peeked);
  });
}

/** The id of the row of `source` open in the side peek, or null. */
export function usePeekedRow(source: string): string | null {
  const [path, setPath] = useState(peeked);
  useEffect(() => {
    listeners.add(setPath);
    setPath(peeked);
    return () => { listeners.delete(setPath); };
  }, []);
  const prefix = `${source.replace(/\/$/, "")}/`;
  if (!path || !source.startsWith("collections/") || !path.startsWith(prefix)) return null;
  const rest = path.slice(prefix.length);
  return rest.endsWith(".md") && !rest.includes("/") ? rest.slice(0, -3) : null;
}
