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
import { ChevronLeftIcon } from "./icons";
import start from "./Start.module.css";
import styles from "./HomeScreen.module.css";

interface Props {
  briefing: ReactNode;
  google?: ReactNode;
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

export function HomeScreen({ google, briefing, organizer, pilot, notes, favorites, recent, onOpen, onToday, onNew, onCapture }: Props) {
  const byPath = useMemo(() => new Map(notes.map((n) => [n.path, n])), [notes]);
  const databases = useMemo(() => homeDatabases(notes), [notes]);
  const pinned = favorites.map((p) => byPath.get(p)).filter((n): n is NoteEntry => !!n);
  const latest = useMemo(() => jumpBackIn(notes, recent, favorites), [notes, recent, favorites]);

  const m=useContext(OrganizerContext);
  const [page,setPage]=useState<Page>("Home");
  const container=useRef<HTMLDivElement>(null);
  const go=useCallback((next:Page)=>{
    setPage(next);
    if(next==="Organizer")m?.setExpanded(true);
    requestAnimationFrame(()=>{
      container.current?.scrollTo(0,0);
      if(!container.current?.contains(document.activeElement)) container.current?.querySelector<HTMLElement>("h1")?.focus({preventScroll:true});
    });
  },[m?.setExpanded]);
  useEffect(()=>{
    const home=()=>go("Home");
    window.addEventListener("cortex:home",home);
    return ()=>window.removeEventListener("cortex:home",home);
  },[go]);
  const home=page==="Home";
  const first=latest[0]??pinned[0];
  const resume=first?{title:noteName(first),open:()=>onOpen(first.path)}:undefined;
  const now = new Date();
  const date = formatDate(now, "long");
  const { isPhone } = useViewport();

  const noteCard = (note: NoteEntry, fallbackIcon: ReactNode) => (
    <button key={note.path} className={styles.noteCard} onClick={() => onOpen(note.path)} title={note.path}>
      <span className={styles.noteIcon}>{note.icon ? <span className={styles.emoji}>{note.icon}</span> : fallbackIcon}</span>
      <span className={styles.noteText}>
        <span className={styles.noteTitle}>{noteName(note)}</span>
        <span className={styles.noteMeta}>
          {[folderLabel(note.path), note.modified ? relativeTime(note.modified) : ""].filter(Boolean).join(" · ")}
        </span>
      </span>
    </button>
  );

  const write=<div className={start.actions}>
    <button className={start.write} title={shortcutFor("quick-capture")} onClick={onCapture}><PlusIcon size={18}/> Write something down…</button>
    <button title={shortcutFor("today")} onClick={onToday}><TodayIcon size={16}/> Today’s note</button>
    <button title={shortcutFor("new-note")} onClick={onNew}><FilePlusIcon size={16}/> New note</button>
  </div>;
  const noteTitle=(path:string)=>{const entry=byPath.get(path);return entry?noteName(entry):undefined};
  return (
    <HomeNav.Provider value={{page,go,resume,start:onNew,write,noteTitle}}>
    <div ref={container} className={styles.home}>
      <div className={styles.inner}>
        <header className={start.header}>
          <div>
            {home ? <p>{date}</p> : <button className={start.back} onClick={()=>go("Home")}><ChevronLeftIcon/> Home</button>}
            <h1 tabIndex={-1}>{home?greeting(now.getHours()):page==="View all"?"Manage tasks":page==="Today"?"Task review":page==="Schedule"?"Briefing settings":page}</h1>
          </div>
          <More label="More on Home" text="More">
            <button onClick={()=>go("All tasks")}>All tasks</button>
            <button onClick={()=>go("Today")}>Task review</button>
            <button onClick={()=>go("Weekly review")}>Weekly review</button>
            <button onClick={()=>go("Decisions")}>Decisions</button>
            <button onClick={()=>go("Organizer")}>Organizer</button>
            {google && <button onClick={()=>go("Google")}>Gmail & Calendar</button>}
            <hr/>
            <button onClick={()=>go("Schedule")}>Briefing settings</button>
            <button onClick={()=>go("30-day check")}>30-day check</button>
          </More>
        </header>
        {briefing}
        {google}
        {page==="Organizer" && organizer}
        {pilot}
        {home && <>
        <Section label="Recent notes">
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
        </>}
      </div>
    </div>
    </HomeNav.Provider>
  );
}
