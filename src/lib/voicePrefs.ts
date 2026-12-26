// How voice behaves on this device. Local, never synced: a phone on a train
// and a desktop at home want different answers.

import type { Policy } from "./voiceTrust.ts";

export interface VoicePrefs {
  /** Stop listening when the speaker pauses, instead of on a second press. */
  autoStop: boolean;
  /** Say results and questions aloud and listen for the answer, not only show
   *  them. On by default: where the device has no voice it changes nothing. */
  speak: boolean;
  /** After a result, open the microphone once more for a follow-up command.
   *  Only commands count then; anything else heard is dropped, not saved. */
  followUp: boolean;
  /** When Cortex asks before acting on a spoken command. */
  policy: Policy;
  /** Send what is not one of Cortex's own commands to the assistant (Claude,
   *  on the computer that holds the vault). Off by default: those words, any
   *  picture attached and the notes it reads leave the device. */
  assistant: boolean;
  /** Which model carries out what goes to the assistant. */
  model: AssistantModel;
}

/** The models the assistant can run on, by Claude Code's names for the latest
 *  of each (crates/cortex-app/src/assistant.rs keeps the same list). */
export const ASSISTANT_MODELS = [
  { value: "opus", label: "Claude Opus" },
  { value: "fable", label: "Claude Fable" },
  { value: "sonnet", label: "Claude Sonnet" },
  { value: "haiku", label: "Claude Haiku" },
] as const;
export type AssistantModel = (typeof ASSISTANT_MODELS)[number]["value"];

export const VOICE_PREFS_KEY = "cortex.voice.v1";
export const defaultVoicePrefs: VoicePrefs = { autoStop: true, speak: true, followUp: false, policy: "earned", assistant: false, model: "opus" };

export function parseVoicePrefs(raw: string | null): VoicePrefs {
  try {
    const p = JSON.parse(raw ?? "{}");
    return {
      autoStop: typeof p?.autoStop === "boolean" ? p.autoStop : defaultVoicePrefs.autoStop,
      speak: typeof p?.speak === "boolean" ? p.speak : defaultVoicePrefs.speak,
      followUp: typeof p?.followUp === "boolean" ? p.followUp : defaultVoicePrefs.followUp,
      policy: ["always-ask", "earned", "act"].includes(p?.policy) ? p.policy : defaultVoicePrefs.policy,
      assistant: typeof p?.assistant === "boolean" ? p.assistant : defaultVoicePrefs.assistant,
      model: ASSISTANT_MODELS.some((m) => m.value === p?.model) ? p.model : defaultVoicePrefs.model,
    };
  } catch {
    return defaultVoicePrefs;
  }
}

/** Megabytes as a person reads them. */
export function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}
