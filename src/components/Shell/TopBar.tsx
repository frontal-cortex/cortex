import type { ReactNode } from "react";
import { VaultStatus } from "../../lib/commands";
import { SearchIcon, GraphIcon, SyncIcon, TodayIcon, ChevronLeftIcon, ChevronRightIcon, PanelLeftIcon, TerminalIcon, MonkIcon, CommentIcon, SparkleIcon } from "./icons";
import { capabilities } from "../../lib/host";
import { shortcutFor } from "../../lib/keymap";
import styles from "./TopBar.module.css";

interface Props {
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
  onOpenSwitcher: () => void;
  onToday: () => void;
  /** A line into today's note without leaving the page you are on. */
  onQuickCapture: () => void;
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
  /** A note is open under the app page (Settings, Templates). */
  noteBehind?: boolean;
  /** The Home page is showing (no note, no app page). */
  onHome?: boolean;
}

export function TopBar({
  vaultName, breadcrumb, pageTitle, status, syncing, hasRemote, canBack, canForward, onBack, onForward,
  onSync, onOpenGraph, onOpenSwitcher, onToday, onQuickCapture,
  leftOpen, rightOpen, onToggleLeft, onToggleRight, onToggleMonk,
  commentsOpen, unresolvedComments, hasNote, onToggleComments, appPage = false, noteBehind = false, onHome = false,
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
    <header className={styles.bar} data-tauri-drag-region>
      <div className={styles.nav}>
        <button className={`${styles.action} ${leftOpen ? styles.actionOn : ""}`} onClick={onToggleLeft} title={`Toggle sidebar (${shortcutFor("toggle-sidebar")})`}>
          <PanelLeftIcon size={15} />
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
        {/* On a phone's Home page the same two are the first cards below:
            the bar leaves them to the page. */}
        <button className={`${styles.action} ${onHome ? styles.phoneHidden : ""}`} onClick={onToday} title={`Today's note (${shortcutFor("today")})`}>
          <TodayIcon size={15} />
        </button>
        <button className={`${styles.action} ${onHome ? styles.phoneHidden : ""}`} onClick={onQuickCapture} title={`Quick capture (${shortcutFor("quick-capture")})`}>
          <SparkleIcon size={15} />
        </button>
        <button className={styles.action} onClick={onOpenSwitcher} title={`Quick switcher (${shortcutFor("quick-switcher")})`}>
          <SearchIcon size={15} />
        </button>
        <button className={`${styles.action} ${styles.phoneHidden}`} onClick={onOpenGraph} title={`Graph view (${shortcutFor("graph")})`}>
          <GraphIcon size={15} />
        </button>
        {/* Actions that cannot act here are not shown greyed out: sync waits
            for a remote (Settings → Git & sync), comments for an open note.
            Over a note, though, Settings and Templates hold the note's set's
            places (empty, not greyed: a dimmed icon reads as broken), so
            opening them never shifts the icons. */}
        {hasRemote && <button
          className={`${styles.action} ${unsynced ? styles.actionUnsynced : ""}`}
          onClick={onSync}
          disabled={syncing}
          title={syncTitle}
        >
          <span className={syncing ? styles.spin : undefined}><SyncIcon size={15} /></span>
          {unsynced && (
            <span className={styles.syncCounts}>
              {ahead > 0 && <span>{ahead}↑</span>}
              {behind > 0 && <span>{behind}↓</span>}
            </span>
          )}
        </button>}
        {(hasNote || (appPage && noteBehind)) && <button
          className={`${styles.action} ${commentsOpen && hasNote ? styles.actionOn : ""} ${hasNote ? "" : styles.actionHeld}`}
          onClick={onToggleComments}
          disabled={!hasNote}
          aria-hidden={!hasNote || undefined}
          title={`Toggle comments (${shortcutFor("toggle-comments")})${unresolvedComments ? ` — ${unresolvedComments} open` : ""}`}
        >
          <CommentIcon size={15} />
          {unresolvedComments > 0 && <span className={styles.syncCounts}>{unresolvedComments}</span>}
        </button>}
        {capabilities().terminal && (
          <button className={`${styles.action} ${rightOpen ? styles.actionOn : ""}`} onClick={onToggleRight} title={`Toggle terminal (${shortcutFor("toggle-terminal")})`}>
            <TerminalIcon size={15} />
          </button>
        )}
        {(!appPage || noteBehind) && <button className={`${styles.action} ${styles.phoneHidden} ${appPage ? styles.actionHeld : ""}`} onClick={onToggleMonk} disabled={appPage} aria-hidden={appPage || undefined} title={`Monk mode — just the page (${shortcutFor("monk-mode")})`}>
          <MonkIcon size={15} />
        </button>}
      </div>
    </header>
  );
}
