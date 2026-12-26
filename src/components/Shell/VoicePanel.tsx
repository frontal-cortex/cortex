// ── The voice panel ──────────────────────────────────────────────────────────
// A small card over the bottom of the window, never a modal: the page stays
// in view so a glance is enough to check what Cortex heard and did. Every
// state has a keyboard answer (Enter, Escape, a digit) and a spoken one.

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Meter, Voice } from "../../hooks/useVoice";
import type { AssistantView, BriefingView, ChooseView, ConfirmView, ResultView } from "../../lib/voiceTalk";
import { PRESS_GUARD, keyMeaning } from "../../lib/voiceKeys";
import { VOICE_EXAMPLES } from "../../lib/voiceIntent";
import { shortcutFor } from "../../lib/keymap";
import { CheckIcon, ClockIcon, CloseIcon, CommentIcon, DownloadIcon, ListIcon } from "./icons";
import { Kbd, Keys } from "./Kbd";
import { MicIcon } from "./MicIcon";
import styles from "./VoicePanel.module.css";

function clock(seconds: number) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;
function PencilIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden>
      <path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z" />
    </svg>
  );
}
/** The return key, drawn so it sits in the middle of its cap in every font. */
function ReturnIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} strokeWidth={2.2} role="img" aria-label="Enter">
      <path d="M19 5v9H6" />
      <path d="M10 10l-4 4 4 4" />
    </svg>
  );
}
function SpeakerIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden>
      <path d="M4 9.5h3l4.5-4v13L7 14.5H4z" />
      <path d="M15.5 9a4.2 4.2 0 0 1 0 6" />
      <path d="M18.3 6.5a8 8 0 0 1 0 11" />
    </svg>
  );
}
/** A microphone struck through: stop listening. Never an ✕, which closes the card. */
function MicOffIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden>
      <path d="M9 9v2a3 3 0 0 0 4.6 2.5M15 10.2V6a3 3 0 0 0-5.7-1.3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 10.6 5M18.5 11.5a6.4 6.4 0 0 1-.4 2.2" />
      <path d="M12 18v3M4 4l16 16" />
    </svg>
  );
}
function PictureIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden>
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="M5 17.5l4.5-4 3.5 3 2.5-2 3.5 3" />
    </svg>
  );
}

/** Told when a correction is being typed in the panel, and when it stops. */
type Editing = { begin: () => void; end: () => void; /** The card changed size by itself: move to it. */ moved: () => void; /** The whole transcript is open, or closed again. */ reading: (on: boolean) => void };
// Only the open microphone is a solid accent disc; every other mark is tonal,
// so the accent on a card is the live microphone and its one main button.
type Tone = "listening" | "busy" | "done" | "problem" | "ask" | "info" | "speaking";
type Over = ConfirmView | ChooseView | BriefingView | ResultView;

/** The one mark every state leads with, always the same size in the same
 *  place, so the card does not jump as it goes from hearing to answering.
 *  A microphone is drawn only while the microphone is open. */
function Orb({ tone, glyph, level, small }: { tone: Tone; glyph?: React.ReactNode; level?: number; small?: boolean }) {
  return (
    <span className={styles.orb} data-tone={tone} data-small={small || undefined} style={level === undefined ? undefined : ({ "--level": level } as React.CSSProperties)} aria-hidden>
      {glyph ??
        (tone === "done" ? (
          <CheckIcon size={small ? 12 : 15} />
        ) : tone === "problem" ? (
          "!"
        ) : tone === "ask" ? (
          "?"
        ) : tone === "busy" ? null : tone === "speaking" ? (
          <SpeakerIcon size={small ? 13 : 16} />
        ) : tone === "listening" ? (
          <MicIcon size={small ? 13 : 16} />
        ) : (
          <CommentIcon size={15} />
        ))}
    </span>
  );
}

/** Whether Escape would reach the panel from where the keyboard is now. */
const EscReaches = createContext(true);

function Close({ voice }: { voice: Voice }) {
  const esc = useContext(EscReaches);
  return (
    <button className={styles.close} onClick={voice.cancel} aria-label="Close voice" title={esc ? "Close (Esc)" : "Close"} data-free>
      <CloseIcon size={14} />
    </button>
  );
}

/** The top line of a card: its mark, what it says, and the way out. A card
 *  with a Cancel or Stop of its own is given no `voice`, and so no second
 *  way to do the same thing. */
function Head({ tone, glyph, title, sub, clip, meta, voice, level }: { tone: Tone; glyph?: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; clip?: boolean; meta?: React.ReactNode; voice?: Voice; level?: number }) {
  const long = typeof title === "string" && title.length > 56;
  return (
    <div className={styles.head}>
      <Orb tone={tone} glyph={glyph} level={level} />
      <div className={styles.text}>
        <strong data-long={long || undefined}>{title}</strong>
        {sub && (
          <span className={styles.sub} data-clip={clip || undefined}>
            {sub}
          </span>
        )}
      </div>
      {meta && <span className={styles.meta}>{meta}</span>}
      {voice && <Close voice={voice} />}
    </div>
  );
}

const BARS = 32;
/** A meter that has stayed under this for this many seconds has heard nothing. */
const UNHEARD_BELOW = 0.1;
const UNHEARD_AFTER = 4;
/** Level reports (one about every 80 ms) drawn as one bar: a bar is about a
 *  quarter of a second, so the row is the last eight seconds and moves at a
 *  pace that can be watched. A bar shows the loudest report in it so far. */
export const PER_BAR = 3;
/** The last few seconds of the microphone's level, as bars: proof that it is
 *  hearing you, and that it has gone quiet when you stop. `frozen` keeps what
 *  was drawn when the microphone closed. */
function useWave(meter: Meter, bars: number, frozen: boolean) {
  const now = useSyncExternalStore(meter.subscribe, meter.read);
  const past = useRef<number[]>([]);
  const last = useRef(now);
  const step = useRef(0);
  const reports = useRef(0);
  if (last.current !== now && !frozen) {
    last.current = now;
    if (reports.current++ % PER_BAR === 0) {
      step.current++;
      past.current = [...past.current, now.level].slice(-BARS);
    } else past.current = [...past.current.slice(0, -1), Math.max(past.current[past.current.length - 1] ?? 0, now.level)];
  }
  // Nothing above the room's own hum since this recording began: after a few
  // seconds that is worth saying, before the whole sentence is lost to it.
  const loud = useRef(false);
  const clock = useRef(0);
  if (now.seconds < clock.current) loud.current = false;
  clock.current = now.seconds;
  if (now.level > UNHEARD_BELOW) loud.current = true;
  const shown = past.current.slice(-bars);
  return { now, step: step.current, levels: [...Array(bars - shown.length).fill(0), ...shown] as number[], unheard: !frozen && !loud.current && now.seconds >= UNHEARD_AFTER };
}

/** Each bar is one moment and keeps its height: a new one comes in on the
 *  right and the row moves along by one, so the sound is seen to travel. */
function Wave({ levels, step, frozen, unheard }: { levels: number[]; step: number; frozen?: boolean; unheard?: boolean }) {
  return (
    <span className={styles.wave} data-frozen={frozen || undefined} data-unheard={unheard || undefined} style={{ "--bars": levels.length } as React.CSSProperties} aria-hidden>
      <span className={styles.bars} data-step={step % 2}>
        {levels.map((l, i) => (
          <i key={step - levels.length + i} style={{ "--h": Math.min(1, Math.sqrt(l) * 1.15).toFixed(3) } as React.CSSProperties} />
        ))}
      </span>
    </span>
  );
}

/** Buttons that go to rest keep the width they had. A resting button shows
 *  no key (the key no longer works), and its word sits in the middle of the
 *  same box: nothing beside it moves, and nothing comes back somewhere else.
 *  `always`: measure on every draw, where the buttons themselves may change. */
function useKeptWidths<T extends HTMLElement>(resting: boolean, always = false) {
  const ref = useRef<T>(null);
  const widths = useRef(new Map<HTMLElement, number>());
  useLayoutEffect(
    () => {
      const buttons = Array.from(ref.current?.querySelectorAll<HTMLElement>(".btn") ?? []);
      if (resting) {
        for (const b of buttons) {
          const w = widths.current.get(b);
          if (w) b.style.minWidth = `${w}px`;
        }
        return;
      }
      widths.current = new Map();
      for (const b of buttons) {
        b.style.minWidth = "";
        widths.current.set(b, b.offsetWidth);
      }
    },
    always ? undefined : [resting],
  );
  return ref;
}

type Hearing = Extract<Voice["view"], { phase: "listening" | "thinking" }>;
const busyTitle = (heard?: string) => (heard ? "Working on it" : "Transcribing");
const busySub = (heard?: string) => (heard ? `“${heard}”` : "Turning what you said into words.");

/** The last three words of a hint stay on one line, so a hint that wraps
 *  never leaves a word or two behind. */
const together = (hint: string) => hint.replace(/ (\S+) (\S+)$/, "\u00a0$1\u00a0$2");

/** Said in place of the hint when the meter has heard nothing for a while. */
const CANNOT_HEAR = together("I can’t hear anything yet. Check the microphone.");

function listeningHint(v: Hearing, voice: Voice): string {
  if (v.phase !== "listening") return "";
  const over = v.over;
  return together(
    v.prompt ??
      (v.dictating
        ? "Your words go where the cursor is."
        : over?.phase === "confirm"
          ? "Say yes or no."
          : over?.phase === "choose"
            ? "Say which one, or its name."
            : over?.phase === "briefing"
              ? "Done, snooze, open, next or stop."
              : over?.phase === "result" && over.awaiting
                ? "Say your answer."
                : over?.phase === "result"
                  ? "Say a command, or just wait."
                  : voice.attachments.length
                    ? "Say what to do with the picture."
                    : voice.assistant
                      ? "Say a command, or ask for anything."
                      : "Say a thought, a task, a question or a command."),
  );
}

/** The microphone on a card of its own, open and then being turned into
 *  words. One card for both: what was said stays drawn, the button that ended
 *  it stays where it was, and nothing moves under the pointer. */
function Mic({ v, voice }: { v: Hearing; voice: Voice }) {
  const busy = v.phase === "thinking";
  const { now, step, levels, unheard } = useWave(voice.meter, BARS, busy);
  // A card that starts out working (a correction being carried out) has no
  // recording to finish.
  const recorded = useRef(!busy).current;
  const row = useKeptWidths<HTMLDivElement>(busy);
  return (
    <>
      <Head
        tone={busy ? "busy" : "listening"}
        level={busy ? undefined : now.level}
        title={busy ? busyTitle(v.heard) : "Listening"}
        sub={busy ? busySub(v.heard) : unheard ? CANNOT_HEAR : listeningHint(v, voice)}
        clip={busy}
        meta={!busy && <span className={styles.clock}>{clock(now.seconds)}</span>}
      />
      {recorded && <Wave levels={levels} step={step} frozen={busy} unheard={unheard} />}
      <Attached voice={voice} />
      <div ref={row} className={styles.actions} data-row="mic">
        {recorded && (
          <button className="btn btn-primary" disabled={busy} onClick={() => void voice.stop()} title={`Stop listening and carry on with what you said (${shortcutFor("voice")})`}>
            Finish{" "}
            <Kbd className={`${styles.cap} ${styles.enter}`}>
              <ReturnIcon />
            </Kbd>
            {/* With the keyboard somewhere Enter would not reach from (a note
              being typed in), the shortcut that opened the microphone is the
              key that ends it: shown in Enter's place. */}
            <Keys combo={shortcutFor("voice")} className={`${styles.cap} ${styles.chord}`} />
          </button>
        )}
        <button className="btn btn-ghost" onClick={voice.cancel} data-free>
          Cancel <Kbd className={`${styles.cap} ${styles.esc}`}>Esc</Kbd>
        </button>
        <span className={styles.spacer} />
        {!busy && <Attach voice={voice} />}
      </div>
    </>
  );
}

/** Whether the band's own way out (and the first Escape) still has something
 *  to call off: an open microphone, or words not yet worked out. */
const bandCloses = (v: Voice["view"]) => v.phase === "listening" || (v.phase === "thinking" && !v.heard);

/** The microphone, open for an answer: a band across the top of the card,
 *  with what is being answered left where it was underneath. The band only
 *  ends the recording; the card below keeps its own way out. While the answer
 *  is turned into words the band goes quiet and stays. */
function Band({ v, voice, dictating }: { v: Hearing; voice: Voice; dictating?: boolean }) {
  const busy = v.phase === "thinking";
  const { now, step, levels, unheard } = useWave(voice.meter, 11, busy);
  const over = v.phase === "listening" ? v.over : undefined;
  // The follow-up microphone is meant to be left in silence ("or just wait"):
  // everywhere else, hearing nothing is worth saying.
  const deaf = unheard && !(over?.phase === "result" && !over.awaiting);
  const band = useKeptWidths<HTMLDivElement>(busy);
  // The room the band's buttons took while it listened is kept when they
  // change, so the meter and the words beside them stay where they were.
  const outs = useRef<HTMLSpanElement>(null);
  const room = useRef(0);
  useLayoutEffect(() => {
    const el = outs.current;
    if (!el) return;
    if (busy) el.style.minWidth = room.current ? `${room.current}px` : "";
    else {
      el.style.minWidth = "";
      room.current = el.offsetWidth;
    }
  }, [busy]);
  return (
    <div ref={band} className={styles.ear} data-busy={busy || undefined} data-alone={dictating || undefined}>
      <Orb tone={busy ? "busy" : "listening"} level={busy ? undefined : now.level} small />
      <div className={styles.text}>
        <strong>{busy ? busyTitle(v.heard) : dictating ? "Dictating" : over?.phase === "result" && !over.awaiting ? "Anything else?" : "Listening"}</strong>
        <span className={styles.sub} data-clip={busy || undefined}>
          {busy ? (
            v.heard ? (
              `“${v.heard}”`
            ) : (
              "One moment."
            )
          ) : dictating && deaf ? (
            CANNOT_HEAR
          ) : dictating ? (
            // The keyboard is in the note, where Enter is a new line: the
            // shortcut that began it ends it. A phone has no such key.
            <>
              <span className={`${styles.wide} ${styles.keyed}`}>
                Finish with <Keys combo={shortcutFor("dictate")} />
              </span>
              <span className={styles.narrow}>Typing at the cursor.</span>
            </>
          ) : deaf ? (
            CANNOT_HEAR
          ) : (
            listeningHint(v, voice)
          )}
        </span>
      </div>
      <Wave levels={levels} step={step} frozen={busy} unheard={deaf} />
      <span ref={outs} className={styles.outs}>
        {dictating ? (
          <>
            <button className="btn btn-primary" disabled={busy} onClick={() => void voice.stop()} title={`Stop and put the words in (${shortcutFor("dictate")})`}>
              {/* The keyboard is in the note, where Enter is a new line: no cap. */}
              Finish
            </button>
            {/* Nothing is under this band: its way out closes voice, so it is an ✕. */}
            <button className={styles.close} onClick={voice.cancel} aria-label="Cancel dictation" title="Cancel: nothing is written (Esc)" data-free>
              <CloseIcon size={14} />
            </button>
          </>
        ) : !busy ? (
          <>
            <button className="btn btn-secondary" onClick={() => void voice.stop()} title="Stop listening and carry on with what you said">
              Finish{" "}
              <Kbd className={`${styles.cap} ${styles.enter}`}>
                <ReturnIcon />
              </Kbd>
            </button>
            {/* Closes the microphone only: the card under it stays, unanswered,
              and keeps its own ✕. The first Esc is this, and says so. */}
            <button className={styles.close} onClick={voice.quiet} aria-label="Stop listening" title="Stop listening without answering (Esc)" data-keyed data-free>
              <MicOffIcon />
              <Kbd className={`${styles.cap} ${styles.esc}`}>Esc</Kbd>
            </button>
          </>
        ) : (
          // Handed in and being turned into words: one thing can still be
          // done, and it is said in a word. Once the words are being carried
          // out it is too late; the room is kept, so nothing in the band moves.
          bandCloses(v) && (
            <button className="btn btn-ghost" onClick={voice.quiet} title="Do not use what I said: the card stays, unanswered">
              Discard <Kbd className={`${styles.cap} ${styles.esc}`}>Esc</Kbd>
            </button>
          )
        )}
      </span>
    </div>
  );
}

/** Everything on a card under its head. At rest (inert, its controls dimmed)
 *  while an answer spoken over the card is turned into words. */
function Rest({ held, answering, children }: { held?: boolean; answering?: boolean; children: React.ReactNode }) {
  // While the microphone is open over the card a button may lose a key hint
  // (Enter then means "I have finished speaking"): it keeps its width, so
  // Yes and No are where they were when the microphone closes again.
  const rest = useKeptWidths<HTMLDivElement>(!!held || !!answering, true);
  return (
    <div ref={rest} className={styles.rest} inert={held || undefined}>
      {children}
    </div>
  );
}

/** Past this many characters what was heard is shown three lines at a time. */
const LONG_HEARD = 180;

/** What was heard, with a way to fix a misheard word by hand. One quiet line
 *  under the outcome: the outcome is the news, this is the receipt. */
function Heard({ text, onCorrect, edit, strong, redo }: { text: string; onCorrect?: (text: string) => void; edit: Editing; strong?: boolean; redo?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    setDraft(null);
    setWhole(false);
  }, [text]);
  // A transcript opened to be read is someone reading: the card does not
  // close under it (a tap on a phone leaves no pointer behind to say so).
  useEffect(() => {
    if (!whole) return;
    edit.reading(true);
    return () => edit.reading(false);
  }, [whole, edit]);
  // While the user is typing here Cortex does not close the panel, talk, open
  // a microphone or count down an answer. Leaving (or losing the box to a
  // change of view) says so, so the next key is not taken as an answer.
  const typing = draft !== null;
  useEffect(() => {
    if (!typing) return;
    edit.begin();
    return edit.end;
  }, [typing, edit]);
  // The box grows with the sentence, and opens with the caret at its end.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [draft]);
  useEffect(() => {
    if (typing) box.current?.setSelectionRange(box.current.value.length, box.current.value.length);
  }, [typing]);
  if (!text) return null;
  if (draft !== null)
    return (
      <form
        className={styles.fix}
        onSubmit={(e) => {
          e.preventDefault();
          const fixed = draft.replace(/\s+/g, " ").trim();
          setDraft(null);
          if (fixed && fixed !== text) onCorrect?.(fixed);
        }}
      >
        <label className={styles.field}>
          <span className={styles.said}>Heard</span>
          <textarea
            ref={box}
            autoFocus
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            data-voice-fix
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDraft(null);
              } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </label>
        <div className={styles.actions}>
          <button className="btn btn-primary" type="submit" title={redo ? "Take back what was done and carry out this sentence instead" : "Carry on with this sentence instead"}>
            {redo ? "Redo with this" : "Use this"}{" "}
            <Kbd className={`${styles.cap} ${styles.own}`}>
              <ReturnIcon />
            </Kbd>
          </button>
          <button className="btn btn-ghost" type="button" onClick={() => setDraft(null)}>
            Cancel <Kbd className={`${styles.cap} ${styles.own}`}>Esc</Kbd>
          </button>
        </div>
      </form>
    );
  const fix = onCorrect && (
    <button className={styles.mend} onClick={() => setDraft(text)} title="Correct a word Cortex misheard" data-voice-fix-open>
      <PencilIcon size={11} />
      Fix
    </button>
  );
  // The sentence is the target, not only the small word after it: a press
  // anywhere on what was heard opens it for correcting. Fix stays the button
  // the keyboard and a screen reader find.
  // Dragging across the words to copy them ends in a click too: not that.
  const press = onCorrect ? { "data-fixable": "", onClick: () => (window.getSelection()?.isCollapsed ?? true) && setDraft(text), title: "Correct a word Cortex misheard" } : {};
  // A long thought is a receipt too, not the card: three lines of it, with
  // the rest a press away, so the outcome and its actions stay in view.
  if (text.length > LONG_HEARD)
    return (
      <div className={styles.heard} data-strong={strong || undefined}>
        <p className={styles.clamp} data-whole={whole || undefined}>
          <span className={styles.said}>Heard</span>{" "}
          <span className={styles.quote} {...press}>
            “{text}”
          </span>
        </p>
        <p className={styles.more}>
          <button
            className={styles.mend}
            onClick={() => {
              setWhole((w) => !w);
              edit.moved();
            }}
            aria-expanded={whole}
          >
            {whole ? "Show less" : "Show all"}
          </button>
          {fix}
        </p>
      </div>
    );
  // Fix stays on the line with the last words, so it never wraps off alone
  // (or with one word for company) or drifts from the sentence it corrects.
  const words = text.split(" ");
  const two = words.length > 2 && words[words.length - 1].length + words[words.length - 2].length <= 20;
  const tail = words.splice(two ? -2 : -1).join(" ");
  const lead = words.join(" ");
  return (
    <p className={styles.heard} data-strong={strong || undefined}>
      <span className={styles.said}>Heard</span>{" "}
      <span className={styles.quote} {...press}>
        “{lead}
        {lead && " "}
        <span className={styles.tail}>
          {tail}”{fix}
        </span>
      </span>
    </p>
  );
}

/** Open the microphone from a card that is waiting. `lead` is for a card
 *  where speaking is the one thing left to do. */
function Speak({ voice, label, short, lead, enter, gone }: { voice: Voice; label: string; short?: string; lead?: "primary" | "secondary"; enter?: boolean; /** The microphone is open: its place is kept, undrawn. */ gone?: boolean }) {
  return (
    <button
      className={`btn ${lead ? `btn-${lead}` : "btn-ghost"}`}
      onClick={() => void voice.start()}
      title={`Open the microphone (${shortcutFor("voice")})`}
      data-lead={enter && !gone ? "" : undefined}
      style={gone ? { visibility: "hidden" } : undefined}
      aria-hidden={gone || undefined}
      tabIndex={gone ? -1 : undefined}
    >
      <MicIcon size={14} />{" "}
      {short ? (
        <>
          <span className={styles.wide}>{label}</span>
          <span className={styles.narrow}>{short}</span>
        </>
      ) : (
        label
      )}
      {enter && (
        <Kbd className={`${styles.cap} ${styles.enter}`}>
          <ReturnIcon />
        </Kbd>
      )}
    </button>
  );
}

function Question({ v, voice, answering, held, edit }: { v: ConfirmView | ChooseView; voice: Voice; answering: boolean; held: boolean; edit: Editing }) {
  // Every card reads in one order: what Cortex says (the title, and a plan
  // that is part of the question), what it heard, then the ways to answer.
  return (
    <>
      <Head tone="ask" title={v.title} sub={v.note} voice={voice} />
      <Rest held={held} answering={answering}>
        {v.phase === "confirm" && v.lines && (
          <ol className={styles.steps} data-kind="plan">
            {v.lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        )}
        {v.phase === "choose" && <Heard text={v.heard} onCorrect={answering ? undefined : voice.correct} edit={edit} />}
        {v.phase === "choose" && (
          <ol className={styles.options}>
            {v.options.map((o, i) => (
              <li key={i}>
                <button onClick={() => voice.pick(i)}>
                  <Kbd hint={false} className={styles.number}>
                    {i + 1}
                  </Kbd>
                  <span className={styles.text}>
                    <span>{o.label}</span>
                    {o.detail && <span className={styles.sub}>{o.detail}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
        {v.phase === "confirm" && <Heard text={v.heard} onCorrect={answering ? undefined : voice.correct} edit={edit} />}
        <div className={styles.actions} data-row={v.phase === "confirm" ? "confirm" : undefined}>
          {v.phase === "confirm" ? (
            <>
              {/* One key each, Y beside N. Enter is a yes too, except while it
                means "I have finished speaking": said in the tooltip. */}
              <button className="btn btn-primary" onClick={() => voice.answer(true)} title={answering ? "Yes (Y)" : "Yes (Y or Enter)"}>
                Yes <Kbd className={styles.cap}>Y</Kbd>
              </button>
              <button className="btn btn-secondary" onClick={() => voice.answer(false)}>
                No <Kbd className={styles.cap}>N</Kbd>
              </button>
            </>
          ) : (
            <button className="btn btn-secondary" onClick={voice.saveHeard} title="None of these: keep what you said as a note">
              Save as a note instead
            </button>
          )}
          <span className={styles.spacer} />
          {/* Its place is kept while the microphone is open: on a phone Yes
            and No share the row with it, and would grow into where it was. */}
          <Speak voice={voice} label="Answer by voice" short="Speak" gone={answering} />
        </div>
      </Rest>
    </>
  );
}

/** How many items a briefing that was stopped early never reached. */
const unreached = (v: BriefingView) => v.brief.items.slice(v.index).filter(({ item }) => !v.done.includes(item.id) && !v.snoozed.includes(item.id)).length;
/** How a briefing closed, as it is shown and as it is announced. */
const briefingClose = (v: BriefingView) => (unreached(v) ? `Stopped. ${unreached(v)} left for later.` : v.brief.outro);

function Briefing({ v, voice, answering, held }: { v: BriefingView; voice: Voice; answering: boolean; held: boolean }) {
  const current = v.ended ? undefined : v.brief.items[v.index];
  const total = v.brief.items.length;
  const reading = !!current && v.speaking;
  // The tick is for a list that was dealt with; one with items skipped or
  // left keeps the list mark.
  const stopped = v.ended && v.brief.items.some(({ item }) => !v.done.includes(item.id) && !v.snoozed.includes(item.id));
  // A long list scrolls inside the card; the item in hand is kept in view.
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.querySelector("[data-current]")?.scrollIntoView({ block: "nearest" });
  }, [v.index]);
  return (
    <>
      <Head
        tone={reading ? "speaking" : v.ended && !stopped ? "done" : "info"}
        glyph={reading || (v.ended && !stopped) ? undefined : <ListIcon size={15} />}
        title={v.ended ? briefingClose(v) : v.brief.intro}
        meta={current && <span className={styles.clock}>{`${v.index + 1} of ${total}`}</span>}
        voice={voice}
      />
      <Rest held={held} answering={answering}>
        <ol ref={list} className={styles.brief}>
          {v.brief.items.map(({ item, line }, i) => {
            const state = v.done.includes(item.id) ? "done" : v.snoozed.includes(item.id) ? "snoozed" : undefined;
            const here = !v.ended && i === v.index;
            // The answer Undo would take back says so on its own row, under the item.
            const mine = v.undo && v.last?.id === item.id;
            return (
              <li key={item.id} data-current={here || undefined} data-state={state} aria-current={here ? "step" : undefined}>
                <span className={styles.mark} aria-hidden>
                  {state === "done" ? <CheckIcon size={13} /> : state === "snoozed" ? <ClockIcon size={13} /> : <i />}
                </span>
                <span className={styles.line}>
                  <span className={styles.what}>{line}</span>
                  {/* A word from Cortex about this item (why nothing changed,
                    what a side request did): said where the eye already is. */}
                  {here && v.note && (
                    <span className={styles.receipt} data-note>
                      {v.note}
                      {v.undo && !v.last && (
                        <button className={styles.mend} onClick={voice.undo} title="Take that back">
                          Undo
                        </button>
                      )}
                    </span>
                  )}
                  {mine && (
                    <span className={styles.receipt}>
                      {v.last!.label}
                      <button className={styles.mend} onClick={voice.undo} title="Take that back">
                        Undo
                      </button>
                      <Kbd className={styles.cap}>Z</Kbd>
                    </span>
                  )}
                </span>
                {mine ? null : state ? <em>{state === "done" ? "Done" : "Snoozed"}</em> : here ? <em data-live>{reading ? "Reading" : "Your turn"}</em> : v.ended && <em>{i < v.index ? "Skipped" : "Left"}</em>}
              </li>
            );
          })}
        </ol>
        {/* With no item in hand (the briefing has ended) it goes under the list. */}
        {v.note && !current && (
          <p className={styles.heard}>
            {v.note}
            {v.undo && !v.last && (
              <button className={styles.mend} onClick={voice.undo} title="Take that back">
                Undo
              </button>
            )}
          </p>
        )}
        {current ? (
          <>
            <div className={styles.actions} data-row="answers">
              <button className="btn btn-primary" onClick={() => voice.session("done", current.item.id)}>
                Mark done <Kbd className={styles.cap}>D</Kbd>
              </button>
              <button className="btn btn-secondary" onClick={() => voice.session("snooze", current.item.id)} title="Until tomorrow">
                Snooze <Kbd className={styles.cap}>S</Kbd>
              </button>
              <button className="btn btn-secondary" onClick={() => voice.session("open", current.item.id)}>
                Open <Kbd className={styles.cap}>O</Kbd>
              </button>
              <button className="btn btn-secondary" onClick={() => voice.session("next", current.item.id)} data-free>
                Next <Kbd className={styles.cap}>N</Kbd>
              </button>
            </div>
            <div className={styles.actions} data-row="session">
              <button className="btn btn-ghost" onClick={() => voice.session("stop")} title="Stop here and see what is left" data-free>
                End briefing <Kbd className={styles.cap}>E</Kbd>
              </button>
              {v.index > 0 && (
                <button className="btn btn-ghost" onClick={() => voice.session("back", current.item.id)} title="Go back to the item before this one" data-free>
                  Back <Kbd className={styles.cap}>B</Kbd>
                </button>
              )}
              {v.undo && !v.last && !v.note && (
                <button className="btn btn-ghost" onClick={voice.undo}>
                  Undo
                </button>
              )}
              <span className={styles.spacer} />
              {!answering && <Speak voice={voice} label="Answer by voice" short="Speak" />}
            </div>
          </>
        ) : (
          <div className={styles.actions}>
            {v.undo && !v.last && !v.note && (
              <button className="btn btn-secondary" onClick={voice.undo}>
                Undo the last change
              </button>
            )}
          </div>
        )}
      </Rest>
    </>
  );
}

/** Words only, for telling whether one line repeats another. */
const said = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function Outcome({ v, voice, onSetup, answering, held, edit }: { v: ResultView; voice: Voice; onSetup: () => void; answering: boolean; held: boolean; edit: Editing }) {
  const setup = !!v.actions?.includes("setup");
  const examples = !!v.actions?.includes("examples");
  const save = !!v.actions?.includes("save-note");
  // When speaking is the way on, it leads the row and takes Enter. Keeping
  // the words as a note is offered beside it and never takes Enter: a key
  // pressed by reflex on a card about a failure must not write anything.
  const alone = !v.note && !setup && !v.undo;
  const lead = v.awaiting || (alone && !save && v.tone === "problem") ? "primary" : alone ? "secondary" : undefined;
  // While the microphone is open a leading Speak keeps its place beside the
  // buttons that follow it, so they do not slide into where it was.
  const beside = !!v.note || v.undo || save;
  const speak = !setup && (!answering || (!!lead && beside)) && (
    <Speak voice={voice} lead={lead} enter={!!lead} gone={answering} label={v.awaiting ? "Answer" : examples ? "Speak" : v.tone === "problem" && !v.heard ? "Try again" : "Speak again"} />
  );
  // The card's main button answers to Enter, and says so.
  const enter = !answering && (
    <Kbd className={`${styles.cap} ${styles.enter}`}>
      <ReturnIcon />
    </Kbd>
  );
  return (
    <>
      <Head tone={v.awaiting ? "ask" : v.tone} glyph={setup ? <DownloadIcon size={15} /> : undefined} title={v.title} sub={v.detail && !said(v.heard).includes(said(v.detail)) ? v.detail : undefined} voice={voice} />
      <Rest held={held} answering={answering}>
        {v.lines && (
          <ul className={styles.steps} data-kind={v.tone === "done" ? "did" : undefined}>
            {v.lines.map((line, i) => (
              <li key={i}>
                {v.tone === "done" && <CheckIcon size={13} />}
                {line}
              </li>
            ))}
          </ul>
        )}
        {examples && (
          <ul className={styles.examples}>
            {[...VOICE_EXAMPLES.slice(0, 5), "Undo"].map((e) => (
              <li key={e}>“{e}”</li>
            ))}
          </ul>
        )}
        <Heard text={v.heard} onCorrect={answering ? undefined : voice.correct} edit={edit} strong={v.tone === "problem"} redo={v.undoId !== undefined} />
        {!answering && <Attached voice={voice} />}
        <div className={styles.actions}>
          {lead && speak}
          {v.note && (
            <button className={`btn ${lead ? "btn-secondary" : "btn-primary"}`} onClick={() => voice.open(v.note!)} data-lead={lead ? undefined : ""}>
              Open the note {!lead && enter}
            </button>
          )}
          {setup && (
            <button className="btn btn-primary" onClick={onSetup} data-lead="">
              Set up voice {enter}
            </button>
          )}
          {v.undo && (
            <button className="btn btn-secondary" onClick={voice.undo}>
              Undo {(!answering || !v.awaiting) && <Kbd className={styles.cap}>Z</Kbd>}
            </button>
          )}
          {save && (
            <button className="btn btn-secondary" onClick={voice.saveHeard}>
              Save as a note
            </button>
          )}
          <span className={styles.spacer} />
          {!answering && v.awaiting && <Attach voice={voice} />}
          {!lead && speak}
        </div>
      </Rest>
    </>
  );
}

/** The assistant at work: what was asked, how long it has been, and its trail. */
function Assisting({ v, voice }: { v: AssistantView; voice: Voice }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const began = Date.now();
    const tick = setInterval(() => setSeconds((Date.now() - began) / 1000), 1000);
    return () => clearInterval(tick);
  }, []);
  return (
    <>
      <Head tone="busy" title="Asking the assistant" sub={`“${v.heard}”`} meta={<span className={styles.clock}>{clock(seconds)}</span>} />
      {v.steps.length > 0 && (
        <ul className={styles.steps} data-kind="trail">
          {v.steps.map((step, i) => {
            const now = i === v.steps.length - 1;
            return (
              <li key={i} data-now={now || undefined}>
                {!now && <CheckIcon size={13} />}
                {now ? step : step.replace(/[….\s]+$/, "")}
              </li>
            );
          })}
        </ul>
      )}
      <div className={styles.actions}>
        <button className="btn btn-secondary" onClick={voice.cancel} data-free>
          Stop <Kbd className={`${styles.cap} ${styles.esc}`}>Esc</Kbd>
        </button>
      </div>
    </>
  );
}

/** Add a picture for the assistant. A phone offers its camera and its
 *  library: the picture is often one already taken. */
function Attach({ voice, compact }: { voice: Voice; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState("");
  if (!voice.assistant) return null;
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setFailed("");
          voice.attach(file).catch((err) => setFailed(String(err).replace(/^Error:\s*/, "")));
        }}
      />
      {failed && <span className={styles.failed}>{failed}</span>}
      <button className={`btn btn-ghost ${compact ? "btn-icon" : ""}`} onClick={() => input.current?.click()} title="Add a picture for the assistant" aria-label={compact ? "Add a picture" : undefined}>
        <PictureIcon size={compact ? 15 : 14} />
        {!compact && (voice.attachments.length ? " Add another" : " Add a picture")}
      </button>
    </>
  );
}

/** A long file name keeps both ends: the start says what, the end says which. */
const middle = (name: string) => (name.length > 24 ? `${name.slice(0, 11)}…${name.slice(-10)}` : name);

/** Pictures that will go with the next request, each shown so the right one
 *  can be told from the wrong one. */
function Attached({ voice }: { voice: Voice }) {
  if (!voice.attachments.length) return null;
  return (
    <ul className={styles.attached} aria-label="Pictures attached">
      {voice.attachments.map((path) => (
        <li key={path}>
          {voice.thumbs?.[path] ? <img src={voice.thumbs[path]} alt="" /> : <PictureIcon size={13} />}
          <span title={path}>{middle(path.replace(/^assets\//, ""))}</span>
          <button onClick={() => voice.detach(path)} aria-label={`Remove ${path}`} title="Remove">
            <CloseIcon size={11} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What a screen reader is told: the outcome, not every tick of the clock. */
function announcement(v: Voice["view"], closing = false): string {
  switch (v.phase) {
    case "listening":
      return v.over?.phase === "result" ? "" : v.over ? "Listening for your answer." : v.dictating ? "Dictating." : "Listening.";
    case "result":
      return [v.title, v.detail, ...(v.lines ?? [])].filter(Boolean).join(". ");
    case "confirm":
      return [v.title, v.note, "Yes or no?", closing && "This question closes in ten seconds."].filter(Boolean).join(" ");
    case "choose":
      return [v.title, ...v.options.map((o, i) => `${i + 1}: ${o.label}.`), closing && "This question closes in ten seconds."].filter(Boolean).join(" ");
    case "briefing":
      return v.note ?? (v.ended ? briefingClose(v) : (v.brief.items[v.index]?.line ?? v.brief.intro));
    case "assistant":
      return v.steps.length ? v.steps[v.steps.length - 1] : "The assistant is working on it.";
    default:
      return "";
  }
}

/** How long a move takes here, in milliseconds: 0 when motion is switched
 *  off in the app or asked to be reduced by the system. */
function motion(el: Element): number {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return 0;
  const slow = getComputedStyle(el).getPropertyValue("--motion-slow").trim();
  return (slow.endsWith("ms") ? parseFloat(slow) : parseFloat(slow) * 1000) || 0;
}

/** What is on screen, as a name: a new one is a new thing to answer. */
function stampOf(v: Voice["view"]): string {
  return v.phase === "result" ? `r:${v.title}:${v.undoId ?? ""}` : v.phase === "confirm" || v.phase === "choose" ? `q:${v.title}` : v.phase;
}

export function VoicePanel({ voice, onSetup }: { voice: Voice; onSetup: () => void }) {
  const v = voice.view;
  const root = useRef<HTMLDivElement>(null);
  const asking = v.phase === "confirm" || v.phase === "choose";
  const shown = useRef(0);
  // What the microphone was open over stays on screen while the answer is
  // turned into words, so the card does not collapse and grow back.
  const held = useRef<Over | undefined>(undefined);
  if (v.phase === "listening") held.current = v.over;
  else if (v.phase !== "thinking") held.current = undefined;
  // Dictation is a band of its own, small, so it does not sit on the note
  // being dictated into; it stays one while the words are worked out.
  const dictated = useRef(false);
  if (v.phase === "listening") dictated.current = v.dictating;
  else if (v.phase !== "thinking") dictated.current = false;
  // A correction being typed, and when a key last went into it (or it closed).
  const editing = useRef(false);
  const [fixing, setFixing] = useState(false);
  const typed = useRef(0);
  const { hold, release } = voice;
  /** What to do once the correction box has gone (set below, where the card's attention is kept). */
  const closed = useRef(() => {});
  const attending = useRef((_: { reading: boolean }) => {});
  const [, redraw] = useState(0);
  const edit = useMemo<Editing>(
    () => ({
      moved: () => redraw((n) => n + 1),
      reading: (on) => attending.current({ reading: on }),
      begin: () => {
        editing.current = true;
        setFixing(true);
        typed.current = Date.now();
        hold();
      },
      end: () => {
        editing.current = false;
        setFixing(false);
        typed.current = Date.now();
        release();
        setTimeout(() => closed.current(), 0);
      },
    }),
    [hold, release],
  );
  // A key hint is shown only while its key would reach the panel from where
  // the keyboard is: the same rule keyMeaning applies when the key arrives.
  const [reach, setReach] = useState({ letters: true, enter: true, esc: true });
  // ...and a card first drawn while a key would not reach is drawn without
  // that hint, not with a hole where it would be: its buttons are whole for
  // as long as the card is up. A hint that goes later keeps its place.
  const [born, setBorn] = useState({ letters: true, enter: true, esc: true });
  const open = v.phase !== "idle";
  const listening = v.phase === "listening";
  const reachNow = () => {
    const at = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const nowhere = !at || at === document.body || at === document.documentElement;
    const inside = !!at && !!root.current?.contains(at);
    const typing = !!at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName));
    const control = !!at && at !== root.current && !!at.closest("button, a, [role=button], [role=menuitem], summary");
    const dialog = !!at?.closest("[role=dialog], [aria-modal=true]");
    const letters = !typing && (inside || nowhere);
    return { letters, enter: letters && !control, esc: listening || inside || !(typing || dialog) };
  };
  const under = v.phase === "listening" ? v.over : v.phase === "thinking" ? held.current : undefined;
  const drawn = under ?? (v.phase === "result" || v.phase === "confirm" || v.phase === "choose" || v.phase === "briefing" ? v : undefined);
  /** The card on screen, by name: the same one while a microphone opens and closes over it. */
  const card = drawn ? (drawn.phase === "briefing" ? "briefing" : stampOf(drawn)) : v.phase === "listening" || v.phase === "thinking" ? "mic" : v.phase;
  useLayoutEffect(() => {
    if (!open) return;
    // A card that is answered with keys takes the keyboard as it is drawn,
    // unless someone is typing: otherwise it would sit on whatever button
    // opened it, where no letter reaches.
    if (drawn && drawn.phase !== "result") {
      const on = document.activeElement;
      const typing = on instanceof HTMLElement && (on.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(on.tagName));
      if (!typing && !root.current?.contains(on)) root.current?.focus({ preventScroll: true });
    }
    // A focused button that its own answer removed sends no blur in WebKit or
    // Firefox: without this the card would go on thinking it is being used,
    // and a result drawn after it would never close by itself.
    if (at.current.within && !root.current?.contains(document.activeElement)) attend({ within: false });
    const now = reachNow();
    setReach((r) => (r.letters === now.letters && r.enter === now.enter && r.esc === now.esc ? r : now));
    setBorn((b) => (b.letters === now.letters && b.enter === now.enter && b.esc === now.esc ? b : now));
  }, [open, card]);
  useEffect(() => {
    if (!open) return;
    const look = () => {
      const now = reachNow();
      setReach((r) => (r.letters === now.letters && r.enter === now.enter && r.esc === now.esc ? r : now));
      // A key that comes to reach a card drawn without its hint gets the hint:
      // a working key is worth more than a button that never changes.
      setBorn((b) => ((b.letters || !now.letters) && (b.enter || !now.enter) && (b.esc || !now.esc) ? b : { letters: b.letters || now.letters, enter: b.enter || now.enter, esc: b.esc || now.esc }));
    };
    look();
    const later = () => setTimeout(look, 0);
    document.addEventListener("focusin", look);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", look);
      document.removeEventListener("focusout", later);
    };
  }, [open, listening, stampOf(v)]);
  // Whatever just appeared, a key already on its way was not meant for it.
  // A briefing counts each item as new: a second press of D is not for the next one.
  const read = v.phase === "briefing" ? v : v.phase === "listening" && v.over?.phase === "briefing" ? v.over : undefined;
  const stamp = read ? `${v.phase}:${read.index}` : stampOf(v);
  useEffect(() => {
    shown.current = Date.now();
  }, [stamp]);

  // A question takes the keyboard only from someone who is not typing: the
  // panel never pulls focus out of a note, and a key already on its way when
  // the question appears is not an answer.
  useEffect(() => {
    if (!asking) return;
    shown.current = Date.now();
    const at = document.activeElement;
    const typing = at instanceof HTMLElement && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName));
    if (!typing) root.current?.focus({ preventScroll: true });
  }, [asking]);

  useEffect(() => {
    if (v.phase === "idle") return;
    const onKey = (e: KeyboardEvent) => {
      const at = e.target instanceof HTMLElement ? e.target : null;
      const fix = !!at?.hasAttribute("data-voice-fix");
      if (fix) typed.current = Date.now();
      const meaning = keyMeaning(v, {
        key: e.key,
        repeat: e.repeat,
        modified: e.ctrlKey || e.metaKey || e.altKey,
        target: {
          fix,
          inside: !!at && !!root.current?.contains(at),
          typing: !!at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)),
          control: !!at?.closest("button, a, [role=button], [role=menuitem], summary"),
          dialog: !!at?.closest("[role=dialog], [aria-modal=true]"),
          nowhere: !at || at === document.body || at === document.documentElement,
        },
        editing: editing.current,
        held: !!held.current,
        lead: !!root.current?.querySelector("[data-lead]:not(:disabled)"),
        sinceShown: Date.now() - shown.current,
        sinceTyped: Date.now() - typed.current,
      });
      if (!meaning) return;
      e.preventDefault();
      if (meaning.do === "cancel") {
        e.stopPropagation();
        voice.cancel();
      } else if (meaning.do === "quiet") {
        e.stopPropagation();
        voice.quiet();
      } else if (meaning.do === "lead") root.current?.querySelector<HTMLElement>("[data-lead]:not(:disabled)")?.click();
      else if (meaning.do === "stop") void voice.stop();
      else if (meaning.do === "answer") voice.answer(meaning.yes);
      else if (meaning.do === "pick") voice.pick(meaning.index);
      else if (meaning.do === "undo") voice.undo();
      else if (meaning.do === "session") {
        const b = v.phase === "listening" ? v.over : v;
        const item = b?.phase === "briefing" ? b.brief.items[b.index]?.item : undefined;
        if (meaning.command === "stop") voice.session("stop");
        else if (item) voice.session(meaning.command, item.id);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [v, voice]);

  const over = v.phase === "listening" ? v.over : v.phase === "thinking" ? held.current : undefined;
  // The card being answered, or the card on its own: drawn once, in one place,
  // so opening and closing the microphone over it changes nothing in it.
  const body = over ?? (v.phase === "result" || v.phase === "confirm" || v.phase === "choose" || v.phase === "briefing" ? v : undefined);
  const answering = !!over;
  const resting = answering && v.phase === "thinking";
  // A press already on its way when the card changed was aimed at what was
  // there before: Finish turning into something else, a Cancel becoming a Yes.
  // The same pause the keys get; the way out is never held back.
  // A result does not close under someone who is at it: the pointer over the
  // card, or the keyboard on one of its controls.
  const at = useRef({ over: false, within: false, reading: false });
  const { stay, leave } = voice;
  const attend = (change: Partial<{ over: boolean; within: boolean; reading: boolean }>) => {
    Object.assign(at.current, change);
    const here = at.current.over || at.current.within || at.current.reading;
    if (here) stay();
    else leave();
  };
  // The correction box takes the keyboard with it when it goes, and a field
  // that is removed never says it lost focus: the keyboard goes back to the
  // card, and the card stops counting the box as someone being at it.
  attending.current = attend;
  closed.current = () => {
    const el = root.current;
    if (!el) return;
    const on = document.activeElement;
    if (!on || on === document.body || !on.isConnected) el.focus({ preventScroll: true });
    const now = document.activeElement;
    attend({ within: !!now && now !== el && el.contains(now) });
  };
  useEffect(() => {
    if (open) return;
    at.current = { over: false, within: false, reading: false };
    leave();
  }, [open, leave]);
  // A press leaves the keyboard on the button that was pressed, where the
  // next letter would not be an answer: hand it back to the card.
  const settleFocus = (e: React.MouseEvent) => {
    if (!e.detail) return;
    setTimeout(() => {
      const on = document.activeElement;
      if (on instanceof HTMLButtonElement && root.current?.contains(on)) root.current.focus({ preventScroll: true });
    }, 0);
  };
  // The card moves to its new height instead of jumping to it. This runs on
  // every draw, a move may still be under way when it does, and while one is
  // the card's measured height is the move's, not its own: so the move is
  // taken off before measuring, and carried on from where it had got to.
  const size = useRef(0);
  const moving = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    const was = moving.current?.playState === "running" ? moving.current : null;
    moving.current = null;
    if (!el) {
      was?.cancel();
      size.current = 0;
      return;
    }
    const seen = was ? el.getBoundingClientRect().height : size.current;
    const left = was ? Math.max(0, Number(was.effect?.getComputedTiming().duration ?? 0) - Number(was.currentTime ?? 0)) : 0;
    was?.cancel();
    const prev = size.current;
    const next = el.offsetHeight;
    size.current = next;
    if (!seen || Math.abs(seen - next) < 2 || !el.animate) return;
    const whole = motion(el);
    if (!whole) return;
    // The same destination as before: the move in hand finishes in the time
    // it had left. A new one: a new move, from where the card is now.
    const ms = was && Math.abs(prev - next) < 2 ? left : whole;
    if (!ms) return;
    moving.current = el.animate(
      [
        { height: `${seen}px`, boxSizing: "border-box", overflow: "hidden" },
        { height: `${next}px`, boxSizing: "border-box", overflow: "hidden" },
      ],
      { duration: ms, easing: was ? "linear" : "ease-out" },
    );
  });
  // A part of the card that changed size without the card being drawn again
  // (a message beside a button) is noticed here, so the next move starts from
  // the height that is on screen and not from one remembered before it.
  useEffect(() => {
    const el = root.current;
    if (!open || !el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      if (moving.current?.playState !== "running") size.current = el.offsetHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);
  const guard = (e: React.MouseEvent) => {
    const button = e.target instanceof Element ? e.target.closest("button") : null;
    if (!button || button.hasAttribute("data-free") || Date.now() - shown.current >= PRESS_GUARD) return;
    e.preventDefault();
    e.stopPropagation();
    // Seen and set aside: the button says so, so the press is not a mystery.
    if (button.animate && motion(button)) button.animate([{ transform: "none" }, { transform: "translateX(-2px)" }, { transform: "translateX(2px)" }, { transform: "none" }], { duration: 140 });
  };

  // Below every hook: the panel stays mounted while voice is closed, and so
  // does the line a screen reader listens to (one made anew is not read out).
  if (v.phase === "idle")
    return (
      <EscReaches.Provider value={true}>
        <div className={styles.announce} role="status" aria-live="polite" />
      </EscReaches.Provider>
    );
  // A card that will close by itself shows how long it has left. While
  // someone is at it the count has stopped and will start over: the line is
  // drawn whole and still.
  const fuse = !fixing && (v.phase === "result" || asking) ? voice.closing : null;

  return (
    <EscReaches.Provider value={reach.esc && !fixing && !(over && bandCloses(v))}>
      <div className={styles.announce} role="status" aria-live="polite">
        {announcement(v, !!voice.closing && !voice.closing.paused && asking)}
      </div>
      <div
        ref={root}
        className={styles.panel}
        data-phase={v.phase}
        data-answering={over ? "" : undefined}
        data-letters={!born.letters ? "none" : reach.letters && !fixing ? undefined : "off"}
        data-enter={!born.enter ? "none" : reach.enter && !fixing ? undefined : "off"}
        data-esc={!born.esc ? "none" : reach.esc && !fixing ? undefined : "off"}
        data-fixing={fixing || undefined}
        role="region"
        aria-label="Voice"
        tabIndex={-1}
        onClickCapture={guard}
        onClick={settleFocus}
        onPointerEnter={() => attend({ over: true })}
        onPointerLeave={() => attend({ over: false })}
        onFocus={(e) => attend({ within: e.target !== e.currentTarget })}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && attend({ within: false })}
      >
        {(v.phase === "listening" || v.phase === "thinking") && !over && !dictated.current && <Mic v={v} voice={voice} />}
        {(v.phase === "listening" || v.phase === "thinking") && (over || dictated.current) && <Band v={v} voice={voice} dictating={!over && dictated.current} />}
        {v.phase === "assistant" && <Assisting v={v} voice={voice} />}
        {body && (
          <div key={body.phase === "briefing" ? "briefing" : stampOf(body)} className={styles.body}>
            {body.phase === "briefing" ? (
              <Briefing v={body} voice={voice} answering={answering} held={resting} />
            ) : body.phase === "result" ? (
              <Outcome v={body} voice={voice} onSetup={onSetup} answering={answering} held={resting} edit={edit} />
            ) : (
              <Question v={body} voice={voice} answering={answering} held={resting} edit={edit} />
            )}
          </div>
        )}
        {/* A result that will close by itself shows how long it has left;
          the line stops (and the count starts over) while someone is at it. */}
        {fuse &&
          (fuse.paused ? (
            <span className={styles.fuse} data-paused aria-hidden>
              <i />
            </span>
          ) : (
            <span key={fuse.count} className={styles.fuse} style={{ "--ms": `${fuse.ms}ms`, "--ticks": Math.round(fuse.ms / 1000) } as React.CSSProperties} aria-hidden>
              <i />
            </span>
          ))}
      </div>
    </EscReaches.Provider>
  );
}
