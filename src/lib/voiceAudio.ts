// Audio helpers shared by the browser recorder. The desktop app records and
// resamples natively (src-tauri/src/voice.rs); these mirror that code so a
// phone hears the same way.

export const SAMPLE_RATE = 16000;

/** Mono samples at the device's rate → 16 kHz. Averaging each output sample's
 *  span is a good enough low-pass for speech and cannot ring. */
export function resample(input: Float32Array, rate: number): Float32Array {
  if (rate === SAMPLE_RATE || !input.length || !(rate > 0)) return input;
  const step = rate / SAMPLE_RATE;
  const out = new Float32Array(Math.floor(input.length / step));
  for (let i = 0; i < out.length; i++) {
    const from = i * step;
    if (step <= 1) {
      const at = Math.floor(from);
      const next = Math.min(at + 1, input.length - 1);
      const t = from - at;
      out[i] = input[at] * (1 - t) + input[next] * t;
    } else {
      const a = Math.floor(from);
      const b = Math.min(Math.max(Math.floor((i + 1) * step), a + 1), input.length);
      let sum = 0;
      for (let j = a; j < b; j++) sum += input[j];
      out[i] = sum / (b - a);
    }
  }
  return out;
}

/** Little-endian 16-bit samples, base64: what `voice_transcribe` takes. */
export function encodePcm16(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  }
  // In pieces: one String.fromCharCode call over minutes of audio overflows the stack.
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function rms(block: Float32Array): number {
  if (!block.length) return 0;
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
  return Math.sqrt(sum / block.length);
}

/** Decides when a hands-free speaker has finished: a voice was heard, then
 *  quiet held for a moment. The floor follows the room, so a fan does not
 *  count as talking and a quiet talker still does. */
export function endpoint() {
  let floor = 0.003,
    spoke = 0,
    quiet = 0,
    low = Infinity,
    high = 0,
    span = 0,
    done = false;
  return {
    feed(level: number, seconds: number) {
      // The quietest moment of each second is the room, however loud it is
      // (speech dips between words, a fan or music does not): the floor follows it.
      low = Math.min(low, level);
      high = Math.max(high, level);
      span += seconds;
      if (span >= 1) {
        // A whole second that never dipped and never rose was the room, not a voice.
        if (low > Math.max(floor * 3.5, 0.012) && high < low * 3) spoke = 0;
        if (low > floor) floor = (floor + Math.min(low, 0.08)) / 2;
        low = Infinity;
        high = 0;
        span = 0;
      }
      if (level > Math.max(floor * 3.5, 0.012)) {
        spoke += seconds;
        quiet = 0;
      } else {
        floor = floor * 0.95 + Math.min(level, 0.05) * 0.05;
        quiet += seconds;
        // Words have gaps in them, so speech adds up across short dips; only
        // a click followed by real quiet is forgotten.
        if (spoke < 0.3 && quiet >= 0.35) spoke = 0;
      }
      // A pause after speech ends it; so does eight seconds with no word at
      // all, so an unanswered question does not leave the microphone open.
      if ((spoke >= 0.3 && quiet >= 1.6) || (spoke < 0.3 && quiet >= 8)) done = true;
      return done;
    },
  };
}

/** A level meter reads better on a curve: speech sits around 0.02–0.2 RMS. */
export function meter(level: number): number {
  return Math.max(0, Math.min(1, Math.sqrt(level * 6)));
}
