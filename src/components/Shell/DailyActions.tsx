import { confirmAction } from "../../lib/confirmAction";
import { useEffect, useState } from "react";
import { day, type BriefItem, type Preferences } from "../../lib/brief";
import { canPropose, eligible, prepare, type Capture, type Action } from "../../lib/organize";
import type { OrganizerModel } from "../../hooks/useOrganizer";
import type { useBrief } from "../../hooks/useBrief";
import styles from "./Briefing.module.css";

export async function reviewActions(m: OrganizerModel, actions: Action[], done: (tip: string) => void) {
  if (!m.desktop || m.busy || !actions.length) return;
  if (!canPropose(m.profile)) {
    if (
      !(await confirmAction(
        "Enable Propose on this desktop? Cortex will read local notes for suggestions. Review the changes before applying them to your vault.",
      ))
    )
      return;
    if (!(await m.setMode("propose"))) return;
  }
  let tip = "";
  const receipt = await m.propose(actions, () => done(tip));
  tip = receipt?.tip ?? "";
}

export function Reschedule({
  items,
  review,
}: {
  items: BriefItem[];
  review: (items: BriefItem[], due: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [due, setDue] = useState("");
  const eligible = items.filter((i) => i.actionable);
  const batch = eligible.filter((i) => selected.includes(i.id));
  if (!eligible.length) return null;
  return (
    <details>
      <summary>Reschedule tasks · {eligible.length}</summary>
      {eligible.map((i) => (
        <label key={i.id} className={styles.pick}>
          <input
            type="checkbox"
            checked={selected.includes(i.id)}
            onChange={(e) =>
              setSelected(e.target.checked ? [...selected, i.id] : selected.filter((id) => id !== i.id))
            }
          />
          {i.title} · {i.date}
        </label>
      ))}
      <div className={styles.controls}>
        <input type="date" aria-label="New deadline" value={due} onChange={(e) => setDue(e.target.value)} />
        <button
          disabled={!due || !batch.length || batch.length > 32}
          className={styles.primary}
          onClick={() => review(batch, due)}
        >
          Preview {batch.length} changes
        </button>
      </div>
      {batch.length > 32 && <p>Review up to 32 at a time.</p>}
    </details>
  );
}

export function ReminderControls({ model }: { model: ReturnType<typeof useBrief> }) {
  const { settings, change, warning, background, supported, busy, available } = model.reminders;
  if (!available && !settings.enabled)
    return <p>Private alerts need a secure browser with notification support.</p>;
  return (
    <fieldset disabled={busy}>
      <label>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(e) => void change({ enabled: e.target.checked })}
        />{" "}
        Private reminders on this device
      </label>
      {settings.enabled && (
        <div className={styles.controls}>
          <label>
            From the morning briefing{" "}
            <select value={settings.lead} onChange={(e) => void change({ lead: Number(e.target.value) })}>
              <option value="0">On the day</option>
              <option value="1">One day before</option>
              <option value="2">Two days before</option>
            </select>
          </label>
          <label>
            Quiet from{" "}
            <input
              type="time"
              value={settings.start}
              onChange={(e) => e.target.value && void change({ start: e.target.value })}
            />
          </label>
          <label>
            until{" "}
            <input
              type="time"
              value={settings.end}
              onChange={(e) => e.target.value && void change({ end: e.target.value })}
            />
          </label>
        </div>
      )}
      {supported && settings.enabled && (
        <label>
          <input type="checkbox" checked={background} onChange={(e) => void change({}, e.target.checked)} />{" "}
          Also remind me after Cortex closes (Linux systemd user timer)
        </label>
      )}
      <p>
        A private count on the due day, after snooze, and once ahead if selected.{" "}
        {background
          ? "Checks this vault every five minutes while signed in, even with Cortex closed."
          : "Only while Cortex is running. Background tabs may be delayed."}
      </p>
      {warning && <p role="alert">{warning}</p>}
    </fieldset>
  );
}

export function PossibleDates({
  m,
  p,
  patch,
  open,
  version,
  hidden = false,
}: {
  hidden?: boolean;
  m: OrganizerModel;
  p: Preferences;
  patch: (p: Partial<Preferences>) => void;
  open: (path: string) => void;
  version: object;
}) {
  const [data, setData] = useState<Capture[]>();
  const [error, setError] = useState("");
  const [corrections, setCorrections] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    setData(undefined);
    setError("");
    if (!p.extractDates) return;
    m.read<Capture[]>({ kind: "loops" })
      .then((rows) => {
        if (!cancelled) setData(rows);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [m.read, m.version, p.extractDates, version]);
  if (!p.extractDates)
    return (
      <div className={styles.controls}>
        <span>Confirmed dates only</span>
        {!p.declinedDates && (
          <>
            <button
              onClick={async () => {
                if (
                  await confirmAction(
                    "Scan eligible captures locally for possible deadlines? For example, “Renew by Friday” suggests Friday for your review. No model or automatic task creation.",
                  )
                )
                  patch({ extractDates: true });
              }}
            >
              Find possible deadlines
            </button>
            <button onClick={() => patch({ declinedDates: true })}>No thanks</button>
          </>
        )}
      </div>
    );
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p>Checking local captures…</p>;
  const rows = data
    .filter((cap) => eligible(m.profile, cap.id))
    .flatMap((cap) =>
      cap.candidates
        .filter(
          (i) =>
            i.due &&
            i.state === "open" &&
            !i.existing.length &&
            ["task", "promise", "waiting", "revisit"].includes(i.kind) &&
            eligible(m.profile, i.id) &&
            !i.projects.some((path) => m.profile.paused.includes(path)) &&
            !p.folders.some((folder) => cap.path.startsWith(folder)) &&
            hidden === (p.hidden[i.id] === "dismissed" || p.hidden[i.id] > day(new Date())),
        )
        .map((i) => ({ cap, i })),
    )
    .sort((a, b) => a.i.due!.localeCompare(b.i.due!));
  const until = (id: string, v: string) => patch({ hidden: { ...p.hidden, [id]: v } });
  return (
    <details>
      <summary>
        {hidden ? "Hidden dates" : "Possible deadlines"} · {rows.length}
        {rows.length ? " · earliest " + rows[0].i.due : ""}
        {rows.some((r) => r.i.due! <= day(new Date(), 2)) ? " · due soon or overdue" : ""}
      </summary>
      {rows.map(({ cap, i }) => {
        const due = corrections[i.id] ?? i.due!;
        return (
          <div className={styles.row} key={i.id}>
            <button className={styles.source} onClick={() => open(cap.path)}>
              <strong>{i.evidence}</strong>
              <span>
                {cap.path} · {i.uncertainty || "Unconfirmed"}
              </span>
            </button>
            <div className={styles.controls}>
              {hidden ? (
                <button onClick={() => until(i.id, "")}>Restore</button>
              ) : (
                <>
                  <input
                    aria-label={"Deadline for " + i.title}
                    type="date"
                    value={due}
                    onChange={(e) => setCorrections({ ...corrections, [i.id]: e.target.value })}
                  />
                  {m.desktop ? (
                    <button
                      className={styles.primary}
                      disabled={!due || m.busy}
                      onClick={() =>
                        void reviewActions(
                          m,
                          [{ ...prepare(cap, i), kind: i.kind === "revisit" ? "task" : i.kind, due }],
                          m.reload,
                        )
                      }
                    >
                      Preview task
                    </button>
                  ) : (
                    <span>Confirm on desktop</span>
                  )}
                  <button onClick={() => until(i.id, day(new Date(), 1))}>Tomorrow</button>
                  <button onClick={() => until(i.id, "dismissed")}>Reject</button>
                </>
              )}
            </div>
          </div>
        );
      })}
      {!rows.length && <p>No open dates found in readable captures. Ambiguous dates stay in Inbox.</p>}
    </details>
  );
}
