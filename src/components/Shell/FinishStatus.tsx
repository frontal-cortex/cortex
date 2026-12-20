import { useEffect, useState } from "react";
import { commands } from "../../lib/commands";
import type { OrganizerModel } from "../../hooks/useOrganizer";
import { confirmAction } from "../../lib/confirmAction";
import styles from "./Briefing.module.css";

export function FinishStatus({
  m,
  onUndo,
  compact,
}: {
  compact?: boolean;
  m: OrganizerModel;
  onUndo?: () => void;
}) {
  const f = m.finish;
  if (!f?.available || !(f.last || f.message || f.error || f.busy)) return null;
  const when = f.last
    ? new Date(f.last.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "medium" })
    : "";
  return (
    <div className={styles.controls}>
      {f.error && <span role="alert">{f.error}</span>}
      <span role="status">
        {f.busy ? (f.busy === "undo" ? "Undoing…" : "Saving completion…") : f.message}
      </span>
      {f.last && (!compact || f.message.startsWith("Marked done")) && (
        <>
          <button
            className={styles.primary}
            disabled={!!f.busy || m.busy}
            onClick={async () => {
              if (
                !f.message.startsWith("Marked done") &&
                !(await confirmAction("Undo the completion recorded on this device at " + when + "?"))
              )
                return;
              if (await f.run()) onUndo?.();
            }}
          >
            {f.message.startsWith("Marked done") ? "Undo" : "Undo completion · " + when}
          </button>
          {!compact && (
            <button
              disabled={!!f.busy}
              title="Remove this shortcut without changing the note"
              onClick={f.forget}
            >
              Dismiss shortcut
            </button>
          )}
        </>
      )}
      {(compact || !f.last) && !f.busy && <button onClick={f.clear}>Dismiss</button>}
    </div>
  );
}

export function RecentCompletions({ m }: { m: OrganizerModel }) {
  const [expanded, setExpanded] = useState(false);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof commands.recentCompletions>>>();
  const [error, setError] = useState("");
  const { vault, finish } = m;
  useEffect(() => {
    setRows(undefined);
    setError("");
    if (!expanded || finish.busy) return;
    let stale = false;
    commands.recentCompletions(vault).then(
      (data) => {
        if (!stale) setRows(data);
      },
      (e) => {
        if (!stale) setError(String(e));
      },
    );
    return () => {
      stale = true;
    };
  }, [vault, expanded, finish.busy, m.version]);
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>My recent completions on this host</summary>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <p>Checking history…</p>}
      {rows?.length === 0 && <p>No recent direct completions here.</p>}
      {rows?.map((row) => (
        <div key={row.tip} className={styles.row}>
          <span>
            {row.title} · {new Date(row.at).toLocaleString()}
          </span>
          <button
            disabled={m.busy || !!finish.busy}
            onClick={async () => {
              if (await confirmAction("Undo this completion?\n\n" + row.title))
                await finish.run(undefined, row);
            }}
          >
            Undo
          </button>
        </div>
      ))}
    </details>
  );
}
