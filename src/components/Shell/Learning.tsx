import { useContext, useState } from "react";
import { OrganizerContext, type OrganizerModel } from "../../hooks/useOrganizer";
import { canPropose } from "../../lib/organize";
import { day } from "../../lib/brief";
import {
  activeFocus,
  decline,
  declineTrial,
  fieldNames,
  forget,
  forgetDefault,
  learned,
  measure,
  prompt,
  remember,
  setFocus,
  setLearning,
  setPatterns,
  skip,
  startTrial,
  status,
  updateTrial,
  type Default,
  type Pattern,
  type Trial,
  type Why,
} from "../../lib/learning";
import styles from "./Organizer.module.css";

type Props = { m: OrganizerModel; open: (path: string) => void };
const reasons: Record<Why, string> = {
  blocked: "Waiting on something",
  big: "Too big to start",
  low: "Not worth doing",
  other: "Something else",
};
const starters: Record<Why, string> = {
  blocked: "Follow up with whoever is holding this up",
  big: "Do a first step that takes 15 minutes",
  low: "",
  other: "",
};
const titles = (m: OrganizerModel) => (path: string) =>
  m.inbox?.sources.find((s) => s.path === path)?.title ?? path;

function describe(d: Pick<Pattern, "project" | "field" | "from" | "to">, name: (path: string) => string) {
  const field = fieldNames[d.field];
  const value = (v: string) => (d.field === "person" ? name(v) : v);
  const match =
    d.field === "folder" ? "notes" : d.from ? `${field} ${value(d.from)}` : `suggestions without a ${field}`;
  return `${name(d.project)} · ${match} → ${field} ${value(d.to)}`;
}

function TrialForm({
  m,
  path,
  thread,
  why,
  cancel,
}: {
  m: OrganizerModel;
  path?: string;
  thread?: string;
  why?: Why;
  cancel?: () => void;
}) {
  const [text, setText] = useState(why ? starters[why] : "");
  const [until, setUntil] = useState(day(new Date(), 14));
  const source = m.inbox?.sources.find((s) => s.path === path);
  return (
    <>
      <label>
        What will you try?
        <input
          value={text}
          maxLength={300}
          placeholder="Write before meetings on Tuesday"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <label>
        Review on
        <input
          type="date"
          value={until}
          min={day(new Date(), 1)}
          onChange={(e) => setUntil(e.target.value)}
        />
      </label>
      <div className={styles.bar}>
        <button
          className={styles.primary}
          disabled={!text.trim() || !until}
          onClick={() => {
            m.write((p) => startTrial(p, { text, until, path, why, thread }));
            setText("");
            cancel?.();
          }}
        >
          Start trial
        </button>
        {source && canPropose(m.profile) && (
          <button
            disabled={!text.trim() || m.busy}
            onClick={() =>
              m.propose([
                {
                  source: source.path,
                  revision: source.revision,
                  title: source.title,
                  kind: "context",
                  body: "- [ ] " + text.trim(),
                },
              ])
            }
          >
            Propose as a step in the note
          </button>
        )}
        {cancel && <button onClick={cancel}>Back</button>}
      </div>
    </>
  );
}

function Review({ m, trial, before, since, open }: Props & { trial: Trial; before: number; since: number }) {
  const [result, setResult] = useState<Trial["result"]>();
  const [note, setNote] = useState("");
  const completed = trial.thread && m.report?.trial_completions?.[trial.thread];
  const stillOpen = trial.thread && m.work?.find((i) => i.thread === trial.thread);
  const finish = (patch: Partial<Trial>) =>
    m.write((p) =>
      updateTrial(p, trial, { result: result ?? "unknown", note: note.trim().slice(0, 300), ...patch }),
    );
  return (
    <div className={styles.prompt}>
      <strong>Did this help? {trial.text}</strong>
      {trial.path && (
        <p>
          <button onClick={() => open(trial.path!)}>{titles(m)(trial.path)}</button> Put off {before}{" "}
          {before === 1 ? "time" : "times"} in the period before and {since} since. One task is too little to
          prove a cause.{" "}
          {trial.thread &&
            (completed && completed >= day(new Date(trial.at))
              ? "A matching completion was recorded on " + completed + "."
              : stillOpen
                ? "This task is still open."
                : "No matching dated completion found during this trial.")}
        </p>
      )}
      <div className={styles.bar}>
        {(["helped", "no", "unknown"] as const).map((r) => (
          <button key={r} aria-pressed={result === r} onClick={() => setResult(r)}>
            {{ helped: "Helped", no: "Did not help", unknown: "Not sure" }[r]}
          </button>
        ))}
      </div>
      <label>
        What changed for you?
        <input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className={styles.bar}>
        <button
          title="Name a useful change to keep this"
          disabled={!note.trim()}
          onClick={() => finish({ state: "kept" })}
        >
          Keep doing this
        </button>
        <button onClick={() => finish({ until: day(new Date(), 14) })}>Review in two weeks</button>
        <button onClick={() => finish({ state: "stopped" })}>Stop</button>
      </div>
    </div>
  );
}

function Deferred({
  m,
  path,
  dates,
  open,
  thread,
}: Props & { thread: string; path: string; dates: string[] }) {
  const [why, setWhy] = useState<Why>();
  return (
    <div className={styles.prompt}>
      <strong>What keeps getting in the way?</strong>
      <p>
        You put off{" "}
        <button onClick={() => open(path)}>
          {m.work?.find((i) => i.path === path && i.thread === thread)?.title ?? titles(m)(path)}
        </button>{" "}
        {dates.length} times: {dates.slice(-5).join(", ")}.
      </p>
      {!why && (
        <div className={styles.bar}>
          {(Object.keys(reasons) as Why[]).map((w) => (
            <button key={w} onClick={() => setWhy(w)}>
              {reasons[w]}
            </button>
          ))}
        </div>
      )}
      {why === "low" && (
        <div className={styles.bar}>
          <span>Open the task to cancel it.</span>
          <button onClick={() => open(path)}>Open task</button>
          <button onClick={() => setWhy(undefined)}>Back</button>
        </div>
      )}
      {why && why !== "low" && (
        <TrialForm thread={thread} key={why} m={m} path={path} why={why} cancel={() => setWhy(undefined)} />
      )}
      <div className={styles.bar}>
        <button onClick={() => m.write((p) => skip(p))}>Not this week</button>
        <button onClick={() => m.write((p) => declineTrial(p, path, new Date(), thread))}>
          Don’t ask about this task
        </button>
        <button onClick={() => m.write((p) => setPatterns(p, false))}>Turn off these questions</button>
      </div>
    </div>
  );
}

function Suggested({ m, pattern }: { m: OrganizerModel; pattern: Pattern }) {
  return (
    <div className={styles.prompt}>
      <strong>Make this the default?</strong>
      <p>{describe(pattern, titles(m))}</p>
      <p>
        You made this change in the last {pattern.count} matching items you applied. New suggestions in this
        project would start this way. You can still edit each one.
      </p>
      <div className={styles.bar}>
        <button
          className={styles.primary}
          onClick={() =>
            m.write((p) => remember(p, pattern.project, pattern.field, pattern.from, pattern.to))
          }
        >
          Use as default
        </button>
        <button onClick={() => m.write((p) => skip(p))}>Not this week</button>
        <button onClick={() => m.write((p) => decline(p, pattern))}>Don’t suggest this</button>
      </div>
    </div>
  );
}

/** The single learning prompt. Renders nothing when there is nothing to ask. */
export function GrowthPrompt({ open, early = false }: { open: (path: string) => void; early?: boolean }) {
  const m = useContext(OrganizerContext);
  if (!m?.enabled || m.profile.mode === "observe" || !m.inbox) return null;
  const threads = new Set((m.work ?? []).map((i) => i.thread ?? i.id));
  const ask = prompt(m.profile, m.inbox.sources, new Date(), early, threads);
  if (!ask) return null;
  if (ask.type === "default") return <Suggested m={m} pattern={ask.pattern} />;
  if (ask.type === "deferral")
    return (
      <Deferred
        thread={ask.thread}
        key={ask.path + ask.thread}
        m={m}
        path={ask.path}
        dates={ask.dates}
        open={open}
      />
    );
  return (
    <Review
      key={ask.trial.key + ask.trial.until}
      m={m}
      trial={ask.trial}
      before={ask.before}
      since={ask.since}
      open={open}
    />
  );
}

function DefaultRow({ m, d }: { m: OrganizerModel; d: Default }) {
  const state = status(m.profile, d);
  const e = measure(m.profile, d);
  return (
    <article>
      <strong>{describe(d, titles(m))}</strong>
      <p>
        {
          {
            active: "Active",
            declined: "Not suggested again",
            contrary: "Suspended after two items where you chose something else",
            unused: "Suspended after 90 days without use",
          }[state]
        }
        {state !== "declined" &&
          ` · Changed ${e.before.changed} of ${e.before.n} before and ${e.after.changed} of ${e.after.n} since. ` +
            {
              inconclusive: "Too few to compare.",
              fewer: "Fewer corrections so far.",
              "not fewer": "No fewer corrections. Consider forgetting it.",
            }[e.verdict]}
      </p>
      <div className={styles.bar}>
        {state !== "active" && (
          <button onClick={() => m.write((p) => remember(p, d.project, d.field, d.from, d.to))}>
            {state === "declined" ? "Use as default" : "Resume"}
          </button>
        )}
        <button onClick={() => m.write((p) => forgetDefault(p, d))}>Forget</button>
      </div>
    </article>
  );
}

export function Learning({ m, open }: Props) {
  const [early, setEarly] = useState(false);
  const [until, setUntil] = useState("");
  const p = m.profile;
  const l = learned(p);
  const name = titles(m);
  const focus = activeFocus(p);
  const sources = m.inbox?.sources ?? [];
  const less = new Map<string, typeof l.less>();
  for (const v of l.less) {
    const label = `${v.kind} in ${name(v.project)}`;
    less.set(label, [...(less.get(label) ?? []), v]);
  }
  const trials = l.trials.filter((t) => t.state !== "declined");
  const declined = l.trials.filter((t) => t.state === "declined");
  return (
    <>
      <h4>Focus</h4>
      <p>
        Suggestions for this project rank higher, and learning prompts from other projects stop. Switching
        takes effect right away. Deadlines are not affected.
      </p>
      <div className={styles.bar}>
        <select
          aria-label="Project focus"
          value={focus?.project ?? ""}
          onChange={(e) => {
            const project = e.target.value;
            m.write((p) => setFocus(p, project, until || null));
          }}
        >
          <option value="">No focus</option>
          {sources
            .filter((s) => s.kind === "project" || s.kind === "goal")
            .map((s) => (
              <option key={s.path} value={s.path}>
                {s.title} · {s.path}
              </option>
            ))}
        </select>
        <label>
          Ends after (optional)
          <input
            type="date"
            min={day(new Date())}
            value={focus ? (focus.until ?? "") : until}
            onChange={(e) => {
              const next = e.target.value;
              setUntil(next);
              if (focus) m.write((p) => setFocus(p, focus.project, next || null));
            }}
          />
        </label>
        {focus && <button onClick={() => m.write((p) => setFocus(p, "", null))}>End focus</button>}
      </div>

      <GrowthPrompt open={open} early={early} />
      {early && !trials.some((t) => t.state === "active") && !prompt(p, sources, new Date(), true) && (
        <p>No repeated corrections or put-off tasks to review.</p>
      )}

      <h4>Defaults</h4>
      {!l.defaults.length && (
        <p>None yet. Edit a suggestion in Inbox that belongs to a project and choose Remember here.</p>
      )}
      {l.defaults.map((d) => (
        <DefaultRow key={d.key} m={m} d={d} />
      ))}

      <h4>Trials</h4>
      {trials.some((t) => t.result) && (
        <p>
          {trials.filter((t) => t.result === "helped").length} helped out of{" "}
          {trials.filter((t) => t.result).length} reviewed. Record a decision to follow the next change.
        </p>
      )}
      {trials.map((t) => (
        <article key={t.key}>
          <strong>{t.text}</strong>
          <p>
            {t.state === "active" ? `Review on ${t.until}` : t.state === "kept" ? "Kept" : "Stopped"}
            {t.note && ` · ${t.note}`}
          </p>
          {!!t.reviews?.length && (
            <details>
              <summary>Review history ({t.reviews.length})</summary>
              {t.reviews.map((r, i) => (
                <p key={i}>
                  {r.date || "Earlier review"} ·{" "}
                  {r.result === "helped" ? "Helped" : r.result === "no" ? "Did not help" : "Unknown"} ·{" "}
                  {r.note}
                </p>
              ))}
            </details>
          )}
          <div className={styles.bar}>
            {t.result && (
              <button
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("cortex:decision", {
                      detail: {
                        title: t.text,
                        source: t.path,
                        reason:
                          t.reviews
                            ?.map((r) => [r.date, r.result, r.note].filter(Boolean).join(" · "))
                            .join("\n")
                            .slice(-2000) ?? t.note,
                        baseline: t.note || t.result,
                      },
                    }),
                  )
                }
              >
                Follow up as a decision
              </button>
            )}
            {t.path && <button onClick={() => open(t.path!)}>{name(t.path)}</button>}
            {t.state === "active" && (
              <button onClick={() => m.write((p) => updateTrial(p, t, { until: day(new Date()) }))}>
                Review now
              </button>
            )}
            {t.state !== "stopped" && (
              <button onClick={() => m.write((p) => updateTrial(p, t, { state: "stopped" }))}>Stop</button>
            )}
            <button onClick={() => m.write((p) => forget(p, t.key))}>Forget</button>
          </div>
        </article>
      ))}
      {!trials.some((t) => t.state === "active") && (
        <details>
          <summary>Try one change</summary>
          <TrialForm m={m} />
        </details>
      )}
      {declined.map((t) => (
        <div key={t.key} className={styles.bar}>
          <span>Not asking about {t.path ? name(t.path) : "this task"}</span>
          <button onClick={() => m.write((p) => forget(p, t.key))}>Allow again</button>
        </div>
      ))}

      {less.size > 0 && <h4>Less like this</h4>}
      {[...less].map(([label, rows]) => (
        <div key={label} className={styles.bar}>
          <span>
            {label} · {rows.length} {rows.length === 1 ? "choice" : "choices"}
          </span>
          <button onClick={() => m.write((p) => forget(p, ...rows.map((r) => r.key)))}>Forget</button>
        </div>
      ))}

      <h4>What is recorded</h4>
      <label>
        <input
          type="checkbox"
          checked={!l.off}
          onChange={(e) => {
            const on = e.target.checked;
            m.write((p) => setLearning(p, on));
          }}
        />{" "}
        Learn from proposals I apply
      </label>
      <label>
        <input
          type="checkbox"
          checked={!!l.patterns}
          onChange={(e) => {
            const on = e.target.checked;
            m.write((p) => setPatterns(p, on));
          }}
        />{" "}
        Notice tasks I keep putting off
      </label>
      <p>
        {l.outcomes.filter((o) => o.state === "applied").length} applied,{" "}
        {l.outcomes.filter((o) => o.state === "pending").length} waiting for review,{" "}
        {l.outcomes.filter((o) => o.state === "undone").length} undone, {l.deferrals.length} put off. Records
        hold paths and field values on this host, not note text, and expire after 180 days. Questions about
        put-off tasks start four weeks after you turn them on. Export or reset everything in Preferences.
      </p>
      <button onClick={() => setEarly(true)}>Check for patterns now</button>
    </>
  );
}
