import { test } from "node:test";
import assert from "node:assert/strict";
import { encodePcm16, endpoint, meter, resample, rms } from "./voiceAudio.ts";

test("resampling keeps duration and level", () => {
  const tone = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * 0.05) * 0.5);
  assert.equal(resample(tone, 48000).length, 16000);
  assert.equal(resample(tone.subarray(0, 44100), 44100).length, 16000);
  assert.equal(resample(tone.subarray(0, 8000), 8000).length, 16000);
  assert.equal(resample(tone, 16000), tone);
  assert.equal(resample(new Float32Array(0), 48000).length, 0);
  const flat = resample(new Float32Array(44100).fill(0.25), 44100);
  assert.ok(flat.every((s) => Math.abs(s - 0.25) < 1e-6));
});

test("samples are clipped and encoded little-endian", () => {
  const bytes = Buffer.from(encodePcm16(Float32Array.from([0, 0.5, -1, 2, -2])), "base64");
  assert.equal(bytes.length, 10);
  assert.deepEqual(
    [0, 2, 4, 6, 8].map((i) => bytes.readInt16LE(i)),
    [0, 16384, -32768, 32767, -32768],
  );
  // Minutes of audio must not overflow the call stack.
  assert.equal(Buffer.from(encodePcm16(new Float32Array(16000 * 120)), "base64").length, 16000 * 240);
});

test("hands-free waits for a voice, then for the pause", () => {
  const feed = (e: ReturnType<typeof endpoint>, level: number, seconds: number) => {
    let done = false;
    for (let i = 0; i < Math.floor(seconds / 0.02); i++) done = e.feed(level, 0.02);
    return done;
  };
  let e = endpoint();
  assert.equal(feed(e, 0.001, 7), false, "a moment to think is fine");
  assert.equal(feed(e, 0.001, 1.5), true, "a microphone nobody speaks into closes");
  e = endpoint();
  assert.equal(feed(e, 0.001, 5), false);
  assert.equal(feed(e, 0.1, 1), false);
  assert.equal(feed(e, 0.001, 0.8), false, "a breath is not the end");
  assert.equal(feed(e, 0.1, 1), false);
  assert.equal(feed(e, 0.001, 1.7), true);
  e = endpoint();
  for (let i = 0; i < 4; i++) {
    feed(e, 0.1, 0.12);
    feed(e, 0.001, 0.1);
  }
  assert.equal(feed(e, 0.001, 1.7), true, "clipped words still add up to speech");
  e = endpoint();
  feed(e, 0.2, 0.1);
  assert.equal(feed(e, 0.001, 5), false, "a click is not a sentence");
  e = endpoint();
  assert.equal(feed(e, 0.03, 12), true, "a loud room is not speech");
  e = endpoint();
  feed(e, 0.03, 3);
  for (let i = 0; i < 6; i++) {
    feed(e, 0.2, 0.3);
    feed(e, 0.03, 0.12);
  }
  assert.equal(feed(e, 0.03, 0.02), false, "the room before the sentence is not its end");
  assert.equal(feed(e, 0.03, 1.7), true, "a sentence over a loud room still ends at its pause");
  e = endpoint();
  assert.equal(feed(e, 0.008, 6), false, "a fan raises the floor");
  feed(e, 0.1, 0.3);
  feed(e, 0.01, 0.06);
  feed(e, 0.2, 0.3);
  feed(e, 0.01, 0.06);
  assert.equal(feed(e, 0.1, 0.3), false);
  assert.equal(feed(e, 0.008, 1.7), true);
});

test("levels", () => {
  assert.equal(rms(new Float32Array(0)), 0);
  assert.ok(Math.abs(rms(new Float32Array(100).fill(0.5)) - 0.5) < 1e-6);
  assert.equal(meter(0), 0);
  assert.equal(meter(5), 1);
  assert.ok(meter(0.05) > 0.4 && meter(0.05) < 0.7);
});
