import { Fragment } from "react";
import { plainSnippet, leadToMatch } from "../../lib/snippetText";

/**
 * A search snippet from the backend: a piece of a note's Markdown with the
 * matched words wrapped in `<mark>…</mark>`. Shown as what the text says —
 * the Markdown syntax is taken out (lib/snippetText.ts) — and started just
 * before the first match, so a row clamped to a line or two still shows it.
 * Rendered by splitting on those markers, so nothing else in the note body
 * is ever treated as HTML.
 */
export function Snippet({ text }: { text: string }) {
  const parts = leadToMatch(plainSnippet(text)).split(/<mark>(.*?)<\/mark>/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? <mark key={i}>{part}</mark> : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  );
}
