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
import { assistant } from "../lib/voiceAssistant";
import { commands } from "../lib/commands";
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

/** A picture for the assistant, small enough to send: at most 1600 px on its
 *  long side, as JPEG. Returns base64 without the data-URL prefix. */
async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((done, fail) => {
      img.onload = () => done();
      img.onerror = () => fail(new Error("That picture could not be read."));
      img.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85).split(",")[1] ?? "";
  } finally {
    URL.revokeObjectURL(url);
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
  /** A result counting down to closing by itself: for how long, and which count this is. */
  const [closing, setClosing] = useState<{ ms: number; count: number; paused: boolean } | null>(null);
  const counts = useRef(0);
  /** null while unknown, false when a model must be downloaded first. */
  const [ready, setReady] = useState<boolean | null>(null);
  /** False when this build (or the computer serving the vault) has no speech engine. */
  const [available, setAvailable] = useState(true);
  const status = useRef({ available: true, ready: null as boolean | null });
  status.current = { available, ready };
  /** Whether the computer holding the vault has the assistant (Claude Code) installed. */
  const [assistantAvailable, setAssistantAvailable] = useState(false);
  const helper = useRef(false);
  helper.current = assistantAvailable;
  /** Pictures waiting to go with the next request: vault paths under assets/. */
  const [attachments, setAttachments] = useState<string[]>([]);
  const attached = useRef<string[]>([]);
  attached.current = attachments;
  /** A small picture of each, by path, so the panel can show which is which. */
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  /** Every picture address made here and not yet given back. */
  const owned = useRef(new Set<string>());
  useEffect(() => {
    // One that has gone (sent, or removed) gives its picture back.
    setThumbs((all) => {
      const gone = Object.keys(all).filter((path) => !attachments.includes(path));
      if (!gone.length) return all;
      const kept = { ...all };
      for (const path of gone) {
        URL.revokeObjectURL(kept[path]);
        owned.current.delete(kept[path]);
        delete kept[path];
      }
      return kept;
    });
  }, [attachments]);
  // Switching vaults takes this hook away with pictures still attached: they
  // are given back too, and one that arrives afterwards is never made.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      for (const picture of owned.current) URL.revokeObjectURL(picture);
      owned.current.clear();
    };
  }, []);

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
        closing: (ms, paused) => setClosing((was) => (ms ? { ms, count: ++counts.current, paused: !!paused } : was && null)),
        level: (raw, seconds) => level.set({ level: meter(raw), seconds }),
        cue: earcon,
        background: () => !document.hasFocus(),
        status: () => ({ ...status.current, served: capabilities().served }),
        modelMissing: () => setReady(false),
        assistant: {
          available: () => helper.current,
          // The model chosen in Settings → Voice, read when the request is made.
          ask: (text, o) => assistant.ask(text, { ...o, model: prefsRef.current.model }),
          cancel: () => assistant.cancel(),
          attachments: {
            peek: () => attached.current.length,
            take: () => {
              const all = attached.current;
              attached.current = [];
              setAttachments([]);
              return all;
            },
          },
        },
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
    assistant
      .status()
      .then((s) => setAssistantAvailable(s.available))
      .catch(() => setAssistantAvailable(false));
  }, []);

  /** Attach a picture for the assistant, then listen for what to do with it. */
  const attach = useCallback(
    async (file: File) => {
      const path = await commands.saveAsset(file.name.replace(/\.[^.]+$/, "") + ".jpg", await shrink(file));
      if (gone.current) return;
      const picture = URL.createObjectURL(file);
      owned.current.add(picture);
      setThumbs((all) => ({ ...all, [path]: picture }));
      setAttachments((all) => [...all, path].slice(-6));
      attached.current = [...attached.current, path].slice(-6);
      if (talk.view().phase === "idle" || talk.view().phase === "result") void talk.start();
    },
    [talk],
  );
  const detach = useCallback((path: string) => setAttachments((all) => all.filter((p) => p !== path)), []);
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
      stay: talk.stay,
      leave: talk.leave,
      quiet: talk.quiet,
      closing,
      open: talk.open,
      assistant: assistantAvailable && prefs.assistant,
      assistantAvailable,
      attachments,
      thumbs,
      attach,
      detach,
    }),
    [view, closing, ready, available, level, refreshStatus, talk, assistantAvailable, prefs.assistant, attachments, thumbs, attach, detach],
  );
}

export type Voice = ReturnType<typeof useVoice>;
