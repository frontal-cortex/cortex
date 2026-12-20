import { useViewport } from "../../hooks/useViewport";
import { homeAgenda } from "../../lib/home";
import { useContext, useState } from "react";
import { day, type BriefItem, type exposure } from "../../lib/brief";
import { formatDate } from "../../lib/displayDate";
import { OrganizerContext } from "../../hooks/useOrganizer";
import { HomeNav, More } from "./HomeNav";
import { CheckIcon, ChevronRightIcon } from "./icons";
import s from "./Start.module.css";

function Landscape() {
  return (
    <svg className={s.art} viewBox="0 0 360 200" aria-hidden="true">
      <defs>
        <linearGradient id="dawn" x2="0" y2="1">
          <stop stopColor="#f9bd6a" />
          <stop offset="1" stopColor="#ffe4a8" />
        </linearGradient>
        <path
          id="pine"
          d="M0 0 -4 13 -2 12 -7 23 -4 22 -10 32 -6 31 -12 43 12 43 6 31 10 32 4 22 7 23 2 12 4 13Z"
        />
      </defs>
      <circle cx="238" cy="82" r="52" fill="#fed392" opacity=".19" />
      <circle cx="238" cy="82" r="38" fill="url(#dawn)" />
      <g
        className={s.birds}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
        opacity=".62"
      >
        <path d="M154 49q6-1 10 4 2-6 10-7M181 34q5 0 7 3 2-5 7-5M134 63q4-1 7 2 1-4 5-5" />
      </g>
      <path
        fill="#92b9c9"
        d="M0 154 80 114 121 122 163 90 181 94 204 78 244 112 277 105 316 73 360 89V200H0Z"
      />
      <path fill="#6e9dae" d="M0 167Q31 140 107 125L175 105 236 135 285 104 339 80 360 78V200H0Z" />
      <path fill="#558492" d="M0 171Q61 157 93 141T168 130Q238 152 269 132T360 94V200H0Z" />
      <path fill="#bad7d8" d="M67 149H360V200H120Z" />
      <path
        stroke="#fdf1dd"
        strokeWidth="2"
        opacity=".8"
        d="M216 153h35m-47 5h31m-40 6h49m-39 6h17m-37 7h66"
      />
      <path
        fill="#396b76"
        d="M0 196Q58 135 93 147L189 171Q116 171 90 181H0ZM360 125Q305 150 280 153L241 165H360Z"
      />
      <g fill="#234f5a">
        {[
          [290, 132, 0.72],
          [305, 109, 1.3],
          [323, 83, 2],
          [348, 65, 2.4],
          [270, 151, 0.55],
          [251, 160, 0.45],
          [214, 176, 0.38],
          [127, 157, 0.58],
          [102, 130, 1.1],
          [82, 142, 1],
        ].map(([x, y, k]) => (
          <use key={x} href="#pine" transform={`translate(${x} ${y}) scale(${k})`} />
        ))}
        <path d="M0 210Q53 158 104 172L198 205H0ZM154 200Q213 180 243 176T360 139V200Z" />
      </g>
    </svg>
  );
}

type Props = {
  postponed: BriefItem[];
  restore: (id: string) => void;
  shown: ReturnType<typeof exposure> | null;
  today: string;
  focus?: string;
  arrivals: string[];
  visit: (i: BriefItem) => void;
  finish: (i: BriefItem) => void;
  pin: (id: string) => void;
  snooze: (i: BriefItem) => void;
  hide: (id: string) => void;
  enabled: boolean;
  paused: boolean;
  weekly: boolean;
  enable: () => void;
};
export function Start({
  postponed,
  restore,
  shown,
  today,
  focus,
  arrivals,
  visit,
  finish,
  pin,
  snooze,
  hide,
  enabled,
  paused,
  weekly,
  enable,
}: Props) {
  const { go, resume, start, addTask, page, write, noteTitle, recent } = useContext(HomeNav);
  const m = useContext(OrganizerContext);

  const { isCompact } = useViewport();
  const [unfolded, setUnfolded] = useState<string>();
  const active = enabled && !paused;
  const { first, rows, remaining } =
    active && shown ? homeAgenda(shown, today, focus) : { first: undefined, rows: [], remaining: [] };
  const label = (i: BriefItem) => {
    if (!i.date) return "";
    if (i.date === today) return "Due today";
    if (i.date === day(new Date(today + "T12:00:00"), 1)) return "Tomorrow";
    if (i.date === day(new Date(today + "T12:00:00"), -1)) return "1 day overdue";
    return (i.date < today ? "Overdue · " : "Due ") + formatDate(new Date(i.date + "T12:00:00"));
  };
  const canFinish = (i: BriefItem) => i.actionable && m?.finish.available;
  const disabled = !!m?.finish.busy || m?.busy;
  const journalTask = (i: BriefItem) => i.kind === "checkbox" && i.path.startsWith("notes/journal/");
  const options = (i: BriefItem, hero = false) => (
    <More label={"Options for " + i.title}>
      {hero && journalTask(i) && canFinish(i) && <button onClick={() => visit(i)}>Open in note</button>}
      <button onClick={() => pin((i.thread ?? i.id) === focus ? "" : (i.thread ?? i.id))}>
        {(i.thread ?? i.id) === focus ? "Unpin" : "Make my focus"}
      </button>
      {(!hero || !journalTask(i) || !canFinish(i)) && (
        <button onClick={() => snooze(i)}>Snooze until tomorrow</button>
      )}
      <button onClick={() => hide(i.id)}>Hide from Home</button>
    </More>
  );
  const task = (i: BriefItem) => (
    <div key={i.id} className={s.row}>
      {canFinish(i) && (
        <button
          className={s.tick}
          disabled={disabled}
          aria-label={"Mark done: " + i.title}
          title="Mark done"
          onClick={() => finish(i)}
        >
          <span>
            <CheckIcon size={13} />
          </span>
        </button>
      )}
      <button className={s.task} onClick={() => visit(i)} title={noteTitle?.(i.path)}>
        <span>{i.title}</span>
        <small className={i.date && i.date < today ? s.late : ""}>
          {(i.thread ?? i.id) === focus
            ? "Focus · "
            : page === "All tasks" && arrivals.includes(i.id)
              ? "New · "
              : ""}
          {label(i)}
        </small>
      </button>
      {options(i)}
    </div>
  );
  const returns = active && postponed.length > 0 && (
    <details className={s.returns}>
      <summary>
        {postponed.length} {postponed.length === 1 ? "task" : "tasks"} back tomorrow
      </summary>
      {postponed.map((i) => (
        <div key={i.id} className={s.row}>
          <button className={s.task} onClick={() => visit(i)}>
            {i.title}
          </button>
          <button className={s.link} onClick={() => restore(i.id)}>
            Bring back
          </button>
        </div>
      ))}
    </details>
  );
  if (page === "All tasks") {
    return (
      <div className={s.start}>
        <button className={s.link} onClick={addTask}>
          + Add a task
        </button>
        {shown ? (
          <>
            {[
              { title: "Due today", list: shown.imminent.filter((i) => i.date === today) },
              { title: "Overdue", list: shown.overdue },
              { title: "Coming up", list: shown.visible.filter((i) => i.date && i.date > today) },
              { title: "No deadline", list: shown.undated },
            ].map(
              ({ title, list }) =>
                list.length > 0 && (
                  <section key={title} className={s.queue}>
                    <h2>{title}</h2>
                    {list.map(task)}
                  </section>
                ),
            )}
            {!shown.work.length && !postponed.length && <p>No open tasks.</p>}
            {returns}
          </>
        ) : (
          <span role="status">Checking tasks…</span>
        )}
        <div className={s.prompts}>
          <button onClick={() => go("Today")}>
            Task review <ChevronRightIcon size={13} />
          </button>
          <button onClick={() => go("Hidden")}>
            Hidden tasks <ChevronRightIcon size={13} />
          </button>
          <button onClick={() => go("View all")}>
            Manage tasks <ChevronRightIcon size={13} />
          </button>
        </div>
      </div>
    );
  }
  const open = () => (first ? visit(first) : resume ? resume.open() : addTask());
  const clear = active && shown && !first && !shown.work.length;
  const heading = first
    ? (first.thread ?? first.id) === focus
      ? "Your focus"
      : "Up next"
    : clear
      ? "Today"
      : resume
        ? "Continue writing"
        : "Welcome";
  const source = first && noteTitle?.(first.path);
  const title =
    first?.title ??
    (clear
      ? postponed.length
        ? "Nothing else for today"
        : "You’re all caught up"
      : (resume?.title ?? "What would you like to do?"));
  const fresh = !first && (!resume || clear);
  const long = title.length > 64;
  const simple = first && journalTask(first) && canFinish(first);
  const expanded = unfolded === title;
  return (
    <>
      <div className={s.start}>
        <section className={s.hero}>
          <Landscape />
          <div className={s.kicker}>
            {heading}
            {first?.date && <span className={first.date < today ? s.late : ""}>{label(first)}</span>}
          </div>
          <h2>
            {fresh ? (
              title
            ) : (
              <button onClick={open} title={title}>
                <span className={expanded ? s.expanded : ""}>{title}</span>
              </button>
            )}
          </h2>
          {!fresh && long && (
            <button
              className={s.unfold}
              aria-expanded={expanded}
              onClick={() => setUnfolded(expanded ? undefined : title)}
            >
              {expanded ? "Show less" : "Full title"}
            </button>
          )}
          <div className={s.buttons}>
            {first ? (
              <>
                {!simple && (
                  <button className={s.open} onClick={open} title={source}>
                    <span>
                      {source && source !== title && !journalTask(first) && source.length <= (isCompact ? 8 : 24)
                        ? `Open “${source}”`
                        : "Open note"}
                    </span>
                    <ChevronRightIcon />
                  </button>
                )}
                {canFinish(first) && (
                  <button
                    className={simple ? s.open : s.done}
                    disabled={disabled}
                    onClick={() => finish(first)}
                  >
                    <CheckIcon /> {m?.finish.busy === first.id ? "Saving…" : "Done"}
                  </button>
                )}
                {simple && (
                  <button
                    className={s.done}
                    disabled={disabled}
                    title="Hide until tomorrow without changing the due date"
                    onClick={() => snooze(first)}
                  >
                    Not today
                  </button>
                )}
                {options(first, true)}
              </>
            ) : (
              <button className={s.open} onClick={fresh ? addTask : open}>
                {fresh ? "Add a task" : "Continue"} <ChevronRightIcon />
              </button>
            )}
            {fresh && (
              <button className={s.done} onClick={start}>
                Write a note
              </button>
            )}
          </div>
        </section>
        {!fresh && write}
        {active && shown && (rows.length > 0 || shown.work.length > (first ? 1 : 0)) && (
          <section className={s.queue}>
            <div className={s.heading}>
              <h2>{rows.length ? "Also on your list" : first ? "Coming up" : "No deadlines today"}</h2>
              <button onClick={() => go("All tasks")}>
                All tasks <ChevronRightIcon size={13} />
              </button>
            </div>
            {rows.map(task)}
            {remaining.some((i) => i.date && i.date <= today) && (
              <button className={s.link} onClick={() => go("All tasks")}>
                See remaining deadlines <ChevronRightIcon size={13} />
              </button>
            )}
          </section>
        )}
        {returns}
        {!active && (resume || paused) && (
          <button className={s.link} onClick={enable}>
            {paused ? "Resume daily tasks" : "Show my due tasks here"} <ChevronRightIcon size={13} />
          </button>
        )}
        {active && !shown && <span role="status">Checking today’s tasks…</span>}
        {active && weekly && (
          <div className={s.prompts}>
            <button onClick={() => go("Weekly review")}>
              Weekly review ready <ChevronRightIcon size={13} />
            </button>
          </div>
        )}
      </div>
      {recent?.(fresh ? undefined : (first?.path ?? resume?.path))}
    </>
  );
}
