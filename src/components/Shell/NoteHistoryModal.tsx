import { useEffect, useState } from "react";
import { commands, CommitEntry, Note } from "../../lib/commands";
import { flushForHistory } from "../../hooks/useNotes";
import { confirmAction } from "../../lib/confirmAction";
import { lineDiff } from "../../lib/lineDiff";
import { CheckIcon, ClockIcon } from "./icons";
import { Modal, ModalHeader, modal } from "./Modal";
import styles from "./NoteHistoryModal.module.css";

interface Props {
  path: string;
  /** Current working-tree note, used as the "diff against" baseline. */
  current: Note;
  onClose: () => void;
  onRestored: (note: Note) => void;
}

const HISTORY_LIMIT = 100;

export function NoteHistoryModal({ path, current, onClose, onRestored }: Props) {
  const [versions, setVersions] = useState<CommitEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [versionBody, setVersionBody] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState("");
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let stale = false;
    setRevision("");
    setVersions(null);
    setSelected(null);
    void flushForHistory(path)
      .then(() => Promise.all([commands.noteHistory(path, HISTORY_LIMIT), commands.restoreRevision(path)]))
      .then(([v, revision]) => {
        if (stale) return;
        setRevision(revision);
        setVersions(v);
        if (v.length) setSelected(v[0].hash);
      })
      .catch((e) => {
        if (!stale) setError(String(e));
      });
    return () => {
      stale = true;
    };
  }, [path]);

  useEffect(() => {
    if (!selected) return;
    let stale = false;
    setVersionBody(null);
    commands
      .noteAt(path, selected)
      .then((body) => {
        if (!stale) setVersionBody(body);
      })
      .catch((e) => {
        if (!stale) setError(String(e));
      });
    return () => {
      stale = true;
    };
  }, [path, selected]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const handleRestore = async () => {
    if (!selected || !revision || versionBody === null) return;
    if (
      !(await confirmAction(
        "Restore this version? Cortex will commit any uncommitted changes in this note first, even with auto-commit off. You can recover them in Version history.",
      ))
    )
      return;
    setRestoring(true);
    try {
      await flushForHistory(path);
      const restored = await commands.restoreNote(path, selected, revision);
      onRestored(restored);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setRestoring(false);
    }
  };

  // Reconstruct the full markdown of the current note to diff against the
  // historical file content (frontmatter + body).
  const currentFull = serializeNoteApprox(current);
  const diff = versionBody != null ? lineDiff(sortFrontmatter(versionBody), currentFull) : null;
  const unchanged = !!diff && diff.every((l) => l.type === "ctx");
  // The frontmatter block (opening `---` to its close) is metadata: it reads
  // quieter than the note's own text unless it changed.
  const fmEnd = diff && diff[0]?.text === "---" ? diff.findIndex((l, i) => i > 0 && l.text === "---") : -1;
  const selectedIndex = versions?.findIndex((v) => v.hash === selected) ?? -1;
  const savedLabel =
    selectedIndex >= 0 ? `the version saved ${relTime(versions![selectedIndex].timestamp)}` : "this version";

  return (
    <Modal
      label="Version history"
      onClose={onClose}
      width={960}
      placement="center"
      layer={2000}
      className={styles.panel}
    >
      <ModalHeader icon={<ClockIcon size={15} />} title="Version history" meta={path} onClose={onClose} />

      <div className={styles.body}>
        <aside className={styles.rail}>
          {error && <p className={styles.error}>{error}</p>}
          {!versions && !error && <p className={styles.muted}>Loading…</p>}
          {versions && versions.length === 0 && (
            <p className={styles.muted}>
              No committed history yet. Versions appear here after you commit changes.
            </p>
          )}
          {versions?.map((v, i) => (
            <button
              key={v.hash}
              className={`${styles.versionRow} ${v.hash === selected ? styles.versionRowActive : ""}`}
              onClick={() => {
                if (v.hash !== selected) setVersionBody(null);
                setSelected(v.hash);
              }}
              disabled={restoring}
            >
              <span className={styles.versionMsg}>
                {i === 0 ? "Latest · " : ""}
                {v.message || "(no message)"}
              </span>
              <span className={styles.versionMeta}>
                {v.author} · {relTime(v.timestamp)}
              </span>
            </button>
          ))}
          {versions?.length === 1 && (
            <p className={styles.muted}>Only one saved version so far. Each commit adds another.</p>
          )}
        </aside>

        <section className={styles.detail}>
          {selected && (
            <div className={styles.detailBar}>
              <span className={styles.diffLegend}>
                {unchanged ? (
                  <>No changes since {savedLabel}.</>
                ) : (
                  <>
                    From <strong>{savedLabel}</strong> to the <strong>current note</strong>
                  </>
                )}
              </span>
              {/* Nothing to restore: a quiet statement of fact, not a
                  disabled primary that still reads as the page's action. */}
              {unchanged ? (
                <span className={styles.current}>
                  <CheckIcon size={12} /> Current version
                </span>
              ) : (
                <button
                  className={modal.primary}
                  onClick={handleRestore}
                  disabled={restoring || !revision || versionBody === null}
                >
                  {restoring ? "Restoring…" : "Restore this version"}
                </button>
              )}
            </div>
          )}
          <div className={styles.diffScroll}>
            {versionBody == null && selected && <p className={styles.muted}>Loading…</p>}
            {diff && diff.length === 0 && <p className={styles.muted}>Empty file.</p>}
            {diff && (
              <pre className={styles.diff}>
                {diff.map((l, i) => (
                  <span
                    key={i}
                    className={
                      l.type === "add"
                        ? styles.added
                        : l.type === "del"
                          ? styles.removed
                          : i <= fmEnd
                            ? styles.meta
                            : styles.context
                    }
                  >
                    {l.type === "add" ? "+ " : l.type === "del" ? "- " : "  "}
                    {l.text}
                    {"\n"}
                  </span>
                ))}
              </pre>
            )}
          </div>
        </section>
      </div>
    </Modal>
  );
}

/** Approximate the on-disk markdown for diffing — mirrors the Rust serializer:
 *  sorted YAML frontmatter, blank line, body. Good enough for a visual diff. */
function serializeNoteApprox(note: Note): string {
  const keys = Object.keys(note.frontmatter).sort();
  let out = "";
  if (keys.length > 0) {
    out += "---\n";
    for (const k of keys) {
      out += `${k}: ${yamlScalar(note.frontmatter[k])}\n`;
    }
    out += "---\n\n";
  }
  out += note.body;
  return out;
}

/** A saved file's frontmatter with its keys in the order the app writes them
 *  (sorted), so a key that only moved isn't shown as removed and re-added.
 *  Only flat frontmatter (one `key: value` per line) is reordered; anything
 *  nested is left exactly as it was. */
function sortFrontmatter(text: string): string {
  const m = /^---\n([\s\S]*?)\n---(\n|$)/.exec(text);
  if (!m) return text;
  const lines = m[1].split("\n");
  if (!lines.every((l) => /^[^\s:#-][^:]*:/.test(l))) return text;
  const key = (l: string) => l.slice(0, l.indexOf(":"));
  const sorted = [...lines].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return `---\n${sorted.join("\n")}\n---${m[2]}${text.slice(m[0].length)}`;
}

function yamlScalar(v: unknown): string {
  if (Array.isArray(v)) return `[${v.join(", ")}]`;
  if (v == null) return "";
  return String(v);
}

function relTime(s: number) {
  const d = Math.floor(Date.now() / 1000) - s;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return new Date(s * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
