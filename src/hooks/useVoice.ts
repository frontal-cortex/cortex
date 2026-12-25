// The conversation lives in lib/voiceTalk, where it is tested without a
// window. This hook gives it the real microphone, the real voice, this
// device's preferences and trust record, and hands its view to React.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isDesktop, listen } from "../lib/transport";
import { capabilities } from "../lib/host";
import { hush, listenTo, say, voice } from "../lib/voiceHost";
import { createTalk, type VoiceActions, type VoiceView } from "../lib/voiceTalk";
import { emptyLedger, parseLedger, type Ledger } from "../lib/voiceTrust";
import { meter } from "../lib/voiceAudio";
import { useVoicePrefs } from "./useVoicePrefs";

export type { VoiceActions, VoiceView, Option } from "../lib/voiceTalk";

const TRUST_KEY = "cortex.voice.trust.v1";

function earcon(up: boolean) {
  try {
    const Ctx: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.setValueAtTime(up ? 520 : 660, ctx.currentTime);
    osc.frequency.linearRampToValueAtTime(up ? 780 : 440, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.08, ctx.currentTime + 0.02);
    gain.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
    osc.onended = () => void ctx.close();
  } catch {
    /* A cue is a nicety. */
  }
}

/** How loud the microphone is and for how long: read by the panel alone, so a
 *  level that changes twelve times a second does not redraw the whole app. */
export interface Meter {
  read: () => { level: number; seconds: number };
  subscribe: (changed: () => void) => () => void;
}

export function useVoice(actions: VoiceActions) {
  const act = useRef(actions);
  act.current = actions;
  const [prefs] = useVoicePrefs();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [view, setView] = useState<VoiceView>({ phase: "idle" });
  /** null while unknown, false when a model must be downloaded first. */
  const [ready, setReady] = useState<boolean | null>(null);
  /** False when this build (or the computer serving the vault) has no speech engine. */
  const [available, setAvailable] = useState(true);
  const status = useRef({ available: true, ready: null as boolean | null });
  status.current = { available, ready };

  const level = useMemo(() => {
    let now = { level: 0, seconds: 0 };
    const heard = new Set<() => void>();
    return {
      set: (next: { level: number; seconds: number }) => {
        now = next;
        heard.forEach((f) => f());
      },
      meter: {
        read: () => now,
        subscribe: (changed: () => void) => {
          heard.add(changed);
          return () => void heard.delete(changed);
        },
      } satisfies Meter,
    };
  }, []);

  const talk = useMemo(
    () =>
      createTalk({
        actions: () => act.current,
        prefs: () => prefsRef.current,
        listen: listenTo,
        say: (text) => say(text),
        hush,
        ledger: {
          read: (): Ledger => {
            try {
              return parseLedger(localStorage.getItem(TRUST_KEY));
            } catch {
              return emptyLedger;
            }
          },
          write: (next) => {
            try {
              localStorage.setItem(TRUST_KEY, JSON.stringify(next));
              window.dispatchEvent(new Event("cortex:voice-trust"));
            } catch {
              /* Trust then has to be earned again next time. */
            }
          },
        },
        view: (next) => {
          if (next.phase === "listening") level.set({ level: 0, seconds: 0 });
          setView(next);
        },
        level: (raw, seconds) => level.set({ level: meter(raw), seconds }),
        cue: earcon,
        background: () => !document.hasFocus(),
        status: () => ({ ...status.current, served: capabilities().served }),
        modelMissing: () => setReady(false),
      }),
    [level],
  );

  const refreshStatus = useCallback(() => {
    voice
      .status()
      .then((s) => {
        setAvailable(s.available);
        setReady(s.available && s.ready);
      })
      .catch(() => setReady(false));
  }, []);
  useEffect(() => {
    refreshStatus();
    // A reload can leave the last window's recording open on the desktop.
    if (isDesktop()) voice.listenCancel().catch(() => {});
    const off = listen("voice://download", (e) => {
      if (e.payload === null) refreshStatus();
    });
    return () => void off.then((f) => f());
  }, [refreshStatus]);

  // A compositor shortcut (`--voice`) reaches the running app here.
  useEffect(() => {
    const off = listen<string>("voice://trigger", (e) => talk.trigger(e.payload));
    window.addEventListener("focus", talk.focused);
    return () => {
      void off.then((f) => f());
      window.removeEventListener("focus", talk.focused);
    };
  }, [talk]);

  useEffect(() => () => talk.dispose(), [talk]);

  return useMemo(
    () => ({
      view,
      ready,
      available,
      meter: level.meter,
      refreshStatus,
      start: talk.start,
      stop: talk.stop,
      toggle: talk.toggle,
      cancel: talk.cancel,
      answer: talk.answer,
      pick: talk.pick,
      undo: talk.undo,
      saveHeard: talk.saveHeard,
      correct: talk.correct,
      session: talk.session,
      brief: talk.brief,
      hold: talk.hold,
      release: talk.release,
    }),
    [view, ready, available, level, refreshStatus, talk],
  );
}

export type Voice = ReturnType<typeof useVoice>;
