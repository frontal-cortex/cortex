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
  // The follow-up microphone open over the result does not take Z away; a question from the assistant does.
  assert.deepEqual(keyMeaning(listening(result), press("z")), { do: "undo" });
  assert.equal(keyMeaning(listening({ ...result, awaiting: true } as VoiceView), press("z")), null);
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

test("a briefing item takes one letter, after the same pause as any answer", () => {
  const item = { id: "a", title: "Pay the rent" };
  const briefing = { phase: "briefing", brief: { intro: "Two things.", items: [{ item, line: "Pay the rent" }], outro: "That is all." }, index: 0, done: [], snoozed: [], speaking: false, ended: false, undo: false } as unknown as VoiceView;
  assert.deepEqual(keyMeaning(briefing, press("d")), { do: "session", command: "done" });
  assert.deepEqual(keyMeaning(briefing, press("S")), { do: "session", command: "snooze" });
  assert.deepEqual(keyMeaning(briefing, press("o")), { do: "session", command: "open" });
  assert.deepEqual(keyMeaning(briefing, press("n")), { do: "session", command: "next" });
  assert.deepEqual(keyMeaning(briefing, press("e")), { do: "session", command: "stop" });
  assert.deepEqual(keyMeaning(briefing, press("b")), { do: "session", command: "back" });
  // With the microphone open over it the letters still answer the item.
  assert.deepEqual(keyMeaning(listening(briefing), press("d")), { do: "session", command: "done" });
  // Too soon, held down, typed elsewhere, with a modifier, or once it has ended.
  assert.deepEqual(keyMeaning(briefing, press("d", { sinceShown: KEY_GUARD - 1 })), { do: "swallow" });
  assert.deepEqual(keyMeaning(briefing, press("d", { repeat: true })), { do: "swallow" });
  // Next changes nothing: it skips along without the pause, but not on a held key or after typing.
  assert.deepEqual(keyMeaning(briefing, press("n", { sinceShown: 0 })), { do: "session", command: "next" });
  assert.deepEqual(keyMeaning(briefing, press("n", { repeat: true })), { do: "swallow" });
  assert.deepEqual(keyMeaning(briefing, press("n", { sinceTyped: 100 })), { do: "swallow" });
  assert.equal(keyMeaning(briefing, press("d", { target: { typing: true } })), null);
  assert.equal(keyMeaning(briefing, press("d", { modified: true })), null);
  assert.equal(keyMeaning({ ...briefing, ended: true } as VoiceView, press("d")), null);
  assert.equal(keyMeaning(briefing, press("x")), null);
  // Z takes the last answer back, as it does on a result, when there is one.
  assert.equal(keyMeaning(briefing, press("z")), null);
  assert.deepEqual(keyMeaning({ ...briefing, undo: true } as VoiceView, press("z")), { do: "undo" });
  assert.deepEqual(keyMeaning({ ...briefing, undo: true } as VoiceView, press("z", { sinceShown: KEY_GUARD - 1 })), { do: "swallow" });
});

test("over a card the first Escape closes the microphone, and the card keeps its own", () => {
  assert.deepEqual(keyMeaning(listening(confirm), press("Escape")), { do: "quiet" });
  assert.deepEqual(keyMeaning(listening(confirm), press("Escape", { target: { typing: true } })), { do: "quiet" });
  assert.deepEqual(keyMeaning(listening(), press("Escape")), { do: "cancel" });
  assert.deepEqual(keyMeaning(confirm, press("Escape")), { do: "cancel" });
  // Just after Finish, while the answer is turned into words, it is the same...
  assert.deepEqual(keyMeaning({ phase: "thinking" }, press("Escape", { held: true })), { do: "quiet" });
  // ...but not once the words are being carried out, nor with no card under it.
  assert.deepEqual(keyMeaning({ phase: "thinking", heard: "yes" }, press("Escape", { held: true })), { do: "cancel" });
  assert.deepEqual(keyMeaning({ phase: "thinking" }, press("Escape")), { do: "cancel" });
});

test("a letter answers from one of the panel's own buttons; Enter and Space stay the button's", () => {
  const own = { inside: true, control: true };
  assert.deepEqual(keyMeaning(confirm, press("y", { target: own })), { do: "answer", yes: true });
  assert.deepEqual(keyMeaning(choose, press("2", { target: own })), { do: "pick", index: 1 });
  assert.deepEqual(keyMeaning(result, press("z", { target: own })), { do: "undo" });
  assert.equal(keyMeaning(confirm, press("Enter", { target: own })), null);
  assert.equal(keyMeaning(listening(), press("Enter", { target: own })), null);
  assert.equal(keyMeaning(listening(), press(" ", { target: own })), null);
  // A control anywhere else keeps every key.
  assert.equal(keyMeaning(confirm, press("y", { target: { control: true } })), null);
});

test("Enter presses a result's main button, when it has one, after the same pause", () => {
  assert.deepEqual(keyMeaning(result, press("Enter", { lead: true })), { do: "lead" });
  assert.equal(keyMeaning(result, press("Enter")), null);
  assert.deepEqual(keyMeaning(result, press("Enter", { lead: true, sinceShown: KEY_GUARD - 1 })), { do: "swallow" });
  assert.deepEqual(keyMeaning(result, press("Enter", { lead: true, repeat: true })), { do: "swallow" });
  assert.equal(keyMeaning(result, press("Enter", { lead: true, target: { typing: true } })), null);
});
