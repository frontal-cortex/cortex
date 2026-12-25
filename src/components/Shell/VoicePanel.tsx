// ── The voice panel ──────────────────────────────────────────────────────────
// A small card over the bottom of the window, never a modal: the page stays
// in view so a glance is enough to check what Cortex heard and did. Every
// state has a keyboard answer (Enter, Escape, a digit) and a spoken one.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Meter, Voice } from "../../hooks/useVoice";
import type { BriefingView, ChooseView, ConfirmView, ResultView } from "../../lib/voiceTalk";
import { keyMeaning } from "../../lib/voiceKeys";
import { VOICE_EXAMPLES } from "../../lib/voiceIntent";
import { shortcutFor } from "../../lib/keymap";
import { CheckIcon, CloseIcon } from "./icons";
import { MicIcon } from "./MicIcon";
import styles from "./VoicePanel.module.css";

function clock(seconds: number) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** What was heard, with a way to fix a misheard word by hand. */
function Heard({ text, onCorrect, edit }: { text: string; onCorrect?: (text: string) => void; edit: Editing }) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [text]);
  // While the user is typing here Cortex does not close the panel, talk, open
  // a microphone or count down an answer. Leaving (or losing the box to a
  // change of view) says so, so the next key is not taken as an answer.
  const typing = draft !== null;
  useEffect(() => {
    if (!typing) return;
    edit.begin();
    return edit.end;
  }, [typing, edit]);
  if (!text) return null;
  if (draft !== null)
    return (
      <form
        className={styles.fix}
        onSubmit={(e) => {
          e.preventDefault();
          const fixed = draft.trim();
          setDraft(null);
          if (fixed && fixed !== text) onCorrect?.(fixed);
        }}
      >
        <input
          autoFocus
          value={draft}
          aria-label="What you said"
          onChange={(e) => setDraft(e.target.value)}
          data-voice-fix
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setDraft(null);
            }
          }}
        />
        <button className="btn btn-secondary" type="submit">
          Use this
        </button>
      </form>
    );
  return (
    <p className={styles.heard}>
      <span>“{text}”</span>
      {onCorrect && (
        <button className={styles.link} onClick={() => setDraft(text)}>
          Fix
        </button>
      )}
    </p>
  );
}

/** The level ring and the clock, redrawn here alone as the microphone reports. */
function Level({ meter }: { meter: Meter }) {
  const now = useSyncExternalStore(meter.subscribe, meter.read);
  return (
    <>
      <span className={styles.mic} style={{ "--level": now.level } as React.CSSProperties}>
        <MicIcon size={18} />
      </span>
      <span className={styles.clock} aria-hidden>
        {clock(now.seconds)}
      </span>
    </>
  );
}

/** Told when a correction is being typed in the panel, and when it stops. */
type Editing = { begin: () => void; end: () => void };

function Question({ v, voice, answering, edit }: { v: ConfirmView | ChooseView; voice: Voice; answering: boolean; edit: Editing }) {
  return (
    <>
      <div className={styles.head}>
        <span className={styles.badge} data-tone="ask">
          ?
        </span>
        <div className={styles.text}>
          <strong>{v.title}</strong>
          {v.note && <span className={styles.detail}>{v.note}</span>}
        </div>
      </div>
      {v.phase === "confirm" && v.lines && (
        <ol className={styles.steps}>
          {v.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      )}
      <Heard text={v.heard} onCorrect={answering ? undefined : voice.correct} edit={edit} />
      {v.phase === "choose" && (
        <ol className={styles.options}>
          {v.options.map((o, i) => (
            <li key={i}>
              <button onClick={() => voice.pick(i)}>
                <span className={styles.number}>{i + 1}</span>
                <span className={styles.text}>
                  <span>{o.label}</span>
                  {o.detail && <span className={styles.muted}>{o.detail}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className={styles.actions}>
        {v.phase === "confirm" ? (
          <>
            <button className="btn btn-primary" onClick={() => voice.answer(true)} title="Y">
              Yes
            </button>
            <button className="btn btn-secondary" onClick={() => voice.answer(false)} title="N">
              No
            </button>
          </>
        ) : (
          <button className="btn btn-secondary" onClick={voice.saveHeard}>
            None — save as a note
          </button>
        )}
        {!answering && (
          <button className="btn btn-ghost" onClick={() => void voice.start()}>
            <MicIcon size={14} /> Answer
          </button>
        )}
      </div>
    </>
  );
}

function Briefing({ v, voice, answering }: { v: BriefingView; voice: Voice; answering: boolean }) {
  const current = v.ended ? undefined : v.brief.items[v.index];
  // Stopped early: what was not reached is still waiting.
  const left = v.brief.items.slice(v.index).filter(({ item }) => !v.done.includes(item.id) && !v.snoozed.includes(item.id)).length;
  return (
    <>
      <div className={styles.head}>
        <span className={styles.badge} data-tone="info">
          <MicIcon size={14} />
        </span>
        <div className={styles.text}>
          <strong>{v.brief.intro}</strong>
          {v.note && <span className={styles.detail}>{v.note}</span>}
        </div>
      </div>
      <ol className={styles.brief}>
        {v.brief.items.map(({ item, line }, i) => {
          const state = v.done.includes(item.id) ? "done" : v.snoozed.includes(item.id) ? "snoozed" : undefined;
          return (
            <li key={item.id} data-current={(!v.ended && i === v.index) || undefined} data-state={state} aria-current={!v.ended && i === v.index ? "step" : undefined}>
              <span>{line}</span>
              {state && <em>{state === "done" ? "Done" : "Snoozed"}</em>}
            </li>
          );
        })}
      </ol>
      {v.ended && <p className={styles.muted}>{left ? `Stopped. ${left} left for later.` : v.brief.outro}</p>}
      <div className={styles.actions}>
        {current ? (
          <>
            <button className="btn btn-secondary" onClick={() => voice.session("done", current.item.id)}>
              Done
            </button>
            <button className="btn btn-secondary" onClick={() => voice.session("snooze", current.item.id)}>
              Tomorrow
            </button>
            <button className="btn btn-secondary" onClick={() => voice.session("open", current.item.id)}>
              Open
            </button>
            <button className="btn btn-ghost" onClick={() => voice.session("next", current.item.id)}>
              Next
            </button>
            <button className="btn btn-ghost" onClick={() => voice.session("stop")}>
              Stop
            </button>
          </>
        ) : (
          <button className="btn btn-ghost" onClick={voice.cancel}>
            Close
          </button>
        )}
        {v.undo && (
          <button className="btn btn-ghost" onClick={voice.undo}>
            Undo
          </button>
        )}
        {current && !answering && (
          <button className="btn btn-ghost" onClick={() => void voice.start()}>
            <MicIcon size={14} /> Answer
          </button>
        )}
      </div>
    </>
  );
}

function Outcome({ v, voice, onSetup, answering, edit }: { v: ResultView; voice: Voice; onSetup: () => void; answering: boolean; edit: Editing }) {
  return (
    <>
      <div className={styles.head}>
        <span className={styles.badge} data-tone={v.tone}>
          {v.tone === "done" ? <CheckIcon size={14} /> : v.tone === "problem" ? "!" : <MicIcon size={14} />}
        </span>
        <div className={styles.text}>
          <strong>{v.title}</strong>
          {v.detail && v.detail !== v.heard && <span className={styles.detail}>{v.detail}</span>}
        </div>
      </div>
      {v.lines && (
        <ul className={styles.steps}>
          {v.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      <Heard text={v.heard} onCorrect={voice.correct} edit={edit} />
      {v.actions?.includes("examples") && (
        <ul className={styles.examples}>
          {VOICE_EXAMPLES.map((e) => (
            <li key={e}>“{e}”</li>
          ))}
          <li>“Undo”</li>
        </ul>
      )}
      <div className={styles.actions}>
        {v.undo && (
          <button className="btn btn-secondary" onClick={voice.undo} title="Undo (Z)">
            Undo
          </button>
        )}
        {v.note && (
          <button className="btn btn-primary" onClick={() => voice.open(v.note!)}>
            Open the note
          </button>
        )}
        {v.actions?.includes("save-note") && (
          <button className="btn btn-secondary" onClick={voice.saveHeard}>
            Save as a note
          </button>
        )}
        {v.actions?.includes("setup") && (
          <button className="btn btn-primary" onClick={onSetup}>
            Set up voice
          </button>
        )}
        {!answering && (
          <button className="btn btn-ghost" onClick={() => void voice.start()} title={shortcutFor("voice")}>
            <MicIcon size={14} /> {v.awaiting ? "Answer" : "Speak again"}
          </button>
        )}
        {!answering && <Attach voice={voice} />}
      </div>

    </>
  );
}

/** Add a picture for the assistant: the camera on a phone, a file elsewhere. */
function Attach({ voice }: { voice: Voice }) {
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState("");
  if (!voice.assistant) return null;
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setFailed("");
          voice.attach(file).catch((err) => setFailed(String(err).replace(/^Error:\s*/, "")));
        }}
      />
      <button className="btn btn-ghost" onClick={() => input.current?.click()} title="Attach a picture for the assistant">
        Add a picture
      </button>
      {failed && <span className={styles.detail}>{failed}</span>}
    </>
  );
}

/** Pictures that will go with the next request. */
function Attached({ voice }: { voice: Voice }) {
  if (!voice.attachments.length) return null;
  return (
    <ul className={styles.attached} aria-label="Pictures attached">
      {voice.attachments.map((path) => (
        <li key={path}>
          <span>{path.replace(/^assets\//, "")}</span>
          <button className={styles.link} onClick={() => voice.detach(path)} aria-label={`Remove ${path}`}>
            Remove
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What a screen reader is told: the outcome, not every tick of the clock. */
function announcement(v: Voice["view"]): string {
  switch (v.phase) {
    case "listening":
      return v.over?.phase === "result" ? "" : v.over ? "Listening for your answer." : v.dictating ? "Dictating." : "Listening.";
    case "result":
      return [v.title, v.detail, ...(v.lines ?? [])].filter(Boolean).join(". ");
    case "confirm":
      return [v.title, v.note, "Yes or no?"].filter(Boolean).join(" ");
    case "choose":
      return [v.title, ...v.options.map((o, i) => `${i + 1}: ${o.label}.`)].join(" ");
    case "briefing":
      return v.note ?? (v.ended ? v.brief.outro : (v.brief.items[v.index]?.line ?? v.brief.intro));
    case "assistant":
      return v.steps.length ? v.steps[v.steps.length - 1] : "The assistant is working on it.";
    default:
      return "";
  }
}

export function VoicePanel({ voice, onSetup }: { voice: Voice; onSetup: () => void }) {
  const v = voice.view;
  const root = useRef<HTMLDivElement>(null);
  const asking = v.phase === "confirm" || v.phase === "choose";
  const shown = useRef(0);
  // A correction being typed, and when a key last went into it (or it closed).
  const editing = useRef(false);
  const typed = useRef(0);
  const { hold, release } = voice;
  const edit = useMemo<Editing>(
    () => ({
      begin: () => {
        editing.current = true;
        typed.current = Date.now();
        hold();
      },
      end: () => {
        editing.current = false;
        typed.current = Date.now();
        release();
      },
    }),
    [hold, release],
  );
  // Whatever just appeared, a key already on its way was not meant for it.
  const stamp = v.phase === "result" ? `r:${v.title}:${v.undoId ?? ""}` : asking ? `q:${v.title}` : v.phase;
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
        sinceShown: Date.now() - shown.current,
        sinceTyped: Date.now() - typed.current,
      });
      if (!meaning) return;
      e.preventDefault();
      if (meaning.do === "cancel") {
        e.stopPropagation();
        voice.cancel();
      } else if (meaning.do === "stop") void voice.stop();
      else if (meaning.do === "answer") voice.answer(meaning.yes);
      else if (meaning.do === "pick") voice.pick(meaning.index);
      else if (meaning.do === "undo") voice.undo();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [v, voice]);

  if (v.phase === "idle") return <div className={styles.announce} role="status" aria-live="polite" />;

  const over = v.phase === "listening" ? v.over : undefined;

  return (
    <>
      <div className={styles.announce} role="status" aria-live="polite">
        {announcement(v)}
      </div>
      <div ref={root} className={styles.panel} data-phase={v.phase} role="region" aria-label="Voice" tabIndex={-1}>
        <button className={styles.close} onClick={voice.cancel} aria-label="Close voice" title="Close (Esc)">
          <CloseIcon size={14} />
        </button>

        {v.phase === "listening" && (
          <>
            <div className={styles.head}>
              <Level meter={voice.meter} />
              <div className={styles.text}>
                <strong>
                  {v.dictating ? "Dictating…" : over?.phase === "result" && !over.awaiting ? "Anything else?" : over ? "Listening for your answer…" : "Listening…"}
                </strong>
                <span className={styles.muted}>
                  {v.prompt ??
                    (v.dictating
                      ? "Your words go where the cursor is."
                      : over?.phase === "confirm"
                        ? "Say yes or no."
                        : over?.phase === "choose"
                          ? "Say which one, or its name."
                          : over?.phase === "result" && over.awaiting
                            ? "Say your answer."
                          : over?.phase === "result"
                            ? "Say a command, or nothing."
                          : voice.attachments.length
                            ? "Say what to do with the picture."
                            : voice.assistant
                              ? "Say a command, or ask for anything."
                              : "Say a thought, a task, a question or a command.")}
                </span>
              </div>
            </div>
            <div className={styles.actions}>
              <button className="btn btn-primary" onClick={() => void voice.stop()}>
                Done
              </button>
              <button className="btn btn-ghost" onClick={voice.cancel}>
                Cancel
              </button>
              {!over && !v.dictating && <Attach voice={voice} />}
            </div>
            <Attached voice={voice} />
            {over && <hr className={styles.rule} />}
            {over?.phase === "briefing" && <Briefing v={over} voice={voice} answering />}
            {over?.phase === "result" && <Outcome v={over} voice={voice} onSetup={onSetup} answering edit={edit} />}
            {(over?.phase === "confirm" || over?.phase === "choose") && <Question v={over} voice={voice} answering edit={edit} />}
          </>
        )}

        {v.phase === "thinking" && (
          <div className={styles.head}>
            <span className={styles.spinner} aria-hidden />
            <div className={styles.text}>
              <strong>{v.heard ? "Working on it…" : "Transcribing…"}</strong>
              {v.heard && <span className={styles.muted}>“{v.heard}”</span>}
            </div>
          </div>
        )}

        {v.phase === "assistant" && (
          <>
            <div className={styles.head}>
              <span className={styles.spinner} aria-hidden />
              <div className={styles.text}>
                <strong>Working on it…</strong>
                <span className={styles.muted}>“{v.heard}”</span>
              </div>
            </div>
            {v.steps.length > 0 && (
              <ul className={styles.steps}>
                {v.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ul>
            )}
            <div className={styles.actions}>
              <button className="btn btn-secondary" onClick={voice.cancel}>
                Stop
              </button>
            </div>
          </>
        )}

        {v.phase === "result" && <Outcome v={v} voice={voice} onSetup={onSetup} answering={false} edit={edit} />}
        {(v.phase === "confirm" || v.phase === "choose") && <Question v={v} voice={voice} answering={false} edit={edit} />}
        {v.phase === "briefing" && <Briefing v={v} voice={voice} answering={false} />}
      </div>
    </>
  );
}
