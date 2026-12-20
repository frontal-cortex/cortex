import { HomeNav } from "./HomeNav";
import startStyles from "./Start.module.css";
import { exportPersonal } from "../../lib/export";
// The opt-in 30-day check on Home. See docs/pilot.md. It records only what the
// user taps here, on this device. Until it is started it is one closed line.
import { useContext, useEffect, useState } from "react";
import { OrganizerContext } from "../../hooks/useOrganizer";
import { day } from "../../lib/brief";
import { confirmAction } from "../../lib/confirmAction";
import { capabilities } from "../../lib/host";
import {
  BASELINE_DAYS,
  MEASURES,
  USE_DAYS,
  advise,
  answer,
  answerable,
  beginUse,
  close,
  compare,
  dayNumber,
  duringUse,
  measures,
  nudge,
  parse,
  phase,
  report,
  response,
  start,
  storageKey,
  tallies,
  usage,
  type Counts,
  type Growth,
  type Measure,
  type Periods,
  type Pilot as Data,
  type Question,
  type Result,
} from "../../lib/pilot";
import styles from "./Pilot.module.css";

type Props = {
  vault: string;
  /** Offered after the user chooses Stop. The pilot never changes a setting itself. */
  onPause?: () => void;
};
const growthLabels: Record<Growth, string> = {
  helped: "Yes, and it helped",
  tried: "Yes, no benefit yet",
  no: "No",
};
const GROWTH = "did a result you observed change what you did later?";

function readRaw(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function useToday() {
  const [today, setToday] = useState(() => day(new Date()));
  useEffect(() => {
    const tick = () => setToday(day(new Date()));
    const timer = window.setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
  return today;
}

function GrowthChoice({
  when,
  value,
  set,
}: {
  when: string;
  value: Growth | null;
  set: (v: Growth | null) => void;
}) {
  return (
    <div className={styles.question} role="group" aria-label={`${when}, ${GROWTH}`}>
      <span>
        {when}, {GROWTH} (optional)
      </span>
      {(Object.keys(growthLabels) as Growth[]).map((g) => (
        <button key={g} aria-pressed={value === g} onClick={() => set(value === g ? null : g)}>
          {growthLabels[g]}
        </button>
      ))}
    </div>
  );
}

function Setup({ begin }: { begin: (o: Parameters<typeof start>[0]) => void }) {
  const [goal, setGoal] = useState<Measure>();
  const [counts, setCounts] = useState(false);
  const [before, setBefore] = useState<Growth | null>(null);
  return (
    <details>
      <summary>Is Cortex helping? Try a 30-day check</summary>
      <div className={styles.body}>
        <p>
          Keep your usual routine for {BASELINE_DAYS} days, then use Today for {USE_DAYS}. Each day takes a
          few yes or no taps. Skipped days stay blank.
        </p>
        <fieldset>
          <legend>What would make it worth keeping?</legend>
          {MEASURES.map((m) => (
            <label key={m}>
              <input type="radio" name="pilot-goal" checked={goal === m} onChange={() => setGoal(m)} />
              {
                {
                  next: "I know what to do next",
                  slip: "Fewer things slip",
                  drag: "Planning takes less effort",
                }[m]
              }
            </label>
          ))}
        </fieldset>
        <GrowthChoice when="In the past month" value={before} set={setBefore} />
        <label>
          <input type="checkbox" checked={counts} onChange={(e) => setCounts(e.target.checked)} />
          Include totals from my Organizer and decision records (optional)
        </label>
        <p>
          Answers stay in this browser or app profile. Nothing is sent or synced. At the end, keep it only if
          you can name a useful change. Stop if things get worse or you rarely use it.
        </p>
        <div className={styles.bar}>
          <button
            className={styles.primary}
            disabled={!goal}
            onClick={() => goal && begin({ goal, counts, before })}
          >
            Start with my usual routine
          </button>
          <button disabled={!goal} onClick={() => goal && begin({ goal, counts, before, baseline: false })}>
            I already use Today
          </button>
        </div>
        <p>
          If you already use Today there is no before to compare with, so the result will be your judgment.
        </p>
      </div>
    </details>
  );
}

function Questions({ p, at, tap }: { p: Data; at: string; tap: (q: Question, value: boolean) => void }) {
  const questions: [Question, string][] = MEASURES.map((m) => [m, measures[m].ask]);
  if (duringUse(p, at)) questions.unshift(["used", "Did you use Today?"]);
  return (
    <div className={styles.body}>
      {questions.map(([q, ask]) => (
        <div key={q} className={styles.question} role="group" aria-label={ask}>
          <span>{ask}</span>
          {[true, false].map((v) => (
            <button key={String(v)} aria-pressed={p.checks[at]?.[q] === v} onClick={() => tap(q, v)}>
              {v ? "Yes" : "No"}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

const points = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n * 100)}`;
function line(r: Result) {
  const counts = `${r.before.yes} of ${r.before.n} days before, ${r.during.yes} of ${r.during.n} during.`;
  if (!r.range) return counts + " Too few to compare.";
  const verdict = { better: "Looks better", worse: "Looks worse", unclear: "Could be chance", few: "" }[
    r.verdict
  ];
  return `${counts} ${verdict}. Likely change ${points(r.range.low)} to ${points(r.range.high)} percentage points.`;
}
function total(c: Counts) {
  return [
    `${c.corrected} of ${c.suggestions} applied suggestions corrected`,
    `${c.undone} undone`,
    `${c.results} decision results recorded`,
    `${c.improved} of ${c.chains} later decisions helped`,
    `${c.answered} of ${c.prompts} review prompts answered in about ${Math.round(c.seconds / 60)} min`,
  ].join(" · ");
}
function Results({ p, counts, today }: { p: Data; counts: Periods | null; today: string }) {
  const r = response(p, today);
  const used = usage(p);
  const advice = advise(p, today);
  return (
    <>
      <p>
        <strong>
          {
            { keep: "Evidence for keeping it", stop: "Evidence for stopping", unclear: "Inconclusive" }[
              advice.suggest
            ]
          }
        </strong>{" "}
        · {advice.why}
      </p>
      <ul>
        {compare(p).map((x) => (
          <li key={x.measure}>
            <strong>
              {measures[x.measure].label}
              {x.measure === p.goal && " (your goal)"}
            </strong>{" "}
            · {line(x)}
          </li>
        ))}
      </ul>
      <p>
        Answered {r.use} of {r.days} days. Used Today on {used.yes} of {used.n} answered days. Your answers
        are opinions, days affect each other and other things changed too. This cannot prove a cause.
      </p>
      {counts && (
        <p>
          Before: {total(counts.before)}.
          <br />
          During: {total(counts.during)}.
        </p>
      )}
    </>
  );
}

function Finish({
  p,
  counts,
  today,
  finish,
}: {
  p: Data;
  counts: Periods | null;
  today: string;
  finish: (o: Parameters<typeof close>[1]) => void;
}) {
  const [text, setText] = useState("");
  const [growth, setGrowth] = useState<Growth | null>(null);
  return (
    <div className={styles.body}>
      {/* Asked before the results are shown, so the numbers do not write the answer. */}
      <label className={styles.stacked}>
        What useful change can you name?
        <input type="text" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <GrowthChoice when="During the 30 days" value={growth} set={setGrowth} />
      <details>
        <summary>Show results</summary>
        <div className={styles.body}>
          <Results p={p} counts={counts} today={today} />
        </div>
      </details>
      <div className={styles.bar}>
        <button
          disabled={!text.trim()}
          title={text.trim() ? undefined : "Name a useful change to keep it"}
          onClick={() => finish({ choice: "keep", change: text, growth, counts })}
        >
          Keep using it
        </button>
        <button onClick={() => finish({ choice: "stop", change: text, growth, counts })}>Stop</button>
      </div>
    </div>
  );
}

export function Pilot(props: Props) {
  const key = storageKey(props.vault, capabilities().login);
  // Switching vault or account must not carry a draft or an answer across.
  return <Panel key={key} storage={key} {...props} />;
}

function Panel({ storage, onPause }: Props & { storage: string }) {
  const organizer = useContext(OrganizerContext);
  const today = useToday();
  const [raw, setRaw] = useState(() => readRaw(storage));
  const [error, setError] = useState("");
  const download = (text: string) => void exportPersonal("pilot", text).catch((e) => setError(String(e)));
  const [ending, setEnding] = useState(false);
  const p = parse(raw);
  const due = p && p !== "damaged" ? nudge(p, today) : null;
  // Once shown, the day stays put while its questions are being answered.
  const [shown, setShown] = useState<string | null>(null);
  if (due && !shown) setShown(due);
  const at = p && p !== "damaged" && shown && answerable(p, today).includes(shown) ? shown : null;

  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key === storage || e.key === null) setRaw(readRaw(storage));
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [storage]);
  function store(next: string | null) {
    try {
      if (next === null) localStorage.removeItem(storage);
      else localStorage.setItem(storage, next);
      setRaw(next);
      setError("");
    } catch {
      setError("Could not save on this device.");
    }
  }
  /** Reads storage again first, since another window may have answered. */
  function update(fn: (p: Data) => Data) {
    const now = readRaw(storage);
    const current = parse(now);
    if (current && current !== "damaged") store(JSON.stringify(fn(current)));
    else setRaw(now);
  }
  async function reset() {
    if (
      await confirmAction(
        "Delete this 30-day check and its answers from this device? Notes, decisions and Organizer records stay.",
      )
    ) {
      setEnding(false);
      setShown(null);
      store(null);
    }
  }

  const { page, go } = useContext(HomeNav);
  if (page !== "30-day check") {
    if (page !== "Home" || !p || p === "damaged" || p.closed) return null;
    const review = phase(p, today) === "review";
    return at || review || (!p.using && response(p, today).baseline >= BASELINE_DAYS) ? (
      <div className={startStyles.prompts}>
        <button onClick={() => go("30-day check")}>
          {review ? "Review your 30-day check" : "Daily check-in"}
        </button>
      </div>
    ) : null;
  }
  const alert = error && <p role="alert">{error}</p>;
  if (!p)
    return (
      <section className={styles.panel} aria-label="30-day check">
        <Setup
          begin={(o) => {
            const now = readRaw(storage);
            if (now === null) store(JSON.stringify(start(o, day(new Date()))));
            else setRaw(now);
          }}
        />
        {alert}
      </section>
    );
  if (p === "damaged")
    return (
      <section className={styles.panel} aria-label="30-day check">
        <p role="alert">The saved 30-day check cannot be read. Nothing was changed.</p>
        <div className={styles.bar}>
          <button onClick={() => download(raw ?? "")}>Export saved data</button>
          <button onClick={() => void reset()}>Delete it</button>
        </div>
        {alert}
      </section>
    );

  const now = phase(p, today);
  const r = response(p, today);
  const counts = p.closed
    ? p.closed.counts
    : organizer
      ? tallies(p, organizer.profile, organizer.inbox?.sources, today)
      : null;
  const ready = r.baseline >= BASELINE_DAYS;
  const status = {
    baseline: p.using
      ? `${USE_DAYS} days start tomorrow`
      : `Usual routine · ${r.baseline} of ${BASELINE_DAYS} days answered`,
    use: `Day ${dayNumber(p, today)} of ${USE_DAYS} · ${r.use} answered`,
    review: "Ready to review",
    closed: p.closed?.choice === "keep" ? "Kept" : "Stopped",
  }[now];
  const tap = (d: string) => (q: Question, value: boolean) =>
    update((v) => answer(v, d, q, value, day(new Date())));
  const usable = (
    <button
      className={ready ? styles.primary : undefined}
      onClick={() => update((v) => beginUse(v, day(new Date())))}
    >
      Start the {USE_DAYS} days
    </button>
  );
  return (
    <section className={styles.panel} aria-label="30-day check">
      <div className={styles.bar}>
        <h3>30-day check</h3>
        <span role="status">{status}</span>
      </div>
      {alert}
      {at && (
        <>
          <p>About {at === today ? "today" : "yesterday"}. Skip anything you are unsure of.</p>
          <Questions p={p} at={at} tap={tap(at)} />
        </>
      )}
      {(now === "baseline" || now === "use") && at !== today && (
        <details>
          <summary>Answer for today</summary>
          <Questions p={p} at={today} tap={tap(today)} />
        </details>
      )}
      {now === "baseline" && !p.using && ready && (
        <div className={styles.bar}>
          <span>Enough to start. More days before make the comparison stronger.</span>
          {usable}
        </div>
      )}
      {(now === "review" || (now === "use" && ending)) && (
        <Finish
          p={p}
          counts={counts}
          today={today}
          finish={(o) => update((v) => close(v, o, day(new Date())))}
        />
      )}
      {p.closed && (
        <>
          {p.closed.change && <p>Useful change · {p.closed.change}</p>}
          {p.closed.choice === "stop" && onPause && (
            <div className={styles.bar}>
              <span>Your briefing is still on.</span>
              <button onClick={onPause}>Pause the briefing</button>
            </div>
          )}
          <details>
            <summary>Results</summary>
            <div className={styles.body}>
              <Results p={p} counts={counts} today={today} />
              {(p.before || p.closed.growth) && (
                <p>
                  A result changed what you did later · before:{" "}
                  {p.before ? growthLabels[p.before] : "Not answered"} · during:{" "}
                  {p.closed.growth ? growthLabels[p.closed.growth] : "Not answered"}
                </p>
              )}
            </div>
          </details>
        </>
      )}
      <details>
        <summary>Options</summary>
        <div className={styles.body}>
          {!p.closed && (
            <label>
              <input
                type="checkbox"
                checked={p.counts}
                onChange={(e) => {
                  const on = e.target.checked;
                  update((v) => ({ ...v, counts: on }));
                }}
              />
              Include totals from my Organizer and decision records
            </label>
          )}
          <p>
            Saved on this device only. The export has answers by day number and totals, without dates, notes
            or your written change.
          </p>
          <div className={styles.bar}>
            {now === "baseline" && !p.using && !ready && usable}
            {now === "use" && (
              <button onClick={() => setEnding(!ending)}>{ending ? "Continue" : "End early"}</button>
            )}
            <button onClick={() => download(JSON.stringify(report(p, counts, today), null, 2))}>
              Export
            </button>
            <button onClick={() => void reset()}>Reset</button>
          </div>
        </div>
      </details>
    </section>
  );
}
