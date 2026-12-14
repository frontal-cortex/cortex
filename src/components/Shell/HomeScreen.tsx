// What greets you when no note is open.
//
// It used to say "No note open — select a note from the sidebar, or press
// Ctrl+N", which on a phone is a blank page, an invisible sidebar and a key
// that isn't there. This is the same moment answered with somewhere to go: a
// start page — the day, the three things you do most, what you were last
// working on, the things you pinned, and every database as a card.
import { ReactNode, useMemo } from "react";
import { NoteEntry } from "../../lib/commands";
import { relativeTime } from "../../lib/fileTree";
import { homeDatabases, databaseSummary, jumpBackIn, greeting } from "../../lib/home";
import { folderLabel, noteName } from "../../lib/results";
import { shortcutFor } from "../../lib/keymap";
import { formatDate } from "../../lib/displayDate";
import { useViewport } from "../../hooks/useViewport";
import { TodayIcon, FilePlusIcon, DatabaseIcon, StarFilledIcon, FileIcon, SparkleIcon } from "./icons";
import { Keys } from "./Kbd";
import styles from "./HomeScreen.module.css";

interface Props {
  vaultName: string;
  notes: NoteEntry[];
  favorites: string[];
  recent: string[];
  onOpen: (path: string) => void;
  onToday: () => void;
  onNew: () => void;
  onCapture: () => void;
}

/** A heading and its content, or nothing at all when there is none. */
function Section({ label, count, children }: { label: string; count?: number; children: ReactNode[] }) {
  if (!children.length) return null;
  return (
    <section className={styles.section}>
      <h2 className={styles.sectionLabel}>
        {label}
        {count !== undefined && <span className={styles.sectionCount}>{count}</span>}
      </h2>
      {children}
    </section>
  );
}

/** Where a note lives, said the same way on every card: its folder, `notes`
 *  for the notes folder itself, `vault` for a file at the top. */
function placeOf(path: string): string {
  if (!path.includes("/")) return "vault";
  return folderLabel(path) || path.split("/")[0];
}

export function HomeScreen({ vaultName, notes, favorites, recent, onOpen, onToday, onNew, onCapture }: Props) {
  const byPath = useMemo(() => new Map(notes.map((n) => [n.path, n])), [notes]);
  const databases = useMemo(() => homeDatabases(notes), [notes]);
  const pinned = favorites.map((p) => byPath.get(p)).filter((n): n is NoteEntry => !!n);
  const latest = useMemo(() => jumpBackIn(notes, recent, favorites), [notes, recent, favorites]);

  const now = new Date();
  const date = formatDate(now, "long");
  const { isPhone } = useViewport();

  const noteCard = (note: NoteEntry, fallbackIcon: ReactNode) => (
    <button key={note.path} className={styles.noteCard} onClick={() => onOpen(note.path)} title={note.path}>
      <span className={styles.noteIcon}>{note.icon ? <span className={styles.emoji}>{note.icon}</span> : fallbackIcon}</span>
      <span className={styles.noteText}>
        <span className={styles.noteTitle}>{noteName(note)}</span>
        <span className={styles.noteMeta}>
          {[placeOf(note.path), note.modified ? relativeTime(note.modified) : ""].filter(Boolean).join(" · ")}
        </span>
      </span>
    </button>
  );

  return (
    <div className={styles.home}>
      <div className={styles.inner}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>{date} · {vaultName}</p>
          <h1 className={styles.title}>{greeting(now.getHours())}</h1>
        </header>

        <div className={styles.actions}>
          <Action icon={<TodayIcon size={18} />} label="Today" hint="Your daily note" keys={shortcutFor("today")} onClick={onToday} />
          <Action icon={<SparkleIcon size={18} />} label="Capture" hint="A line to today" keys={shortcutFor("quick-capture")} onClick={onCapture} />
          <Action icon={<FilePlusIcon size={18} />} label="New note" hint="A blank page" keys={shortcutFor("new-note")} onClick={onNew} />
        </div>

        <Section label="Jump back in">
          {latest.length ? [<div key="g" className={`${styles.noteGrid} ${styles.recentGrid}`}>{latest.map((n) => noteCard(n, <FileIcon size={15} />))}</div>] : []}
        </Section>

        <Section label="Favorites">
          {pinned.length ? [<div key="g" className={styles.noteGrid}>{pinned.map((n) => noteCard(n, <StarFilledIcon size={15} />))}</div>] : []}
        </Section>

        <Section label="Databases" count={databases.length}>
          {databases.length ? [
            <div key="g" className={styles.dbGrid}>
              {databases.map(({ note, rows, children }) => (
                <button key={note.path} className={styles.dbCard} onClick={() => onOpen(note.path)} title={note.path}>
                  <span className={styles.dbIcon}>
                    {note.icon ? <span className={styles.dbEmoji}>{note.icon}</span> : <DatabaseIcon size={20} />}
                  </span>
                  <span className={styles.dbText}>
                    <span className={styles.dbTitle}>{noteName(note)}</span>
                    <span className={styles.dbMeta}>{databaseSummary({ rows, children }, isPhone ? "short" : "long")}</span>
                  </span>
                </button>
              ))}
            </div>,
          ] : []}
        </Section>
      </div>
    </div>
  );
}

function Action({ icon, label, hint, keys, onClick }: {
  icon: ReactNode; label: string; hint: string; keys: string; onClick: () => void;
}) {
  return (
    <button className={styles.action} onClick={onClick}>
      <span className={styles.actionIcon}>{icon}</span>
      <span className={styles.actionText}>
        <span className={styles.actionLabel}>{label}</span>
        <span className={styles.actionHint}>{hint}</span>
      </span>
      <Keys combo={keys} className={styles.actionKeys} />
    </button>
  );
}
