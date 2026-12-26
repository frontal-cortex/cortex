// ── Voice: speak in, glance to confirm ───────────────────────────────────────
// The conversation, free of React and of the microphone so it can be tested:
// what was heard becomes an intent (voiceIntent), thoughts and new tasks are
// saved at once and can be taken back with a word, and anything that changes
// an existing task is asked about first until that kind of action has been
// confirmed often enough to trust (voiceTrust). Nothing that leaves the vault
// — mail, calendar — can be done by voice at all.
//
// Rules this file keeps:
//  · One thing happens at a time. While a sentence is being worked on, the
//    microphone and the panel's buttons wait.
//  · A question is answered only by an answer. Anything unclear asks again;
//    silence and time leave things as they were.
//  · Every change is pushed on an undo stack before it is reported.

import type { BriefItem } from "./brief.ts";
import { describe, interpret, type Intent, type TaskAction, type VoiceNote } from "./voiceIntent.ts";
import { CLEAR, needsConfirm, record, trusted, type Ledger, type TrustKind } from "./voiceTrust.ts";
import { addDays, sayDate } from "./voiceDates.ts";
import {
  sessionPrompt,
  speakable,
  startSession,
  step,
  type Session,
  type SessionCommand,
  type SpokenBrief,
} from "./voiceBrief.ts";
import type { VoicePrefs } from "./voicePrefs.ts";

/** What the app lets a voice do. Every call is one the user could make by hand. */
export interface VoiceActions {
  today: () => string;
  notes: () => VoiceNote[];
  /** Open commitments, read fresh from the vault. */
  tasks: () => Promise<BriefItem[]>;
  /** Save a line (or a dated task) to today's note. Resolves with the way to take it back. */
  capture: (text: string, due?: string) => Promise<{ delivered: boolean; undo: () => Promise<void>; also?: string }>;
  /** Add a line to an existing note. */
  append: (note: VoiceNote, text: string) => Promise<{ delivered: boolean; undo: () => Promise<void> }>;
  /** Make a note, optionally with its first line, and open it. */
  create: (title: string, body?: string) => Promise<{ path: string; undo: () => Promise<void> }>;
  /** Mark done. `needs` is a question to ask first (the note must be saved as
   *  a version); call again with `approved` after a yes. False: left as it was. */
  finish: (
    item: BriefItem,
    approved?: boolean,
  ) => Promise<{ undo: (approved?: boolean) => Promise<void | { needs: string }> } | { needs: string } | false>;
  snooze: (item: BriefItem, until: string) => { undo: () => void };
  focus: (item: BriefItem) => { undo: () => void };
  open: (path: string) => void;
  search: (query: string) => void;
  navigate: (to: Extract<Intent, { kind: "navigate" }>["to"]) => boolean;
  decision: (title: string) => boolean;
  brief: (scope: "today" | "overdue" | "week") => Promise<SpokenBrief>;
  /** Put dictated text where the cursor is. False when nothing can take it. */
  insert: (text: string) => boolean;
  /** Show a result while the window is in the background. */
  notify: (title: string, body: string) => void;
}

export interface Heard {
  text: string;
  speech: boolean;
}
export interface Ear {
  stop: () => Promise<Heard>;
  cancel: () => void;
}
export interface TalkDeps {
  actions: () => VoiceActions;
  prefs: () => VoicePrefs;
  listen: (o: {
    handsFree: boolean;
    onLevel: (level: number, seconds: number) => void;
    onFinished: () => void;
  }) => Promise<Ear>;
  /** Resolves true when said to the end; false when stopped or when there is no voice. */
  say: (text: string) => Promise<boolean>;
  hush: () => void;
  ledger: { read: () => Ledger; write: (next: Ledger) => void };
  view: (next: VoiceView) => void;
  level?: (level: number, seconds: number) => void;
  /** A short tone as listening starts and stops while the window is elsewhere. */
  cue?: (up: boolean) => void;
  background?: () => boolean;
  /** `ready` is null while unknown and false when a model must be downloaded. */
  status: () => { available: boolean; ready: boolean | null; served: boolean };
  modelMissing?: () => void;
  timer?: { set: (run: () => void, ms: number) => unknown; clear: (id: unknown) => void };
  /** A result has begun counting down to closing by itself (in so many
   *  milliseconds), or has stopped counting. */
  closing?: (ms: number | null, paused?: boolean) => void;
  now?: () => number;
  /** The assistant (Claude, on the computer that holds the vault), when this
   *  host has one. It is used only while the user has it switched on. */
  assistant?: {
    available: () => boolean;
    ask: (
      text: string,
      o: { images: string[]; session?: string; today: string; onStep: (text: string) => void },
    ) => Promise<{ say: string; question?: string; note?: string; session?: string; changed: string[]; cancelled?: boolean; undo?: () => Promise<void> }>;
    cancel: () => void;
    /** Pictures the user attached for the next request: taken once. */
    attachments?: { peek: () => number; take: () => string[] };
  };
}

type Extra = "save-note" | "setup" | "examples";
type Tone = "done" | "info" | "problem";
export type Option = { label: string; detail?: string };
// `undoId`: what the same sentence has already done while this question waits.
export type ConfirmView = { phase: "confirm"; heard: string; title: string; lines?: string[]; note?: string; undoId?: number };
export type ChooseView = { phase: "choose"; heard: string; title: string; options: Option[]; note?: string };
export type BriefingView = {
  phase: "briefing";
  brief: SpokenBrief;
  index: number;
  done: string[];
  snoozed: string[];
  speaking: boolean;
  ended: boolean;
  note?: string;
  undo: boolean;
  /** The item Undo would give back, and what was said when it was answered. */
  last?: { id: string; label: string };
};
export type ResultView = {
  phase: "result";
  heard: string;
  title: string;
  detail?: string;
  lines?: string[];
  undo: boolean;
  /** The change this result made, so "Fix" takes back that one and no other. */
  undoId?: number;
  tone: Tone;
  actions?: Extra[];
  /** A note this result wrote, offered to open. */
  note?: string;
  /** The assistant asked this and is waiting for the answer. */
  awaiting?: boolean;
};
/** The assistant is working on a request: what it is doing, most recent last. */
export type AssistantView = { phase: "assistant"; heard: string; steps: string[] };
export type VoiceView =
  | { phase: "idle" }
  // `over` is what the user is answering or following up on: it stays on
  // screen while they speak.
  | { phase: "listening"; dictating: boolean; prompt?: string; over?: ConfirmView | ChooseView | BriefingView | ResultView }
  | { phase: "thinking"; heard?: string }
  | AssistantView
  | ResultView
  | ConfirmView
  | ChooseView
  | BriefingView;

// `run` may resolve with a sentence about a part that could not be taken back.
type Undo = { run: () => Promise<void | string> | void; trust?: TrustKind | TrustKind[]; label: string; item?: string; id?: number };
/** Thrown by an undo that can never succeed (the line was edited since): the
 *  step is dropped, so older ones can still be reached. */
export class CannotUndo extends Error {}
type How = "confirmed" | "told";
/** What a yes to the question would do, so "yes, mark it done" can be checked against it. */
type Does = { action: TaskAction | "task" | "open"; id?: string };
// `needs`: nothing was done yet; `title` is a question, and this carries it out after a yes.
// `none`: there was nothing to undo.
type Outcome = { title: string; detail?: string; tone?: Tone; undo?: Undo; actions?: Extra[]; needs?: () => Promise<Outcome>; does?: Does; asked?: boolean; none?: boolean };
/** An undo that has a question to ask first; `go` carries it out after a yes. */
/** Thrown inside work the user let go of (its host stopped answering and the
 *  panel was closed) when that host finally answers: the work ends there. It
 *  must not go on to ask, show, earn trust or change anything else, because
 *  the conversation has moved on. Every `catch` lets it pass. */
class LetGo extends Error {}
const pass = (e: unknown) => {
  if (e instanceof LetGo) throw e;
};

class AskFirst extends Error {
  go: () => Promise<void | string>;
  constructor(question: string, go: () => Promise<void | string>) {
    super(question);
    this.go = go;
  }
}
type Pending =
  // `how`: a spoken yes confirms a guess; a button or key was simply told.
  | { kind: "confirm"; view: ConfirmView; run: (how: How) => Promise<void>; trust?: TrustKind | TrustKind[]; asked: number; does?: Does; say?: string; plain?: boolean; left?: string }
  | { kind: "choose"; view: ChooseView; pick: (index: number) => Promise<void>; asked: number; dates?: (string | null)[]; say?: string };
/** Work that waits its turn behind the question or work in hand ("yes, and…",
 *  the rest of a compound). `label` names what the user asked for, so that
 *  every way the conversation can go either does it or says it was not done. */
type Later = () => Promise<unknown>;
type Queued = { run: Later; label?: string };

/** A question nobody answers is withdrawn, so a late "okay" cannot accept it. */
export const ANSWER_WITHIN = 45_000;
/** ...and for this long before that, the panel is told the time is running out. */
export const ANSWER_WARNING = 10_000;
const UNDO_DEPTH = 20;
/** An invited microphone that reports nothing for this long is closed. */
export const MIC_SILENT = 12_000;
/** No hands-free recording is left open longer than this. */
export const MIC_LONGEST = 75_000;
/** Transcribing that has not answered by now is given up, and nothing is done. */
export const HEARD_WITHIN = 45_000;
/** Work that has not come back after this long no longer blocks the panel once it is closed. */
export const STUCK_AFTER = 20_000;
/** A microphone that has not opened by now (an unanswered permission prompt) is given up. */
export const OPEN_WITHIN = 30_000;
/** A follow-up within this long continues the same conversation with the assistant. */
export const SAME_TALK = 10 * 60_000;
/** Said first to send a sentence to the assistant whatever else it could mean. */
const TO_ASSISTANT = /^\s*(?:(?:hey|ok(?:ay)?|ask)\s+)?(?:claude|assistant)\b[\s,.:]*/i;
/** A question is said whole; its parts are shortened one by one instead. */
const QUESTION = 1500;
/** How long "that" and "it" still mean the task last named. */
const THAT_LASTS = 120_000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lines as one thing to say, each ending once. */
export const sentences = (parts: (string | undefined)[]): string =>
  parts
    .map((p) => p?.trim())
    .filter((p): p is string => !!p)
    .map((p) => (/[.!?…]$/.test(p) ? p : `${p}.`))
    .join(" ");

export function createTalk(deps: TalkDeps) {
  const timer = deps.timer ?? {
    set: (run: () => void, ms: number) => setTimeout(run, ms) as unknown,
    clear: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
  let view: VoiceView = { phase: "idle" };
  let ear: Ear | null = null;
  let starting = false;
  /** Counts attempts to open the microphone, so closing can give one up. */
  let attempts = 0;
  let stopWhenStarted = false;
  let dictating = false;
  /** The microphone was opened by Cortex for an answer, not by the user. */
  let invited = false;
  /** ...and this result is what it was opened after ("keep listening"). */
  let followed: ResultView | null = null;
  let pending: Pending | null = null;
  let undos: Undo[] = [];
  let heard = "";
  const now = deps.now ?? (() => Date.now());
  /** The task last acted on or read out: what "that" means, for a while. */
  let that: { item: BriefItem; at: number } | undefined;
  const point = (item: BriefItem | undefined) => {
    that = item ? { item, at: now() } : undefined;
  };
  const pointed = () => (that && now() - that.at < THAT_LASTS ? that.item : undefined);
  let undoIds = 0;
  const keep = (u: Undo) => {
    u.id = ++undoIds;
    undos.push(u);
    undos = undos.slice(-UNDO_DEPTH);
    return u.id;
  };
  // `strikes`: replies in a row that were no answer. After three the list waits in silence.
  // `said`: what Cortex answered when an item was done or snoozed, by item.
  let session: { brief: SpokenBrief; state: Session; reader: number; quiet: boolean; note?: string; strikes: number; said: Record<string, string> } | null = null;
  /** Bumped by every new piece of work and by closing; older work then stays silent. */
  let turn = 0;
  let flow = 0;
  let busy = false;
  /** The piece of work in hand, when it began, and how to let go of it. */
  let running: object | null = null;
  let began = 0;
  let letGo = () => {};
  /** The user is typing a correction in the panel: Cortex neither talks over
   *  them, nor opens a microphone, nor counts down an answer meanwhile. */
  let editing = false;
  /** The conversation with the assistant: continued by a follow-up for a
   *  while, and `asking` while it waits for an answer to its own question. */
  let chat: { session?: string; at: number; asking: boolean } | null = null;
  /** Changes that landed after their work was let go, not yet shown. */
  let landedLate: string[] = [];
  let micTimers: unknown[] = [];
  const quietMic = () => {
    micTimers.forEach((t) => timer.clear(t));
    micTimers = [];
  };
  /** Resolves when the work in hand has finished. */
  let idle: Promise<void> = Promise.resolve();
  let away = false;
  /** The sentence came through a microphone Cortex left open after a result:
   *  it may be room talk, so nothing existing is changed without a yes. */
  let guarded = false;
  /** ...and this is the change the result it followed had made. */
  let justDid: number | undefined;
  /** The recording being turned into words, the result it followed, and the
   *  way to call it off: its words are then never used, whenever they arrive. */
  let hearing: { follow: ResultView | null; toss: () => void } | null = null;
  let dismissTimer: unknown;
  /** Stop counting down to closing, and say so. */
  const unclose = () => {
    timer.clear(dismissTimer);
    deps.closing?.(null);
  };
  /** The result that is counting down to close, and whether the pointer or
   *  the keyboard is in the panel, which stops the count. */
  let lingering: ResultView | null = null;
  let watched = false;
  let answerTimer: unknown;
  /** Fires when a question has ANSWER_WARNING left, so the panel can show it running out. */
  let warnTimer: unknown;
  const unanswer = () => {
    timer.clear(answerTimer);
    timer.clear(warnTimer);
  };
  /** The one queue of work that waits behind the question or work in hand.
   *  Invariant: each entry ends up run (`drain`) or, if it named something the
   *  user asked for, reported as not done (`forfeit`). It is never left
   *  non-empty without a question in front of it: `show` and `run` enforce
   *  that for every exit, including failures, so no caller has to remember. */
  let queue: Queued[] = [];
  /** Things reported as not done that the panel has not shown yet. */
  let missed: string[] = [];
  /** The view that is only such a report, while it is the one on screen. */
  let notice: ResultView | null = null;
  /** The open microphone has reported a sound level. */
  let levels = false;
  /** The question being read out right now, if any. */
  let reading: Pending | null = null;
  /** The task list could not be read for the sentence in hand. */
  let unread = false;
  /** Why the last briefing step changed nothing, if it failed. */
  let stepFailed = "";

  // ── Showing ───────────────────────────────────────────────────────────────

  const isQuestion = (v: VoiceView | undefined) => v?.phase === "confirm" || v?.phase === "choose";
  /** Put a view on screen. Work that has been overtaken shows nothing.
   *
   *  Every change of view passes through here, so this is where the parts of
   *  the conversation are kept in step with what the user can see:
   *  - a question waits only while it is on screen (or being answered);
   *  - a briefing is live only while it, or a question asked inside it, is on screen;
   *  - work queued behind a question does not outlive the question (see also `run`). */
  const show = (next: VoiceView, raw = false) => {
    if (!raw && busy && flow !== turn) return false;
    unclose();
    const asking = isQuestion(next) || (next.phase === "listening" && isQuestion(next.over)) || next.phase === "thinking";
    if (pending && !asking) {
      pending = null;
      unanswer();
    }
    if (session && (next.phase === "idle" || next.phase === "result")) session = null;
    view = next;
    deps.view(next);
    if (!busy && !pending && queue.length) forfeit();
    return true;
  };
  const stale = () => flow !== turn;

  /** One call to the host, made by the work in hand. If that work is let go
   *  while the call is out, the work ends when the call returns (`LetGo`);
   *  a change the call made is kept, with its Undo, and said (`landed`). */
  const guard = async <T,>(mine: { gone?: boolean } | null, call: () => Promise<T> | T, landed?: (got: T) => void): Promise<T> => {
    if (mine?.gone) throw new LetGo();
    let got: T;
    try {
      got = await call();
    } catch (e) {
      // Failed late: the work is over either way, and nobody is told twice.
      if (mine?.gone) throw new LetGo();
      throw e;
    }
    if (mine?.gone) {
      landed?.(got);
      throw new LetGo();
    }
    return got;
  };
  /** A change that landed late: reachable by Undo and shown, but it never
   *  replaces a question or a result the user is looking at now. */
  const late = (label: string, undo: Undo["run"], item?: string) => {
    const undoId = keep({ run: undo, label, item });
    const line = `Finished late: ${label}`;
    if (away) deps.actions().notify("Finished late", label);
    if (view.phase !== "idle") return void landedLate.push(line);
    const shown: ResultView = { phase: "result", heard: "", title: line, undo: true, undoId, tone: "done" };
    if (show(shown, true)) linger(shown);
  };
  /** The app's actions, for the work in hand: see `guard`. */
  const host = (): VoiceActions => {
    const a = deps.actions();
    const mine = running as { gone?: boolean } | null;
    return {
      ...a,
      tasks: () => guard(mine, () => a.tasks()),
      brief: (scope) => guard(mine, () => a.brief(scope)),
      capture: (text, due) => guard(mine, () => a.capture(text, due), (got) => late(text, got.undo)),
      append: (note, text) => guard(mine, () => a.append(note, text), (got) => late(`Added to ${note.title}: ${text}`, got.undo)),
      create: (title, body) => guard(mine, () => a.create(title, body), (got) => late(`New note: ${title}`, got.undo)),
      finish: (item, approved) =>
        guard(
          mine,
          () => a.finish(item, approved),
          (got) => got && "undo" in got && late(`Done: ${item.title}`, reopening(got.undo), item.id),
        ),
    };
  };
  /** Undo for a completed task: reopening may need the note saved as a version, asked aloud. */
  const reopening = (reopen: (approved?: boolean) => Promise<void | { needs: string }>) => async () => {
    const r = await reopen();
    if (r && "needs" in r) throw new AskFirst(r.needs, async () => void (await reopen(true)));
  };
  /** The view as it is now, for code that has just changed it. */
  const current = (): VoiceView => view;

  const learn = (kind: TrustKind | TrustKind[] | undefined, outcome: Parameters<typeof record>[2]) => {
    for (const k of [kind].flat()) if (k) deps.ledger.write(record(deps.ledger.read(), k, outcome));
  };

  const settle = () => {
    pending = null;
    unanswer();
  };

  const owedNow = () => queue.flatMap((q) => (q.label ? [q.label] : [])).join("; ");
  const NOT_DONE = "Not done: ";
  /** Say that something asked for was not done: now if the panel is free,
   *  otherwise with the next result or briefing line. */
  const miss = (label: string) => {
    // The panel says it; a notification is only for someone looking elsewhere.
    if (away) host().notify("Not done", label);
    if (view.phase === "idle") {
      result(NOT_DONE + label, { tone: "info", raw: true, quiet: true });
      const shown = current();
      if (shown.phase === "result") notice = shown;
      return;
    }
    // A result on screen gains the line, a live briefing its note; anything
    // else (a question, the microphone) shows it with what comes next.
    if (view.phase === "result") {
      const first = view === notice;
      const next: ResultView = first
        ? { ...view, title: `${view.title}; ${label}` }
        : { ...view, lines: [...(view.lines ?? []), NOT_DONE + label] };
      if (!show(next, true)) return;
      if (first) notice = next;
      if (!next.actions?.length && next.tone !== "problem") linger(next);
      return;
    }
    if (view.phase === "briefing" && session) {
      session.note = sentences([session.note, NOT_DONE + label]);
      return void show(sessionView(view.speaking), true);
    }
    missed.push(label);
  };
  /** Give up what is queued, saying so for anything the user asked for. */
  const forfeit = () => {
    const owed = owedNow();
    queue = [];
    if (owed) miss(owed);
  };
  /** Run what is queued, one at a time; a question raised on the way keeps
   *  the rest waiting behind it. Overtaken work forfeits instead. */
  const drain = async () => {
    while (queue.length) {
      if (stale()) return forfeit();
      if (pending) return;
      await queue.shift()!.run();
    }
  };
  /** Withdraw whatever is waiting. Work queued behind it is not done, and that is said. */
  const drop = () => {
    settle();
    forfeit();
  };

  const dismiss = () => {
    turn++;
    settle();
    session = null;
    that = undefined;
    editing = false;
    // Closing stops the assistant: what it had written is kept and reported.
    deps.assistant?.cancel();
    if (chat) chat.asking = false;
    quietMic();
    ear?.cancel();
    ear = null;
    stopWhenStarted = false;
    // A microphone still being opened is given up: it is closed if it ever
    // opens (the turn has moved on), and the next press starts afresh.
    starting = false;
    attempts++;
    // Work whose host has stopped answering must not lock the panel for good:
    // closing lets go of it. If it ever does come back it is stale, and
    // anything it changed is still reported.
    if (busy && now() - began >= STUCK_AFTER) {
      busy = false;
      if (running) (running as { gone?: boolean }).gone = true;
      running = null;
      letGo();
    }
    deps.hush();
    show({ phase: "idle" }, true);
    // Closing must not swallow something asked for in the same breath.
    forfeit();
  };

  /** A finished turn: show it, say it if asked, and tell a backgrounded user. */
  const result = (
    title: string,
    // `report`: a change was made, so it is shown even if the panel was closed meanwhile.
    // `spoken`: what to say instead of the title and lines. `note`, `awaiting`: see ResultView.
    o: { detail?: string; lines?: string[]; undo?: boolean; undoId?: number; tone?: Tone; actions?: Extra[]; keep?: boolean; raw?: boolean; quiet?: boolean; report?: boolean; spoken?: string; note?: string; awaiting?: boolean } = {},
  ) => {
    // Anything not done that has not been said yet goes with this result.
    const late = [...(missed.length ? [NOT_DONE + missed.join("; ")] : []), ...landedLate];
    const next: ResultView = {
      phase: "result",
      heard,
      title,
      detail: o.detail,
      lines: late.length ? [...(o.lines ?? []), ...late] : o.lines,
      undo: !!o.undo,
      undoId: o.undoId,
      tone: o.tone ?? "done",
      actions: o.actions,
      note: o.note,
      awaiting: o.awaiting,
    };
    if (!show(next, o.raw)) {
      // Overtaken, and the panel is closed: a change that was made is still
      // shown, with its Undo, never left for the user to discover.
      const said = view === notice ? notice.title : "";
      if (!(o.undo || o.report) || (view.phase !== "idle" && !said)) return;
      const shown: ResultView = said ? { ...next, lines: [...(next.lines ?? []), said] } : next;
      if (show(shown, true)) linger(shown);
      return;
    }
    if (late.length) {
      missed = [];
      landedLate = [];
    }
    settle();
    if (away) host().notify(title, o.lines?.join("\n") || o.detail || heard);
    const spoken = deps.prefs().speak ? deps.say(speakable(o.spoken ?? sentences([title, ...(next.lines ?? [])]), o.spoken ? QUESTION : undefined)) : Promise.resolve(false);
    if (!o.keep && !o.actions?.length && next.tone !== "problem") linger(next);
    // "Keep listening": the microphone opens once more for a follow-up, and
    // closes by itself if none comes.
    if ((o.awaiting && deps.prefs().speak) || (deps.prefs().followUp && next.tone !== "problem" && !o.raw && !o.quiet)) {
      void (async () => {
        await spoken;
        await idle;
        if (view === next) await start({ handsFree: true, invited: true, after: next });
      })();
    }
  };
  const lingerFor = (next: ResultView) => (next.lines ? 20_000 : next.undo || next.tone === "info" ? 9000 : 5000);
  /** A result that needs nothing more closes by itself: after long enough to
   *  read it, longer when there is something to take back or an answer to
   *  take in. It does not leave while someone is at it (`stay`). */
  const linger = (next: ResultView) => {
    lingering = next;
    unclose();
    const ms = lingerFor(next);
    // Someone is at it: the count waits, and the panel is told that it does.
    if (watched) return void deps.closing?.(ms, true);
    dismissTimer = timer.set(() => view === next && show({ phase: "idle" }, true), ms);
    deps.closing?.(ms);
  };
  /** Nothing came of a follow-up: back to the result it followed, briefly. */
  const settleFollowUp = (prev: ResultView) => {
    // An answer the assistant is waiting for, or a note it wrote, stays until closed.
    if (show(prev) && !prev.awaiting && !prev.note) linger(prev);
  };
  const problem = (title: string, detail?: string, actions?: Extra[], raw = false) =>
    result(title, { detail, tone: "problem", actions, raw });

  const finish = (o: Outcome): void => {
    const again = o.needs;
    if (again) return void ask(o.title, async () => finish(await again()), undefined, { note: o.detail }, o.does);
    const undoId = o.undo ? keep(o.undo) : undefined;
    result(o.title, { detail: o.detail, undo: !!o.undo, undoId, tone: o.tone, actions: o.actions });
  };

  /** Run one piece of work to its end. A second one waits its turn by not starting. */
  const run = async (job: () => Promise<unknown> | unknown) => {
    if (busy) return false;
    busy = true;
    const me: { gone?: boolean } = (running = {});
    began = now();
    let release = () => {};
    idle = new Promise((done) => (release = done));
    letGo = release;
    const token = (flow = ++turn);
    try {
      await job();
    } catch (e) {
      // Let go of and now ended: nothing more to say (see `LetGo`).
      if (!(e instanceof LetGo) && token === turn) problem(message(e));
    } finally {
      release();
      // Let go of while it hung: newer work owns the panel now.
      if (running === me) {
        running = null;
        busy = false;
        // Whatever happened, including a failure part-way, nothing stays queued
        // without a question in front of it: it would run under a later yes.
        if (!pending && queue.length) forfeit();
      }
    }
    return true;
  };

  // ── Doing things ──────────────────────────────────────────────────────────

  const capture = async (text: string, due?: string): Promise<Outcome> => {
    const a = host();
    const saved = await a.capture(text, due);
    const title = due ? `Task added, due ${sayDate(due, a.today())}` : "Saved to today’s note";
    return {
      title: saved.delivered ? title : `${title} (queued on this device)`,
      // Anything else that changed with it is said, not done quietly.
      detail: sentences([text, saved.also, unread && !due ? "Your tasks could not be read just now, so this was kept as a note" : undefined]).replace(/\.$/, (dot) => (saved.also || (unread && !due) ? dot : "")),
      undo: { run: saved.undo, trust: due ? "task" : undefined, label: text },
    };
  };

  const addTo = async (note: VoiceNote, text: string): Promise<Outcome> => {
    const saved = await host().append(note, text);
    return {
      title: saved.delivered ? `Added to ${note.title}` : `Will be added to ${note.title} when it is closed`,
      detail: text,
      undo: { run: saved.undo, label: `Added to ${note.title}: ${text}` },
    };
  };

  const create = async (title: string, body?: string): Promise<Outcome> => {
    const made = await host().create(title, body);
    return { title: `Created “${title}”`, detail: body, undo: { run: made.undo, label: `New note: ${title}` } };
  };

  const perform = async (
    action: TaskAction,
    item: BriefItem,
    until: string | undefined,
    outcome: "acted" | "confirmed" | "told",
    approved = false,
  ): Promise<Outcome> => {
    const a = host();
    const today = a.today();
    // "told" is a button or an explicit item: nothing was guessed, so nothing is learned.
    // Acting because the setting says so is not a guess the user approved:
    // it adds to trust only where trust had already been earned.
    const credit = (kind: TrustKind) => {
      // A turn the user closed is not a guess they saw confirmed.
      if (outcome === "told" || stale()) return;
      if (outcome === "acted" && !trusted(deps.ledger.read(), kind)) return;
      learn(kind, outcome);
    };
    point(item);
    if (action === "done") {
      // The task as it is now: a list read out a minute ago, or anything saved
      // since, must not make "done" fail as out of date. Same task, same words.
      const fresh = (await a.tasks().catch((e) => (pass(e), [] as BriefItem[]))).find((t) => t.id === item.id && t.title === item.title);
      if (fresh) item = fresh;
      const receipt = await a.finish(item, approved);
      if (!receipt) return { title: "Left as it was", detail: item.title, tone: "info" };
      if ("needs" in receipt)
        return {
          title: receipt.needs,
          detail: item.title,
          tone: "info",
          needs: () => perform(action, item, until, outcome, true),
          does: { action: "done", id: item.id },
        };
      const reopen = receipt.undo;
      credit("done");
      return {
        title: "Marked done",
        detail: item.title,
        undo: {
          run: reopening(reopen),
          trust: "done",
          label: `Done: ${item.title}`,
          item: item.id,
        },
      };
    }
    if (action === "snooze") {
      const wake = until ?? addDays(today, 1);
      const { undo } = a.snooze(item, wake);
      credit("snooze");
      return {
        title: `Snoozed until ${sayDate(wake, today)}`,
        detail: item.title,
        undo: { run: undo, trust: "snooze", label: `Snoozed: ${item.title}`, item: item.id },
      };
    }
    const { undo } = a.focus(item);
    credit("focus");
    return {
      title: "Set as today’s focus",
      detail: item.title,
      undo: { run: undo, trust: "focus", label: `Focus: ${item.title}`, item: item.id },
    };
  };

  /** Take back the most recent change. A failure leaves it on the stack. */
  /** `then`: what to do once it is undone (Fix reads the sentence again). */
  const undoLast = async (approved?: () => Promise<void | string>, then?: () => Promise<unknown>): Promise<Outcome> => {
    const u = undos.pop();
    if (!u) return { title: "Nothing to undo", tone: "info", none: true };
    let lost: string | void;
    try {
      lost = await (approved ?? u.run)();
    } catch (e) {
      pass(e);
      if (e instanceof AskFirst) {
        const go = e.go;
        // The step stays as it was: a no, or no answer, approves nothing for later.
        undos.push(u);
        ask(e.message, async () => {
          if (undos[undos.length - 1] !== u) return result("Nothing was undone", { detail: "Something changed meanwhile. Say undo again.", tone: "info" });
          const o = await undoLast(go, then);
          if (o.asked) return;
          if (then && o.tone !== "problem") return void (await then());
          const line = o.detail ? `${o.title}: ${o.detail}` : o.title;
          if (session && !session.state.ended) return sessionPause(line, true);
          result(o.title, { detail: o.detail, tone: o.tone ?? "info", undo: undos.length > 0 });
        }, undefined, { note: u.label }, undefined, true, then && "The correction was not applied");
        return { title: e.message, asked: true };
      }
      // Gone for good: say so once and let older steps be reached.
      if (e instanceof CannotUndo) return { title: "That can no longer be undone", detail: `${u.label}. ${message(e)}`, tone: "problem" };
      undos.push(u);
      throw e;
    }
    learn(u.trust, "undone");
    if (session && u.item) {
      const keep = (ids: string[]) => ids.filter((id) => id !== u.item);
      session.state = { ...session.state, done: keep(session.state.done), snoozed: keep(session.state.snoozed) };
    }
    if (lost) return { title: "Undone, except one part", detail: lost, tone: "problem" };
    return { title: "Undone", detail: u.label, tone: "info" };
  };

  // ── Asking ────────────────────────────────────────────────────────────────

  const armAnswer = () => {
    unanswer();
    // Nothing is withdrawn from under someone who is at it (`stay`).
    if (watched) return;
    const asked = pending;
    answerTimer = timer.set(() => {
      if (pending !== asked || !asked) return;
      // Still speaking or being worked on: look again shortly.
      if (ear || starting || busy || editing || reading === asked) return armAnswer();
      heard = asked.view.heard;
      settle();
      // What waited behind the question did not depend on its answer.
      if (queue.length) return void run(drain);
      if (session && !session.state.ended) return void show(sessionView(false), true);
      result("No answer, so nothing was changed", { tone: "info", actions: ["save-note"], raw: true });
    }, ANSWER_WITHIN);
    // Its last seconds are shown running out, but only while it is plainly
    // waiting: over speech or work the time would be given again anyway.
    warnTimer = timer.set(() => {
      if (pending !== asked || !asked || ear || starting || busy || editing || reading === asked) return;
      if (view.phase === "confirm" || view.phase === "choose") deps.closing?.(ANSWER_WARNING);
    }, ANSWER_WITHIN - ANSWER_WARNING);
  };

  /** Say a question, then listen for the answer. Only with "Answer out loud". */
  const converse = async (text: string) => {
    if (!deps.prefs().speak) return;
    const token = turn;
    const asked = pending;
    // Not said (no voice here, or cut short) and still waiting: listen anyway,
    // since the question is on screen.
    reading = asked;
    await deps.say(speakable(text, QUESTION));
    if (reading === asked) reading = null;
    // Time to answer starts when the question has been heard, not before.
    if (pending === asked && asked) armAnswer();
    await idle;
    if (token !== turn || pending !== asked || !asked) return;
    await start({ handsFree: true, invited: true });
  };

  /** False when the work asking has been overtaken: nothing is shown or said. */
  const put = (next: Pending, notice: string) => {
    if (!show(next.view)) return false;
    pending = next;
    armAnswer();
    if (away) host().notify(notice, next.view.title);
    return true;
  };
  /** One part of a question, short enough that the whole question is said. */
  const part = (text: string | undefined) => (text ? speakable(text, 110) : undefined);

  const ask = (
    title: string,
    go: (how: How) => Promise<void>,
    trust?: TrustKind | TrustKind[],
    more: { lines?: string[]; note?: string } = {},
    does?: Does,
    plain = false,
    left?: string,
  ) => {
    // Each part is shortened on its own: a yes must never cover something
    // that was cut off before it was said.
    const say = sentences([part(title), part(more.note), ...(more.lines ?? []).map(part)]);
    if (!put({ kind: "confirm", view: { phase: "confirm", heard, title, ...more }, run: go, trust, asked: 1, does, say, plain, left }, "Cortex needs a yes or no")) return false;
    void converse(say);
    return true;
  };

  const offer = (title: string, options: Option[], pick: (index: number) => Promise<void>, dates?: (string | null)[]) => {
    // Two choices with the same name are told apart by what else is known.
    const twice = (label: string) => options.filter((o) => o.label === label).length > 1;
    const name = (o: Option) => speakable(o.detail && twice(o.label) ? `${o.label}, ${o.detail}` : o.label, 110);
    const say = `${title} ${options.map((o, i) => `${i + 1}: ${name(o)}.`).join(" ")}`;
    if (!put({ kind: "choose", view: { phase: "choose", heard, title, options }, pick, asked: 1, dates, say }, "Cortex needs you to choose")) return;
    void converse(say);
  };

  /** The reply was not an answer: keep the question and say what would be one. */
  const askAgain = (waiting: Pending, hint: string) => {
    waiting.view = { ...waiting.view, note: hint };
    waiting.asked++;
    if (!show(waiting.view)) return;
    armAnswer();
    // Twice is enough out loud; after that the question waits on screen.
    if (waiting.asked <= 3) void converse(hint);
  };

  const decline = async (waiting: Pending) => {
    settle();
    if (waiting.kind === "confirm") learn(waiting.trust, "rejected");
    // What was to follow the answer did not depend on it.
    if (queue.length) return void (await drain());
    // Asked inside a briefing: stay on the item.
    if (session && !session.state.ended) return sessionPause("Okay, left it");
    heard = waiting.view.heard;
    // "Undo" is not a thought anyone wants kept as a note.
    const plain = waiting.kind === "confirm" && waiting.plain;
    const left = waiting.kind === "confirm" ? waiting.left : undefined;
    result("Okay, left it", { detail: left, tone: "info", undo: plain && undos.length > 0, actions: plain ? undefined : ["save-note"] });
  };

  // ── One sentence ──────────────────────────────────────────────────────────

  /** One undo for a sentence that did several things. Call `record` with
   *  everything done so far, as often as that grows: the entry is on the stack
   *  from the first change on and takes each part back, last first. */
  const composite = () => {
    // One undo takes the whole sentence back, last step first. It is on the
    // stack as soon as anything is done, before any further question, so no
    // way that question ends can leave a change without its undo.
    const taken: Undo[] = [];
    const counted = new Set<Undo>();
    // Outlives one attempt: a retry after a failure still reports every part.
    const lost: string[] = [];
    // Each step leaves the list as it is undone, so a retry after a failure
    // does not undo the same step twice.
    const back = async (): Promise<string | undefined> => {
      while (taken.length) {
        const step = taken[taken.length - 1];
        const gone = (e: unknown) => {
          // One part gone for good must not strand the others.
          if (!(e instanceof CannotUndo)) throw e;
          lost.push(`${step.label}. ${message(e)}`);
        };
        try {
          const part = await step.run();
          if (part) lost.push(part);
        } catch (e) {
          pass(e);
          if (e instanceof AskFirst) {
            // This part has a question first; after a yes it and the rest go on.
            const go = e.go;
            throw new AskFirst(e.message, async () => {
              try {
                const part = await go();
                if (part) lost.push(part);
              } catch (e) {
                pass(e);
                gone(e);
              }
              taken.pop();
              return back();
            });
          }
          gone(e);
        }
        taken.pop();
      }
      return lost.length ? `Still as it was: ${lost.join(" ")}` : undefined;
    };
    let entry: Undo | undefined;
    const record = (done: Outcome[]) => {
      for (const d of done)
        if (d.undo && !counted.has(d.undo)) {
          counted.add(d.undo);
          taken.push(d.undo);
        }
      if (!taken.length) return undefined;
      const label = taken.map((u) => u.label).join("; ");
      // Taking it back costs every kind in it its trust.
      const trust = [...new Set(taken.flatMap((u) => [u.trust].flat().filter((k): k is TrustKind => !!k)))];
      if (entry && undos.includes(entry)) Object.assign(entry, { label, trust });
      else keep((entry = { label, trust, run: back }));
      return entry.id;
    };
    return record;
  };

  const several = (steps: Intent[]) => {
    const a = host();
    const today = a.today();
    const policy = deps.prefs().policy;
    const ledger = deps.ledger.read();
    const asks = steps.some(
      (s) =>
        (s.kind === "act" && needsConfirm(ledger, s.action, s.confidence, policy)) ||
        (s.kind === "task" && (!!s.caveat || needsConfirm(ledger, "task", 1, policy))) ||
        (s.kind === "add-to-note" && needsConfirm(ledger, "open", s.confidence, policy)) ||
        (s.kind === "open" && needsConfirm(ledger, "open", s.confidence, policy)),
    );
    const go = async (outcome: "acted" | How) => {
      const done: Outcome[] = [];
      // Steps that need a yes of their own (a version saved first): the rest
      // is done, then each is asked about.
      const held: Outcome[] = [];
      let failed = "";
      // One yes is one right guess per kind, and only for steps that were clear.
      const credited = new Set<TaskAction>();
      const earned = (s: Extract<Intent, { kind: "act" }>) => {
        if (outcome === "told" || !(s.confidence >= CLEAR) || credited.has(s.action)) return "told" as const;
        credited.add(s.action);
        return outcome;
      };
      for (const [at, s] of steps.entries()) {
        // Closed part-way: closing means stop. What is left is not started,
        // and that is said; what was done is shown with its Undo.
        if (stale()) {
          miss(steps.slice(at).map((left) => describe(left, today)).join("; "));
          break;
        }
        try {
          if (s.kind === "capture") done.push(await capture(s.text));
          else if (s.kind === "task") done.push(await capture(s.text, s.due));
          else if (s.kind === "act") {
            const o = await perform(s.action, s.item, s.until, earned(s));
            (o.needs ? held : done).push(o);
          }
          else if (s.kind === "add-to-note") done.push(await addTo(s.note, s.text));
          else if (s.kind === "create-note") done.push(await create(s.title, s.body));
          else if (s.kind === "open") {
            a.open(s.note.path);
            done.push({ title: `Opened ${s.note.title}`, tone: "info" });
          }
        } catch (e) {
          pass(e);
          failed = `Stopped at “${describe(s, today)}”: ${message(e)}`;
          break;
        }
      }
      const record = composite();
      const wrap = () => {
        const undoId = record(done);
        const lines = done.map((d) => (d.detail ? `${d.title}: ${d.detail}` : d.title));
        if (!done.length && !failed) return result("Okay, left it", { tone: "info" });
        result(failed ? "Stopped part-way" : done.length === 1 ? lines[0] : `Did ${done.length} things`, {
          lines: failed ? [...lines, failed] : done.length === 1 ? undefined : lines,
          undo: !!undoId,
          undoId,
          tone: failed ? "problem" : "done",
        });
      };
      // "That" after several tasks would be a guess at which one.
      if (steps.filter((x) => x.kind === "act").length > 1) point(undefined);
      const rest = (): void => {
        const h = held.shift();
        if (!h?.needs) return wrap();
        const again = h.needs;
        const soFar = record(done);
        const so = done.map((d) => d.title);
        const name = (o: Outcome) => `mark “${o.detail ?? "a task"}” done`;
        const put = ask(
          h.title,
          async () => {
            try {
              const o = await again();
              if (!o.needs) done.push(o);
            } catch (e) {
              pass(e);
              failed = message(e);
            }
          },
          undefined,
          { note: so.length ? `Done so far: ${so.join("; ")}` : undefined },
          h.does,
        );
        // Yes or no, what is already done is still reported and can be undone;
        // the steps still held wait their turn behind this question.
        if (put && soFar && pending?.view.phase === "confirm") pending.view.undoId = soFar;
        if (put) return void queue.unshift({ run: async () => rest(), label: held.map(name).join("; ") || undefined });
        // Overtaken (the panel was closed meanwhile): say what was left out.
        miss([h, ...held.splice(0)].map(name).join("; "));
        wrap();
      };
      rest();
    };
    const lines = steps.map((s) => describe(s, today));
    const kinds = [...new Set(steps.flatMap((s) => (s.kind === "act" ? [s.action as TrustKind] : [])))];
    if (asks || guarded) return void ask(`Do these ${steps.length} things?`, go, kinds, { lines });
    return go("acted");
  };

  const execute = async (intent: Intent, said: string): Promise<unknown> => {
    const a = host();
    const today = a.today();
    const policy = deps.prefs().policy;
    const ledger = deps.ledger.read();
    switch (intent.kind) {
      case "empty":
        return problem("I didn’t catch that", "Try again a little closer to the microphone.");
      case "capture":
        return finish(await capture(intent.text));
      case "task": {
        const go = async () => finish(await capture(intent.text, intent.due));
        if (guarded || intent.caveat || needsConfirm(ledger, "task", 1, policy))
          return ask(`${describe(intent, today)}?`, go, intent.caveat || guarded ? undefined : "task", { note: intent.caveat }, { action: "task" });
        return go();
      }
      case "act": {
        point(intent.item);
        // A yes to a loose or repaired match is not a right guess: nothing is learned.
        const clear = intent.confidence >= CLEAR;
        const go = async (outcome: "acted" | How) =>
          finish(await perform(intent.action, intent.item, intent.until, outcome === "confirmed" && !clear ? "told" : outcome));
        if (guarded || needsConfirm(ledger, intent.action, intent.confidence, policy))
          return ask(`${describe(intent, today)}?`, go, intent.action, {}, { action: intent.action, id: intent.item.id });
        return go("acted");
      }
      case "choose":
        // One near match is a yes-or-no question, not a list of one.
        if (intent.options.length === 1) {
          const item = intent.options[0];
          return ask(
            `${describe({ kind: "act", action: intent.action, item, until: intent.until, confidence: 0 }, today)}?`,
            async () => finish(await perform(intent.action, item, intent.until, "told")),
            // Nothing to earn, but a no still counts against the kind.
            intent.action,
            { note: `Closest match to “${intent.phrase}”.` },
            { action: intent.action, id: item.id },
          );
        }
        return offer(
          intent.action === "done"
            ? "Which one is done?"
            : intent.action === "snooze"
              ? "Which one should wait?"
              : "Which one is today’s focus?",
          intent.options.map((i) => ({ label: i.title, detail: i.date ? `Due ${sayDate(i.date, today)}` : undefined })),
          // The user chose it: nothing was guessed, so it is not a matching success.
          async (index) => finish(await perform(intent.action, intent.options[index], intent.until, "told")),
          intent.options.map((i) => i.date ?? null),
        );
      case "no-match":
        return problem(`No open task matches “${intent.phrase}”`, intent.action === "done" ? "Nothing was marked done." : intent.action === "snooze" ? "Nothing was snoozed." : "The focus was not changed.", ["save-note"]);
      case "open": {
        const go = async (how?: How) => {
          a.open(intent.note.path);
          if (how === "confirmed") learn("open", "confirmed");
          result(`Opened ${intent.note.title}`, { tone: "info" });
        };
        if (needsConfirm(ledger, "open", intent.confidence, policy)) return ask(`Open “${intent.note.title}”?`, go, "open", {}, { action: "open" });
        return go();
      }
      case "add-to-note": {
        const go = async () => finish(await addTo(intent.note, intent.text));
        // The words are safe either way; which note they land in is the guess.
        if (guarded || needsConfirm(ledger, "open", intent.confidence, policy))
          return ask(`Add “${intent.text}” to “${intent.note.title}”?`, go, guarded ? undefined : "open");
        return go();
      }
      case "create-note": {
        const go = async () => finish(await create(intent.title, intent.body));
        if (guarded || policy === "always-ask") return ask(`Create a note called “${intent.title}”?`, go);
        return go();
      }
      case "choose-note":
        return offer(
          "Which note?",
          intent.options.map((n) => ({ label: n.title, detail: n.path })),
          async (index) => {
            a.open(intent.options[index].path);
            result(`Opened ${intent.options[index].title}`, { tone: "info" });
          },
        );
      case "search":
        a.search(intent.query);
        return show({ phase: "idle" });
      case "navigate":
        if (!a.navigate(intent.to)) return problem("That page isn’t available here");
        return show({ phase: "idle" });
      case "decision":
        if (a.decision(intent.title)) return show({ phase: "idle" });
        // No decision log on screen: keep the sentence as it was said, so the
        // note still reads as a decision.
        if (guarded) return ask(`Save “${said}” as a note?`, async () => finish(await capture(said)));
        return finish(await capture(said));
      case "brief":
        return startBriefing(intent.scope);
      case "answer":
        // "That" after a list would be a guess at which one.
        if (intent.items?.length === 1) point(intent.items[0]);
        else if (intent.items?.length) point(undefined);
        return result(intent.title, { lines: intent.lines.length ? intent.lines : undefined, tone: "info" });
      case "many":
        return several(intent.steps);
      case "unsupported":
        return problem(intent.message, undefined, ["save-note"]);
      case "undo": {
        const go = async () => {
          const o = await undoLast();
          if (o.asked) return;
          result(o.title, { detail: o.detail, tone: o.tone ?? "info", undo: undos.length > 0 && !o.none, report: !o.none });
        };
        // Through the follow-up microphone, "undo" plainly means what was just
        // done. Reaching further back has no redo, so that is asked about.
        const top = undos[undos.length - 1];
        if (guarded && top && top.id !== justDid) return ask(`Undo “${top.label}”?`, go);
        return go();
      }
      case "cancel":
        return dismiss();
      case "help":
        return result("You can say", { tone: "info", actions: ["examples"], keep: true });
      default:
        // An answer or a pleasantry with nothing waiting: nothing to do or to keep.
        return show({ phase: "idle" });
    }
  };

  /** One sentence in. `typed` is a transcript the user corrected by hand. */
  const EXPLICIT_NOTE = /^\s*(?:note|remember\s+(?:that|to)|write down|jot down|anota|apunta)\b/i;
  /** Carry out a yes. Whatever was to follow ("yes, and …") is queued first,
   *  so it waits behind any further question the yes itself raises and is
   *  accounted for even if the panel is closed while the yes is carried out. */
  const agree = async (waiting: Extract<Pending, { kind: "confirm" }>, how: How, extra?: Later, label?: string) => {
    settle();
    show({ phase: "thinking", heard: waiting.view.heard });
    if (extra) queue.push({ run: extra, label });
    stepFailed = "";
    try {
      await waiting.run(how);
    } catch (e) {
      pass(e);
      // The yes failed: what was to follow is not done either, and that is said.
      const owed = owedNow();
      queue = [];
      if (!owed) throw e;
      throw new Error(`${message(e)} ${NOT_DONE}${owed}.`);
    }
    await afterStep();
  };
  /** After an answer inside a briefing was carried out: if it failed, what
   *  was to follow is not done on top of it, and both are said. */
  const afterStep = async () => {
    if (!stepFailed || !session) return drain();
    const owed = owedNow();
    queue = [];
    if (owed) sessionPause(sentences([stepFailed, NOT_DONE + owed]));
  };

  /** Something said beside a briefing: do it (asking first where the setting
   *  says so) and come back to the item. `reread`: the item was cut off. */
  const aside = async (intent: Intent, reread = false): Promise<void> => {
    const s = session;
    try {
      await beside(intent, reread);
    } catch (e) {
      pass(e);
      // Saving beside the briefing failed: say why and stay on the item.
      if (!s || session !== s || stale()) throw e;
      sessionPause(message(e));
    }
  };
  const beside = async (intent: Intent, reread: boolean): Promise<void> => {
    const s = session;
    if (!s) return;
    const a = host();
    const policy = deps.prefs().policy;
    const ledger = deps.ledger.read();
    const back = (o: Outcome) => {
      const undoId = o.undo ? keep(o.undo) : undefined;
      // The briefing was closed meanwhile: what was saved is still shown.
      if (session !== s) return result(o.title, { detail: o.detail, undo: !!o.undo, undoId, report: true });
      const line = o.detail ? `${o.title}: ${o.detail}` : o.title;
      const item = reread && !s.state.ended ? s.brief.items[s.state.index]?.line : undefined;
      sessionPause(sentences([line, item]), true);
    };
    if (intent.kind === "capture") return back(await capture(intent.text));
    if (intent.kind === "task") {
      const go = async () => back(await capture(intent.text, intent.due));
      if (intent.caveat || needsConfirm(ledger, "task", 1, policy))
        return void ask(`${describe(intent, a.today())}?`, go, undefined, { note: intent.caveat }, { action: "task" });
      return go();
    }
    if (intent.kind === "add-to-note") {
      const go = async () => back(await addTo(intent.note, intent.text));
      if (needsConfirm(ledger, "open", intent.confidence, policy))
        return void ask(`Add “${intent.text}” to “${intent.note.title}”?`, go);
      return go();
    }
    if (intent.kind === "act" && intent.action === "focus") {
      const go = async () => back(await perform("focus", intent.item, undefined, "told"));
      if (needsConfirm(ledger, "focus", intent.confidence, policy)) return void ask(`${describe(intent, a.today())}?`, go);
      return go();
    }
    // Said so, never dropped in silence.
    sessionPause("I did not do the rest of that. Say it again on its own.");
  };

  const assisting = () => !!deps.prefs().assistant && !!deps.assistant?.available();
  /** Hand a request to the assistant, show what it is doing, and say what came of it. */
  const assist = async (said: string): Promise<void> => {
    const helper = deps.assistant!;
    heard = said;
    session = null;
    const steps: string[] = [];
    const working = (): AssistantView => ({ phase: "assistant", heard: said, steps: steps.slice(-4) });
    const mine = running as { gone?: boolean } | null;
    show(working());
    if (deps.prefs().speak) void deps.say("On it.");
    const talk = chat && now() - chat.at < SAME_TALK ? chat : null;
    const label = `Assistant: ${said}`;
    let got: Awaited<ReturnType<typeof helper.ask>>;
    try {
      got = await guard(
        mine,
        () =>
          helper.ask(said, {
            images: helper.attachments?.take() ?? [],
            session: talk?.session,
            today: host().today(),
            onStep: (text) => {
              steps.push(text);
              if (!stale() && view.phase === "assistant") show(working());
            },
          }),
        (landed) => landed.undo && late(label, landed.undo),
      );
    } catch (e) {
      pass(e);
      if (stale()) return;
      chat = null;
      return problem("The assistant could not do that", message(e), ["save-note"]);
    }
    const undoId = got.undo ? keep({ run: got.undo, label }) : undefined;
    chat = got.cancelled ? null : { session: got.session, at: now(), asking: !!got.question };
    // First sentence as the heading, the rest beneath it; all of it is said.
    const [head, ...rest] = (got.question ?? got.say).split(/(?<=[.!?])\s+/);
    const body = got.question ? got.say : rest.join(" ");
    result(got.cancelled ? "Stopped" : head, {
      detail: (got.question ? [...rest, body] : [body]).filter(Boolean).join(" ") || undefined,
      undo: !!undoId,
      undoId,
      tone: got.question ? "info" : "done",
      note: got.note,
      awaiting: !!got.question,
      keep: true,
      // Closed meanwhile: what it changed is still shown.
      report: got.changed.length > 0,
      spoken: got.cancelled ? "Stopped." : sentences([got.say, got.question]),
    });
  };

  /** `asked`: Cortex opened the microphone itself, for a reply. */
  const understand = async (raw: string, follow: ResultView | null = null) => {
    const a = host();
    const said = raw.trim();
    const waiting = pending;
    const s = session && !session.state.ended ? session : null;
    const read = await a.tasks().catch((e) => (pass(e), null));
    if (stale()) return;
    unread = !read;
    const tasks = read ?? [];
    const context = {
      today: a.today(),
      tasks,
      notes: a.notes(),
      canUndo: undos.length > 0,
      confirming: waiting?.kind === "confirm",
      asked: waiting?.kind === "confirm" ? waiting.does : undefined,
      offered: waiting?.kind === "choose" ? waiting.view.options.length : undefined,
      options: waiting?.kind === "choose" ? waiting.view.options.map((o) => o.label) : undefined,
      optionDates: waiting?.kind === "choose" ? waiting.dates : undefined,
      briefing: !!s && !waiting,
      last: s ? (s.brief.items[s.state.index]?.item ?? pointed()) : pointed(),
    };
    const intent = interpret(said, context);
    // The assistant asked something: whatever is said next is the answer,
    // except taking it all back or calling it off.
    if (assisting() && chat?.asking && !waiting && !s) {
      if (intent.kind === "cancel") return dismiss();
      if (intent.kind !== "undo" && intent.kind !== "empty" && intent.kind !== "nothing") return assist(said);
    }
    // Called by name, it gets the sentence whatever else it could have meant.
    if (assisting() && !waiting && !s && TO_ASSISTANT.test(said) && said.replace(TO_ASSISTANT, "").trim()) return assist(said.replace(TO_ASSISTANT, "").trim());
    // Without the task list nothing about a task can be known: an empty list
    // would turn "I paid the rent" into a note and a question into "no such
    // task". Answers, and a note said on purpose, do not need it.
    if (unread) {
      const needsTasks =
        ["no-match", "answer", "choose", "act", "many", "unsupported"].includes(intent.kind) ||
        (intent.kind === "capture" && !EXPLICIT_NOTE.test(said) && !waiting && /\b(?:done|paid|sent|finished|completed|snooze|due|overdue|task|tasks)\b/i.test(said));
      const sorry = "I couldn’t read your tasks just now.";
      // A question or a briefing stays where it is: nothing is dropped unseen.
      if (needsTasks && waiting) return askAgain(waiting, `${sorry} ${waiting.kind === "confirm" ? "Yes or no?" : "Which one?"}`);
      if (needsTasks && s) return sessionPause(`${sorry} ${sessionPrompt()}`);
      if (needsTasks) {
        heard = said;
        return problem("I couldn’t read your tasks just now", "Nothing was changed. Try again, or say “note …” to keep the words.", ["save-note"]);
      }
    }
    // A question asked inside a briefing: "next" or "stop" leaves it
    // unanswered, changes nothing, and moves the briefing as asked.
    if (waiting && s && !queue.length) {
      const move = interpret(said, { ...context, confirming: false, asked: undefined, offered: undefined, options: undefined, optionDates: undefined, briefing: true });
      if (move.kind === "session" && !move.then && ["next", "stop"].includes(move.command)) {
        settle();
        await sessionStep(move.command, move.until, undefined, true);
        return;
      }
    }
    // One rule while Cortex waits for something (a question, a briefing item,
    // a follow-up): only an answer or an explicit command counts. A stray
    // thought, or a task nobody asked to add, is said back, not filed.
    const stray =
      (!!waiting || !!s || !!follow) &&
      ((intent.kind === "capture" && !EXPLICIT_NOTE.test(said)) || (intent.kind === "task" && !!intent.implied));
    if (waiting) {
      if (intent.kind === "yes" && waiting.kind === "confirm") {
        // "Yes, and remind me to…": the yes first, then the rest.
        const then = intent.then;
        // What Fix would re-read is the new sentence, without the yes.
        const rest = said.replace(/^\s*\p{L}+[\s,.!]+(?:and\s+|also\s+|then\s+)?/iu, "") || said;
        return agree(
          waiting,
          "confirmed",
          then &&
            (async () => {
              if (stale()) return;
              if (session && !session.state.ended) return aside(then, true);
              heard = rest;
              return execute(then, rest);
            }),
          then && describe(then, a.today()),
        );
      }
      // "Say that again": the whole question, not just "yes or no?".
      if (intent.kind === "session" && intent.command === "repeat") {
        waiting.view = { ...waiting.view, note: undefined };
        if (!show(waiting.view)) return;
        armAnswer();
        return void converse(waiting.say ?? waiting.view.title);
      }
      // "Undo that" under a question takes the question back, not an older change.
      if (intent.kind === "no" || intent.kind === "undo") return decline(waiting);
      // "Never mind" drops everything on screen, and says what that leaves undone.
      if (intent.kind === "cancel") return dismiss();
      if (intent.kind === "pick" && waiting.kind === "choose" && intent.index < waiting.view.options.length) {
        settle();
        show({ phase: "thinking", heard: waiting.view.heard });
        await waiting.pick(intent.index);
        return drain();
      }
      if (["reprompt", "nothing", "empty", "yes", "pick", "session"].includes(intent.kind))
        return askAgain(
          waiting,
          intent.kind === "reprompt" ? intent.message : waiting.kind === "confirm" ? "Yes or no?" : "Which one?",
        );
      // Cortex asked and this is no command either: a misheard answer, not a
      // thought to file. Say what was heard and keep the question.
      if (stray)
        return askAgain(waiting, `I heard “${said}”. ${waiting.kind === "confirm" ? "Yes or no?" : "Which one?"}`);
      // Something the user asked for waits behind this question: answer it
      // first, so a new sentence cannot quietly cancel that.
      if (owedNow())
        return askAgain(waiting, `I heard “${said}”. First, ${waiting.kind === "confirm" ? "yes or no?" : "which one?"}`);
      // A new sentence: the question is dropped, unanswered and unchanged.
      drop();
    }
    if (s) {
      if (intent.kind === "session") {
        const then = intent.then;
        // "Done, and remind me to…": the answer first, then the rest. Queued
        // before the answer is carried out, so closing meanwhile reports it.
        const extra: Queued | undefined = then && { run: () => aside(then, true), label: describe(then, a.today()) };
        if (extra) queue.push(extra);
        stepFailed = "";
        // A word that was only a repaired mishearing is asked about, as anywhere else.
        await sessionStep(intent.command, intent.until, undefined, intent.guess ? "guess" : true);
        if (!extra || !queue.includes(extra)) return;
        return afterStep();
      }
      if (["reprompt", "nothing", "empty", "yes", "no", "pick"].includes(intent.kind))
        return sessionPause(intent.kind === "reprompt" ? intent.message : sessionPrompt());
      if (intent.kind === "undo") {
        const o = await undoLast();
        if (o.asked) return;
        return sessionPause(o.detail ? `${o.title}: ${o.detail}` : o.title, true);
      }
      if (intent.kind === "cancel") return dismiss();
      if (stray) return sessionPause(`I heard “${said}”. ${sessionPrompt()}`);
      // A question about the list is answered without leaving it.
      if (intent.kind === "answer") return sessionPause(sentences([intent.title, ...intent.lines]), true);
      if (intent.kind === "unsupported") return sessionPause(intent.message);
      // Said about the item being read, in a full sentence: still its answer.
      const current = s.brief.items[s.state.index]?.item;
      const about =
        intent.kind === "act"
          ? { action: intent.action, item: intent.item, until: intent.until, clear: intent.confidence >= CLEAR }
          : intent.kind === "choose" && intent.options.length === 1
            ? { action: intent.action, item: intent.options[0], until: intent.until, clear: false }
            : null;
      if (about && current && about.item.id === current.id && about.action !== "focus") {
        const { action, until } = about;
        if (about.clear) return sessionStep(action, until, undefined, true);
        // A guess, or said as a question: asked, and the briefing stays.
        const today = a.today();
        return ask(
          `${describe({ kind: "act", action, item: current, until, confidence: 0 }, today)}?`,
          () => sessionStep(action, until, current.id),
          action,
          {},
          { action, id: current.id },
        );
      }
      // A thought, a reminder asked for in so many words, a line for a note or
      // the focus: done beside the briefing, which then goes on.
      if (
        intent.kind === "capture" ||
        intent.kind === "task" ||
        intent.kind === "add-to-note" ||
        (intent.kind === "act" && intent.action === "focus" && current && intent.item.id === current.id)
      )
        return aside(intent);
    }
    // Anything else leaves the briefing behind.
    session = null;
    // After "keep listening" only a command counts: talk in the room is not a note.
    if (follow && (["nothing", "empty", "reprompt", "yes", "no", "pick", "session", "unsupported"].includes(intent.kind) ||
        stray))
      return settleFollowUp(follow);
    // With the assistant on, what is not one of Cortex's own commands is a
    // request for it: a question, research, something to record. A note said
    // on purpose ("note that…") is still just kept.
    if (assisting() && !follow && (deps.assistant?.attachments?.peek() || (intent.kind === "capture" && !EXPLICIT_NOTE.test(said)) || intent.kind === "unsupported")) return assist(said);
    heard = said;
    guarded = !!follow;
    justDid = follow?.undoId;
    try {
      return await execute(intent, said);
    } finally {
      guarded = false;
    }
  };

  // ── Listening ─────────────────────────────────────────────────────────────

  /** The microphone or the transcription failed. A question or a briefing
   *  that was waiting stays, with the reason; a briefing waits for a button
   *  rather than opening a microphone that just failed. */
  const keepWaiting = (why: string) => {
    if (pending) {
      pending.view = { ...pending.view, note: why };
      show(pending.view, true);
      armAnswer();
      return true;
    }
    const s = session;
    if (!s || s.state.ended) return false;
    s.note = why;
    s.quiet = true;
    s.reader++;
    show(sessionView(false), true);
    return true;
  };

  /** A host call that may never answer: give up after `ms`, saying so. */
  const within = <T,>(work: Promise<T>, ms: number, giveUp: () => void, why = "Cortex did not answer in time, so nothing was done with what you said. Try again."): Promise<T> =>
    new Promise<T>((done, fail) => {
      const t = timer.set(() => {
        giveUp();
        fail(new Error(why));
      }, ms);
      work.then(
        (v) => (timer.clear(t), done(v)),
        (e) => (timer.clear(t), fail(e)),
      );
    });

  async function stop() {
    if (starting) {
      // Released before the device opened: stop as soon as it has.
      stopWhenStarted = true;
      return;
    }
    const live = ear;
    if (!live) return;
    ear = null;
    quietMic();
    const dictate = dictating;
    const wasInvited = invited;
    const follow = followed;
    followed = null;
    if (away) deps.cue?.(false);
    let toss = () => {};
    const called = new Promise<"tossed">((done) => (toss = () => done("tossed")));
    const mine = (hearing = { follow, toss });
    const ran = await run(async () => {
      show({ phase: "thinking" });
      let got: Awaited<ReturnType<Ear["stop"]>>;
      let tossed = false;
      // Once called off, its deadline cancels nothing: by then the recorder
      // may be holding the next recording, which is not this one's to end.
      const words = within(live.stop(), HEARD_WITHIN, () => void (tossed || live.cancel()));
      // If it is called off, nobody waits for these any more.
      words.catch(() => {});
      try {
        const first = await Promise.race([words, called]);
        if (first === "tossed") {
          // Called off: the wait ends here, whatever the recorder goes on to do.
          tossed = true;
          live.cancel();
          got = { text: "", speech: false };
        } else got = first;
      } catch (e) {
        pass(e);
        if (hearing === mine) hearing = null;
        if (stale() || keepWaiting(message(e))) return;
        // What the follow-up microphone followed keeps its Undo.
        if (follow) return result(message(e), { tone: "problem", undo: follow.undo, undoId: follow.undoId });
        throw e;
      }
      if (hearing === mine) hearing = null;
      if (stale()) return;
      const said = tossed ? "" : got.text.trim();
      if (!got.speech || !said) {
        if (follow) return settleFollowUp(follow);
        // Silence after Cortex asked: a briefing moves on, a question waits.
        // A question waits for its answer, whatever else is going on.
        if (pending) {
          show(pending.view);
          return armAnswer();
        }
        // Calling an answer off is not a "next".
        if (session && !session.state.ended && wasInvited && !tossed) return sessionStep("next");
        if (session) return show(sessionView(false));
        if (tossed) return void show({ phase: "idle" });
        // Nothing was heard, so there are no words to show or to fix.
        heard = "";
        return problem("I didn’t hear anything", "Check the microphone, then try again.");
      }
      if (dictate) {
        heard = said;
        // The task list was not asked for here, so it was not found unreadable.
        unread = false;
        if (host().insert(said)) return show({ phase: "idle" });
        return finish(await capture(said));
      }
      show({ phase: "thinking", heard: said });
      await understand(said, follow);
    });
    if (!ran) live.cancel();
  }

  async function start(
    o: { dictate?: boolean; prompt?: string; handsFree?: boolean; invited?: boolean; after?: ResultView } = {},
  ) {
    if (ear || starting) return;
    // Nobody is answered over their own typing.
    if (o.invited && editing) return;
    if (busy) {
      // Asked for by the user while the last thing is still being carried out:
      // say so, never just do nothing.
      if (!o.invited && view.phase === "idle") show({ phase: "result", heard: "", title: "Still working on the last thing", detail: "Try again in a moment.", undo: false, tone: "info" }, true);
      return;
    }
    if (!o.invited) editing = false;
    const status = deps.status();
    if (!status.available) return problem("Voice isn’t available in this build of Cortex yet", undefined, undefined, true);
    if (status.ready === false) {
      return result("Voice needs a speech model", {
        detail: status.served
          ? "Download one in Settings → Voice on the computer that serves this vault."
          : "It is downloaded once and runs on this computer.",
        tone: "problem",
        actions: status.served ? [] : ["setup"],
        raw: true,
      });
    }
    starting = true;
    const attempt = ++attempts;
    stopWhenStarted = false;
    unclose();
    deps.hush();
    // Whatever was being read stops for the speaker.
    if (session) session.reader++;
    const token = turn;
    dictating = !!o.dictate;
    invited = !!o.invited;
    // Dictation is about the text field: whatever was waiting is withdrawn,
    // so nothing said later can answer a question that is no longer shown.
    if (o.dictate) {
      drop();
      session = null;
    }
    followed = o.after ?? null;
    try {
      // Opening may never answer (a permission prompt left open): it is given
      // up after a while, and a microphone that opens after that is closed.
      let gaveUp = false;
      const opening = deps.listen({
        handsFree: o.handsFree ?? deps.prefs().autoStop,
        onLevel: (level, seconds) => {
          if (ear !== live) return;
          levels = true;
          deps.level?.(level, seconds);
        },
        onFinished: () => ear === live && void stop(),
      });
      void opening.then(
        (opened) => gaveUp && opened.cancel(),
        () => {},
      );
      const live: Ear = await within(opening, OPEN_WITHIN, () => (gaveUp = true), "The microphone did not open. Check that Cortex is allowed to use it, then try again.");
      if (token !== turn || (o.invited && editing)) return live.cancel();
      ear = live;
      // A microphone must not stay open because its host never said it ended
      // (a stalled device, a suspended audio context): one that Cortex opened
      // is stopped if no sound level ever arrives, and any hands-free one
      // after its longest allowed length.
      levels = false;
      quietMic();
      if (o.invited) micTimers.push(timer.set(() => ear === live && !levels && void stop(), MIC_SILENT));
      if (o.handsFree ?? deps.prefs().autoStop) micTimers.push(timer.set(() => ear === live && void stop(), MIC_LONGEST));
      if (away) deps.cue?.(true);
      const over = pending?.view ?? (session && !o.dictate ? sessionView(false) : undefined) ?? o.after;
      show({ phase: "listening", dictating: !!o.dictate, prompt: o.prompt, over }, true);
    } catch (e) {
      pass(e);
      if (token !== turn) return;
      const why = message(e);
      const missing = /speech model/i.test(why);
      if (missing) deps.modelMissing?.();
      if (keepWaiting(why)) return;
      problem(why, undefined, missing && !status.served ? ["setup"] : undefined, true);
    } finally {
      // Closing gave this attempt up already; a newer one may be under way.
      if (attempt !== attempts) return;
      starting = false;
      if (stopWhenStarted) {
        stopWhenStarted = false;
        void stop();
      }
    }
  }

  // ── The spoken briefing ───────────────────────────────────────────────────

  function sessionView(speaking: boolean): BriefingView {
    const s = session!;
    // Undo takes back the newest change; when that is an answer given in this
    // briefing, the panel offers it on that item's own row.
    const top = undos[undos.length - 1]?.item;
    const answered = !!top && (s.state.done.includes(top) || s.state.snoozed.includes(top)) && s.brief.items.some((e) => e.item.id === top);
    return {
      phase: "briefing",
      brief: s.brief,
      index: s.state.index,
      done: s.state.done,
      snoozed: s.state.snoozed,
      speaking,
      ended: s.state.ended,
      note: s.note,
      undo: undos.length > 0,
      last: answered ? { id: top, label: s.said[top] ?? (s.state.done.includes(top) ? "Done" : "Snoozed") } : undefined,
    };
  }

  /** Read from the current item on. With "Answer out loud" Cortex stops after
   *  each item for a reply; without a voice the list waits for a button. */
  /** `first`: a word to say before the next item (what was just done). */
  async function readOn(first?: string) {
    const s = session;
    if (!s) return;
    const reader = ++s.reader;
    const alive = () => session === s && s.reader === reader;
    while (!s.state.ended) {
      const entry = s.brief.items[s.state.index];
      if (!entry) break;
      point(entry.item);
      show(sessionView(true), true);
      const said = await deps.say(speakable(sentences([first, entry.line])));
      first = undefined;
      if (!alive()) return;
      if (!said) {
        // No voice on this device: the list stays put and is worked by hand.
        s.quiet = true;
        return void show(sessionView(false), true);
      }
      if (deps.prefs().speak) {
        show(sessionView(false), true);
        await idle;
        if (alive()) void start({ handsFree: true, prompt: sessionPrompt(), invited: true });
        return;
      }
      s.state = step(s.state, "next", s.brief.items.length).session;
    }
    if (!alive()) return;
    s.state = { ...s.state, ended: true };
    show(sessionView(true), true);
    await deps.say(speakable(sentences([first, s.brief.outro])));
    if (alive()) show(sessionView(false), true);
  }

  /** Stay on the current item, with a word about why, and listen again if we talk. */
  /** `progress`: something was done, so this is not another failed reply. */
  function sessionPause(note?: string, progress = false) {
    const s = session;
    if (!s) return;
    s.note = note;
    s.strikes = progress ? 0 : s.strikes + 1;
    const reader = ++s.reader;
    show(sessionView(false));
    // A noisy room must not keep Cortex talking: after three it waits on screen.
    if (s.strikes > 3) return;
    void (async () => {
      const said = note ? await deps.say(speakable(note)) : false;
      await idle;
      if (session !== s || s.reader !== reader || !said || !deps.prefs().speak || s.state.ended) return;
      await start({ handsFree: true, prompt: sessionPrompt(), invited: true });
    })();
  }

  /** `id` names the item the user was looking at, which may no longer be current. */
  /** `spoken`: said rather than pressed; "guess" when the word was only a repaired mishearing. */
  async function sessionStep(command: SessionCommand, until?: string, id?: string, spoken: boolean | "guess" = false, approved = false): Promise<void> {
    const s = session;
    if (!s) return;
    s.reader++;
    deps.hush();
    ear?.cancel();
    ear = null;
    // Moving on withdraws any question about the item being left, and with
    // it whatever waited behind that question.
    if (pending) drop();
    // ...and that is said here, on the briefing, not later.
    s.note = missed.length ? NOT_DONE + missed.splice(0).join("; ") : undefined;
    s.strikes = 0;
    const a = host();
    const count = s.brief.items.length;
    const at = id ? s.brief.items.findIndex((e) => e.item.id === id) : s.state.index;
    if (at < 0) return;
    const from: Session = { ...s.state, index: at, ended: at >= count };
    const entry = s.brief.items[at];
    const next = step(from, command, count);
    const changes = next.effect === "finish-current" || next.effect === "snooze-current";
    // "Always ask me" holds here too: one heard word is not enough to change a task.
    // ...and a day months away is more likely misheard than meant.
    const far = next.effect === "snooze-current" && !!until && until > addDays(a.today(), 90);
    if (spoken && changes && entry && (deps.prefs().policy === "always-ask" || far || spoken === "guess")) {
      const today = a.today();
      const title =
        next.effect === "finish-current"
          ? `Mark “${entry.item.title}” done?`
          : `Snooze “${entry.item.title}” until ${sayDate(until ?? addDays(today, 1), today)}?`;
      return void ask(title, () => sessionStep(command, until, entry.item.id), undefined, {}, {
        action: next.effect === "finish-current" ? "done" : "snooze",
        id: entry.item.id,
      });
    }
    // What was just done is said before reading on: a misheard answer must
    // not change a task without a word.
    let said: string | undefined;
    try {
      if (next.effect === "finish-current" && entry) {
        if (from.done.includes(entry.item.id)) return sessionPause("Already done");
        const o = await perform("done", entry.item, undefined, "told", approved);
        if (o.needs) {
          if (session !== s) return;
          return void ask(o.title, () => sessionStep(command, until, entry.item.id, false, true), undefined, { note: entry.item.title }, { action: "done", id: entry.item.id });
        }
        // Kept, and shown, even if the panel was closed meanwhile: the task did change.
        const undoId = o.undo ? keep(o.undo) : undefined;
        if (session !== s) return result(o.title, { detail: o.detail, undo: !!o.undo, undoId, report: true });
        if (!o.undo) return sessionPause(o.title);
        next.session = { ...next.session, done: [...next.session.done, entry.item.id] };
        said = "Done";
        s.said[entry.item.id] = said;
      } else if (next.effect === "snooze-current" && entry) {
        const o = await perform("snooze", entry.item, until, "told");
        const undoId = o.undo ? keep(o.undo) : undefined;
        if (session !== s) return result(o.title, { detail: o.detail, undo: !!o.undo, undoId, report: true });
        next.session = { ...next.session, snoozed: [...next.session.snoozed, entry.item.id] };
        said = o.title;
        s.said[entry.item.id] = said;
      } else if (next.effect === "open-current" && entry) {
        session = null;
        a.open(entry.item.path);
        show({ phase: "idle" });
        return;
      }
    } catch (e) {
      pass(e);
      // The briefing goes on: only this item could not be changed.
      if (session !== s) return;
      s.state = from;
      stepFailed = message(e);
      return sessionPause(stepFailed);
    }
    s.state = next.session;
    if (s.state.ended) {
      const reader = ++s.reader;
      show(sessionView(true));
      // Read outside the work in hand: Undo and the microphone must answer
      // while the closing words are said, which is when a misheard "done" is caught.
      void (async () => {
        if (command !== "stop") await deps.say(speakable(sentences([said, s.brief.outro])));
        else if (said) await deps.say(speakable(said));
        if (session === s && s.reader === reader) show(sessionView(false), true);
      })();
      return;
    }
    void readOn(said);
  }

  async function startBriefing(scope: "today" | "overdue" | "week") {
    ear?.cancel();
    ear = null;
    drop();
    show({ phase: "thinking", heard });
    const brief = await host().brief(scope);
    if (stale()) return;
    const s: NonNullable<typeof session> = (session = { brief, state: startSession, reader: 0, quiet: false, strikes: 0, said: {} });
    if (missed.length) s.note = NOT_DONE + missed.splice(0).join("; ");
    const reader = ++s.reader;
    show(sessionView(true));
    void (async () => {
      await deps.say(speakable(brief.intro));
      if (session === s && s.reader === reader) void readOn();
    })();
  }

  // ── What the panel and the shortcuts call ─────────────────────────────────

  const interrupt = () => {
    deps.hush();
    ear?.cancel();
    ear = null;
  };

  return {
    view: () => view,
    /** For tests: the parts that must stay in step with the view. */
    inspect: () => ({ asking: !!pending, queued: queue.length, briefing: !!session && !session.state.ended, busy }),
    start,
    stop,
    toggle: (o?: { dictate?: boolean }) => (ear || starting ? void stop() : void start(o)),
    // Closing is not a judgement on the guess: only "no" and Undo count against trust.
    cancel: () => dismiss(),
    answer: (yes: boolean) => {
      const waiting = pending;
      if (waiting?.kind !== "confirm" || busy) return;
      interrupt();
      if (!yes) return void run(() => decline(waiting));
      void run(() => agree(waiting, "told"));
    },
    pick: (index: number) => {
      const waiting = pending;
      if (waiting?.kind !== "choose" || busy || index < 0 || index >= waiting.view.options.length) return;
      interrupt();
      settle();
      void run(async () => {
        show({ phase: "thinking", heard: waiting.view.heard });
        await waiting.pick(index);
        await drain();
      });
    },
    undo: () =>
      void run(async () => {
        interrupt();
        const o = await undoLast();
        if (o.asked) return;
        if (session) return sessionPause(o.detail ? `${o.title}: ${o.detail}` : o.title, true);
        result(o.title, { detail: o.detail, tone: o.tone ?? "info", undo: undos.length > 0 && !o.none, report: !o.none });
      }),
    saveHeard: () => {
      const said = pending?.view.heard ?? heard;
      if (!said) return;
      interrupt();
      drop();
      void run(async () => {
        heard = said;
        finish(await capture(said));
      });
    },
    /** The user fixed the transcript by hand: take back what was done, then read it again. */
    correct: (text: string) => {
      editing = false;
      void run(async () => {
        // The result being corrected may sit under a follow-up microphone.
        // ...or it may be a question the sentence stopped at, with part of it already done.
        const under = view.phase === "listening" ? view.over : view;
        const shown = under?.phase === "result" || under?.phase === "confirm" ? under : null;
        interrupt();
        followed = null;
        // Only the change that result made, and only while it is the latest.
        const reread = async () => {
          drop();
          show({ phase: "thinking", heard: text });
          await understand(text);
        };
        if (shown?.undoId && undos[undos.length - 1]?.id === shown.undoId) {
          // If the undo has a question first, the corrected sentence waits for its yes.
          const o = await undoLast(undefined, reread);
          if (o.asked) return;
          if (o.tone === "problem") return result(o.title, { detail: o.detail, tone: "problem" });
        }
        await reread();
      });
    },
    session: (command: SessionCommand, id?: string) => void run(() => sessionStep(command, undefined, id)),
    brief: (scope: "today" | "overdue" | "week" = "today") =>
      void run(async () => {
        heard = "";
        await startBriefing(scope);
      }),
    /** Open a note a result wrote. */
    open: (path: string) => host().open(path),
    /** The pointer or the keyboard is in the panel: a result does not close
     *  under it. Nothing else changes: speech and microphones carry on. */
    stay: () => {
      watched = true;
      unclose();
      unanswer();
      // A result that was closing waits, and says so.
      if (!editing && lingering && view === lingering) deps.closing?.(lingerFor(lingering), true);
    },
    /** ...and it has left: the result gets its time again, in full. */
    leave: () => {
      if (!watched) return;
      watched = false;
      if (!editing && lingering && view === lingering) linger(lingering);
      // A question gets its time to answer again, in full.
      if (!editing && pending) armAnswer();
    },
    /** Close the microphone and keep what it was open over: nothing that was
     *  said is used. A question waits again; a result or a briefing stays.
     *  With nothing under it, closing the microphone closes voice. */
    quiet: () => {
      // Already handed in and being turned into words: those words are not
      // used, and what the microphone was open over comes back at once, not
      // when the recorder has finished with them.
      if (!ear && hearing && (pending || hearing.follow || session)) return hearing.toss();
      const follow = followed;
      const under = pending?.view ?? follow ?? (session ? sessionView(false) : null);
      if (!ear || !under) return dismiss();
      quietMic();
      ear.cancel();
      ear = null;
      followed = null;
      stopWhenStarted = false;
      if (pending) {
        show(pending.view, true);
        return armAnswer();
      }
      if (follow) return settleFollowUp(follow);
      show(under, true);
    },
    /** The user is editing in the panel: do not close it under them. */
    hold: () => {
      editing = true;
      unclose();
      // The time to answer does not run while the words are being corrected.
      unanswer();
      // Nothing is read over someone typing...
      deps.hush();
      if (session) session.reader++;
      // ...and a microphone Cortex opened has nothing to add: it closes, and
      // what it was opened over stays where it is. One the user opened is theirs.
      if (starting && invited) stopWhenStarted = false;
      if (ear && invited) {
        const under = pending?.view ?? followed ?? (session ? sessionView(false) : null);
        quietMic();
        ear.cancel();
        ear = null;
        followed = null;
        if (under) show(under, true);
      }
    },
    /** The correction was given up: the question, if any, waits again. */
    release: () => {
      if (!editing) return;
      editing = false;
      if (pending) armAnswer();
      // Only a result that was already on its way to closing goes back to
      // it: one that stays until closed (a problem, an answer with a note)
      // still does.
      else if (lingering && view === lingering) linger(lingering);
    },
    /** A word from outside the window (`--voice start`, a compositor key). */
    trigger: (word: string) => {
      away = deps.background?.() ?? false;
      if (word === "start") void start();
      else if (word === "stop") void stop();
      else if (word === "cancel") dismiss();
      else if (word === "brief")
        void run(async () => {
          heard = "";
          await startBriefing("today");
        });
      else if (ear || starting) void stop();
      else void start();
    },
    focused: () => {
      away = false;
    },
    dispose: dismiss,
  };
}

export type Talk = ReturnType<typeof createTalk>;
