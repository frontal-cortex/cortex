import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { parseWikiLink } from "./wikiLink";

const WIKI_LINK_RE = /\[\[([^\]\n]+)\]\]/g;

/**
 * Decorates [[wiki links]] in the editor as clickable spans.
 *
 * The text is stored as-is in the markdown file — no document structure
 * changes, no custom node types, no custom serialization required.
 * Pure visual overlay via ProseMirror decorations.
 *
 * A link reads as what it names, the way a web link does: `[[Note]]` shows
 * `Note`, `[[Note|alias]]` shows `alias`, `[[Note#Section]]` shows
 * `Note › Section`. The brackets and the parts not shown are hidden until the
 * caret touches the link; then the whole thing is editable as written. Every
 * form hands its raw inner text to `onNavigate`, which parses it (see
 * `parseWikiLink`) — so `Note#Section` opens Note at Section.
 *
 * Text in inline code or a code block is not a link: `[[Note]]` written as
 * code is showing the syntax.
 *
 * `isResolved` says whether a target names a note that exists; a link to one
 * that does not gets `wiki-link-missing` as well, so it reads as the promise
 * of a note rather than a note. A click on it creates the note (the shell's
 * navigate handler does that).
 */
export function wikiLinkExtension(onNavigate: (target: string) => void, isResolved?: (target: string) => boolean) {
  return Extension.create({
    name: "wikiLink",

    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("wikiLink"),

          props: {
            decorations(state) {
              const decorations: Decoration[] = [];
              const sel = state.selection;
              const hide = (from: number, to: number) => {
                if (to > from) decorations.push(Decoration.inline(from, to, { class: "wiki-link-syntax" }));
              };

              state.doc.descendants((node, pos) => {
                if (node.type.spec.code) return false;
                if (!node.isText || !node.text) return;
                if (node.marks.some((m) => m.type.spec.code || m.type.name === "code")) return;
                const re = new RegExp(WIKI_LINK_RE.source, "g");
                let match: RegExpExecArray | null;
                while ((match = re.exec(node.text)) !== null) {
                  const from = pos + match.index;
                  const to = from + match[0].length;
                  const inner = match[1];
                  const link = parseWikiLink(inner);
                  const missing = !!link.target && !!isResolved && !isResolved(link.target);
                  const attrs = { class: missing ? "wiki-link wiki-link-missing" : "wiki-link", "data-wiki-target": inner.trim() };
                  const touching = sel.from <= to && sel.to >= from;
                  if (touching) {
                    // Being edited: the source, brackets and all.
                    decorations.push(Decoration.inline(from, to, { ...attrs, class: `${attrs.class} wiki-link-editing` }));
                    continue;
                  }
                  const innerFrom = from + 2;
                  const innerTo = to - 2;
                  const bar = inner.indexOf("|");
                  if (link.alias && bar !== -1) {
                    // `[[Note|` … `alias` … `]]` — only the alias stays visible.
                    hide(from, innerFrom + bar + 1);
                    decorations.push(Decoration.inline(innerFrom + bar + 1, innerTo, attrs));
                    hide(innerTo, to);
                    continue;
                  }
                  // `[[` … `Note` (`#Section`) … `]]`; a section reads `Note › Section`.
                  const head = bar === -1 ? inner : inner.slice(0, bar);
                  const hash = head.indexOf("#");
                  hide(from, innerFrom);
                  if (hash === -1 || !link.section) {
                    decorations.push(Decoration.inline(innerFrom, innerFrom + head.length, attrs));
                  } else {
                    const at = innerFrom + hash;
                    if (link.target) {
                      decorations.push(Decoration.inline(innerFrom, at, attrs));
                      decorations.push(Decoration.widget(at, () => sectionMark(attrs), { side: -1, ignoreSelection: true, key: `wiki-section:${inner}:${missing}` }));
                    }
                    hide(at, at + 1);
                    decorations.push(Decoration.inline(at + 1, innerFrom + head.length, attrs));
                  }
                  hide(innerFrom + head.length, to);
                }
              });

              return DecorationSet.create(state.doc, decorations);
            },

            handleClick(_view, _pos, event) {
              const el = event.target as HTMLElement;
              const link = el.closest<HTMLElement>("[data-wiki-target]");
              if (link) {
                const target = link.getAttribute("data-wiki-target");
                if (target) {
                  onNavigate(target);
                  return true;
                }
              }
              return false;
            },
          },
        }),
      ];
    },
  });
}

/** The ` › ` drawn between a link's note and section in place of the `#`. */
function sectionMark(attrs: { class: string; "data-wiki-target": string }): HTMLElement {
  const el = document.createElement("span");
  el.className = `${attrs.class} wiki-link-section`;
  el.setAttribute("data-wiki-target", attrs["data-wiki-target"]);
  el.textContent = " › ";
  return el;
}
