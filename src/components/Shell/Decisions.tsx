import { exportPersonal } from "../../lib/export";
import { createPortal } from "react-dom";
import { confirmAction } from "../../lib/confirmAction";
import { GrowthPrompt } from "./Learning";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { useOrganizer } from "../../hooks/useOrganizer";
import { capabilities } from "../../lib/host";
import { day } from "../../lib/brief";
import type { Capture, Inbox, Source } from "../../lib/organize";
import {
  CONSENT,
  PATTERNS,
  PREFIX,
  accessible,
  alternatives,
  adjustment,
  advance,
  blank,
  commit,
  conflict,
  consented,
  costs,
  cleanTags,
  deferrals,
  diff,
  due as dueNow,
  editDraft,
  finishWeek,
  forget,
  forgetAll,
  growth,
  lastResult,
  priorResults,
  restoreRecords,
  load,
  pausedExperiment,
  recall,
  staleCommitment,
  successor,
  undo,
  weekCost,
  type Change,
  type Decision,
  type Draft,
  type EntryKind,
  type Outcome,
  type Step,
  type Store,
} from "../../lib/decisions";
import styles from "./Decisions.module.css";

type Model = ReturnType<typeof useOrganizer>;
type Props = {
  model: Model;
  open: (path: string) => void;
  path?: string;
  weekly?: boolean;
  reviewSlot?: HTMLElement | null;
  onDraft?: () => void;
};

const labels: Record<EntryKind, string> = {
  helped: "Helped",
  not: "Did not help",
  unknown: "Unknown",
  upheld: "Kept as is",
  postponed: "Postponed",
  ended: "Follow-up ended",
  used: "Used again",
  unlinked: "Match removed",
  stopped: "Stopped",
  reinstated: "Reinstated",
  kept: "Experiment kept",
};

// An unsaved draft survives moving between Home and a note, for this session.
const drafts = new Map<string, Draft>();
const captureSaved = new Map<string, () => void>();
// The main editor and a side pane can both be mounted. One answers each event.
const claimed = new WeakSet<Event>();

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

/** Scoped organizer metadata. Home already holds it; beside a note, ask the
 *  organizer again whenever the vault or its exclusions change. A result from
 *  an older version is never returned, not even for one render. */
function useScope(model: Model, path: string | undefined, active: boolean) {
  const { read, version, enabled, inbox } = model;
  const key = JSON.stringify([path, version]);
  const [state, setState] = useState<{ key: string; read: Model["read"]; sources: Source[] }>();
  const fetching = active && enabled && path !== undefined;
  useEffect(() => {
    if (!fetching) return setState(undefined);
    let stale = false;
    const timer = window.setTimeout(() => {
      read<Inbox>({ kind: "inbox", offset: 0 }).then(
        (page) => !stale && setState({ key, read, sources: page.sources }),
        () => !stale && setState(undefined),
      );
    }, 400);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [fetching, key, read]);
  if (!active || !enabled) return undefined;
  if (path === undefined) return inbox?.sources;
  return state?.key === key && state.read === read ? state.sources : undefined;
}

export function Decisions({ model, open, path, weekly, reviewSlot, onDraft }: Props) {
  const today = useToday();
  const slot = JSON.stringify([model.vault, capabilities().login]);
  const store: Store = model.profile.decisions;
  const on = consented(store);
  const [draft, setDraftState] = useState<Draft | null>(() => drafts.get(slot) ?? null);
  const [expanded, setExpanded] = useState(false);
  const reveal = useRef(onDraft);
  reveal.current = onDraft;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [change, setChange] = useState<Change | null>(null);
  const [lost, setLost] = useState<Store | null>(null);
  const sources = useScope(model, path, on || !!draft);
  const live = useRef({ draft, path, today });
  live.current = { draft, path, today };
  const mounted = useRef(true);
  const working = useRef(false);

  const setDraft = useCallback(
    (next: Draft | null) => {
      if (next) drafts.set(slot, next);
      else {
        drafts.delete(slot);
        captureSaved.delete(slot);
      }
      live.current.draft = next;
      setDraftState(next);
    },
    [slot],
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setError("");
    setNotice("");
    setChange(null);
  }, [path]);

  const begin = useCallback(
    (next: Draft) => {
      setError("");
      setNotice("");
      if (drafts.has(slot)) setError("Save or discard the open draft first.");
      else {
        reveal.current?.();
        setDraft(next);
      }
    },
    [setDraft, slot],
  );
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          title?: unknown;
          source?: unknown;
          reason?: unknown;
          baseline?: unknown;
          onSaved?: () => void;
        }>
      ).detail;
      if (typeof detail?.title !== "string") return;
      const text = detail.title.trim();
      const title = text.slice(0, 200);
      // A long capture continues in the reason. Beyond that the sender keeps it.
      if (text.length > 2200) return setError("Shorten this text to record it as a decision.");
      const reason = typeof detail.reason === "string" ? detail.reason : text.slice(200);
      const baseline = typeof detail.baseline === "string" ? detail.baseline : "";
      const source = typeof detail.source === "string" && detail.source ? detail.source : null;
      const take = () => {
        if (claimed.has(event) || !mounted.current) return;
        claimed.add(event);
        if (!drafts.has(slot) && typeof detail.onSaved === "function") captureSaved.set(slot, detail.onSaved);
        requestAnimationFrame(() =>
          document.querySelector('[aria-label^="Decisions"]')?.scrollIntoView({ block: "center" }),
        );
        begin(
          blank(live.current.today, {
            title,
            reason,
            baseline,
            source: source ?? (model.current().mode !== "off" ? (live.current.path ?? null) : null),
          }),
        );
      };
      // Tells the sender its text was taken. The sender reads this as soon as
      // dispatch returns. While another draft is open it must keep the text.
      if (!drafts.has(slot)) event.preventDefault();
      // Give the pane showing this note the first chance to answer.
      if (!source || source === live.current.path) take();
      else queueMicrotask(take);
    };
    window.addEventListener("cortex:decision", listener);
    return () => window.removeEventListener("cortex:decision", listener);
  }, [begin, slot]);

  // A reset on another device clears the synced map. Offer the records back
  // while this view still has them instead of losing them silently.
  const held = useRef<Store>({});
  const own = useRef(false);
  useEffect(() => {
    const mine = Object.fromEntries(Object.entries(store).filter(([k]) => k.startsWith(PREFIX)));
    if (consented(held.current) && !Object.keys(mine).length && !own.current && model.enabled)
      setLost(held.current);
    own.current = false;
    held.current = mine;
  }, [store, model.enabled]);

  function put(next: Store, message: string, undoable = true) {
    const before = model.current().decisions;
    const changed = diff(before, next);
    if (!changed.length) {
      setNotice(message);
      return true;
    }
    own.current = true;
    model.patch({ decisions: next });
    // The write is refused when this device's storage is full.
    if (diff(model.current().decisions, next).length) {
      own.current = false;
      setError("Could not save on this device. Nothing changed.");
      return false;
    }
    setError("");
    setNotice(message);
    setChange(undoable ? changed : null);
    setLost(null);
    return true;
  }
  /** Re-read the scope before using a linked record, so a note excluded a
   *  moment ago can't be acted on from a stale screen. */
  async function apply(linked: boolean, fn: (s: Store, now?: Source[]) => Outcome, message: string) {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let fresh: Source[] | undefined;
      if (linked) {
        if (model.current().mode === "off") throw new Error("Turn on the organizer to use linked notes.");
        const epoch = model.epoch.current;
        fresh = (await model.read<Inbox>({ kind: "inbox", offset: 0 })).sources;
        if (!mounted.current) return false;
        if (epoch !== model.epoch.current || model.current().mode === "off")
          throw new Error("Access changed. Check the note and try again.");
      }
      const result = fn(model.current().decisions, fresh);
      if ("error" in result) {
        setError(result.error);
        return false;
      }
      return put(result.store, message);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const act = (d: Decision, step: Step, message: string) =>
    apply(
      !!(d.source || d.project || step.kind === "relink"),
      (s, now) => advance(s, d.id, step, now, today),
      message,
    );
  async function saveDraft() {
    if (!draft) return;
    const pending = draft;
    if (
      await apply(
        !!(pending.source || pending.project),
        (s, now) => commit(s, pending, now, today),
        "Decision saved.",
      )
    ) {
      captureSaved.get(slot)?.();
      setDraft(null);
    }
  }

  const { all, damaged } = useMemo(() => load(store), [store]);
  const visible = all.filter((d) => accessible(d, sources));
  const withheld = all.filter((d) => !accessible(d, sources));
  const due = dueNow(all, sources, today);
  const review = model.dueDecision;
  const [followUp, setFollowUp] = useState<{ id: string; result: string }>();
  const [observation, setObservation] = useState({ key: "", note: "", revisit: false });
  const reviewKey = JSON.stringify(review);
  const observed = reviewKey === observation.key ? observation : { key: reviewKey, note: "", revisit: false };
  async function answerToday(d: Decision, step: Step, message: string) {
    if (step.kind === "helped" || step.kind === "not" || step.kind === "unknown")
      step = { ...step, note: observed.note, revisit: observed.revisit };
    if (await act(d, step, message)) {
      setObservation({ key: "", note: "", revisit: false });
      setFollowUp({ id: d.id, result: message });
    }
  }

  const alerts = (
    <>
      {(error || model.error) && <p role="alert">{error || model.error}</p>}
      {notice && (
        <p role="status">
          {notice}{" "}
          {change && (
            <button
              onClick={() => {
                const result = undo(model.current().decisions, change);
                if ("error" in result) setError(result.error);
                else put(result.store, "Undone.", false);
                setChange(null);
              }}
            >
              Undo
            </button>
          )}
        </p>
      )}
    </>
  );

  if (!on) {
    if (path !== undefined && !draft) return null;
    return (
      <section className={styles.panel} aria-label="Decisions">
        <h3>Remember your decisions</h3>
        {lost ? (
          <p role="alert">
            Saved decisions were cleared by a reset.{" "}
            <button
              onClick={() => {
                if (put({ ...model.current().decisions, ...lost }, "Decisions restored.", false))
                  setLost(null);
              }}
            >
              Restore decisions
            </button>
          </p>
        ) : (
          <p>
            Record what you chose and why, then check later whether it helped. No AI and no scanning of your
            notes.
          </p>
        )}
        {draft && <p>Ready to edit · {draft.title || "New decision"}</p>}
        <p className={styles.quiet}>
          {capabilities().served && !capabilities().login
            ? "Decisions stay in this browser. Clearing site data removes them."
            : "Decisions sync to your signed-in devices on this host. The host administrator can read them. Your vault and Git stay unchanged."}
        </p>
        {alerts}
        <div className={styles.bar}>
          <button
            className={styles.primary}
            onClick={() => {
              if (put({ ...model.current().decisions, [CONSENT]: today }, "", false)) {
                setExpanded(true);
                if (!draft) setDraft(blank(today, { source: path ?? null }));
              }
            }}
          >
            Turn on decisions
          </button>
          {draft && <button onClick={() => setDraft(null)}>Discard draft</button>}
        </div>
      </section>
    );
  }

  const card = { all, sources, today, busy, act, open, begin, store };
  const form = draft && (
    <DraftForm
      key={draft.id}
      draft={draft}
      prior={priorResults(draft, all, sources, model.profile.paused)}
      sources={sources}
      organizer={model.enabled}
      busy={busy}
      change={setDraft}
      save={() => void saveDraft()}
      discard={() => {
        setDraft(null);
        setError("");
      }}
    />
  );

  if (path !== undefined) {
    const match = recall(all, sources, path, model.profile.paused, today);
    // Observe mode reads but never suggests. Links the user made still show.
    const inferred = model.profile.mode === "observe" ? null : match.inferred;
    const shown = inferred ? [inferred] : match.direct;
    const scoped = sources?.some((s) => s.path === path);
    return (
      <section className={styles.panel} aria-label="Decisions for this note">
        <div className={styles.bar}>
          <h3>Decisions</h3>
          {!draft && (
            <button onClick={() => begin(blank(today, { source: scoped ? path : null }))}>
              Record decision
            </button>
          )}
        </div>
        {form}
        {alerts}
        {model.profile.mode !== "observe" && !!match.tied && (
          <details>
            <summary>{match.tied} related decisions</summary>
            {match.alternatives?.map((d) => (
              <p key={d.id}>
                {d.title} · {lastResult(d)?.note}
              </p>
            ))}
          </details>
        )}
        {shown.map((d) => (
          <Recall key={d.id} d={d} path={path} inferred={!!inferred} {...card} />
        ))}
      </section>
    );
  }

  const deleteAll = async () => {
    if (
      await confirmAction(
        "Delete every saved decision, result and setting for this profile? This can’t be undone.",
      )
    )
      if (put(forgetAll(model.current().decisions), "", false)) setDraft(null);
  };
  const restore = async (file: File) => {
    try {
      if (file.size > 2_000_000) throw Error();
      const rows = JSON.parse(await file.text());
      if (!Array.isArray(rows) || !rows.length) throw Error();
      if (
        !(await confirmAction(
          "Restore " +
            rows.length +
            " decisions and their histories into this profile? The host administrator can read them. Missing links will stay hidden in Browse until relinked. Private alerts for these reviews will be off.",
        ))
      )
        return;
      if (!mounted.current) return;
      await apply(
        rows.some((d) => d?.source || d?.project),
        (store, scope) => restoreRecords(store, rows, scope, true),
        "Decision history restored.",
      );
    } catch {
      setError("Choose a valid decision export under 2 MB.");
    }
  };
  const exportAll = async () => {
    try {
      if (await exportPersonal("decisions", JSON.stringify(visible, null, 2)))
        setNotice("Decision export requested.");
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <section className={styles.panel} id="decisions" aria-label="Decisions">
      {reviewSlot &&
        review &&
        createPortal(
          <div className={styles.card}>
            <strong>Did this help? {review.title}</strong>
            {review.baseline && <p>Starting point · {review.baseline}</p>}
            {review.expected && <p>Expected · {review.expected}</p>}
            <label>
              What happened? (optional){" "}
              <input
                disabled={busy}
                maxLength={300}
                value={observed.note}
                onChange={(e) => setObservation({ ...observed, note: e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={observed.revisit}
                onChange={(e) => setObservation({ ...observed, revisit: e.target.checked })}
              />{" "}
              Check again in 90 days after recording a result
            </label>
            <div className={styles.bar}>
              <button
                disabled={busy}
                onClick={() => void answerToday(review, { kind: "helped" }, "Recorded as helpful.")}
              >
                Helped
              </button>
              <button
                disabled={busy}
                onClick={() => void answerToday(review, { kind: "not" }, "Recorded as unhelpful.")}
              >
                Did not help
              </button>
              <button
                disabled={busy}
                onClick={() => void answerToday(review, { kind: "unknown" }, "We’ll check again in a week.")}
              >
                Unknown
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void answerToday(
                    review,
                    { kind: "postponed", until: day(new Date(), 1) },
                    "Postponed until tomorrow.",
                  )
                }
              >
                Postpone a day
              </button>
            </div>
          </div>,
          reviewSlot,
        )}
      {reviewSlot &&
        !review &&
        followUp &&
        notice === followUp.result &&
        createPortal(
          <div className={styles.bar} role="status">
            {notice}
            {visible.find((d) => d.id === followUp.id && d.status === "active" && !d.review) && !draft && (
              <button
                onClick={() => {
                  const previous = visible.find((d) => d.id === followUp.id);
                  if (previous) {
                    begin(successor(previous, "revises", today));
                    setFollowUp(undefined);
                  }
                }}
              >
                Try a change
              </button>
            )}
            <button onClick={() => setFollowUp(undefined)}>Dismiss</button>
          </div>,
          reviewSlot,
        )}
      <div className={styles.bar}>
        <h3>Decisions</h3>
        {withheld.some((d) => d.status === "active" && d.review && d.review <= today) && (
          <span>Due review unavailable · check links in Browse</span>
        )}
        {due.length > 0 && <span>{due.length} ready for review</span>}
        {!draft && <button onClick={() => begin(blank(today))}>Record decision</button>}
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Collapse" : "Browse"}
        </button>
      </div>
      {form}
      {alerts}
      {alternatives(store, sources).map(({ key, other, saved }) => (
        <details key={key}>
          <summary>Two devices changed {saved.title} · compare versions</summary>
          {[saved, other].map((version, index) => (
            <div key={index}>
              <h4>
                {index ? "Conflicting edit" : "Saved on host"} · {version.title}
              </h4>
              <p>
                {version.status} · {version.review ?? "No review date"}
              </p>
              <Facts d={version} sources={sources} open={open} />
              {version.history.map((entry, i) => (
                <p key={i}>
                  {entry.date} · {labels[entry.kind]} {entry.note}
                </p>
              ))}
            </div>
          ))}
          {[false, true].map((useOther) => (
            <button
              key={String(useOther)}
              disabled={busy}
              onClick={() =>
                void apply(
                  !!(saved.source || saved.project || other.source || other.project),
                  (current, fresh) => {
                    const item = PREFIX + "item/" + saved.id;
                    if (
                      current[key] !== store[key] ||
                      current[item] !== store[item] ||
                      !alternatives(current, fresh).some((a) => a.key === key)
                    )
                      return { error: "Decision changed. Check both versions again." };
                    const next = { ...current };
                    if (useOther) next[item] = next[key];
                    delete next[key];
                    return { store: next };
                  },
                  "Conflict resolved.",
                )
              }
            >
              {useOther ? "Use conflicting edit" : "Keep host version"}
            </button>
          ))}
        </details>
      ))}
      {weekly && all.length > 0 && <Weekly model={model} due={due} put={put} {...card} />}
      {expanded && (
        <>
          {!all.length && !draft && (
            <p>
              Nothing recorded yet.{" "}
              <button
                onClick={() =>
                  begin(
                    blank(today, {
                      title: "Write before meetings",
                      reason: "Meetings push writing out of the day",
                      expected: "Finish two drafts this week",
                    }),
                  )
                }
              >
                Edit an example
              </button>
            </p>
          )}
          {visible.map((d) => (
            <details key={d.id}>
              <summary>
                {d.title}
                <span> · {state(d, all, today)}</span>
              </summary>
              <Card d={d} {...card} />
              <button
                onClick={async () => {
                  if (await confirmAction("Forget this decision and its results?"))
                    put(forget(model.current().decisions, d.id), "Decision forgotten.");
                }}
              >
                Forget
              </button>
            </details>
          ))}
          {withheld.length > 0 && (
            <Withheld
              items={withheld}
              {...card}
              ready={!!sources}
              enabled={model.enabled}
              remove={(d) => put(forget(model.current().decisions, d.id), "Decision forgotten.")}
            />
          )}
          {damaged.length > 0 && (
            <p role="alert">
              {damaged.length} saved {damaged.length === 1 ? "record" : "records"} can’t be read.{" "}
              <button
                onClick={async () => {
                  if (!(await confirmAction("Delete the unreadable records?"))) return;
                  const next = { ...model.current().decisions };
                  for (const key of damaged) delete next[key];
                  put(next, "Unreadable records deleted.");
                }}
              >
                Delete them
              </button>
            </p>
          )}
          <Growth all={all} sources={sources} store={store} today={today} />
          <details>
            <summary>Decision settings</summary>
            <label>
              <input
                type="checkbox"
                checked={!!store[PATTERNS]}
                onChange={(e) => {
                  const next = { ...model.current().decisions };
                  if (e.target.checked) next[PATTERNS] = today;
                  else delete next[PATTERNS];
                  put(next, e.target.checked ? "Pattern check on." : "Pattern check off.", false);
                }}
              />{" "}
              Notice repeated postponements
            </label>
            <p className={styles.quiet}>
              Off by default. After four weeks, three postponements of one follow-up can offer one experiment
              in the weekly review. It counts only dates recorded here.
            </p>
            <div className={styles.bar}>
              {visible.length > 0 && (
                <p>
                  Decisions are outside the vault. Save a private backup before switching computers or moving
                  the vault.
                </p>
              )}
              {withheld.length > 0 && (
                <p>Export omits {withheld.length} unavailable records. Relink them before a move.</p>
              )}
              <button disabled={!visible.length} onClick={exportAll}>
                Export available decisions
              </button>
              {!all.length && !damaged.length && (
                <label>
                  Restore decision export
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void restore(file);
                    }}
                  />
                </label>
              )}
              <button onClick={deleteAll}>Delete all and turn off</button>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

type CardProps = {
  all: Decision[];
  sources: Source[] | undefined;
  today: string;
  busy: boolean;
  store: Store;
  act: (d: Decision, step: Step, message: string) => Promise<boolean>;
  open: (path: string) => void;
  begin: (draft: Draft) => void;
};

function state(d: Decision, all: Decision[], today: string) {
  if (d.status !== "active") return d.status === "stopped" ? "Stopped" : "Replaced by a later decision";
  if (conflict(d, all)) return "Conflicting later decision";
  if (pausedExperiment(d, today)) return "Experiment paused";
  if (d.review) return d.review <= today ? "Ready for review" : "Review " + d.review;
  const last = lastResult(d);
  return last ? labels[last.kind] : "No review date";
}

function Facts({ d, sources, open }: Pick<CardProps, "sources" | "open"> & { d: Decision }) {
  const find = (path: string | null) => (path ? sources?.find((s) => s.path === path) : undefined);
  const note = find(d.source);
  const project = find(d.project);
  return (
    <>
      <dl>
        {(
          [
            ["Why", d.reason],
            ["Expected", d.expected],
            ["Starting point", d.baseline],
            ["Tags", d.tags.join(", ")],
          ] as const
        ).map(
          ([label, text]) =>
            text && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{text}</dd>
              </div>
            ),
        )}
      </dl>
      {[note, project].map(
        (s) =>
          s && (
            <button key={s.path} onClick={() => open(s.path)}>
              Open {s.title}
              {s.status && " · " + s.status}
            </button>
          ),
      )}
    </>
  );
}

function Card({ d, all, sources, today, busy, act, open, begin, store }: CardProps & { d: Decision }) {
  const [note, setNote] = useState("");
  const [until, setUntil] = useState("");
  const [more, setMore] = useState(false);
  const clash = d.status === "active" && conflict(d, all);
  const paused = pausedExperiment(d, today);
  const ready = !!d.review && d.review <= today;
  const go = async (step: Step, message: string) => {
    if (await act(d, step, message)) setNote("");
  };
  const result = (kind: "helped" | "not" | "unknown", message: string) => void go({ kind, note }, message);
  return (
    <div className={styles.card}>
      <Facts d={d} sources={sources} open={open} />
      {clash && (
        <p>
          A later decision also follows this choice, possibly in a note you can’t open. Stop the one you no
          longer want.
        </p>
      )}
      {d.status === "active" && !clash && (
        <>
          <label>
            {paused
              ? "What happened? Name a useful change to keep this experiment."
              : "What happened? (optional)"}
            <textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {paused && (
            <div className={styles.bar}>
              <button
                disabled={busy || !note.trim()}
                onClick={() => void go({ kind: "kept", note }, "Experiment kept.")}
              >
                Keep experiment
              </button>
            </div>
          )}
          {(!paused || ready) && (
            <div className={styles.bar} role="group" aria-label="Did this decision help?">
              <button disabled={busy} onClick={() => result("helped", "Recorded as helped.")}>
                Helped
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  result("not", "Recorded as did not help. Revise or stop it if you like.");
                  setMore(true);
                }}
              >
                Did not help
              </button>
              <button
                disabled={busy}
                onClick={() => result("unknown", "Recorded as unknown. Asking again in a week.")}
              >
                Unknown, ask in a week
              </button>
            </div>
          )}
        </>
      )}
      <details open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
        <summary>Change or reschedule</summary>
        <div className={styles.card}>
          {d.status === "active" && !clash && (
            <>
              <div className={styles.bar} role="group" aria-label="What next?">
                <button disabled={busy} onClick={() => void go({ kind: "upheld", note }, "Kept as is.")}>
                  Keep as is
                </button>
                <button onClick={() => begin(successor(d, "revises", today))}>Revise</button>
                <button onClick={() => begin(successor(d, "replaces", today))}>Replace</button>
                <button onClick={() => begin(editDraft(d, store))}>Fix details</button>
              </div>
              <div className={styles.bar} role="group" aria-label="Follow-up">
                <input
                  type="date"
                  aria-label="Next review date"
                  min={day(new Date(today + "T12:00:00"), 1)}
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                />
                <button
                  disabled={busy || !until}
                  onClick={() => void go({ kind: "postponed", until }, "Review set for " + until + ".")}
                >
                  {ready ? "Postpone" : "Set review"}
                </button>
                {d.review && (
                  <button disabled={busy} onClick={() => void go({ kind: "ended" }, "Follow-up ended.")}>
                    End follow-up
                  </button>
                )}
              </div>
            </>
          )}
          <div className={styles.bar}>
            {d.status === "active" ? (
              <button disabled={busy} onClick={() => void go({ kind: "stopped", note }, "Decision stopped.")}>
                Stop this decision
              </button>
            ) : (
              <button disabled={busy} onClick={() => void go({ kind: "reinstated" }, "Decision reinstated.")}>
                Reinstate
              </button>
            )}
          </div>
        </div>
      </details>
      {d.history.length > 0 && (
        <ul className={styles.quiet} aria-label="History">
          {d.history.slice(-5).map((e, i) => (
            <li key={i}>{[e.date, labels[e.kind], e.note].filter(Boolean).join(" · ")}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Recall({
  d,
  path,
  inferred,
  today,
  busy,
  act,
  sources,
  open,
  ...rest
}: CardProps & {
  d: Decision;
  path: string;
  inferred: boolean;
}) {
  const used = d.history.some((e) => e.kind === "used" && e.date === today);
  const previous = rest.all.find((x) => x.id === d.previous);
  const why = d.project && sources?.find((s) => s.path === d.project)?.title;
  return (
    <details>
      <summary>
        {d.title}
        {d.reason && <span> · {d.reason}</span>}
      </summary>
      {inferred && (
        <p className={styles.quiet}>
          Shared with this note · {[why, d.tags.join(", ")].filter(Boolean).join(" · ")}
        </p>
      )}
      {previous && accessible(previous, sources) && (
        <p className={styles.quiet}>Earlier decision · {previous.title}</p>
      )}
      <div className={styles.bar} role="group" aria-label="Was this reminder useful?">
        {used ? (
          <span>Use recorded today</span>
        ) : (
          <>
            <button
              disabled={busy}
              onClick={() => void act(d, { kind: "used", note: "Changed an action" }, "Use recorded.")}
            >
              Changed what I’ll do
            </button>
            <button
              disabled={busy}
              onClick={() => void act(d, { kind: "used", note: "Avoided repeated work" }, "Use recorded.")}
            >
              Saved repeated work
            </button>
          </>
        )}
        <button
          disabled={busy}
          onClick={() => void act(d, { kind: "unlinked", path }, "Match removed from this note.")}
        >
          Not relevant here
        </button>
      </div>
      <Card d={d} today={today} busy={busy} act={act} sources={sources} open={open} {...rest} />
    </details>
  );
}

function DraftForm({
  draft: d,
  prior,
  sources,
  organizer,
  busy,
  change,
  save,
  discard,
}: {
  draft: Draft;
  prior: Decision[];
  sources: Source[] | undefined;
  organizer: boolean;
  busy: boolean;
  change: (d: Draft) => void;
  save: () => void;
  discard: () => void;
}) {
  const first = useRef<HTMLInputElement>(null);
  const [tags, setTags] = useState(d.tags.join(", "));
  const [more, setMore] = useState(d.base !== null || !!d.previous || !!d.project || !!d.tags.length);
  useEffect(() => first.current?.focus(), []);
  const set = (fields: Partial<Draft>) => change({ ...d, ...fields });
  const source = sources?.find((s) => s.path === d.source);
  const missing = !accessible(d, sources);
  return (
    <form
      className={styles.form}
      aria-label={d.base !== null ? "Edit decision" : "New decision"}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label className={styles.wide}>
        {d.relation === "replaces" ? "New decision" : "Decision"}
        <input
          ref={first}
          required
          maxLength={200}
          value={d.title}
          placeholder="Write before meetings"
          onChange={(e) => set({ title: e.target.value })}
        />
      </label>
      <label className={styles.wide}>
        Why
        <input maxLength={2000} value={d.reason} onChange={(e) => set({ reason: e.target.value })} />
      </label>
      <label>
        Expected result
        <input
          maxLength={2000}
          value={d.expected}
          placeholder="Two drafts by Friday"
          onChange={(e) => set({ expected: e.target.value })}
        />
      </label>
      <label>
        Review on (optional)
        <input type="date" value={d.review ?? ""} onChange={(e) => set({ review: e.target.value || null })} />
      </label>
      {prior.map((prior) => (
        <aside key={prior.id} className={styles.wide}>
          Earlier decision · {prior.status} · {prior.title} · {labels[lastResult(prior)!.kind]}{" "}
          {lastResult(prior)!.note}
          {lastResult(prior)!.note && !d.baseline && (
            <button type="button" onClick={() => set({ baseline: lastResult(prior)!.note })}>
              Use result as starting point
            </button>
          )}
        </aside>
      ))}
      {d.review && (
        <label className={styles.wide}>
          <input
            type="checkbox"
            checked={!!(d.showToday ?? d.remind)}
            onChange={(e) => set({ showToday: e.target.checked, remind: e.target.checked && d.remind })}
          />{" "}
          Show a review in the Home menu when due
        </label>
      )}
      {d.review && (d.showToday ?? d.remind) && (
        <label className={styles.wide}>
          <input type="checkbox" checked={!!d.remind} onChange={(e) => set({ remind: e.target.checked })} />
          Include in private alerts when enabled
        </label>
      )}
      {d.source && (
        <p className={styles.wide}>
          {source
            ? "Linked to " + source.title
            : organizer
              ? "The linked note is loading, unavailable or excluded."
              : "Turn on the organizer to link a note."}{" "}
          <button type="button" onClick={() => set({ source: null })}>
            Remove link
          </button>
        </p>
      )}
      {more ? (
        <>
          <label className={styles.wide}>
            Starting point, if known
            <input
              maxLength={2000}
              value={d.baseline}
              placeholder="No drafts finished last week"
              onChange={(e) => set({ baseline: e.target.value })}
            />
          </label>
          <label>
            Tags for recall, separated by commas
            <input
              value={tags}
              onChange={(e) => {
                setTags(e.target.value);
                set({ tags: cleanTags(e.target.value) });
              }}
            />
          </label>
          {sources ? (
            <>
              <label>
                Project for recall
                <select value={d.project ?? ""} onChange={(e) => set({ project: e.target.value || null })}>
                  <option value="">None</option>
                  {d.project && !sources.some((s) => s.path === d.project) && (
                    <option value={d.project}>Unavailable</option>
                  )}
                  {sources
                    .filter((s) => s.kind === "project" || s.kind === "goal")
                    .map((s) => (
                      <option key={s.path} value={s.path}>
                        {s.title}
                      </option>
                    ))}
                </select>
              </label>
              {!d.source && (
                <label>
                  Linked note
                  <select value="" onChange={(e) => set({ source: e.target.value || null })}>
                    <option value="">None</option>
                    {sources.map((s) => (
                      <option key={s.path} value={s.path}>
                        {s.title} · {s.path}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          ) : (
            d.project && (
              <p>
                The linked project is unavailable.{" "}
                <button type="button" onClick={() => set({ project: null })}>
                  Remove project
                </button>
              </p>
            )
          )}
        </>
      ) : (
        <button type="button" onClick={() => setMore(true)}>
          Add starting point, tags or project
        </button>
      )}
      <div className={`${styles.bar} ${styles.wide}`}>
        <button className={styles.primary} disabled={busy || !d.title.trim() || missing}>
          {busy
            ? "Checking…"
            : d.relation && d.base === null
              ? "Save and retire the earlier decision"
              : "Save decision"}
        </button>
        <button type="button" disabled={busy} onClick={discard}>
          Discard
        </button>
      </div>
    </form>
  );
}

function Withheld({
  items,
  sources,
  ready,
  enabled,
  busy,
  act,
  remove,
}: CardProps & {
  items: Decision[];
  ready: boolean;
  enabled: boolean;
  remove: (d: Decision) => void;
}) {
  const [choosing, setChoosing] = useState("");
  if (!enabled)
    return (
      <p>
        Turn on the organizer to see {items.length} linked {items.length === 1 ? "decision" : "decisions"}.
      </p>
    );
  if (!ready) return <p role="status">Checking linked notes…</p>;
  return (
    <details>
      <summary>Unavailable · {items.length}</summary>
      <p className={styles.quiet}>
        The linked note was moved, deleted or excluded, so the decision text is hidden. It returns if the note
        does.
      </p>
      {items.map((d) => (
        <div className={styles.bar} key={d.id}>
          <span>
            Recorded {d.created} {d.review && " · Review " + d.review} · {d.id.slice(0, 6)}
          </span>
          {choosing === d.id ? (
            <select
              aria-label={"Available note for the decision recorded " + d.created}
              disabled={busy}
              value=""
              onChange={(e) =>
                void act(d, { kind: "relink", path: e.target.value }, "Decision linked again.")
              }
            >
              <option value="">Choose a note…</option>
              {sources?.map((s) => (
                <option key={s.path} value={s.path}>
                  {s.title} · {s.path}
                </option>
              ))}
            </select>
          ) : (
            <button onClick={() => setChoosing(d.id)}>Link to another note</button>
          )}
          <button
            onClick={async () => {
              if (await confirmAction("Forget this unavailable decision and its results?")) remove(d);
            }}
          >
            Forget
          </button>
        </div>
      ))}
    </details>
  );
}

function Growth({ all, sources, store, today }: Pick<CardProps, "all" | "sources" | "store" | "today">) {
  const g = growth(all, sources);
  const spent = costs(store, today);
  if (!g.chains.length && !g.used && !g.incorrect && !spent.prompts) return null;
  return (
    <details>
      <summary>What your results changed</summary>
      {g.chains.length > 0 && (
        <ul>
          {g.chains.map(({ from, evidence, to, result }) => (
            <li key={to.id}>
              <strong>{from.title}</strong> ·{" "}
              {[labels[evidence.kind], evidence.note].filter(Boolean).join(" · ")}
              <br />
              then <strong>{to.title}</strong> ·{" "}
              {result ? [labels[result.kind], result.note].filter(Boolean).join(" · ") : "No result yet"}
            </li>
          ))}
        </ul>
      )}
      {g.judged > 0 && (
        <p>
          {g.improved} of {g.judged} later decisions with a result helped.
          {g.judged < 5 && " Too few to show a trend."}
        </p>
      )}
      {g.used + g.incorrect > 0 && (
        <p>
          Recall · used {g.used} {g.used === 1 ? "time" : "times"} · {g.incorrect} matches removed
        </p>
      )}
      {spent.prompts > 0 && (
        <p>
          Weekly reviews, last four weeks · {spent.prompts - spent.answered} of {spent.prompts} prompts
          unanswered · {Math.ceil(spent.seconds / 60)} min
        </p>
      )}
    </details>
  );
}

type Session = { started: number; chosen: string; adjust: string; answered: string[] };
function Weekly({
  model,
  due,
  put,
  ...card
}: CardProps & {
  model: Model;
  due: Decision[];
  put: (next: Store, message: string, undoable?: boolean) => boolean;
}) {
  const { all, sources, today, store, busy, act, begin, open } = card;
  const [session, setSession] = useState<Session | null>(null);
  const [cause, setCause] = useState("");
  const [loops, setLoops] = useState<{ version: number; rows: Capture[] }>();
  const { read, version, enabled } = model;
  const suggests = enabled && model.profile.mode !== "observe";
  const wanted = suggests && !!session;
  useEffect(() => {
    setLoops(undefined);
    if (!wanted) return;
    let stale = false;
    read<Capture[]>({ kind: "loops" }).then(
      (rows) => !stale && setLoops({ version, rows }),
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [wanted, read, version]);
  const rows = wanted && sources && loops?.version === version ? loops.rows : [];
  const found = staleCommitment(rows, model.profile.hidden, today);
  // Keep one commitment for the whole review instead of refilling the slot.
  const [commitment, setCommitment] = useState("");
  useEffect(() => {
    if (found && !commitment) setCommitment(found.item.id);
  }, [found, commitment]);
  const stale = found?.item.id === commitment ? found : null;
  const done = weekCost(store, today);
  const offer = adjustment(all, sources, store, today);
  const next = due.some((d) => d.id === offer?.id) ? null : offer;
  if (done && !session) return null;

  const finish = (skipped: boolean) => {
    const prompts = session
      ? +!!(session.chosen || due.length) + +!!session.adjust + +!!commitment
      : +!!due.length + +!!next;
    const answered = Math.min(prompts, session?.answered.length ?? 0);
    const seconds = session ? Math.min(1800, Math.round((Date.now() - session.started) / 1000)) : 0;
    if (
      put(
        finishWeek(model.current().decisions, today, { prompts, answered, seconds }),
        skipped ? "Skipped until next week." : "Review finished.",
      )
    ) {
      setSession(null);
      setCommitment("");
      setCause("");
    }
  };
  if (!session)
    return (
      <div className={styles.bar}>
        <span>
          Weekly check-in · {due.length} {due.length === 1 ? "decision" : "decisions"} ready
        </span>
        <button
          onClick={() => {
            if (next && pausedExperiment(next, today))
              put({ ...model.current().decisions, [PREFIX + "asked/" + next.id]: today }, "", false);
            setSession({
              started: Date.now(),
              chosen: due.length === 1 ? due[0].id : "",
              adjust: next && next.id !== (due.length === 1 ? due[0].id : "") ? next.id : "",
              answered: [],
            });
          }}
        >
          Start two-minute review
        </button>
        <button onClick={() => finish(true)}>Skip this week</button>
      </div>
    );

  const answer = (slot: string) =>
    setSession((s) => s && { ...s, answered: [...new Set([...s.answered, slot])] });
  const visible = (id: string) => all.find((d) => d.id === id && accessible(d, sources));
  const chosen = visible(session.chosen);
  const adjust = session.adjust === session.chosen ? undefined : visible(session.adjust);
  const tracked: CardProps["act"] = async (d, step, message) => {
    const saved = await act(d, step, message);
    if (saved) answer(d.id === session.adjust ? "adjust" : "decision");
    return saved;
  };
  const options = due.filter((d) => d.id !== session.adjust);
  const week = day(new Date(today + "T12:00:00"), 7);
  const experiment = (d: Decision, fields: Partial<Draft>) => {
    void act(d, { kind: "offer", answer: "tried" }, "Edit the experiment, then save it.").then((saved) => {
      if (!saved) return;
      answer("adjust");
      begin(
        blank(today, {
          review: week,
          source: d.source,
          project: d.project,
          tags: d.tags,
          experiment: true,
          ...fields,
        }),
      );
    });
  };
  return (
    <div className={styles.review}>
      <h4>Weekly check-in</h4>
      {!adjust && <GrowthPrompt open={open} />}
      {!options.length && !chosen && !adjust && !stale && <p>Nothing needs an answer this week.</p>}
      {!session.answered.includes("decision") && options.length > 1 && (
        <label>
          Choose one of {options.length} ready decisions
          <select value={session.chosen} onChange={(e) => setSession({ ...session, chosen: e.target.value })}>
            <option value="">Choose…</option>
            {options.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title} · {d.review}
              </option>
            ))}
          </select>
        </label>
      )}
      {chosen && (
        <article>
          <strong>{chosen.title}</strong>
          <Card d={chosen} {...card} act={tracked} />
        </article>
      )}
      {stale && (
        <article>
          <strong>{stale.item.title}</strong>
          <p>Open since {stale.capture.date} with no deadline. Is it still worth doing?</p>
          <div className={styles.bar}>
            <button
              onClick={() => {
                answer("commitment");
                open(stale.item.existing[0] ?? stale.capture.path);
              }}
            >
              Open source
            </button>
            <button
              onClick={() => {
                answer("commitment");
                begin(blank(today, { title: stale.item.title.slice(0, 200), source: stale.capture.path }));
              }}
            >
              Decide what to do
            </button>
          </div>
        </article>
      )}
      {adjust && !session.answered.includes("adjust") && (
        <article>
          <strong>{adjust.title}</strong>
          {pausedExperiment(adjust, today) ? (
            <>
              <p>This experiment is 30 days old. Keep it only if it made a useful change.</p>
              <Card d={adjust} {...card} act={tracked} />
            </>
          ) : (
            <>
              <p>You postponed this on {deferrals(adjust).slice(-3).join(", ")}. What got in the way?</p>
              <div className={styles.bar} role="group" aria-label="Reason for postponing">
                {["Blocked", "Too big", "Not worth it"].map((c) => (
                  <button key={c} aria-pressed={cause === c} onClick={() => setCause(c)}>
                    {c}
                  </button>
                ))}
              </div>
              <div className={styles.bar}>
                {cause === "Blocked" && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      experiment(adjust, {
                        title: "Follow up on what blocks this",
                        reason: ("Blocked · " + adjust.title).slice(0, 2000),
                      })
                    }
                  >
                    Plan a follow-up
                  </button>
                )}
                {cause === "Too big" && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      experiment(adjust, {
                        ...successor(adjust, "revises", today),
                        title: ("First step · " + adjust.title).slice(0, 200),
                        review: week,
                        experiment: true,
                      })
                    }
                  >
                    Try a smaller first step
                  </button>
                )}
                {cause === "Not worth it" && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void tracked(adjust, { kind: "stopped", note: "Not worth it" }, "Decision stopped.")
                    }
                  >
                    Stop this decision
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() =>
                    void tracked(
                      adjust,
                      { kind: "offer", answer: "declined" },
                      "No more experiments for this decision.",
                    )
                  }
                >
                  Don’t suggest this again
                </button>
              </div>
            </>
          )}
        </article>
      )}
      <div className={styles.bar}>
        <button className={styles.primary} onClick={() => finish(false)}>
          Finish review
        </button>
      </div>
    </div>
  );
}
