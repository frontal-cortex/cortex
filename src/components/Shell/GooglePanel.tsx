import { useContext, useState } from "react";
import type { Google } from "../../hooks/useGoogle";
import type { BriefItem } from "../../lib/brief";
import {
  categories,
  category,
  attention,
  gmailLink,
  nextSlot,
  localDate,
  type Mail,
  type Account,
} from "../../lib/google";
import { confirmAction } from "../../lib/confirmAction";
import { HomeNav } from "./HomeNav";
import s from "./GooglePanel.module.css";
type Run = (job: { kind: string; [k: string]: unknown }, confirm?: string) => Promise<boolean>;
const when = (t: string) =>
  t.length === 10
    ? t + " · all day"
    : new Date(t).toLocaleString(undefined, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
const freshness = (t: number) =>
  !t
    ? "Waiting for first sync"
    : (Date.now() - t * 1000 > 900000 ? "Stale · " : "") + new Date(t * 1000).toLocaleString();
function Connect({ g, done }: { g: Google; done: () => void }) {
  const [client, setClient] = useState(""),
    [secret, setSecret] = useState("");
  const [transfer, setTransfer] = useState(false);
  const [mail, setMail] = useState(true),
    [agenda, setAgenda] = useState(true);
  return (
    <section className={s.card}>
      <h2>Connect a Google account</h2>
      <p>
        Create a Desktop OAuth client in Google Cloud, enable the Gmail and Calendar APIs you use and add your
        account as a test user. Testing access can expire after seven days. See docs/google.md for setup.
      </p>
      <label>
        Desktop client ID
        <input autoComplete="off" value={client} onChange={(e) => setClient(e.target.value)} />
      </label>
      <label>
        Desktop client secret
        <input
          type="password"
          autoComplete="off"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      </label>
      <label>
        <input type="checkbox" checked={mail} onChange={() => setMail(!mail)} /> Read Gmail · last 30 days of
        Inbox and Sent threads
      </label>
      <label>
        <input type="checkbox" checked={agenda} onChange={() => setAgenda(!agenda)} /> Read owned calendar
        events · Cortex checks primary only
      </label>
      <p>
        Classification stays on this desktop. Completed scans clear mail older than 90 days except saved
        drafts and requested reminders. The OS keyring holds tokens. One vault per account on this computer.
      </p>
      <details>
        <summary>Recover a lost connection</summary>
        <label>
          <input type="checkbox" checked={transfer} onChange={(e) => setTransfer(e.target.checked)} /> Replace
          a lost vault binding after fresh Google sign-in. This stops access in the previous vault.
        </label>
      </details>
      <button
        className={s.primary}
        disabled={!client || !secret || (!mail && !agenda)}
        onClick={async () => {
          if (await g.call({ kind: "connect", client, secret, mail, agenda, transfer })) {
            setClient("");
            setSecret("");
            done();
          }
        }}
      >
        Continue with Google
      </button>
    </section>
  );
}
function Settings({ a, run }: { a: Account; run: Run }) {
  const [exclude, setExclude] = useState(a.exclude.join("\n"));
  const consent = (access: string, text: string) =>
    run(
      { kind: "consent", access },
      text +
        " Google will ask again for all selected access. Changes to permissions turn off automatic focus.",
    );
  return (
    <>
      <section className={s.card}>
        <h2>Permissions</h2>
        <p>
          Gmail · {a.grant.modify ? "Label and archive" : a.grant.mail ? "Read only" : "Off"}
          <br />
          Calendar · {a.grant.write ? "Private plans and availability" : a.grant.agenda ? "Read only" : "Off"}
        </p>
        <div>
          {!a.grant.mail && (
            <button onClick={() => consent("mail", "Read Gmail to triage Inbox and Sent threads?")}>
              Read Gmail
            </button>
          )}
          {!a.grant.agenda && (
            <button
              onClick={() =>
                consent(
                  "agenda",
                  "Allow reading events on owned calendars? Cortex checks your primary agenda.",
                )
              }
            >
              Read agenda
            </button>
          )}
          {a.grant.mail && !a.grant.modify && (
            <button
              onClick={() =>
                consent(
                  "modify",
                  "Allow labelling and archiving reviewed messages? Google's modify permission also grants sending. Cortex blocks sending, drafts and trash in its Google client.",
                )
              }
            >
              Enable Gmail changes
            </button>
          )}
          {a.grant.agenda && !a.grant.write && (
            <button
              onClick={() =>
                consent(
                  "calendar",
                  "Allow checking your availability and managing app-created calendars? Cortex creates private events only on its dedicated calendar.",
                )
              }
            >
              Enable private plans
            </button>
          )}
          {a.grant.write && a.calendar && (
            <button onClick={() => run({ kind: "release_calendar" }, "Check for a missing calendar?")}>
              Recover missing calendar
            </button>
          )}
          {a.grant.write && !a.calendar && (
            <button
              onClick={() =>
                run(
                  { kind: "create_calendar" },
                  "Create a separate Cortex calendar using Google's default sharing settings? " +
                    (a.creating
                      ? "A previous attempt was uncertain. Check Google first to avoid creating a second calendar."
                      : ""),
                )
              }
            >
              Create Cortex calendar
            </button>
          )}
          {(a.grant.write || a.grant.modify) && (
            <button
              onClick={() =>
                consent("read_only", "Switch Cortex to read only? For full revocation disconnect instead.")
              }
            >
              Return to read only
            </button>
          )}
          <button onClick={() => consent("refresh", "Reconnect this account?")}>Reconnect</button>
        </div>
      </section>
      {a.grant.mail && (
        <section className={s.card}>
          <h2>Local filters</h2>
          <p>
            Skip matching From or To text after download. One address or domain per line. Matching threads and
            saved drafts may be removed.
          </p>
          <textarea
            aria-label="Excluded addresses"
            value={exclude}
            onChange={(e) => setExclude(e.target.value)}
          />
          <button
            onClick={() =>
              run(
                {
                  kind: "filter",
                  exclude: exclude
                    .split("\n")
                    .map((x) => x.trim())
                    .filter(Boolean),
                },
                "Apply filters and rescan? Excluded drafts cannot be recovered.",
              )
            }
          >
            Apply and rescan
          </button>
          {Object.entries(a.rules).map(([sender, k]) => (
            <p key={sender}>
              {sender} → {categories[k]}{" "}
              <button onClick={() => run({ kind: "forget", sender })}>Forget rule</button>
            </p>
          ))}
        </section>
      )}
      {a.calendar && a.grant.write && (
        <section className={s.card}>
          <h2>Weekday focus</h2>
          <p>
            One private “Focus” plan from 10:00 to 10:30 local time. Checks both calendars while Cortex is
            open before 10:00. Email never triggers events.
          </p>
          {!a.eligible && (
            <p>
              Unlock after 14 days connected and three approved weekday Focus plans at this time on different
              dates.
            </p>
          )}
          <button
            disabled={!a.eligible && !a.auto}
            onClick={() =>
              run(
                { kind: "automation", enable: !a.auto },
                a.auto
                  ? undefined
                  : "Allow one private Focus event each free weekday at 10:00 for " + a.email + "?",
              )
            }
          >
            {a.auto ? "Disable automatic focus" : "Enable automatic focus"}
          </button>
        </section>
      )}
    </>
  );
}
function Planner({ a, run, tasks }: { a: Account; run: Run; tasks: BriefItem[] }) {
  const [title, setTitle] = useState("Focus"),
    [start, setStart] = useState(() => nextSlot(a.events)),
    [minutes, setMinutes] = useState(30);
  const d = new Date(start);
  const valid = start && Number.isFinite(+d) && d > new Date() && title.trim();
  return (
    <section className={s.card}>
      <h2>Plan private time</h2>
      <p>
        Suggested around primary events. Google checks both calendars again before saving. A separate calendar
        may leave your primary availability open.
      </p>
      {!a.grant.write || !a.calendar ? (
        <p>Enable private plans and create the Cortex calendar in Account.</p>
      ) : (
        <>
          <label>
            Private title
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} />
          </label>
          {tasks.length > 0 && (
            <details>
              <summary>Use a task title</summary>
              {tasks.slice(0, 12).map((t) => (
                <button key={t.id} onClick={() => setTitle(t.title)}>
                  {t.title}
                </button>
              ))}
            </details>
          )}
          <div>
            <label>
              Start · {Intl.DateTimeFormat().resolvedOptions().timeZone}
              <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label>
              Duration
              <select value={minutes} onChange={(e) => setMinutes(+e.target.value)}>
                {[15, 30, 45, 60, 90, 120].map((n) => (
                  <option key={n} value={n}>
                    {n} min
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p>08:00–19:00 · next 60 days · no guests or invitations</p>
          <button
            disabled={!valid}
            className={s.primary}
            onClick={() =>
              run(
                { kind: "plan", title, start: d.toISOString(), minutes },
                "Add “" +
                  title +
                  "” to the Cortex calendar for " +
                  a.email +
                  " on " +
                  d.toLocaleString() +
                  " for " +
                  minutes +
                  " minutes? The title goes to Google.",
              )
            }
          >
            Check and add plan
          </button>
        </>
      )}
    </section>
  );
}
function Thread({
  a,
  m,
  run,
  plan,
  edits,
}: {
  a: Account;
  m: Mail;
  run: Run;
  plan: () => void;
  edits: Google["edits"];
}) {
  const k = category(m, a);
  const editKey = a.id + "/" + m.thread;
  const unsaved = edits.get(editKey);
  const [edited, setDraft] = useState(unsaved?.message === m.id ? unsaved.text : undefined);
  const draft = edited ?? m.draft ?? m.hint.draft ?? "";
  const [title, setTitle] = useState(""),
    [due, setDue] = useState(m.hint.due || m.hint.follow_up || localDate());
  const [feedback, setFeedback] = useState("");
  const [project, setProject] = useState(m.project ?? "");
  const target = { thread: m.thread, message: m.id };
  const review = (x: object) => run({ kind: "review", ...target, ...x });
  const [wake, setWake] = useState(m.decision === "done" ? "" : m.decision);
  const maxWake = new Date();
  maxWake.setDate(maxWake.getDate() + 365);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const preview =
    "- [ ] " + title.trim() + " [Gmail](" + gmailLink(a.email, m.thread) + ") @due(" + due + ")";
  return (
    <details className={s.card}>
      <summary>
        <small>
          {categories[k]} · {m.outgoing ? "To " : ""}
          {m.sender} · {new Date(m.at * 1000).toLocaleDateString()}
        </small>
        <strong>{m.subject || "(No subject)"}</strong>
        {m.hint.due && <span>Possible date · {m.hint.due} </span>}
        {m.hint.follow_up && <span>Follow up · {m.hint.follow_up} </span>}
        {m.decision && <span>{m.decision === "done" ? "Reviewed" : "Return " + m.decision}</span>}
        {m.changed && <span> New reply</span>}
        {m.project && <span> · {m.project}</span>}
        {unsaved && unsaved.message !== m.id && <span> Earlier unsaved draft</span>}
        {m.task && <span> Task saved</span>}
      </summary>
      <p>
        {m.correction
          ? "Your correction"
          : a.rules[m.sender] && !m.outgoing
            ? "Your sender rule"
            : m.hint.reason}
        {m.partial ? " · Partial message" : ""}
      </p>
      {m.hint.evidence && <blockquote>{m.hint.evidence}</blockquote>}
      <div>
        <button className={s.primary} onClick={() => run({ kind: "open", ...target, verify: false })}>
          Open Gmail
        </button>
        <button onClick={() => review({ decision: m.decision ? "" : "done" })}>
          {m.decision ? "Clear review" : "Reviewed here"}
        </button>
        <button onClick={() => review({ decision: localDate(tomorrow) })}>Tomorrow</button>
        <button onClick={plan}>Plan time</button>
      </div>
      <label>
        Remind me here
        <input
          type="date"
          min={localDate()}
          max={localDate(maxWake)}
          value={wake}
          onChange={(e) => setWake(e.target.value)}
        />
      </label>
      <button
        disabled={!wake || wake < localDate() || wake > localDate(maxWake)}
        onClick={() => review({ decision: wake })}
      >
        Set reminder
      </button>
      <div>
        <select aria-label="Category" value={k} onChange={(e) => review({ category: e.target.value })}>
          {Object.entries(categories).map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
        {!m.outgoing && (
          <button
            onClick={() =>
              run(
                { kind: "review", ...target, category: k, remember: true },
                "Use " +
                  categories[k] +
                  " for messages from " +
                  m.sender +
                  "? This affects local sorting only.",
              )
            }
          >
            Remember for sender
          </button>
        )}
      </div>
      <details>
        <summary>Local project</summary>
        <div>
          <input
            aria-label="Project"
            placeholder="Project name"
            maxLength={80}
            value={project}
            onChange={(e) => setProject(e.target.value)}
          />
          <button onClick={() => review({ project })}>Save project</button>
        </div>
      </details>
      <details>
        <summary>Local reply draft</summary>
        <p>Saving replaces earlier drafts. Save an empty draft to clear them.</p>
        {unsaved && unsaved.message !== m.id && (
          <p>
            Unsaved draft from before the reply. Copy any text you need before editing.
            <br />
            {unsaved.text}
          </p>
        )}
        {m.older_draft && (
          <p>
            Earlier draft · thread changed
            <br />
            {m.older_draft}
          </p>
        )}
        <textarea
          aria-label="Reply draft"
          value={draft}
          onChange={(e) => {
            edits.set(editKey, { message: m.id, text: e.target.value });
            setDraft(e.target.value);
            setFeedback("Unsaved · save before closing Cortex");
          }}
          maxLength={5000}
        />
        <div>
          <button
            onClick={async () => {
              if ((await review({ draft })) && (edits.get(editKey)?.text ?? draft) === draft) {
                edits.delete(editKey);
                setFeedback("Saved on this computer");
              }
            }}
          >
            Save here
          </button>
          <button
            disabled={!draft}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(draft);
                setFeedback("Copied. Check recipients and the latest reply before sending.");
                await run({ kind: "open", ...target, verify: true });
              } catch {
                setFeedback("Select the text and copy it manually.");
              }
            }}
          >
            Copy and open Gmail
          </button>
        </div>
        <p role="status">{feedback}</p>
      </details>
      {m.task ? (
        <p>Task exported to {m.task}</p>
      ) : (
        <details>
          <summary>Add a journal task</summary>
          <label>
            Task title and optional project tag
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} />
          </label>
          <label>
            Confirmed due date
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
          <p>{preview}</p>
          <button
            disabled={!title.trim() || !due}
            onClick={() =>
              run(
                { kind: "task", ...target, title, due },
                "Append this line to today's journal? The account and link enter your vault, Git, sync and connected tools.\n\n" +
                  preview,
              )
            }
          >
            Add to vault
          </button>
        </details>
      )}
      {a.grant.modify && (
        <div>
          {[false, true].map((archive) => (
            <button
              key={String(archive)}
              disabled={archive && !m.inbox}
              onClick={() =>
                run(
                  { kind: "change", ...target, category: k, inbox: m.inbox_ids, archive },
                  (archive
                    ? "Remove Inbox from " + m.inbox_ids.length + " messages (one undo per message)"
                    : "Add Cortex/" + k + " to the latest message") +
                    " in “" +
                    m.subject +
                    "” for " +
                    a.email +
                    "? Simultaneous Gmail edits can conflict.",
                )
              }
            >
              {archive ? "Archive" : "Apply Gmail label"}
            </button>
          ))}
        </div>
      )}
    </details>
  );
}
function Workspace({ a, g, tasks }: { a: Account; g: Google; tasks: BriefItem[] }) {
  const [tab, setTab] = useState("Review"),
    [filter, setFilter] = useState("attention"),
    [limit, setLimit] = useState(25);
  // Google and journal writes are confirmed in the native command.
  const run: Run = async (job, ask) => {
    const native =
      [
        "task",
        "plan",
        "create_calendar",
        "release_calendar",
        "retry",
        "undo",
        "change",
        "automation",
        "disconnect",
      ].includes(job.kind) ||
      (job.kind === "consent" && ["calendar", "modify"].includes(String(job.access)));
    return native || !ask || (await confirmAction(ask)) ? g.call(job, a.id) : false;
  };
  const [search, setSearch] = useState("");
  const list = (
    filter === "attention"
      ? attention(a, localDate())
      : a.threads.filter((m) => filter === "all" || category(m, a) === filter).sort((l, r) => r.at - l.at)
  ).filter((m) =>
    [m.project, m.subject, m.sender].some((x) => x?.toLowerCase().includes(search.trim().toLowerCase())),
  );
  return (
    <>
      <p>
        {a.grant.mail && (
          <>
            Gmail · {a.progress ? "Updating " + a.threads.length + " threads" : freshness(a.synced)}{" "}
            {a.since && " · from " + a.since}
            <br />
          </>
        )}
        {a.grant.agenda && <>Primary calendar · {freshness(a.agenda_sync)}</>}
      </p>
      {a.skipped > 0 && (
        <p role="alert">{a.skipped} unreadable or oversized threads skipped. Check Gmail or rescan.</p>
      )}
      {a.warning && <p role="alert">{a.warning}</p>}
      {a.agenda_error && a.agenda_error !== a.warning && <p role="alert">{a.agenda_error}</p>}
      {a.auto_note && <p>{a.auto_note}</p>}
      <nav>
        {["Review", "Agenda", "Activity", "Account"].map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <fieldset disabled={(!!g.busy && g.busy !== "sync") || g.paused}>
        {tab === "Account" && <Settings a={a} run={run} />}
        {tab === "Agenda" && (
          <>
            <Planner a={a} run={run} tasks={tasks} />
            <h2>Next seven days</h2>
            {!a.grant.agenda ? (
              <p>Enable the primary agenda in Account.</p>
            ) : (
              a.events.map((e) => (
                <section className={s.card} key={e.id}>
                  <small>
                    {when(e.start)} – {when(e.end)}
                  </small>
                  <strong>{e.title}</strong>
                  {e.link && (
                    <button onClick={() => run({ kind: "open_event", id: e.id })}>Open Calendar</button>
                  )}
                </section>
              ))
            )}
            {a.history
              .filter(
                (c) =>
                  c.kind === "event" &&
                  c.revision &&
                  !c.retired &&
                  !c.undone &&
                  Date.parse(c.end) > Date.now(),
              )
              .map((c) => (
                <p key={c.key}>
                  Planned here · {when(c.start)} · {c.title} (last saved)
                </p>
              ))}
          </>
        )}
        {tab === "Activity" && (
          <>
            <p>Changes made here. Undo checks Google first. Labels and calendars created for setup remain.</p>
            {a.history
              .map((c, index) => (
                <section className={s.card} key={c.key}>
                  <small>
                    {new Date(c.at * 1000).toLocaleString()} · {c.automatic ? "Automatic · " : ""}
                    {c.kind}
                  </small>
                  <strong>
                    {c.title} {c.start && when(c.start)}
                  </strong>
                  {c.thread && (
                    <p>{a.threads.find((m) => m.thread === c.thread)?.subject || "Gmail thread"}</p>
                  )}
                  {c.retired ? (
                    "Previous calendar · check Google for its final state"
                  ) : c.undone ? (
                    c.revision ? (
                      "Undone"
                    ) : (
                      "Not applied"
                    )
                  ) : (
                    <>
                      {(!c.revision || c.undo_pending) && (
                        <p role="alert">Outcome uncertain. Check Google first.</p>
                      )}
                      {c.revision ? (
                        <button
                          onClick={() =>
                            run(
                              { kind: "undo", index, key: c.key },
                              "Undo this " + c.kind + " change for " + a.email + "?",
                            )
                          }
                        >
                          Undo
                        </button>
                      ) : c.kind !== "event" ? (
                        <button onClick={() => run({ kind: "reconcile", index, key: c.key })}>
                          Check Gmail change
                        </button>
                      ) : (
                        <button
                          onClick={() =>
                            run(
                              { kind: "retry", index, key: c.key },
                              "Check for this plan and create it if missing?",
                            )
                          }
                        >
                          Check and retry
                        </button>
                      )}
                    </>
                  )}
                </section>
              ))
              .reverse()}
          </>
        )}
        {tab === "Review" &&
          (!a.grant.mail ? (
            <p>Enable Gmail in Account.</p>
          ) : (
            <>
              <div>
                <select
                  aria-label="Review filter"
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setLimit(25);
                  }}
                >
                  <option value="attention">Needs attention</option>
                  <option value="all">All threads</option>
                  {Object.entries(categories).map(([v, k]) => (
                    <option key={v} value={v}>
                      {k}
                    </option>
                  ))}
                </select>
                <input
                  type="search"
                  aria-label="Filter by sender, subject or project"
                  placeholder="Sender, subject or project"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <span>
                  {list.length} {list.length === 1 ? "thread" : "threads"}
                </span>
                <button onClick={() => run({ kind: "sync" })}>Sync now</button>
                <button onClick={() => run({ kind: "rescan" })}>Rescan</button>
              </div>
              <p>
                Local suggestions can miss requests. Check all threads for context. New replies reopen
                reviewed items.
              </p>
              {list.slice(0, limit).map((m) => (
                <Thread edits={g.edits} key={m.id} a={a} m={m} run={run} plan={() => setTab("Agenda")} />
              ))}
              {list.length > limit && <button onClick={() => setLimit(limit + 25)}>Show more</button>}
            </>
          ))}
      </fieldset>
      {tab === "Account" && (
        <button
          disabled={!!g.busy}
          onClick={() =>
            run(
              { kind: "disconnect" },
              "Remove " +
                a.email +
                ", cached drafts, rules and undo history? Google may revoke all access for this account across the same Cloud project. Existing calendar events, labels and exported tasks remain.",
            )
          }
        >
          Disconnect and revoke
        </button>
      )}
    </>
  );
}
export function GooglePanel({ model: g, tasks }: { model: Google; tasks: BriefItem[] }) {
  const { page, go } = useContext(HomeNav);
  const [selected, select] = useState("");
  const a = selected === "add" ? undefined : (g.accounts.find((x) => x.id === selected) ?? g.accounts[0]);
  if (page === "Home") {
    if (!g.accounts.length && !g.error) return null;
    return (
      <section className={s.panel}>
        <h2>Gmail & Calendar {g.paused && "· Paused"}</h2>
        {g.accounts.map((x) => {
          const list = attention(x, localDate());
          const next = x.events.find((e) =>
            e.end.length === 10 ? e.end > localDate() : Date.parse(e.end) > Date.now(),
          );
          return (
            <button
              key={x.id}
              className={s.digest}
              onClick={() => {
                select(x.id);
                go("Google");
              }}
            >
              <small>
                {x.email} · {x.grant.mail && list.length + " to review · "}
                {x.warning || x.agenda_error || x.skipped
                  ? "Sync needs attention"
                  : x.grant.mail && x.progress
                    ? "Updating"
                    : freshness(
                        Math.min(
                          x.grant.mail ? x.synced : Infinity,
                          x.grant.agenda ? x.agenda_sync : Infinity,
                        ),
                      )}
              </small>
              {!g.paused && list[0] && (
                <strong>
                  {categories[category(list[0], x)]} · {list[0].subject}
                </strong>
              )}
              {!g.paused && next && (
                <span>
                  {when(next.start)} · {next.title}
                </span>
              )}
            </button>
          );
        })}
        {g.error && <button onClick={() => go("Google")}>{g.error}</button>}
      </section>
    );
  }
  if (page !== "Google") return null;
  return (
    <section className={s.panel}>
      <div>
        <select aria-label="Google account" value={a?.id ?? "add"} onChange={(e) => select(e.target.value)}>
          {g.accounts.map((x) => (
            <option key={x.id} value={x.id}>
              {x.email}
            </option>
          ))}
          <option value="add">Add account</option>
        </select>
        {(g.accounts.length > 0 || g.paused || g.busy === "connect") && (
          <button
            disabled={g.paused && !!g.busy}
            onClick={() => g.call({ kind: g.paused ? "resume" : "pause" })}
          >
            {g.paused
              ? "Resume"
              : ["connect", "consent"].includes(g.busy)
                ? "Cancel sign-in and pause"
                : "Pause all"}
          </button>
        )}
      </div>
      <p role="status">
        {g.paused
          ? "Paused. Requests already sent may finish."
          : g.busy === "connect" || g.busy === "consent"
            ? "Finish consent in your browser…"
            : g.busy
              ? "Working · " + g.busy + "…"
              : "Checks every five minutes while this desktop app is running."}
      </p>
      {g.error && (
        <p role="alert">
          {g.error} <button onClick={() => g.call({ kind: "status" })}>Reload</button>
          {(!a || g.error.includes("profile")) && (
            <button
              onClick={async () => {
                if (
                  await confirmAction(
                    "Set aside the unreadable encrypted file? All accounts will require sign-in again. Local drafts, rules and undo receipts in that file will be unavailable. Revoke old connections in Google if needed.",
                  )
                )
                  await g.call({ kind: "recover_cache" });
              }}
            >
              Recover damaged profile
            </button>
          )}
        </p>
      )}
      {a ? (
        <Workspace key={a.id} a={a} g={g} tasks={tasks} />
      ) : (
        <fieldset disabled={(!!g.busy && g.busy !== "sync") || g.paused}>
          <Connect g={g} done={() => select("")} />
        </fieldset>
      )}
    </section>
  );
}
