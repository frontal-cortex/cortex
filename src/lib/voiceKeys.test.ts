import test from "node:test";
import assert from "node:assert/strict";
import { KEY_GUARD, keyMeaning, TYPING_GUARD, type KeyPress } from "./voiceKeys.ts";
import type { VoiceView } from "./voiceTalk.ts";

const confirm: VoiceView = { phase: "confirm", heard: "I paid rent", title: "Mark “Pay the rent” done?" };
const choose: VoiceView = { phase: "choose", heard: "the report", title: "Which one?", options: [{ label: "A" }, { label: "B" }] };
const result: VoiceView = { phase: "result", heard: "x", title: "Marked done", undo: true, tone: "done" };
const listening = (over?: VoiceView): VoiceView => ({ phase: "listening", dictating: false, over }) as VoiceView;
const press = (key: string, o: Partial<KeyPress> = {}): KeyPress => ({
  key,
  target: { nowhere: true },
  sinceShown: 10_000,
  sinceTyped: 10_000,
  ...o,
});

test("a key answers a question only when it was plainly meant for it", () => {
  assert.deepEqual(keyMeaning(confirm, press("y")), { do: "answer", yes: true });
  assert.deepEqual(keyMeaning(confirm, press("Enter")), { do: "answer", yes: true });
  assert.deepEqual(keyMeaning(confirm, press("n")), { do: "answer", yes: false });
  assert.deepEqual(keyMeaning(choose, press("2")), { do: "pick", index: 1 });
  assert.deepEqual(keyMeaning(result, press("z")), { do: "undo" });
  // Already on its way when the question appeared, or held down.
  for (const v of [confirm, choose, result])
    for (const key of ["y", "n", "Enter", "1", "z"]) {
      const early = keyMeaning(v, press(key, { sinceShown: KEY_GUARD - 1 }));
      assert.ok(!early || early.do === "swallow", `${v.phase} ${key}`);
    }
  assert.deepEqual(keyMeaning(confirm, press("y", { repeat: true })), { do: "swallow" });
  // Typed into a field, pressed on a control, or with a modifier: not the panel's.
  assert.equal(keyMeaning(confirm, press("y", { target: { typing: true } })), null);
  assert.equal(keyMeaning(confirm, press("Enter", { target: { inside: true, control: true } })), null);
  assert.equal(keyMeaning(confirm, press("y", { modified: true })), null);
  assert.equal(keyMeaning(confirm, press("y", { target: {} })), null, "focus is somewhere else on the page");
});

test("typing a correction never answers, whatever happens to the box", () => {
  const letters = "abcdefghijklmnopqrstuvwxyz123456789 ".split("").concat("Enter");
  for (const v of [confirm, choose, result, listening(confirm), listening(choose)]) {
    for (const key of letters) {
      // In the box: every key is the box's own.
      assert.equal(keyMeaning(v, press(key, { target: { fix: true, inside: true, typing: true }, editing: true })), null);
      // The box lost focus, or was taken away by a change of view, while the
      // user is still typing: the next letters land on the page.
      for (const at of [{ nowhere: true }, { inside: true }]) {
        const editing = keyMeaning(v, press(key, { target: at, editing: true }));
        const justAfter = keyMeaning(v, press(key, { target: at, sinceTyped: TYPING_GUARD - 1 }));
        for (const m of [editing, justAfter])
          assert.ok(!m || m.do === "swallow" || m.do === "stop", `${v.phase} ${JSON.stringify(key)} → ${JSON.stringify(m)}`);
      }
    }
  }
  // "Stop" there only ever closes the microphone; it is never a yes.
  assert.deepEqual(keyMeaning(listening(confirm), press("Enter", { editing: true })), { do: "stop" });
});

test("with the microphone open Enter ends the recording and is never also a yes", () => {
  assert.deepEqual(keyMeaning(listening(confirm), press("Enter")), { do: "stop" });
  assert.deepEqual(keyMeaning(listening(), press(" ")), { do: "stop" });
  assert.deepEqual(keyMeaning(listening(confirm), press("y")), { do: "answer", yes: true });
  assert.deepEqual(keyMeaning(listening(), press("Enter", { repeat: true })), { do: "swallow" });
});

test("Escape closes voice, except from under someone working elsewhere", () => {
  assert.deepEqual(keyMeaning(confirm, press("Escape")), { do: "cancel" });
  assert.equal(keyMeaning(confirm, press("Escape", { target: { typing: true } })), null);
  assert.equal(keyMeaning(confirm, press("Escape", { target: { dialog: true } })), null);
  assert.deepEqual(keyMeaning(listening(), press("Escape", { target: { typing: true } })), { do: "cancel" });
  assert.equal(keyMeaning(confirm, press("Escape", { target: { fix: true, inside: true, typing: true } })), null, "closes the box, not the panel");
  assert.equal(keyMeaning({ phase: "idle" }, press("Escape")), null);
});
