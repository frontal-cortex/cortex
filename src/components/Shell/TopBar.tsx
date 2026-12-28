import { useEffect, useRef, useState, type ReactNode } from "react";
import { VaultStatus } from "../../lib/commands";
import { HomeIcon, SearchIcon, GraphIcon, CalendarIcon, SyncIcon, TodayIcon, ChevronLeftIcon, ChevronRightIcon, PanelLeftIcon, TerminalIcon, MonkIcon, CommentIcon, SparkleIcon, MoreIcon } from "./icons";
import { capabilities } from "../../lib/host";
import { shortcutFor, type ShortcutId } from "../../lib/keymap";
import { MicIcon } from "./MicIcon";
import styles from "./TopBar.module.css";

interface Props {
  home?:boolean;
  vaultName: string;
  /** The open page's trail (Breadcrumb); stands in for the bare vault name when set. */
  breadcrumb?: ReactNode;
  /** What the window shows — a note's title, "Settings" — for the phone bar,
   *  which has no room for the trail. */
  pageTitle: string;
  status: VaultStatus | null;
  syncing: boolean;
  hasRemote: boolean;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onSync: () => void;
  onOpenGraph: () => void;
  /** The calendar of the whole vault. */
  onOpenCalendar: () => void;
  onOpenSwitcher: () => void;
  onHome: () => void;
  onToday: () => void;
  /** A line into today's note without leaving the page you are on. */
  onQuickCapture: () => void;
  /** Start or stop listening. */
  onVoice?: () => void;
  voiceOn: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onToggleMonk: () => void;
  /** The comments margin of the open note; disabled when no note is open. */
  commentsOpen: boolean;
  unresolvedComments: number;
  hasNote: boolean;
  onToggleComments: () => void;
  /** A page of the app (Settings, Templates) rather than a note is showing:
   *  page-only actions (focus mode) have nothing to act on. */
  appPage?: boolean;
  /** Close the app page (Settings) — on a phone the bar carries its Done,
   *  so the page doesn't stack a second toolbar under this one. */
  onDone?: () => void;
}

export function TopBar({
  home, vaultName, breadcrumb, pageTitle, status, syncing, hasRemote, canBack, canForward, onBack, onForward,
  onSync, onOpenGraph, onOpenCalendar, onOpenSwitcher, onHome, onToday, onQuickCapture, onVoice, voiceOn,
  leftOpen, rightOpen, onToggleLeft, onToggleRight, onToggleMonk,
  commentsOpen, unresolvedComments, hasNote, onToggleComments, appPage = false, onDone,
}: Props) {
  const ahead = status?.ahead ?? 0;
  const behind = status?.behind ?? 0;
  const unsynced = ahead + behind > 0;

  const syncTitle = syncing
      ? "Syncing…"
      : unsynced
        ? `Sync — ${ahead} to push, ${behind} to pull`
        : "Sync (up to date)";

  return (
    <header className={styles.bar} data-home={home||undefined} data-tauri-drag-region>
      <div className={styles.nav}>
        <button className={`${styles.action} ${leftOpen ? styles.actionOn : ""}`} onClick={onToggleLeft} title={`Toggle sidebar (${shortcutFor("toggle-sidebar")})`}>
          <PanelLeftIcon size={15} />{home&&<span className={styles.phoneHidden}>Notes</span>}
        </button>
        <button className={`${styles.action} ${styles.phoneHidden}`} onClick={onHome} aria-label="Home" title="Home and daily briefing">
          <HomeIcon size={15} />
        </button>
        {/* A phone has no room for a back button with nowhere to go. */}
        <button className={`${styles.action} ${canBack ? "" : styles.phoneHidden}`} onClick={onBack} disabled={!canBack} title={`Back (${shortcutFor("back")})`}>
          <ChevronLeftIcon size={16} />
        </button>
        <button className={`${styles.action} ${styles.phoneHidden}`} onClick={onForward} disabled={!canForward} title={`Forward (${shortcutFor("forward")})`}>
          <ChevronRightIcon size={16} />
        </button>
      </div>

      <div className={`${styles.identity} ${styles.phoneHidden}`} data-tauri-drag-region>
        {breadcrumb ?? <span className={styles.vaultName}>{vaultName}</span>}
      </div>

      <div className={styles.spacer} data-tauri-drag-region />
      <span className={styles.phoneTitle}>{pageTitle}</span>

      <div className={styles.actions}>
        {/* Three groups, divided: making things, finding things, and the
            panes around the page. Only what can act here is drawn, and the
            groups end on the bar's right edge whatever their count. */}
        {/* A phone keeps the sidebar toggle, search and "…": making things
            moves into the menu. */}
        <div className={`${styles.group} ${styles.phoneHidden}`}>
          <IconButton onClick={onToday} label="Today's note" shortcut="today"><TodayIcon size={15} /></IconButton>
          <IconButton onClick={onQuickCapture} label="Quick capture" shortcut="quick-capture"><SparkleIcon size={15} /></IconButton>
        </div>
        <div className={styles.group}>
          {onVoice && <IconButton onClick={onVoice} label={voiceOn ? "Stop listening" : "Talk to Cortex"} shortcut="voice" on={voiceOn}><MicIcon size={15} /></IconButton>}
          <IconButton onClick={onOpenSwitcher} label="Quick switcher" shortcut="quick-switcher"><SearchIcon size={15} /></IconButton>
          {hasRemote && (
            <button
              className={`${styles.action} ${home?"":styles.phoneHidden} ${unsynced ? styles.actionUnsynced : ""}`}
              onClick={onSync}
              disabled={syncing}
              title={syncTitle}
              aria-label={syncTitle}
            >
              <span className={syncing ? styles.spin : undefined}><SyncIcon size={15} /></span>
              {unsynced && (
                <span className={styles.syncCounts}>
                  {ahead > 0 && <span>{ahead}↑</span>}
                  {behind > 0 && <span>{behind}↓</span>}
                </span>
              )}
            </button>
          )}
        </div>
        <div className={`${styles.group} ${styles.phoneHidden}`}>
          <IconButton onClick={onOpenGraph} label="Graph view" shortcut="graph"><GraphIcon size={15} /></IconButton>
          {hasNote && (
            <IconButton
              onClick={onToggleComments}
              label="Toggle comments"
              shortcut="toggle-comments"
              extra={unresolvedComments ? `${unresolvedComments} open` : undefined}
              on={commentsOpen}
            >
              <CommentIcon size={15} />
              {unresolvedComments > 0 && <span className={styles.syncCounts}>{unresolvedComments}</span>}
            </IconButton>
          )}
          {capabilities().terminal && (
            <IconButton onClick={onToggleRight} label="Toggle terminal" shortcut="toggle-terminal" on={rightOpen}><TerminalIcon size={15} /></IconButton>
          )}
          {!appPage && <IconButton onClick={onToggleMonk} label="Monk mode — just the page" shortcut="monk-mode"><MonkIcon size={15} /></IconButton>}
        </div>
        {/* A phone keeps the same few icons on every screen; what depends on
            the page (comments, sync, the graph) waits behind "…". */}
        {!home && <PhoneMore
          items={[
            { label: "Home", icon: <HomeIcon size={15} />, run: onHome },
            { label: "Today's note", icon: <TodayIcon size={15} />, run: onToday },
            { label: "Quick capture", icon: <SparkleIcon size={15} />, run: onQuickCapture },
            ...(hasNote ? [{
              label: unresolvedComments ? `Comments (${unresolvedComments} open)` : "Comments",
              icon: <CommentIcon size={15} />, on: commentsOpen, run: onToggleComments,
            }] : []),
            ...(hasRemote ? [{ label: syncTitle, icon: <SyncIcon size={15} />, disabled: syncing, run: onSync }] : []),
            { label: "Calendar", icon: <CalendarIcon size={15} />, run: onOpenCalendar },
            { label: "Graph view", icon: <GraphIcon size={15} />, run: onOpenGraph },
          ]}
          badge={(hasNote && unresolvedComments > 0) || unsynced}
        />}
        {onDone && <button className={styles.done} onClick={onDone}>Done</button>}
      </div>
    </header>
  );
}

/** A bar icon: its tooltip names it and its shortcut, a pane toggle shows
 *  when its pane is open. */
function IconButton({ onClick, label, shortcut, extra, on, children }: {
  onClick: () => void;
  label: string;
  shortcut: ShortcutId;
  extra?: string;
  on?: boolean;
  children: ReactNode;
}) {
  const title = `${label} (${shortcutFor(shortcut)})${extra ? ` — ${extra}` : ""}`;
  return (
    <button
      className={`${styles.action} ${on ? styles.actionOn : ""}`}
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={on}
    >
      {children}
    </button>
  );
}

interface MoreItem { label: string; icon: ReactNode; on?: boolean; disabled?: boolean; run: () => void }

function PhoneMore({ items, badge }: { items: MoreItem[]; badge: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className={styles.more} ref={ref}>
      <button
        className={`${styles.action} ${open ? styles.actionOn : ""}`}
        onClick={() => setOpen((o) => !o)}
        title="More"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <MoreIcon size={15} />
        {badge && <span className={styles.moreBadge} aria-hidden />}
      </button>
      {open && (
        <div className={styles.moreMenu} role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={`${styles.moreItem} ${it.on ? styles.moreItemOn : ""}`}
              disabled={it.disabled}
              onClick={() => { setOpen(false); it.run(); }}
            >
              <span className={styles.moreIcon}>{it.icon}</span>
              <span className={styles.moreLabel}>{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
