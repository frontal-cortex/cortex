import { useEffect, useMemo, useRef, useState, KeyboardEvent as ReactKeyboardEvent } from "react";
import { NoteEntry, TagNode } from "../../lib/commands";
import { findTag, hasTag } from "../../lib/tags";
import { FileIcon, TagIcon, ChevronRightIcon } from "./icons";
import { folderLabel, noteName } from "../../lib/results";
import { relativeTime } from "../../lib/fileTree";
import { Modal, ModalHeader } from "./Modal";
import { Kbd } from "./Kbd";
import { ResultRow, ResultKeys } from "./ResultRow";
import styles from "./TagView.module.css";

// ── Tag page ──────────────────────────────────────────────────────────────────
// A saved-filter view: every note carrying the tag (or one of its children),
// newest first, with the child tags to narrow by. Nothing is written — the
// filter is the tag itself, and the list is the note index the shell already
// holds. Keyboard: ↑↓ / j k move, Enter opens, Escape closes.

interface Props {
  tag: string;
  tags: TagNode[];
  notes: NoteEntry[];
  onOpenTag: (tag: string) => void;
  onNavigate: (path: string) => void;
  onClose: () => void;
}

/** A row's right-hand note: its folder (by its own name) and when it was
 *  last changed — the folder on every row or on none: shown only when the
 *  notes do not all live in one folder. */
function rowMeta(path: string, modified: number, withFolder: boolean): string {
  const folder = folderLabel(path).split(" / ").pop() || "notes";
  const age = modified ? relativeTime(modified) : "";
  return [withFolder ? folder : "", age].filter(Boolean).join(" · ");
}

export function TagView({ tag, tags, notes, onOpenTag, onNavigate, onClose }: Props) {
  const node = useMemo(() => findTag(tags, tag), [tags, tag]);
  const display = node?.path ?? tag;
  const segments = display.split("/");
  const matching = useMemo(
    () => notes.filter((n) => !n.path.startsWith("templates/") && hasTag(n.tags, tag)),
    [notes, tag],
  );

  const mixedFolders = useMemo(() => new Set(matching.map((n) => folderLabel(n.path))).size > 1, [matching]);

  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setActive(0); }, [tag]);
  useEffect(() => { listRef.current?.focus(); }, [tag]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.key) {
      case "ArrowDown": case "j": setActive((i) => Math.min(i + 1, matching.length - 1)); break;
      case "ArrowUp":   case "k": setActive((i) => Math.max(i - 1, 0)); break;
      case "Home": setActive(0); break;
      case "End":  setActive(Math.max(0, matching.length - 1)); break;
      case "Enter": if (matching[active]) onNavigate(matching[active].path); break;
      case "Backspace": case "h":
        if (segments.length > 1) onOpenTag(segments.slice(0, -1).join("/"));
        break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <Modal label={`Notes tagged ${display}`} onClose={onClose} width={680} layer={3000}>
      <ModalHeader
        icon={<TagIcon size={15} />}
        meta={`${matching.length} note${matching.length === 1 ? "" : "s"}`}
        onClose={onClose}
      >
        <span className={styles.crumbs}>
          {segments.map((seg, i) => {
            const path = segments.slice(0, i + 1).join("/");
            const last = i === segments.length - 1;
            return (
              <span key={path} className={styles.crumb}>
                {i > 0 && <span className={styles.crumbSep} aria-hidden><ChevronRightIcon size={11} /></span>}
                {last
                  ? <span className={styles.crumbCurrent}>{i === 0 ? "#" : ""}{seg}</span>
                  : <button className={styles.crumbBtn} onClick={() => onOpenTag(path)} title={`#${path}`}>{i === 0 ? "#" : ""}{seg}</button>}
              </span>
            );
          })}
        </span>
      </ModalHeader>

      {node && node.children.length > 0 && (
        <div className={styles.children}>
          <span className={styles.childrenLabel}>Subtags</span>
          {node.children.map((c) => (
            // The full path, as the rows spell it (#tour/linking), with a
            // chevron: it opens that tag's page.
            <button key={c.path} className={styles.chip} onClick={() => onOpenTag(c.path)} title={`Open #${c.path}`}>
              #{c.path}<span className={styles.chipCount}>{c.count}</span>
              <span className={styles.chipGo} aria-hidden><ChevronRightIcon size={11} /></span>
            </button>
          ))}
        </div>
      )}

      <div ref={listRef} className={styles.list} tabIndex={0} onKeyDown={onKeyDown} role="listbox" aria-label={`Notes tagged ${display}`} aria-activedescendant={matching[active] ? `tag-note-${active}` : undefined}>
        {matching.length === 0 && (
          <p className={styles.empty}>No notes carry <code>#{display}</code>. Type it in a note's body, or add it to <code>tags:</code>.</p>
        )}
        {matching.map((n, i) => {
          const others = n.tags.filter((t) => t.toLowerCase() !== display.toLowerCase());
          return (
            <ResultRow
              key={n.path}
              id={`tag-note-${i}`}
              index={i}
              active={i === active}
              icon={n.icon ? <span className={styles.emoji}>{n.icon}</span> : <FileIcon />}
              title={noteName(n)}
              meta={rowMeta(n.path, n.modified, mixedFolders)}
              tooltip={n.path}
              onActivate={() => setActive(i)}
              onPick={() => onNavigate(n.path)}
              // The note's other tags, beside its title in the Subtags chips'
              // shape — what else it is filed under, one click away — so
              // every row keeps one line.
              titleAfter={others.length > 0 && (
                <span className={styles.rowTags}>
                  {others.slice(0, 3).map((t) => (
                    <button
                      key={t}
                      className={styles.rowTag}
                      tabIndex={-1}
                      onClick={(e) => { e.stopPropagation(); onOpenTag(t); }}
                      title={`Open #${t}`}
                    >#{t}</button>
                  ))}
                </span>
              )}
            />
          );
        })}
      </div>

      <ResultKeys>
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
        <span><Kbd>↵</Kbd> open</span>
        {segments.length > 1 && <span><Kbd>h</Kbd> parent tag</span>}
        <span><Kbd>Esc</Kbd> close</span>
      </ResultKeys>
    </Modal>
  );
}
