// Dev-only harness: the voice panel in each of its states, over a stand-in
// page, without a vault or a microphone. `?state=<id>` picks the state,
// `?theme=dark|light` the theme. `?state=index` lists the ids.
import "../src/styles/tokens.css";
import "../src/styles/fonts.css";
import "../src/styles/buttons.css";
import "../src/index.css";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { PER_BAR, VoicePanel } from "../src/components/Shell/VoicePanel";
import type { Voice } from "../src/hooks/useVoice";
import type { VoiceView } from "../src/lib/voiceTalk";

type BriefItem = Extract<VoiceView, { phase: "briefing" }>["brief"]["items"][number];
const item = (id: string, line: string) => ({ item: { id }, line }) as unknown as BriefItem;

const brief = {
  intro: "Three things today, and one overdue.",
  items: [item("a", "Pay the rent, due today"), item("b", "Write the quarterly report, due today"), item("c", "Send the invoice to Karen, two days overdue"), item("d", "Call Sam about the venue, due tomorrow")],
  outro: "That is everything for today.",
};

const confirm: Extract<VoiceView, { phase: "confirm" }> = {
  phase: "confirm",
  heard: "I paid the rent",
  title: "Mark “Pay the rent” done?",
};
const choose: Extract<VoiceView, { phase: "choose" }> = {
  phase: "choose",
  heard: "Snooze the report to Monday",
  title: "Which one?",
  options: [{ label: "Write the quarterly report", detail: "Due today · Voice test tasks" }, { label: "Review the annual report draft", detail: "Due 2 January · Work" }, { label: "Report the broken streetlight" }],
};
const briefing: Extract<VoiceView, { phase: "briefing" }> = {
  phase: "briefing",
  brief,
  index: 2,
  done: ["a"],
  snoozed: ["b"],
  speaking: false,
  ended: false,
  undo: true,
  last: { id: "b", label: "Snoozed until Monday" },
};
const saved: Extract<VoiceView, { phase: "result" }> = {
  phase: "result",
  heard: "Note that the garden needs water",
  title: "Saved to today’s note",
  detail: "The garden needs water",
  undo: true,
  undoId: 1,
  tone: "done",
};

const STATES: Record<string, { view: VoiceView; then?: VoiceView; field?: boolean; assistant?: boolean; attachments?: string[]; level?: number; seconds?: number; fix?: boolean; closing?: number }> = {
  listening: { view: { phase: "listening", dictating: false }, level: 0.42, seconds: 3 },
  "listening-quiet": { view: { phase: "listening", dictating: false }, level: 0, seconds: 0 },
  // Five seconds in and nothing above the room's hum: the card says so.
  "listening-unheard": { view: { phase: "listening", dictating: false }, level: 0, seconds: 5 },
  "listening-assistant": { view: { phase: "listening", dictating: false }, assistant: true, attachments: ["assets/lunch-2026-12-26.jpg"], level: 0.2, seconds: 1 },
  dictating: { view: { phase: "listening", dictating: true }, level: 0.3, seconds: 12, field: true },
  // The keyboard is in a note (not dictating): keys that would not reach the
  // card are not hinted, and Finish names the shortcut that does.
  "listening-typing": { view: { phase: "listening", dictating: false }, level: 0.42, seconds: 3, field: true },
  "saved-typing": { view: saved, field: true },
  transcribing: { view: { phase: "listening", dictating: false }, then: { phase: "thinking", heard: "" }, level: 0.42, seconds: 3 },
  working: { view: { phase: "listening", dictating: false }, then: { phase: "thinking", heard: "Mark the quarterly report done and snooze the invoice to Friday" }, level: 0.42, seconds: 3 },
  // A correction being carried out: no recording came before it.
  "working-fix": { view: { phase: "thinking", heard: "Note that the garden needs watering" } },
  saved: { view: saved },
  "saved-fix": { view: saved, fix: true },
  "done-several": {
    view: {
      phase: "result",
      heard: "Mark the quarterly report done and snooze the invoice to Friday",
      title: "Did both",
      lines: ["Marked “Write the quarterly report” done", "Snoozed “Send the invoice to Karen” until Friday"],
      undo: true,
      undoId: 2,
      tone: "done",
    },
  },
  answer: {
    view: { phase: "result", heard: "When is the invoice due?", title: "“Send the invoice to Karen” was due on Wednesday", detail: "Two days overdue.", undo: false, tone: "info" },
  },
  "not-heard": {
    view: { phase: "result", heard: "", title: "I didn’t hear anything", detail: "Check the microphone, then try again.", undo: false, tone: "problem" },
  },
  "no-match": {
    view: {
      phase: "result",
      heard: "Mark the foo done",
      title: "No task matches “the foo”",
      detail: "Nothing was changed.",
      undo: false,
      tone: "problem",
      actions: ["save-note"],
    },
  },
  help: {
    view: { phase: "result", heard: "", title: "Here is what you can say", undo: false, tone: "info", actions: ["examples"] },
  },
  setup: {
    view: { phase: "result", heard: "", title: "Voice needs a speech model", detail: "Download one in Settings, about 160\u00a0MB. It runs on this computer.", undo: false, tone: "info", actions: ["setup"] },
  },
  confirm: { view: confirm },
  "confirm-several": {
    view: {
      phase: "confirm",
      heard: "Mark the report done and snooze the invoice to Friday",
      title: "Do both?",
      lines: ["Mark “Write the quarterly report” done", "Snooze “Send the invoice to Karen” until Friday"],
      note: "Closest match to “the report”.",
    },
  },
  choose: { view: choose },
  // A question in its last ten seconds: the same line a closing result shows.
  "confirm-closing": { view: confirm, closing: 10_000 },
  briefing: { view: briefing },
  "briefing-ended": { view: { ...briefing, index: 4, ended: true, done: ["a", "c"], snoozed: ["b"], last: { id: "c", label: "Done" } } },
  // Cortex did not understand a reply: its word about that sits under the list.
  "briefing-note": { view: { ...briefing, undo: false, last: undefined, note: "I heard “blue”. Say done, snooze, next or stop." } },
  "answering-confirm": { view: { phase: "listening", dictating: false, over: confirm }, level: 0.15, seconds: 1 },
  "answering-choose": { view: { phase: "listening", dictating: false, over: choose }, level: 0.5, seconds: 2 },
  "answering-briefing": { view: { phase: "listening", dictating: false, over: briefing }, level: 0.35, seconds: 2 },
  "briefing-reading": { view: { ...briefing, speaking: true, undo: false, last: undefined } },
  // The microphone has just closed on an answer: the card it answers stays put.
  "answered-confirm": { view: { phase: "listening", dictating: false, over: confirm }, then: { phase: "thinking" }, level: 0.2, seconds: 2 },
  // Voice closed, then opened: the panel is mounted the whole time, as in the app.
  "from-idle": { view: { phase: "idle" }, then: { phase: "listening", dictating: false }, level: 0.4, seconds: 1 },
  // A long thought: the receipt keeps to three lines.
  "saved-long": {
    view: {
      ...saved,
      heard:
        "Note that when we talked to the venue they said the hall is free on the fourteenth and the twenty-first, the deposit is a third up front, catering has to be booked through them and they need final numbers ten days ahead, so we should settle the guest list this week and ask Sam about the band before Friday",
      detail: undefined,
    },
  },
  "follow-up": { view: { phase: "listening", dictating: false, over: saved }, level: 0.05, seconds: 0 },
  assistant: {
    view: {
      phase: "assistant",
      heard: "Find me the cheapest flights from Barcelona to Houston in March",
      steps: ["Searching the web…", "Reading skyscanner.com", "Reading google.com/travel", "Writing notes/research/flights-barcelona-houston.md"],
    },
    assistant: true,
  },
  "assistant-answer": {
    view: {
      phase: "result",
      heard: "Find me the cheapest flights from Barcelona to Houston in March",
      title: "The cheapest is about 520 euros return with one stop in Lisbon, leaving on a Tuesday.",
      detail: "Direct flights start near 780 euros. I wrote up six options with their sources.",
      undo: true,
      undoId: 3,
      tone: "done",
      note: "notes/research/flights-barcelona-houston.md",
    },
    assistant: true,
  },
  "assistant-question": {
    view: { phase: "result", heard: "Log this meal", title: "How much did the rice weigh?", detail: "I can see chicken, rice and broccoli.", undo: false, tone: "info", awaiting: true },
    assistant: true,
    attachments: ["assets/lunch-2026-12-26.jpg"],
  },
};

const q = new URLSearchParams(location.search);
const id = q.get("state") ?? "listening";
const theme = q.get("theme") ?? "dark";
document.documentElement.dataset.theme = theme;
// A still for a contact sheet: every animation at its end, as the app's own
// "animations off" setting leaves them, so no frame is caught half-way.
if (q.get("still")) {
  document.documentElement.dataset.animations = "off";
  // The line that counts a result down is not drawn with motion off. A still
  // shows it part-way instead, as a frame of the running app would.
  const frozen = document.createElement("style");
  frozen.textContent = `:root:root:root:root:root [class*="_fuse_"] i { animation: none !important; transform: scaleX(0.62); }`;
  document.head.append(frozen);
}
// The app stamps this from the window width (hooks/useViewport.ts).
// A state is drawn in a frame of its own; the desktop frames are narrower than
// a real window, so here only a phone-sized frame is a phone.
if (window.innerWidth < 450) document.documentElement.dataset.viewport = "phone";

const PLATE =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#c9b79c"/><circle cx="20" cy="20" r="15" fill="#f4f1ea"/><circle cx="15" cy="17" r="6" fill="#c8813a"/><circle cx="25" cy="16" r="5" fill="#eee6cf"/><circle cx="22" cy="26" r="5" fill="#5d8a4a"/></svg>`,
  );

function fake(s: (typeof STATES)[string]): Voice {
  let now = { level: 0, seconds: 0 };
  const nothing = () => {};
  // A canned few seconds of speech, so the level meter has something to draw:
  // words and the gaps between them, ending at this state's level.
  const peak = s.level ?? 0;
  const speech = Array.from({ length: 40 }, (_, i) => {
    const word = Math.max(0, Math.sin(i * 0.55) * 0.6 + Math.sin(i * 1.7 + 1) * 0.4);
    return i === 39 ? peak : peak ? Math.min(1, word * word * (0.5 + peak)) : 0;
  });
  // The whole phrase is drawn as soon as the meter is watched, one level at
  // a time, so a still of it never depends on how fast timers ran.
  const subscribe = (changed: () => void) => {
    let live = true;
    queueMicrotask(() => {
      for (const level of speech) {
        // One bar of the meter is several reports of the level.
        for (let report = 0; report < PER_BAR; report++) {
          if (!live) return;
          now = { level, seconds: s.seconds ?? 0 };
          flushSync(changed);
        }
      }
    });
    return () => {
      live = false;
    };
  };
  const v = s.view as VoiceView;
  return {
    view: s.view as VoiceView,
    ready: true,
    available: true,
    meter: { read: () => now, subscribe },
    refreshStatus: nothing,
    start: async () => {},
    stop: async () => {},
    toggle: nothing,
    cancel: nothing,
    answer: nothing,
    pick: nothing,
    undo: nothing,
    saveHeard: nothing,
    correct: nothing,
    session: nothing,
    brief: nothing,
    hold: nothing,
    release: nothing,
    stay: nothing,
    leave: nothing,
    quiet: nothing,
    // As voiceTalk's own rule: a result that asks for nothing closes by itself.
    closing: s.closing
      ? { ms: s.closing, count: 1, paused: false }
      : !id.includes("fix") && v.phase === "result" && !v.actions?.length && v.tone !== "problem" && !v.awaiting && !v.note
        ? { ms: v.lines ? 20_000 : v.undo || v.tone === "info" ? 9000 : 5000, count: 1, paused: false }
        : null,
    open: nothing,
    assistant: !!s.assistant,
    assistantAvailable: !!s.assistant,
    attachments: s.attachments ?? [],
    // A stand-in for the picture: the app shows the one that was attached.
    thumbs: Object.fromEntries((s.attachments ?? []).map((path) => [path, PLATE])),
    attach: async () => {},
    detach: nothing,
  } as unknown as Voice;
}

/** One state on stage. A state with a `then` moves on to it, as the app does
 *  when the microphone closes. */
function Stage({ s }: { s: (typeof STATES)[string] }) {
  const voice = useMemo(() => fake(s), [s]);
  const [view, setView] = useState<VoiceView>(s.view as VoiceView);
  const then = s.then;
  useEffect(() => {
    if (!then) return;
    const t = setTimeout(() => setView(then), 1200);
    return () => clearTimeout(t);
  }, [then]);
  return <VoicePanel voice={{ ...voice, view }} onSetup={() => {}} />;
}

/** A stand-in for the page behind the panel, so it is judged where it lives. */
function Backdrop({ field }: { field?: boolean }) {
  const line = (w: string) => <div style={{ height: 10, width: w, borderRadius: 5, background: "var(--bg-active)", opacity: 0.7 }} />;
  return (
    <div style={{ position: "fixed", inset: 0, background: "var(--bg-app)", color: "var(--text-primary)", fontFamily: "var(--font-sans)" }}>
      <div style={{ height: 44, borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", padding: "0 16px", gap: 12, fontSize: 13, color: "var(--text-secondary)" }}>
        <span>voice-test-vault</span>
        <span style={{ marginLeft: "auto" }}>Friday, December 26</span>
      </div>
      <div style={{ maxWidth: 620, margin: "48px auto", padding: "0 24px", display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ fontFamily: "var(--font-prose)", fontSize: 30, fontWeight: 600 }}>Good evening</div>
        {field && (
          <textarea
            autoFocus
            defaultValue="Agenda for Thursday: budget first, then the venue. "
            style={{ font: "inherit", fontSize: 14, lineHeight: 1.5, height: 64, padding: "8px 10px", border: "1px solid var(--border-focus)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-primary)", resize: "none" }}
          />
        )}
        {line("92%")}
        {line("78%")}
        {line("85%")}
        {line("40%")}
        <div style={{ height: 12 }} />
        {line("88%")}
        {line("70%")}
        {line("81%")}
        {line("55%")}
      </div>
    </div>
  );
}

/** Several states side by side. A transformed cell is the containing block
 *  of the fixed panel inside it, so each panel sits in its own frame. */
function Sheet({ ids, width }: { ids: string[]; width: number }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, ${width}px)`, gap: 20, padding: 20, background: "var(--bg-sidebar)", minHeight: "100vh", fontFamily: "var(--font-sans)" }}>
      {ids.map((id) => (
        <div key={id}>
          <div style={{ fontSize: 12, color: "var(--text-tertiary)", marginBottom: 6 }}>{id}</div>
          <iframe title={id} src={`?state=${id}&theme=${theme}&still=1`} style={{ width, height: Number(q.get("h") ?? 470), border: "1px solid var(--border)", borderRadius: 8, display: "block" }} />
        </div>
      ))}
    </div>
  );
}

function App() {
  if (id === "index") return <pre id="ids">{Object.keys(STATES).join("\n")}</pre>;
  if (id === "sheet") {
    const all = Object.keys(STATES);
    const pick = q.get("ids")?.split(",") ?? all;
    return <Sheet ids={pick.filter((i) => STATES[i])} width={Number(q.get("w") ?? 520)} />;
  }
  const s = STATES[id];
  if (!s) return <pre>no such state: {id}</pre>;
  return (
    <>
      <Backdrop field={s.field} />
      <Stage s={s} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
setTimeout(() => {
  // The "-fix" states show the correction box open.
  if (STATES[id]?.fix) document.querySelector<HTMLElement>("[data-voice-fix-open]")?.click();
  setTimeout(() => {
    document.title = "HARNESS-READY";
  }, 300);
}, 1800);
