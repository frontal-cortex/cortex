// ── Log today ─────────────────────────────────────────────────────────────────
// The fastest way to tick today's items: `mod+shift+h` or "Log today…" in the
// palette opens every tracker in the vault — habits, plants, medication,
// whatever is logged per day — as a Today checklist. Press 1–9 to tick,
// Escape to leave. The numbers run on across the trackers (each row shows
// its own), so the third habit of the second list is the key beside it. The
// modal is only a window onto the tracker view in its compact form.

import { useEffect, useState } from "react";
import { commands, TrackerRef } from "../../lib/commands";
import { TrackerView } from "./TrackerView";
import { TrackerIcon } from "./icons";
import { Modal, ModalHeader, ModalFooter, Kbd } from "./Modal";
import styles from "./LogTodayModal.module.css";

/** "Mon 14 Dec". */
function todayLabel(): string {
  return new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

export function LogTodayModal({ onClose, onChanged }: { onClose: () => void; onChanged?: () => void }) {
  const [trackers, setTrackers] = useState<TrackerRef[] | null>(null);
  // Rows per tracker, as each reports them: the next one's keys start after.
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    commands.listTrackers().then(setTrackers).catch(() => setTrackers([]));
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // One entry per collection (its first tracker view), forced to today's range.
  const byCollection = new Map<string, TrackerRef>();
  for (const t of trackers ?? []) if (!byCollection.has(t.collection)) byCollection.set(t.collection, t);
  const todaySpec = (spec: string) => spec.split("\n").filter((l) => !/^range:/.test(l) && l.trim()).concat("range: today").join("\n") + "\n";
  const sections = [...byCollection.values()];
  // A section's first key: the rows before it, once every one before it has
  // reported (until then it claims none, so no key ticks two rows).
  const keyFrom = (i: number) => {
    const before = sections.slice(0, i).map((t) => counts[t.collection]);
    return before.every((n) => n !== undefined) ? before.reduce((a, n) => a + n, 0) : 9;
  };
  const total = sections.reduce((a, t) => a + (counts[t.collection] ?? 0), 0);
  const lastKey = Math.min(9, total);

  return (
    <Modal label="Log today" onClose={onClose} layer={90} className={styles.panel}>
      {/* Named for the command that opens it; the day it logs beside the ×. */}
      <ModalHeader icon={<TrackerIcon size={15} />} title="Log today" meta={todayLabel()} onClose={onClose} />
      <div className={styles.body}>
        {trackers === null ? (
          <div className={styles.stub}>Loading…</div>
        ) : byCollection.size === 0 ? (
          <div className={styles.stub}>
            No tracker yet. Add a Tracker view to a collection (or install the Habit Tracker from the marketplace) and it shows up here.
          </div>
        ) : (
          sections.map((t, i) => (
            <section key={t.collection} className={styles.section}>
              {byCollection.size > 1 && <div className={styles.sectionTitle}>{t.collection}</div>}
              <TrackerView
                spec={todaySpec(t.spec)}
                source={`collections/${t.collection}`}
                onChanged={onChanged}
                compact
                autoFocus={i === 0}
                keyFrom={keyFrom(i)}
                onCount={(n) => setCounts((c) => (c[t.collection] === n ? c : { ...c, [t.collection]: n }))}
              />
            </section>
          ))
        )}
      </div>
      {/* The keys in the footer, as every dialog keeps them, each pair apart;
          a touch screen has no keys, so no footer. */}
      <div className={`kbd-hint ${styles.footer}`}>
        <ModalFooter
          hint={
            <span className={styles.hints}>
              {lastKey > 0 && <span className={styles.hint}>{lastKey > 1 ? <><Kbd>1</Kbd>–<Kbd>{lastKey}</Kbd></> : <Kbd>1</Kbd>} tick</span>}
              <span className={styles.hint}><Kbd>Esc</Kbd> close</span>
            </span>
          }
        />
      </div>
    </Modal>
  );
}
