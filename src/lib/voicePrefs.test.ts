import test from "node:test";
import assert from "node:assert/strict";
import { defaultVoicePrefs, parseVoicePrefs, storeVoicePrefs } from "./voicePrefs.ts";

test("the assistant is on unless it is switched off", () => {
  assert.equal(parseVoicePrefs(null).assistant, true);
  assert.equal(parseVoicePrefs("not json").assistant, true);
  // Switched off, it stays off.
  const off = storeVoicePrefs({ ...defaultVoicePrefs, assistant: false });
  assert.equal(parseVoicePrefs(off).assistant, false);
  assert.equal(parseVoicePrefs(storeVoicePrefs(parseVoicePrefs(off))).assistant, false);
});

test("an off that was only the old default is not taken as a choice", () => {
  // What a build before this one wrote when any other preference was changed.
  const before = JSON.stringify({ autoStop: false, speak: true, followUp: false, policy: "act", assistant: false, model: "sonnet" });
  const read = parseVoicePrefs(before);
  assert.equal(read.assistant, true);
  // Everything that was chosen is kept.
  assert.deepEqual({ ...read, assistant: false }, JSON.parse(before));
});
