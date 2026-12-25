// Stage 2b, self-corrections: "Snooze the rent, I mean the milk, to Friday". Where the sentence is taken back,
// and how it reads with only the last thing said. No decisions: those are in commands.ts and replies.ts.
// May use words, dates and grammar.
import { parseSpokenDate } from "../voiceDates.ts";
import { finalDate, SPAN } from "./dates.ts";
import { PAST_TAIL } from "./grammar.ts";
import { PAST_VERB, wordCount } from "./words.ts";

/** Beyond this it is a story, and nothing in it is an order. */
const LONGEST = 40;
/** Taken back more often than this, nobody can tell what is left. */
const MOST = 4;
const GAP = "[\\s,.;:!?…–—-]";
/** Words that take back what was just said, unless what follows makes them part of a phrase. */
const MARKER =
  "(?:actually|i\\s+mean(?:t(?:\\s+to\\s+say)?)?|or\\s+rather|rather(?!\\s+than\\b)|oops|whoops|scratch\\s+that|correction|hang\\s+on|hold\\s+on" +
  "|no(?:pe)?(?!\\s+(?:one|body|idea|more|matter|longer|doubt|problem|worries|need|thanks)\\b)" +
  "|sorry(?!\\s+(?:for|about|that|to|i['’]?m|i\\s+am)\\b)" +
  "|wait(?!\\s+(?:for|until|till|on)\\b)" +
  "|make\\s+that(?!\\s+(?:my|the\\s+(?:focus|priority)|done)\\b))";
/** Before these the same words are ordinary ones: "it can wait", "I'd rather", "say sorry", "the no parking sign". */
const ORDINARY = "(?<!\\b(?:can|could|will|would|to|must|should|may|might|i|we|you|they|['’]d|is|are|was|were|am|has|have|had|be|there['’]?s|say|says|said|with|of|the|a|an|so|very|really)\\s)";
const CORRECTS = new RegExp(`(?<=[^\\s,.;:!?…–—-])${GAP}+(?:(?:oh|well|but|um|uh)${GAP}+)*${ORDINARY}${MARKER}(?=${GAP})(?:${GAP}+(?:oh${GAP}+)?${MARKER}(?=${GAP}))*${GAP}+(?=\\S)`, "gi");

const ONLY_MARKER = new RegExp(`^(?:${GAP}*${MARKER}(?=${GAP}|$))+$`, "i");

const SNOOZES = "snooze|postpone|delay|defer|put\\s+off|push|move|reschedule|bump|put|hide";
const ORDER_HEAD = new RegExp(`^(?:(?:mark|check|tick|cross)\\s+off|mark|set|check|tick|cross|complete|finish|${SNOOZES}|focus\\s+on|work\\s+on|prioriti[sz]e|pin|remind\\s+me\\s+(?:again\\s+)?about)\\s+`, "i");
const CLAIM_HEAD = new RegExp(
  `^(?:(?:i|we)(?:['’](?:ve|m|re)|\\s+(?:have|am|are))?\\s+)?(?:(?:just|already|finally|also)\\s+)?(?:(?:done|finished)\\s+with|(?:took|taken)\\s+care\\s+of|dealt\\s+with|(?:wrapped|finished)\\s+up|done|${PAST_VERB})\\s+`,
  "i",
);
const DONE_TAIL = new RegExp(`[\\s,]+(?:(?:(?:as|to|is|are|was|were|(?:has|have)\\s+been)\\s+)?(?:(?:now|already|all)\\s+)?(?:done|completed?|finished|${PAST_VERB})|off)$`, "i");
const TO_DAY = /[\s,]+(?:(?:back|off)\s+)?(?:to|until|till|for|by|on)$/i;
/** The verb that comes before what is named. */
const headOf = (said: string) => (ORDER_HEAD.exec(said) ?? CLAIM_HEAD.exec(said))?.[0] ?? "";
/** What comes after it: "done", "is paid", "to Friday". */
function tailOf(said: string, today: string) {
  const day = finalDate(said, today);
  if (day) return said.slice(TO_DAY.exec(day.before)?.index ?? day.before.length);
  const span = SPAN.exec(said);
  if (span) return said.slice(said.slice(0, span.index).replace(/[\s,]+(?:back\s+)?$/i, "").length);
  return DONE_TAIL.exec(said)?.[0] ?? "";
}

export interface Correction {
  /** The words that took it back. */
  marker: string;
  /** What was said before it was taken back. */
  before: string;
  /** What was said instead. */
  after: string;
  /** The first part names a thing after its verb, or was cut off right at the verb. */
  framed: boolean;
  /** The thing the first part named, without its verb and ending. */
  target: string;
  /** The sentence as it reads with only the last thing in it, the likeliest first. */
  readings: string[];
}
/** The last self-correction in a sentence, or null. What it means is for the caller to decide. */
export function correction(said: string, today: string): Correction | null {
  if (wordCount(said) > LONGEST) return null;
  const cuts = [...said.matchAll(CORRECTS)];
  const cut = cuts.pop();
  if (!cut) return null;
  if (cuts.length >= MOST) return { marker: cut[0], before: "", after: "", framed: false, target: "", readings: [] };
  const begun = said.slice(0, cut.index);
  // "The rent, no, the milk, I mean the invoice": each takes back the one before it.
  const before = correction(begun, today)?.readings[0] ?? begun;
  // "And actually I bought milk" goes on; it takes nothing back.
  if (/\b(?:and|also|then|because|that|if)$/i.test(begun)) return null;
  // "The milk, to Friday": a comma before the ending is no list.
  const after = said
    .slice(cut.index! + cut[0].length)
    .replace(/^make\s+(?:it|that)\s+(?=\S)/i, "")
    .replace(/,\s+(?=(?:as|is|are|to|until|till|done|completed?|finished|off)\b)/gi, " ");
  const head = headOf(before + " ");
  const tail = tailOf(before, today);
  const target = before.slice(head.length, tail ? before.length - tail.length : undefined).trim();
  const own = headOf(after);
  const ending = tailOf(after, today);
  const day = after.replace(/^(?:to|until|till|for|by|on)\s+(?=\S)/i, "");
  const readings: string[] = [];
  // "…done, no wait" only takes back.
  const marker = cut[0];
  if (ONLY_MARKER.test(after)) return { marker, before, after, framed: !!head, target, readings };
  // "Push the rent to Friday, actually push the milk": the day was not taken back.
  if (own) readings.push(ending || !new RegExp(`^(?:${SNOOZES})\\s`, "i").test(own) || !(finalDate(before, today) || SPAN.test(before)) ? after : after + tail);
  else if (parseSpokenDate(day, today)?.rest === "") readings.push(`${head}${target} until ${day}`);
  else if (SPAN.exec(day)?.index === 0) readings.push(`${head}${target} for ${day}`);
  // Only the ending, or when it happened: the thing itself was not taken back.
  else if ((ending && ending.trim() === after) || DONE_TAIL.exec(" " + after)?.index === 0) readings.push(`${head}${target} ${after}`);
  else if (PAST_TAIL.exec(" " + after)?.index === 0) readings.push(before);
  else {
    readings.push(head + after + (ending ? "" : tail));
    readings.push(after);
  }
  return { marker, before, after, framed: !!head, target, readings };
}
/** Something was taken back, or gone on with, somewhere in the sentence: never sure. */
export const wavers = (said: string) => wordCount(said) <= LONGEST && said.search(CORRECTS) >= 0;
