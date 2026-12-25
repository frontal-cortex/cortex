// ── Voice: the microphone and the speaking voice, whichever host this is ─────
// The desktop app records natively and transcribes in its own process. A
// served phone records in the browser and posts the samples to the user's own
// machine for transcription. Either way no audio is stored, and none leaves
// the user's devices.

import { invoke, isDesktop, listen, type UnlistenFn } from "./transport";
import { encodePcm16, endpoint, resample, rms, SAMPLE_RATE } from "./voiceAudio";

export interface VoiceModel {
  id: string;
  label: string;
  detail: string;
  language: string;
  size: number;
  installed: boolean;
}
export interface VoiceStatus {
  /** This build has a speech engine at all. */
  available: boolean;
  models: VoiceModel[];
  model: string;
  language: string;
  /** A model is installed and chosen: voice can be used now. */
  ready: boolean;
  downloading: { id: string; done: number; total: number } | null;
  maxSeconds: number;
}
export interface Transcript {
  text: string;
  seconds: number;
  speech: boolean;
}
export interface Listening {
  /** Stop and transcribe. */
  stop: () => Promise<Transcript>;
  /** Stop and throw the recording away. */
  cancel: () => void;
}
export interface ListenOptions {
  /** Stop by itself when the speaker pauses. */
  handsFree: boolean;
  onLevel: (level: number, seconds: number) => void;
  /** The speaker paused (hands-free) or the time limit was reached. */
  onFinished: () => void;
}

export const voice = {
  status: () => invoke<VoiceStatus>("voice_status"),
  install: (model: string) => invoke<VoiceStatus>("voice_install", { model }),
  cancelInstall: () => invoke<VoiceStatus>("voice_cancel_install"),
  remove: (model: string) => invoke<VoiceStatus>("voice_remove", { model }),
  configure: (model: string, language: string) =>
    invoke<VoiceStatus>("voice_configure", { model, language }),
  transcribe: (audio: string) => invoke<Transcript>("voice_transcribe", { audio }),
  retractCapture: (capture: Record<string, unknown>) => invoke<string>("retract_capture", capture),
  listenStart: (handsFree: boolean) => invoke<void>("voice_listen_start", { handsFree }),
  listenStop: () => invoke<Transcript>("voice_listen_stop"),
  listenCancel: () => invoke<void>("voice_listen_cancel"),
  speechStatus: () =>
    invoke<{ engine: string | null; hint: string; trigger: string | null; tiling: boolean }>(
      "voice_speech_status",
    ),
  speakNative: (text: string) => invoke<boolean>("voice_speak", { text }),
  speakStop: () => invoke<void>("voice_speak_stop"),
};

/** Whether this browser can record at all: a secure page with a microphone API. */
export function canRecord(): boolean {
  return isDesktop() || (typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia);
}

export async function listenTo(options: ListenOptions): Promise<Listening> {
  return isDesktop() ? listenNative(options) : listenBrowser(options);
}

async function listenNative(o: ListenOptions): Promise<Listening> {
  const offs: Promise<UnlistenFn>[] = [
    listen<{ level: number; seconds: number }>("voice://level", (e) =>
      o.onLevel(e.payload.level, e.payload.seconds),
    ),
    listen("voice://finished", () => o.onFinished()),
  ];
  const release = () => offs.forEach((off) => void off.then((f) => f()));
  try {
    await voice.listenStart(o.handsFree);
  } catch (e) {
    release();
    throw e;
  }
  return {
    stop: async () => {
      release();
      return voice.listenStop();
    },
    cancel: () => {
      release();
      void voice.listenCancel();
    },
  };
}

function micError(e: unknown): Error {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return new Error("Microphone access is blocked. Allow it for this site in your browser settings.");
  if (name === "NotFoundError") return new Error("No microphone found.");
  return new Error("The microphone could not be opened.");
}

async function listenBrowser(o: ListenOptions): Promise<Listening> {
  if (!canRecord())
    throw new Error("This browser cannot record here. Open Cortex over HTTPS to use voice.");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (e) {
    throw micError(e);
  }
  const Ctx: typeof AudioContext =
    window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  // iOS starts a context suspended until a gesture; this call is inside one.
  await ctx.resume().catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  // A script processor rather than a worklet: no extra file to load, and it
  // is the one recorder every phone browser still supports.
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const blocks: Float32Array[] = [];
  const limit = 300 * ctx.sampleRate;
  const end = endpoint();
  let total = 0;
  let told = false;
  let open = true;
  // A microphone taken away mid-sentence (unplugged, permission withdrawn, a
  // call coming in) leaves half a sentence. It is reported, never transcribed.
  let lost = false;
  for (const track of stream.getTracks())
    track.onended = () => {
      if (!open || lost) return;
      lost = true;
      o.onFinished();
    };
  node.onaudioprocess = (event) => {
    if (!open) return;
    const block = new Float32Array(event.inputBuffer.getChannelData(0));
    if (total < limit) {
      blocks.push(block);
      total += block.length;
    }
    const level = rms(block);
    o.onLevel(level, total / ctx.sampleRate);
    const paused = end.feed(level, block.length / ctx.sampleRate);
    // Hands-free never runs long: a conversation in the room is not a note.
    if (!told && (total >= limit || (o.handsFree && (paused || total >= 60 * ctx.sampleRate)))) {
      told = true;
      o.onFinished();
    }
  };
  source.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);
  const close = () => {
    open = false;
    node.onaudioprocess = null;
    source.disconnect();
    node.disconnect();
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    void ctx.close().catch(() => {});
  };
  return {
    stop: async () => {
      const rate = ctx.sampleRate;
      close();
      const all = new Float32Array(total);
      let at = 0;
      for (const b of blocks) {
        all.set(b.subarray(0, Math.min(b.length, total - at)), at);
        at += b.length;
      }
      blocks.length = 0;
      if (lost) throw new Error("The microphone stopped while you were speaking, so nothing was done with what it caught. Say it again.");
      if (!total) throw new Error("The microphone sent no sound.");
      const audio = resample(all, rate);
      if (audio.length < SAMPLE_RATE / 5) return { text: "", seconds: total / rate, speech: false };
      return voice.transcribe(encodePcm16(audio));
    },
    cancel: () => {
      close();
      blocks.length = 0;
    },
  };
}

// ── Speaking ────────────────────────────────────────────────────────────────

let speaking = 0;

/** A voice that speaks on this device. A network voice would send what is
 *  read out (task names, what was heard) to whoever runs it, so none is used. */
function localVoice(lang?: string): SpeechSynthesisVoice | null {
  if (typeof speechSynthesis === "undefined") return null;
  const local = speechSynthesis.getVoices().filter((v) => v.localService);
  const want = (lang || (typeof navigator !== "undefined" ? navigator.language : "") || "en").toLowerCase();
  const base = want.split("-")[0];
  return (
    local.find((v) => v.lang.toLowerCase() === want && v.default) ??
    local.find((v) => v.lang.toLowerCase() === want) ??
    local.find((v) => v.lang.toLowerCase().startsWith(base)) ??
    null
  );
}
/** Voices load late on some browsers: give them a moment once. */
async function voicesLoaded(): Promise<void> {
  if (typeof speechSynthesis === "undefined" || speechSynthesis.getVoices().length) return;
  await new Promise<void>((done) => {
    const finish = () => {
      speechSynthesis.removeEventListener?.("voiceschanged", finish);
      done();
    };
    speechSynthesis.addEventListener?.("voiceschanged", finish);
    window.setTimeout(finish, 700);
  });
}
function browserVoices(): boolean {
  return !!localVoice();
}

/** Whether Cortex can speak here, and what to tell the user when it cannot. */
export async function speechSupport(): Promise<{ available: boolean; hint: string }> {
  if (isDesktop()) {
    try {
      const s = await voice.speechStatus();
      if (s.engine) return { available: true, hint: "" };
      if (browserVoices()) return { available: true, hint: "" };
      return { available: false, hint: s.hint };
    } catch {
      return { available: browserVoices(), hint: "" };
    }
  }
  if (typeof speechSynthesis === "undefined")
    return { available: false, hint: "This browser has no speaking voice." };
  await voicesLoaded();
  return browserVoices()
    ? { available: true, hint: "" }
    : { available: false, hint: "This browser has no voice that speaks on the device itself, so Cortex stays silent here." };
}

/** Say `text`. Resolves true when it was said to the end, false when it was
 *  stopped, replaced or could not be said. Never rejects: speech is a nicety. */
export async function say(text: string, lang?: string): Promise<boolean> {
  const turn = ++speaking;
  if (!text.trim()) return false;
  if (isDesktop()) {
    try {
      const engine = (await voice.speechStatus()).engine;
      // Stopped while that was being asked: say nothing after all.
      if (turn !== speaking) return false;
      if (engine) return (await voice.speakNative(text)) && turn === speaking;
    } catch {
      /* fall through to the webview's own voice */
    }
  }
  if (typeof speechSynthesis === "undefined") return false;
  await voicesLoaded();
  const chosen = localVoice(lang);
  if (!chosen || turn !== speaking) return false;
  return new Promise((resolve) => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = chosen;
    u.lang = lang || chosen.lang;
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearInterval(guard);
      resolve(ok && turn === speaking);
    };
    u.onend = () => finish(true);
    u.onerror = () => finish(false);
    // Some engines never fire `end`; do not leave a briefing waiting forever.
    const started = Date.now();
    const guard = window.setInterval(() => {
      if (turn !== speaking) finish(false);
      else if (Date.now() - started > 1500 && !speechSynthesis.speaking && !speechSynthesis.pending)
        finish(true);
      else if (Date.now() - started > 120_000) finish(false);
    }, 250);
    speechSynthesis.speak(u);
  });
}

export function hush() {
  speaking++;
  if (isDesktop()) void voice.speakStop().catch(() => {});
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
}
