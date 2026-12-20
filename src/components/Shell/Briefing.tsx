import { HomeNav } from "./HomeNav";
import { Start } from "./Start";
import start from "./Start.module.css";
import { matchLoop } from "../../lib/finish";
import { FinishStatus, RecentCompletions } from "./FinishStatus";
import { confirmAction } from "../../lib/confirmAction";
import { GrowthPrompt } from "./Learning";
import { Decisions } from "./Decisions";
import { PossibleDates, ReminderControls, Reschedule, reviewActions } from "./DailyActions";
import { commands } from "../../lib/commands";
import { commitments, deadlineChanges } from "../../lib/brief";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { rank } from "../../lib/organize";
import { OrganizerContext } from "../../hooks/useOrganizer";
import type { useBrief } from "../../hooks/useBrief";
import { day, defaults, exposure, suppressed, type BriefItem, type Preferences } from "../../lib/brief";
import styles from "./Briefing.module.css";

const kinds = {
  task: "Tasks",
  checkbox: "Dated checkboxes",
  "follow-up": "Follow-ups",
  insight: "Organizer suggestions",
};
type Props = {
  model: ReturnType<typeof useBrief>;
  open: (path: string, item?: BriefItem) => void;
  reload: () => Promise<void>;
};

export function Briefing({ model, open, reload }: Props) {
  const { prefs: p, update, brief: daily, weekly, error, busy } = model;
  const organizer = useContext(OrganizerContext);
  const brief = useMemo(() => {
    if (!daily || !organizer?.enabled || organizer.profile.mode === "observe") return daily;
    const insights: BriefItem[] = organizer.findings
      .filter((f) => rank(f, organizer.profile) >= 55)
      .map((f) => ({
        id: f.id,
        title: f.title,
        path: f.source,
        kind: "insight",
        date: null,
        reason: f.kind + " · " + f.reason,
        priority: 5,
        occurrence: 1,
      }));
    return { ...daily, queue: [...daily.queue, ...insights] };
  }, [daily, organizer]);
  const { page: view, go: setView } = useContext(HomeNav);
  const [reviewSlot, setReviewSlot] = useState<HTMLDivElement | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [awake, setAwake] = useState(!document.hidden);
  useEffect(() => {
    const changed = () => setAwake(!document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  const patch = (change: Partial<Preferences>) => update((prev) => ({ ...prev, ...change }));
  const sentinel = useRef<HTMLSpanElement>(null);
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    const marker = sentinel.current;
    if (!marker || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setPinned(!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0)),
    );
    observer.observe(marker);
    return () => observer.disconnect();
  }, [view, !!daily]);
  const lastVisit = useRef<string | null>(null);
  const [arrivals, setArrivals] = useState<string[]>([]);
  function updateArrivals(acknowledged?: string) {
    if (!daily) return;
    if (lastVisit.current === null) {
      try {
        lastVisit.current = localStorage.getItem(model.arrivalKey);
      } catch {
        /* in-memory only */
      }
    }
    const change = deadlineChanges(
      lastVisit.current,
      exposure(daily, p).imminent.map((i) => i.id),
      acknowledged,
    );
    setArrivals(change.pending);
    lastVisit.current = JSON.stringify(change);
    try {
      localStorage.setItem(model.arrivalKey, lastVisit.current);
    } catch {
      /* in-memory only */
    }
  }
  useEffect(() => {
    updateArrivals();
  }, [daily]);
  const shown = brief ? exposure(brief, p, arrivals) : null;
  const [reflection, setReflection] = useState<BriefItem>();
  const finishWork = async (item: BriefItem) => {
    if (!organizer || !organizer.finish.available) return;
    if (daily && daily.date !== day(new Date())) {
      model.refresh();
      setMessage("The day changed. Check Today again.");
      return;
    }
    setMessage("");
    setReflection(undefined);
    setNotice(undefined);
    if (await organizer.finish.run(item)) setReflection(item);
    model.refresh();
  };
  const reviewWork = async (items: BriefItem[], due?: string, removeDeadline = false) => {
    if (!organizer?.desktop) return;
    const at = day(new Date());
    if (items.some((i) => !i.actionable || !i.revision) || (daily && daily.date !== at)) {
      setMessage("The task or day changed. Refresh before reviewing.");
      model.refresh();
      return;
    }
    await reviewActions(
      organizer,
      items.map((i) => ({
        kind: removeDeadline ? "remove-deadline" : due ? "reschedule" : "complete",
        title: i.title,
        source: i.path,
        revision: i.revision,
        target: i.id,
        date: at,
        due,
      })),
      (tip) => {
        if (due) for (const i of items) organizer.deferred(i.path, i.thread, tip);
        if (!removeDeadline) setReflection(items[0]);
        model.refresh();
        setMessage("Applied. Open Organizer history to review undo.");
      },
    );
  };
  useEffect(() => {
    if (!organizer) return;
    const complete = async (event: Event) => {
      const { path, title, revision } = (event as CustomEvent).detail;
      try {
        const result = await commands.readBrief(organizer.vault, day(new Date()));
        const item = matchLoop(commitments(result), path, title, revision);
        if (!item?.actionable) {
          organizer.setError("Open the source to complete the correct item.");
          return;
        }
        await finishWork(item);
      } catch (e) {
        organizer.setError(String(e));
      }
    };
    window.addEventListener("cortex:complete", complete);
    return () => window.removeEventListener("cortex:complete", complete);
  }, [organizer, daily]);
  const pending = p.lastWeekly && p.lastWeekly !== p.reviewed;
  const review = pending ? weekly : brief;
  const [attention, setAttention] = useState(false);
  const onHome = attention && view === "Today" && awake && p.enabled && !p.paused;
  useEffect(() => {
    if (!onHome || !brief || exposure(brief, p).ids.length === (p.seen[brief.date]?.length ?? 0)) return;
    update((prev) => {
      const seen = Object.fromEntries(
        Object.entries(prev.seen).filter(([date]) => date >= day(new Date(), -7)),
      );
      seen[brief.date] = exposure(brief, prev).ids;
      return { ...prev, seen };
    });
  }, [brief, p, onHome, update]);

  async function visit(item: BriefItem, at: string) {
    if (item.kind === "insight" && organizer) {
      setView("Organizer");
      organizer.setExpanded(true);
      organizer.setTab("Discover");
      requestAnimationFrame(() => document.getElementById("organizer")?.scrollIntoView());
      return;
    }
    try {
      const current = await model.verify(item.id, at);
      if (current) {
        if (arrivals.includes(item.id)) updateArrivals(item.id);
        open(current.path, current);
      } else {
        setMessage("This source changed. The briefing is refreshing.");
        model.refresh();
      }
    } catch (e) {
      setMessage(String(e));
    }
  }
  async function save() {
    if (!review) return;
    setSaving(true);
    try {
      const path = await model.save(review.date);
      await reload();
      open(path);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setSaving(false);
    }
  }
  const snooze = (i: BriefItem) => {
    if (i.kind === "insight" && organizer) {
      organizer.snooze(i.id);
      return;
    }
    organizer?.deferred(i.path, i.thread);
    setReflection(i);
    update((prev) => ({ ...prev, hidden: { ...prev.hidden, [i.id]: day(new Date(), 1) } }));
  };
  const hide = (id: string, value?: string) =>
    update((prev) => {
      const hidden = { ...prev.hidden };
      if (value) hidden[id] = value;
      else delete hidden[id];
      return { ...prev, hidden };
    });
  const row = (i: BriefItem, at: string, actions = false) => (
    <li id={"brief-" + i.id} className={styles.row} key={i.id}>
      <button className={styles.source} onClick={() => void visit(i, at)}>
        <strong>
          {arrivals.includes(i.id) ? "New · " : ""}
          {i.title}
        </strong>
        <span>
          {[
            (i.thread ?? i.id) === p.focus ? "Your focus" : i.reason,
            i.priority === 1 ? "P1" : "",
            i.date,
            i.path,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </button>
      {actions &&
        (view === "Hidden" ? (
          p.muted.includes(i.kind) || p.folders.some((f) => i.path.startsWith(f)) ? (
            <span>Muted in Schedule</span>
          ) : (
            <button onClick={() => hide(i.id)}>
              {p.hidden[i.id] === "dismissed" ? "Dismissed" : "Until " + p.hidden[i.id]} · Restore
            </button>
          )
        ) : (
          <div className={styles.controls}>
            {i.kind !== "insight" && (
              <>
                {i.actionable && organizer?.finish?.available && (
                  <button
                    className={styles.primary}
                    disabled={organizer.busy || !!organizer.finish.busy}
                    title="Complete this task now. You can undo it."
                    onClick={() => void finishWork(i)}
                  >
                    {organizer.finish.busy === i.id ? "Saving…" : "Done"}
                  </button>
                )}
                {view === "View all" && i.actionable && organizer?.desktop && (
                  <button
                    disabled={organizer.busy || !!organizer.finish.busy}
                    onClick={() => void reviewWork([i])}
                  >
                    Preview Done
                  </button>
                )}
                {view === "View all" &&
                  organizer?.desktop &&
                  i.actionable &&
                  i.date &&
                  i.path.startsWith("notes/journal/") && (
                    <button disabled={organizer.busy} onClick={() => void reviewWork([i], undefined, true)}>
                      Remove deadline
                    </button>
                  )}
                <button
                  aria-pressed={(i.thread ?? i.id) === p.focus}
                  onClick={() => patch({ focus: (i.thread ?? i.id) === p.focus ? "" : (i.thread ?? i.id) })}
                >
                  {(i.thread ?? i.id) === p.focus ? "Unpin" : "Focus"}
                </button>
              </>
            )}
            <button title="Snooze until tomorrow" onClick={() => snooze(i)}>
              Snooze
            </button>
            <button
              title="Hide until the commitment changes"
              onClick={() => {
                const finding = organizer?.findings.find((f) => f.id === i.id);
                if (finding && organizer) organizer.dismiss(i.id, finding.kind);
                else hide(i.id, "dismissed");
              }}
            >
              Hide
            </button>
          </div>
        ))}
    </li>
  );

  const hidden =
    (brief &&
      [...commitments(brief), ...brief.queue.filter((i) => i.kind === "insight")].filter((i) =>
        suppressed(i, p, brief.date),
      )) ??
    [];
  const items = view === "Hidden" ? hidden : view === "Today" ? shown?.cards : shown?.visible;
  return (
    <>
      {view === "Home" || (view === "All tasks" && p.enabled && !p.paused) ? (
        <>
          <Start
            shown={shown}
            today={brief?.date ?? day(new Date())}
            focus={p.focus}
            arrivals={arrivals}
            visit={(i) => void visit(i, brief!.date)}
            finish={(i) => void finishWork(i)}
            pin={(focus) => patch({ focus })}
            snooze={(i) => {
              organizer?.finish.clear();
              snooze(i);
              setNotice({ id: i.id, text: "Hidden until tomorrow" });
            }}
            hide={(id) => {
              organizer?.finish.clear();
              hide(id, "dismissed");
              setNotice({ id, text: "Task hidden" });
            }}
            postponed={hidden.filter((i) => i.kind !== "insight" && p.hidden[i.id] === day(new Date(), 1))}
            restore={(id) => hide(id)}
            enabled={p.enabled}
            paused={p.paused}
            weekly={!!pending}
            enable={() => patch({ enabled: true, paused: false })}
          />
          {notice && p.hidden[notice.id] && (
            <div role="status" className={start.toast}>
              {notice.text}
              <button
                onClick={() => {
                  hide(notice.id);
                  setNotice(undefined);
                }}
              >
                Undo
              </button>
              <button onClick={() => setNotice(undefined)}>Dismiss</button>
            </div>
          )}
          {organizer && (organizer.finish.busy || organizer.finish.message || organizer.finish.error) && (
            <div className={start.toast}>
              <FinishStatus
                compact
                m={organizer}
                onUndo={() => {
                  setReflection(undefined);
                  model.refresh();
                }}
              />
            </div>
          )}
          {(error || message || model.reminders.warning || !!brief?.skipped) && (
            <div role="alert" className={start.feedback}>
              {error || message || model.reminders.warning || "Some notes couldn’t be read."}{" "}
              <button onClick={() => setView("Schedule")}>Check briefing</button>
            </div>
          )}
        </>
      ) : view === "Tools & settings" ||
        view === "Google" ||
        view === "Organizer" ||
        view === "30-day check" ||
        view === "Decisions" ? null : !p.enabled ? (
        <section className={styles.panel}>
          <h2>Daily tasks</h2>
          <p>Show deadlines and follow-ups from your notes on Home.</p>
          <button className={styles.primary} onClick={() => patch({ enabled: true, paused: false })}>
            Show tasks
          </button>
        </section>
      ) : (
        <section className={styles.panel} aria-label="Daily briefing">
          <div className={styles.bar}>
            <h2>Daily briefing</h2>
            <div className={styles.controls}>
              {p.paused ? (
                <button onClick={() => patch({ paused: false })}>Resume</button>
              ) : (
                <button
                  disabled={busy}
                  onClick={() => {
                    setMessage("");
                    model.refresh();
                  }}
                >
                  {busy ? "Refreshing…" : "Refresh"}
                </button>
              )}
              <button
                aria-pressed={view === "Schedule"}
                onClick={() => setView(view === "Schedule" ? "Today" : "Schedule")}
              >
                Schedule
              </button>
            </div>
          </div>
          {model.reminders.warning && view !== "Schedule" && (
            <div role="alert">
              {model.reminders.warning}{" "}
              {model.reminders.background && (
                <button
                  disabled={model.reminders.busy}
                  onClick={() => void model.reminders.change({}, false)}
                >
                  Use while-open reminders
                </button>
              )}
            </div>
          )}
          {p.paused && <p>Paused for this profile.</p>}
          {!p.paused && (
            <div className={styles.controls}>
              {(["Today", "View all", "Hidden", "Weekly review"] as const).map((v) => (
                <button
                  key={v}
                  aria-pressed={view === v}
                  onClick={() => {
                    setMessage("");
                    setView(v);
                  }}
                >
                  {v}
                  {v === "View all"
                    ? ` (${shown?.visible.length ?? 0})`
                    : v === "Hidden"
                      ? ` (${hidden.length})`
                      : v === "Weekly review" && pending
                        ? " · Ready"
                        : ""}
                </button>
              ))}
            </div>
          )}
          {organizer && !p.paused && (
            <FinishStatus
              m={organizer}
              onUndo={() => {
                setReflection(undefined);
                model.refresh();
              }}
            />
          )}
          {(error || message) && <p role="alert">{error || message}</p>}
          {!!brief?.skipped && <p role="alert">Skipped {brief.skipped} unreadable entries.</p>}
          {busy && !daily && <p role="status">Checking current sources…</p>}
          {view === "Schedule" ? (
            <div className={styles.settings}>
              <ReminderControls model={model} />
              <label>
                <input
                  type="checkbox"
                  checked={!!p.extractDates}
                  onChange={(e) => patch({ extractDates: e.target.checked, declinedDates: true })}
                />{" "}
                Scan local captures for possible deadlines
              </label>
              <label>
                Morning briefing{" "}
                <input
                  type="time"
                  value={p.morning}
                  onChange={(e) => {
                    if (e.target.value) patch({ morning: e.target.value, lastMorning: undefined });
                  }}
                />
              </label>
              <label>
                Weekly review{" "}
                <select
                  value={p.weekday}
                  onChange={(e) =>
                    patch({ weekday: Number(e.target.value), lastWeekly: undefined, reviewed: undefined })
                  }
                >
                  {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map(
                    (d, i) => (
                      <option key={d} value={i}>
                        {d}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <p>
                Uses local time while Cortex is open. Missed runs catch up on return. Last refresh ·{" "}
                {p.lastRun ? new Date(p.lastRun).toLocaleString() : "Never"}
              </p>
              <p>Show on Home</p>
              {Object.entries(kinds).map(([kind, label]) => (
                <label key={kind}>
                  <input
                    type="checkbox"
                    checked={!p.muted.includes(kind)}
                    onChange={() =>
                      patch({
                        muted: p.muted.includes(kind)
                          ? p.muted.filter((k) => k !== kind)
                          : [...p.muted, kind],
                      })
                    }
                  />{" "}
                  {label}
                </label>
              ))}
              <label>
                Mute folder
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) patch({ folders: [...p.folders, e.target.value] });
                  }}
                >
                  <option value="">Choose a folder…</option>
                  {[...new Set(brief?.queue.map((i) => i.path.slice(0, i.path.lastIndexOf("/") + 1)))]
                    .filter((f) => f && !p.folders.includes(f))
                    .map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                </select>
              </label>
              {p.folders.map((f) => (
                <button key={f} onClick={() => patch({ folders: p.folders.filter((v) => v !== f) })}>
                  Unmute {f}
                </button>
              ))}
              <p>
                For Markdown, end a checkbox with <code>@due(2026-12-18)</code>. Waiting tasks use their due
                date for follow-up.
              </p>
              <div className={styles.controls}>
                <button onClick={() => patch({ paused: !p.paused })}>{p.paused ? "Resume" : "Pause"}</button>
                <button onClick={() => patch({ enabled: false })}>Disable</button>
                <button
                  onClick={() => {
                    const link = document.createElement("a");
                    link.href = URL.createObjectURL(
                      new Blob([JSON.stringify(p, null, 2)], { type: "application/json" }),
                    );
                    link.download = "briefing-preferences.json";
                    link.click();
                    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                  }}
                >
                  Export preferences
                </button>
                <button
                  onClick={async () => {
                    if (
                      await confirmAction("Clear all briefing preferences and hidden items for this profile?")
                    )
                      update(defaults);
                  }}
                >
                  Reset preferences
                </button>
              </div>
            </div>
          ) : (
            !p.paused &&
            (view === "Weekly review"
              ? review && (
                  <>
                    <div className={styles.bar}>
                      <strong>
                        {review.monday} – {review.date}
                      </strong>
                      <div className={styles.controls}>
                        {pending && (
                          <button onClick={() => patch({ reviewed: p.lastWeekly })}>Mark reviewed</button>
                        )}
                        <button disabled={saving || !!review.skipped} onClick={() => void save()}>
                          {saving ? "Saving…" : "Save dated note"}
                        </button>
                      </div>
                    </div>
                    {organizer &&
                      !Object.keys(organizer.profile.decisions).some((k) =>
                        k.startsWith("decision/item/"),
                      ) && <GrowthPrompt open={open} />}
                    <p>
                      Completed work and unfiled captures for this period, with remaining work from current
                      notes. Scheduled reviews cover the latest full calendar week.
                    </p>
                    {review.reviews.map((path) => (
                      <button key={path} onClick={() => open(path)}>
                        Open Weekly Review · {path}
                      </button>
                    ))}
                    {(
                      [
                        ["Completed", review.completed],
                        ["All time · completion date unknown", review.unknown ?? []],
                        ["Remaining commitments", review.remaining],
                        ["Follow-ups due", review.followups],
                        ["Uncategorized captures", review.captures],
                      ] as const
                    ).map(([title, group]) => (
                      <details
                        key={title}
                        open={!title.startsWith("All time") && group.length > 0 && group.length < 6}
                      >
                        <summary>
                          {title} ({group.length})
                        </summary>
                        <ul>{group.map((i) => row(i, review.date))}</ul>
                      </details>
                    ))}
                  </>
                )
              : brief && (
                  <>
                    {view === "Hidden" && organizer && daily && p.extractDates && (
                      <PossibleDates m={organizer} p={p} patch={patch} open={open} version={daily} hidden />
                    )}
                    {reflection &&
                      commitments(brief)
                        .concat(brief.completed)
                        .some((i) => i.path === reflection.path && i.title === reflection.title) && (
                        <div className={styles.controls}>
                          <button
                            onClick={() => {
                              window.dispatchEvent(
                                new CustomEvent("cortex:decision", {
                                  detail: {
                                    source: organizer?.enabled ? reflection.path : undefined,
                                    title: reflection.title,
                                  },
                                }),
                              );
                              setReflection(undefined);
                            }}
                          >
                            Record a decision about {reflection.title}
                          </button>
                          <button onClick={() => setReflection(undefined)}>Skip</button>
                        </div>
                      )}
                    {organizer?.error && <p role="alert">{organizer.error}</p>}
                    {organizer?.finish?.available && view === "View all" && (
                      <RecentCompletions m={organizer} />
                    )}
                    {organizer && !organizer.finish?.available && (
                      <p>Open the source to edit. Direct completion needs a signed-in identity.</p>
                    )}
                    {view === "Today" && shown && !!shown.cards.length && (
                      <>
                        <span className={styles.marker} ref={sentinel} />
                        <div className={styles.pin} hidden={!pinned}>
                          {shown.cards.slice(0, 2).map((i, n) => (
                            <button key={i.id} onClick={() => void visit(i, brief.date)}>
                              {n === 0 ? "Next" : arrivals.includes(i.id) ? "New" : "Then"} · {i.title}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    {view === "Today" && !!arrivals.length && (
                      <button
                        onClick={() => {
                          const i = shown?.imminent.find((i) => arrivals.includes(i.id));
                          if (i) {
                            document.getElementById("brief-" + i.id)?.scrollIntoView({ block: "center" });
                            updateArrivals(i.id);
                          }
                        }}
                      >
                        Jump to changed deadline ({arrivals.length})
                      </button>
                    )}
                    {items?.length ? (
                      <ul>{items.map((i) => row(i, brief.date, true))}</ul>
                    ) : (
                      <p>
                        {view === "Hidden"
                          ? "No hidden commitments."
                          : "Nothing due right now. Choose an undated focus in View all."}
                      </p>
                    )}
                    {view === "Today" && shown && (
                      <>
                        {!!shown.overflow.length && (
                          <ul>
                            {shown.overflow.map((i) => (
                              <li id={"brief-" + i.id} key={i.id}>
                                <button className={styles.compact} onClick={() => void visit(i, brief.date)}>
                                  {arrivals.includes(i.id) ? "New · " : ""}
                                  {i.date} · {i.title}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}

                        <details open={attention} onToggle={(e) => setAttention(e.currentTarget.open)}>
                          <summary>
                            Needs attention · {shown.imminent.length} due soon · {shown.overdue.length}{" "}
                            overdue
                            {shown.overdue.length ? " since " + shown.overdue[0].date : ""} ·{" "}
                            {
                              shown.work.filter((i) => i.priority === 1 && i.date && i.date <= brief.date)
                                .length
                            }{" "}
                            urgent · {shown.undated.length} undated
                          </summary>
                          <button onClick={() => setView("View all")}>
                            Choose a focus or review all work
                          </button>
                          {organizer?.desktop && <Reschedule items={shown.work} review={reviewWork} />}
                          <ul>
                            {shown.insights
                              .filter((i) => model.confirmed.seen[brief.date]?.includes(i.id))
                              .map((i) => row(i, brief.date, true))}
                          </ul>
                        </details>
                        {organizer && daily && (
                          <PossibleDates m={organizer} p={p} patch={patch} open={open} version={daily} />
                        )}
                        {organizer?.desktop &&
                          organizer.history[0] &&
                          !organizer.history[0].inverse_of &&
                          !organizer.finish?.last && (
                            <button
                              className={styles.compact}
                              onClick={() => void organizer.undo(organizer.history[0].tip)}
                            >
                              Review undo · {organizer.history[0].message}
                            </button>
                          )}
                      </>
                    )}
                  </>
                ))
          )}
        </section>
      )}
      <div hidden={view !== "Decisions" && view !== "Weekly review"} className={start.decisions}>
        {view === "Decisions" && <div className={styles.panel} ref={setReviewSlot} />}
        {organizer && (
          <Decisions
            onDraft={() => setView("Decisions")}
            reviewSlot={reviewSlot}
            model={organizer}
            open={open}
            weekly={view === "Weekly review" && !p.paused}
          />
        )}
      </div>
    </>
  );
}
