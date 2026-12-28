import { ReactNode, useMemo, useState, useContext, useRef, useCallback, useEffect } from "react";
import { NoteEntry } from "../../lib/commands";
import { relativeTime } from "../../lib/fileTree";
import { homeDatabases, databaseSummary, jumpBackIn, greeting } from "../../lib/home";
import { folderLabel, noteName } from "../../lib/results";
import { shortcutFor } from "../../lib/keymap";
import { formatDate } from "../../lib/displayDate";
import { useViewport } from "../../hooks/useViewport";
import { TodayIcon, FilePlusIcon, DatabaseIcon, StarFilledIcon, FileIcon, PlusIcon } from "./icons";
import { HomeNav, More, type Page } from "./HomeNav";
import { OrganizerContext } from "../../hooks/useOrganizer";
import { ChevronLeftIcon, CheckSquareIcon, ClockIcon, GearIcon } from "./icons";
import start from "./Start.module.css";
import { MicIcon } from "./MicIcon";
import styles from "./HomeScreen.module.css";

interface Props {
  onTask: () => void;
  tools: ReactNode;
  briefing: ReactNode;
  google?: ReactNode;
  /** Read today's briefing aloud; absent until voice is set up. */
  onReadAloud?: () => void;
  organizer: ReactNode;
  pilot: ReactNode;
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

export function HomeScreen({
  onTask,
  tools,
  briefing,
  google,
  onReadAloud,
  organizer,
  pilot,
  notes,
  favorites,
  recent,
  onOpen,
  onToday,
  onNew,
  onCapture,
}: Props) {
  const byPath = useMemo(() => new Map(notes.map((n) => [n.path, n])), [notes]);
  const databases = useMemo(() => homeDatabases(notes), [notes]);
  const pinned = favorites.map((p) => byPath.get(p)).filter((n): n is NoteEntry => !!n);
  const latest = useMemo(() => jumpBackIn(notes, recent, favorites), [notes, recent, favorites]);

  const m = useContext(OrganizerContext);
  const [page, setPage] = useState<Page>("Home");
  const container = useRef<HTMLDivElement>(null);
  const go = useCallback(
    (next: Page) => {
      setPage(next);
      if (next === "Organizer") m?.setExpanded(true);
      requestAnimationFrame(() => {
        container.current?.scrollTo(0, 0);
        container.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
      });
    },
    [m?.setExpanded],
  );
  useEffect(() => {
    // A spoken "show my tasks" names the page; the Home button names none.
    const pages: Page[] = ["Home", "All tasks", "Weekly review", "Google"];
    const home = (e: Event) => {
      const wanted = (e as CustomEvent).detail;
      go(pages.includes(wanted) ? wanted : "Home");
    };
    window.addEventListener("cortex:home", home);
    return () => window.removeEventListener("cortex:home", home);
  }, [go]);
  const home = page === "Home";
  const first = latest[0] ?? pinned[0];
  const resume = first
    ? { path: first.path, title: noteName(first), open: () => onOpen(first.path) }
    : undefined;
  const now = new Date();
  const date = formatDate(now, "long");
  const { isPhone } = useViewport();

  const displayName = (note: NoteEntry) =>
    /^notes\/journal\/(?:[^/]+\/)?\d{4}-\d{2}-\d{2}\.md$/.test(note.path) &&
    /^\d{4}-\d{2}-\d{2}$/.test(noteName(note))
      ? formatDate(new Date(noteName(note) + "T12:00:00"), "long")
      : noteName(note);
  const noteCard = (note: NoteEntry, fallbackIcon: ReactNode) => (
    <button key={note.path} className={styles.noteCard} onClick={() => onOpen(note.path)} title={note.path}>
      <span className={styles.noteIcon}>
        {note.icon ? <span className={styles.emoji}>{note.icon}</span> : fallbackIcon}
      </span>
      <span className={styles.noteText}>
        <span className={styles.noteTitle}>{displayName(note)}</span>
        <span className={styles.noteMeta}>
          {[folderLabel(note.path), note.modified ? relativeTime(note.modified) : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </button>
  );

  const recentSection = (omit?: string) => {
    const entries = latest.filter((n) => n.path !== omit);
    if (!entries.length) return null;
    return (
      <section className={styles.section}>
        <h2 className={styles.sectionLabel}>Recent notes</h2>
        <div className={styles.noteGrid}>
          {entries.slice(0, 3).map((n) => noteCard(n, <FileIcon size={15} />))}
        </div>
      </section>
    );
  };
  const write = (
    <div className={start.actions}>
      <button onClick={onTask}>
        <PlusIcon size={18} /> Add a task
      </button>
      <button title={shortcutFor("new-note")} onClick={onNew}>
        <FilePlusIcon size={17} /> Write a note
      </button>
    </div>
  );
  const noteTitle = (path: string) => {
    const entry = byPath.get(path);
    return entry ? noteName(entry) : undefined;
  };
  return (
    <HomeNav.Provider
      value={{ page, go, resume, start: onNew, addTask: onTask, write, noteTitle, recent: recentSection }}
    >
      <div ref={container} className={styles.home}>
        <div className={styles.inner}>
          <header className={start.header}>
            <div>
              {home ? (
                <p>{date}</p>
              ) : (
                <button className={start.back} onClick={() => go("Home")}>
                  <ChevronLeftIcon /> Home
                </button>
              )}
              <h1 tabIndex={-1}>
                {home
                  ? greeting(now.getHours())
                  : page === "View all"
                    ? "Manage tasks"
                    : page === "Today"
                      ? "Task review"
                      : page === "Schedule"
                        ? "Briefing settings"
                        : page === "Google"
                          ? "Gmail & Calendar"
                          : page}
              </h1>
            </div>
            <More label="More on Home" text="More">
              <button title={shortcutFor("today")} onClick={onToday}>
                <TodayIcon size={16} /> Today’s note
              </button>
              <button onClick={() => go("All tasks")}>
                <CheckSquareIcon size={16} /> All tasks
              </button>
              <button onClick={() => go("Weekly review")}>
                <ClockIcon size={16} /> Weekly review
              </button>
              {onReadAloud && (
                <button onClick={onReadAloud}>
                  <MicIcon size={16} /> Read my briefing aloud
                </button>
              )}
              {m?.dueDecision && (
                <button onClick={() => go("Decisions")}>
                  <CheckSquareIcon size={16} /> Review a decision
                </button>
              )}
              <hr />
              <button onClick={() => go("Tools & settings")}>
                <GearIcon size={16} /> Tools &amp; settings
              </button>
            </More>
          </header>
          {briefing}
          {page === "Tools & settings" && (
            <div className={start.toolList}>
              <button title={shortcutFor("quick-capture")} onClick={onCapture}>
                Quick capture
              </button>
              <button onClick={() => go("Decisions")}>Decisions</button>
              <button onClick={() => go("Organizer")}>Organizer</button>
              {google && <button onClick={() => go("Google")}>Gmail &amp; Calendar</button>}
              <button onClick={() => go("Schedule")}>Briefing settings</button>
              <button onClick={() => go("30-day check")}>30-day check</button>
              {tools}
            </div>
          )}
          {google}
          {page === "Organizer" && organizer}

          {pilot}
          {home && (
            <>
              <Section label="Favorites">
                {pinned.length
                  ? [
                      <div key="g" className={styles.noteGrid}>
                        {pinned.map((n) => noteCard(n, <StarFilledIcon size={15} />))}
                      </div>,
                    ]
                  : []}
              </Section>

              {databases.length > 0 && (
                <details className={start.collections}>
                  <summary>Collections ({databases.length})</summary>
                  <div key="g" className={styles.dbGrid}>
                    {databases.map(({ note, rows, children }) => (
                      <button
                        key={note.path}
                        className={styles.dbCard}
                        onClick={() => onOpen(note.path)}
                        title={note.path}
                      >
                        <span className={styles.dbIcon}>
                          {note.icon ? (
                            <span className={styles.dbEmoji}>{note.icon}</span>
                          ) : (
                            <DatabaseIcon size={20} />
                          )}
                        </span>
                        <span className={styles.dbText}>
                          <span className={styles.dbTitle}>{noteName(note)}</span>
                          <span className={styles.dbMeta}>
                            {databaseSummary({ rows, children }, isPhone ? "short" : "long")}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </HomeNav.Provider>
  );
}
