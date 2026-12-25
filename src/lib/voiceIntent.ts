import type { Intent, VoiceContext } from "./voiceIntent/types.ts";
import { CANCEL, TAKE_BACK } from "./voiceIntent/grammar.ts";
import { NOTHING_WAITING } from "./voiceIntent/messages.ts";
import { arranged, hear, type Heard } from "./voiceIntent/normalize.ts";
import { command, longer, unsure } from "./voiceIntent/commands.ts";
import { briefing, reply } from "./voiceIntent/replies.ts";
export { matchTasks, matchNotes } from "./voiceIntent/match.ts";
export { describe } from "./voiceIntent/describe.ts";
export type { VoiceNote, VoiceContext, TaskAction, Intent } from "./voiceIntent/types.ts";

export const VOICE_EXAMPLES: string[] = [
  "Remind me to call Sam tomorrow and buy milk on Friday",
  "I finished the quarterly report",
  "Snooze that to Monday",
  "When is the invoice due?",
  "What’s due today?",
  "Focus on the project plan",
  "Add to Project Atlas: call the supplier",
  "Note that the garden needs water",
];

/**
 * Turn one transcript into one intent. An answer to the pending question comes
 * first, then "cancel", then commands during a spoken briefing. Anything else
 * is read as a new sentence, or as several said in one breath.
 *
 * Saved text is always the user's own words. Names are only bent toward tasks
 * and notes while looking for the one that was meant.
 */
export function interpret(transcript: string, ctx: VoiceContext): Intent {
  const h = arranged(hear(transcript), ctx.today);
  const intent = understand(transcript, h, ctx);
  return h?.asked ? unsure(intent) : longer(intent, ctx.today);
}
const TAKE_BACK_FIRST = /^(?:(?:oops|whoops|oh|no|wait|sorry|actually)[\s,]+)*(?:scratch\s+that|take\s+(?:that|it)\s+back)\s*[,.;:!]*\s+(?:and\s+|then\s+)?(?=\S)/i;
function understand(transcript: string, h: Heard | null, ctx: VoiceContext): Intent {
  // A sound was captioned, or nothing was heard at all.
  if (!h) {
    const caption = /[[(*]\s*(?!blank|silence|inaudible|no speech)\p{L}/iu.test(transcript);
    return { kind: caption ? "nothing" : "empty" };
  }
  const waiting = !!(ctx.confirming || (ctx.options?.length ?? ctx.offered));
  const instead = TAKE_BACK_FIRST.test(h.words) && !TAKE_BACK.test(h.raw) ? arranged(hear(h.words.replace(TAKE_BACK_FIRST, "")), ctx.today) : null;
  // "Scratch that, mark the invoice done": the question goes, or the new order counts.
  if (instead && waiting) return { kind: "cancel" };
  if (instead) {
    const intent = command(instead, ctx);
    if (intent.kind !== "capture" && intent.kind !== "nothing" && intent.kind !== "empty" && !(intent.kind === "unsupported" && intent.message === NOTHING_WAITING)) return intent;
  }
  if (waiting) {
    const answer = reply(h, ctx);
    if (answer) return answer;
  }
  // During a briefing "stop" belongs to the reading.
  if ((CANCEL.has(h.key) || CANCEL.has(h.raw)) && !(ctx.briefing && h.key === "stop")) return { kind: "cancel" };
  return (ctx.briefing && briefing(h, ctx)) || command(h, ctx);
}
