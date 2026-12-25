// What a key pressed while the voice panel is up means. Kept apart from the
// component so the rule that decides consent ("was that y a yes?") is tested
// without a browser. A key answers only when it was plainly meant for the
// panel: not typed into a field, not on its way before the question appeared,
// and not the tail of a correction the user was typing a moment ago.
import type { VoiceView } from "./voiceTalk";

/** A key that arrives sooner than this after something new appeared was not meant for it. */
export const KEY_GUARD = 600;
/** ...and one that arrives this soon after typing in the correction box is still typing. */
export const TYPING_GUARD = 1500;

export type KeyPress = {
  key: string;
  repeat?: boolean;
  /** Ctrl, Meta or Alt is held. */
  modified?: boolean;
  /** Where the key landed. */
  target: {
    /** The correction box itself. */
    fix?: boolean;
    /** Inside the voice panel. */
    inside?: boolean;
    /** A text field, select or editable region. */
    typing?: boolean;
    /** A button, link or other control with keys of its own. */
    control?: boolean;
    /** Inside a dialog. */
    dialog?: boolean;
    /** The page itself: nothing in particular has focus. */
    nowhere?: boolean;
  };
  /** A correction is being typed in the panel. */
  editing?: boolean;
  /** Milliseconds since what is on screen appeared. */
  sinceShown: number;
  /** Milliseconds since a key last went into the correction box, or it closed. */
  sinceTyped: number;
};

export type KeyMeaning =
  | { do: "cancel" }
  | { do: "stop" }
  | { do: "answer"; yes: boolean }
  | { do: "pick"; index: number }
  | { do: "undo" }
  /** The panel's key, but not acted on (too soon, held down): swallow it. */
  | { do: "swallow" }
  | null;

export function keyMeaning(v: VoiceView, k: KeyPress): KeyMeaning {
  if (v.phase === "idle") return null;
  const t = k.target;
  // The correction box keeps every key, Escape included (it closes the box).
  if (t.fix) return null;
  if (k.key === "Escape") {
    // An open microphone always closes on Escape. Otherwise Escape belongs
    // to whatever the user is working in.
    if (v.phase !== "listening" && !t.inside && (t.typing || t.dialog)) return null;
    return { do: "cancel" };
  }
  if (k.modified) return null;
  // A focused control answers to its own keys: Enter on "No" presses No.
  if (t.typing || t.control) return null;
  // Keys reach the panel only from the panel or from nowhere in particular.
  if (!t.inside && !t.nowhere) return null;
  const key = k.key.toLowerCase();
  const q = v.phase === "listening" ? v.over : v;
  // Someone typing a correction, or who was a moment ago, is still typing:
  // focus may have been lost under them, and their next letter is not an answer.
  const settled = !k.editing && k.sinceShown >= KEY_GUARD && k.sinceTyped >= TYPING_GUARD;
  // While the microphone is open Enter only ever means "I have finished
  // speaking": it must not also be a yes to the question underneath.
  if (v.phase === "listening" && (k.key === "Enter" || (k.key === " " && !v.over))) return k.repeat ? { do: "swallow" } : { do: "stop" };
  if (q?.phase === "confirm" && (key === "y" || key === "n" || k.key === "Enter"))
    return k.repeat || !settled ? { do: "swallow" } : { do: "answer", yes: key !== "n" };
  if (q?.phase === "choose" && /^[1-9]$/.test(k.key)) return settled ? { do: "pick", index: Number(k.key) - 1 } : { do: "swallow" };
  // The same pause as the answers: a letter being typed as the result
  // appears must not take it back.
  if (v.phase === "result" && v.undo && key === "z") return k.repeat || !settled ? { do: "swallow" } : { do: "undo" };
  return null;
}
