// Stage 1, hearing: noise, wake word, courtesies and spelling slips are taken off a transcript.
// May use types, words, dates and grammar.
import { parseSpokenDate, takeRepeat, takeTime, untilAfter, weekdaySlip } from "../voiceDates.ts";
import type { Intent } from "./types.ts";
import { keyOf, sentence, strip, tidy, unmark, wordCount } from "./words.ts";
import { HOLIDAY, MONTH_NAME } from "./dates.ts";
import { isHard, ORDERS_DAY, SNOOZE_SLIP } from "./grammar.ts";

const NOISE =
  /[[(*]\s*(?:blank[_ ]audio|silence|music|noise|inaudible|applause|laughter|coughs?|sighs?|no speech)[^\])*]*[\])*]/gi;
const WAKE = /^(?:(?:hey|hi|hello|ok|okay)[\s,]+cortex\b|cortex(?=\s*[,.:!]|$))[\s,.:!]*/i;
// "so far so good" and "so much to do" need their first word.
const FILLER =
  /^(?:u+m+|u+h+|uhm|erm|hmm+|okay|ok|please|so(?!\s+(?:far|much|many|long|that|called|few|little)\b))(?=[\s,.:!…]|$)[\s,.:!…]*/i;
// These carry meaning in a thought ("I want to learn piano") but not in a command.
const POLITE = /^(?:cortex|(?:can|could|would|will) you|i['’]?d like you to|i would like you to|i want you to|let['’]?s(?!\s+(?:go|see|say)\b))(?=[\s,]|$)[\s,]*/i;
/** "Can you mark it done?" is an order with a question mark. */
const REQUEST = /^(?:can|could|would|will) you\b/i;
const LEADING = /^(?:and|also|then|now|oh|well|actually|right|alright|just)[\s,]+(?=\S)/i;
const WISH = /^(?:i want to|i['’]d like to|i would like to)(?=[\s,]|$)[\s,]*/i;

const THANKS = "(?:(?:many\\s+)?thanks|thank\\s+you)(?:\\s+(?:(?:so|very)\\s+much|a\\s+lot|again))?";
const THANKS_FIRST = new RegExp(`^${THANKS}\\s*[,.!;:]+\\s*(?=\\S)`, "i");
const SET_APART = new RegExp(`(?<=[\\p{L}\\p{N}"”’)]\\s*[,.;:!?…–—-]+)\\s*(?:and\\s+)?(?:(?:please|${THANKS}|cheers|for\\s+me|cortex)(?=[\\s.,!?…]|$)[\\s.,!?…]*)+$|(?<=[.!?…])\\s*${THANKS}\\s+for\\s+(?:watching|listening)[\\s.,!?…]*$`, "iu");
const RUN_ON = new RegExp(`(?<=[\\p{L}\\p{N}"”’)])\\s+(?:please|${THANKS})[\\s.,!?…]*$`, "iu");
/** "I should thank you" and "say please" need their last word. */
const NEEDS_IT = /(?:^|\s)(?:should|must|to|say|says|said|saying|i|we|they|he|she|you|a|an|the|my|your|our|his|her|their|of|with|for|or|and|not|no|will|would|can|could|just|never|many|\S+['’](?:d|ll))$/i;
const PASSES_ON = /\b(?:say|says|said|tell|told|give|gave|send|sent|write|wrote)\b/i;
/** After these the courtesy is what was said: "the magic word is please", "the waiter said, thank you". */
const QUOTES_IT = /\b(?:is|are|was|were|be|means?|meant|words?|says?|said|saying|repl(?:y|ied)|answer(?:ed)?|shout(?:ed)?|whisper(?:ed)?|wrote|written|called|reads|than|like|as|into|from|by|about|at)$/i;
const WH = /\b(?:what|when|where|who|whom|whose|which|how)\b/i;
function objectOf(before: string, tail: string) {
  const link = /[,.;:!?…–—-]*\s*$/.exec(before)![0].trim();
  if (/:$/.test(link)) return true;
  // A full stop ends what was said, so the thanks are for Cortex.
  if (/[.;!?…]/.test(link)) return false;
  const words = before.slice(0, before.length - link.length).trim().replace(/[\s,–—-]+$/, "");
  // "What time is it", "tell me what the wifi password is, please"
  return QUOTES_IT.test(words) && !(/please/i.test(tail) && WH.test(words) && !/\b(?:says?|said|words?)$/i.test(words));
}
/** The words without the courtesies around them, and whether any part was asked. */
function uncourtly(heard: string): { text: string; asked: boolean } {
  let text = heard;
  let asked = false;
  for (;;) {
    // "Good morning, Cortex" greets; it asks for nothing.
    const tail = /^\s*(?:good\s+\w+|hi|hello|hey|ok(?:ay)?|bye)[\s,]+cortex[\s.!?]*$/i.test(text) ? null : (SET_APART.exec(text) ?? RUN_ON.exec(text));
    if (!tail) break;
    const before = text.slice(0, tail.index);
    const joined = !/[,.;:!?…–—-]\s*$/.test(before);
    if (joined && (NEEDS_IT.test(before) || (/thank/i.test(tail[0]) && PASSES_ON.test(before)))) break;
    if (objectOf(before, tail[0])) break;
    asked ||= tail[0].includes("?");
    text = before;
  }
  const rest = text.replace(THANKS_FIRST, "");
  // "Thanks, Bob" is no order for Bob.
  if (wordCount(rest) > 1) text = rest;
  return { text, asked: asked || /\?["”'’)\s]*$/.test(text) };
}
const TO_DAY = new RegExp(`\\sto\\s+(?=(?:the\\s+(?:weekend|\\d{1,2}(?:st|nd|rd|th)|\\w+(?:st|nd|rd|th))|${HOLIDAY})$)`, "i");
/** Spelling slips in the frame of a command that can mean only one thing. */
function respell(said: string) {
  const out = said.replace(/^post[\s-]+pone\b/i, "postpone");
  if (ORDERS_DAY.test(out) || SNOOZE_SLIP.test(out)) return out.replace(new RegExp(`\\s(?:to|for)\\s+(${MONTH_NAME}|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?)$`, "i"), " until $1").replace(TO_DAY, " until ").replace(/(\s(?:to|for)\s+)(\p{L}+)$/iu, (_, to, day) => to + weekdaySlip(day));
  if (/^(?:what|when|which|how|is|are|show|tell|anything)\b/i.test(out))
    return out.replace(/\bover[\s-]+due\b/gi, "overdue").replace(/\bto[\s-]+(day|morrow)\b/gi, "to$1");
  return out;
}

export interface Heard {
  /** The words without noise, wake word or filler, as they would be saved. */
  thought: string;
  /** Heard as a question. "Can you …?" is a request, not one. */
  asked: boolean;
  /** The words as a command: also without "can you" and "I want to". */
  said: string;
  /** "Let's finish the report" is a plan. */
  lets: boolean;
  wish: boolean;
  key: string;
  /** Every word that was said, apart from the wake word. */
  raw: string;
  /** Like `raw`, with punctuation and case, for replies. */
  words: string;
  /** Every sound, also "uh" and "hm": "uh huh" and "mm-hmm" are answers. */
  full: string;
  keep: Intent;
}
/** Orders whose object never is "me". */
const FOR_ME = /^(?:mark|set|check|tick|cross|complete|snooze|postpone|delay|defer|push|move|reschedule|bump|focus|open|show|start|read|add|undo|what|when|how)\b.*\sfor\s+me$/i;
/** "Tomorrow remind me to call Bob", with the day where the other rules look for it. */
export function arranged(h: Heard | null, today: string): Heard | null {
  if (!h) return h;
  let { said } = h;
  if (/\bafter\b/i.test(said) && (ORDERS_DAY.test(said) || SNOOZE_SLIP.test(said) || /^(?:until|till|to|leave|it|that|this)\b/i.test(said))) said = untilAfter(said, today);
  // "Ping me tomorrow about the bank", but not "ping me when you are home".
  const call = /^(?:ping|nudge|poke|prod|buzz|alert|notify)\s+me\s+(.+)$/i.exec(said)?.[1];
  const [, lead = "", what = ""] = /^(?:(\S.{1,38}?)\s+)?((?:to|about|that)\s.+)$/i.exec(call ?? "") ?? [];
  const timed = (words: string) => {
    const rest = takeTime(words, today)?.rest ?? words;
    return !rest || parseSpokenDate(rest, today)?.rest === "";
  };
  if (what && (!lead || timed(lead))) said = `remind me ${call}`;
  const [, soon, topic] = /^remind\s+me\s+(\S.{1,38}?)\s+(about\s.+)$/i.exec(said) ?? [];
  if (topic && timed(soon)) said = `remind me ${topic} ${soon}`;
  const [, when, order] = /^(\S.{1,38}?)[\s,]+((?:remind\s+me|(?:add|create|set|make)\s+(?:an?\s+)?(?:new\s+)?(?:task|to-?do|reminder))\s.+)$/i.exec(said) ?? [];
  if (order) {
    const timeless = takeRepeat(when, today)?.rest ?? when;
    const day = takeTime(timeless, today)?.rest ?? timeless;
    if (!day || parseSpokenDate(day, today)?.rest === "") {
      const to = /^remind\s+me\s+((?:to|that)\s.+)$/i.exec(order)?.[1];
      // The capital only opened the sentence: "Next week add a task to call Bob".
      const day = when.replace(/^(?:the|tomorrow|today|tonight|next|this|on|in|at|by|every|end|later)\b/i, (w) => w.toLowerCase());
      said = to ? `remind me ${day} ${to}` : `${order} ${day}`;
    }
  }
  // "Put call mum on my list for Friday": the day is the task's, not the list's.
  const [, entry, day] = /^(?:add|put)\s+(.+?)\s+(?:to|on|onto)\s+(?:my|the)\s+(?:tasks|(?:(?:task|to-?\s?do)\s+)?list|to-?\s?dos?)[\s,]+(\S.*)$/i.exec(said) ?? [];
  if (entry && timed(takeRepeat(day, today)?.rest ?? day)) said = `add a task to ${entry.replace(/^(?:an?\s+)?(?:task|reminder|to-?do)\s+(?:to|for)\s+/i, "")} ${day}`;
  return said === h.said ? h : { ...h, said, key: keyOf(said) };
}
export function hear(transcript: string): Heard | null {
  // Only fully bracketed text is dropped whole; "thank you" may answer something.
  const { text: heard, asked } = uncourtly(unmark(transcript.normalize("NFC")).replace(NOISE, " ").replace(/\s+/g, " ").trim());
  if (!heard.replace(/\[[^\]]*\]|\([^)]*\)/g, "").replace(/[^\p{L}\p{N}]+/gu, "")) return null;
  // Lower case only: UM is a university.
  const fluent = tidy(
    heard.replace(/,?\s*(?<![\p{L}\p{N}'’-])(?:[Uu]+[mh]+|[Uu]hm|[Ee]r+m?)(?![\p{L}\p{N}'’-]),?/gu, " "),
  );
  const awake = tidy(strip(fluent, [WAKE]));
  const raw = keyOf(awake);
  if (!raw) return null;
  const thought = tidy(strip(fluent, [WAKE, FILLER]));
  const polite = strip(thought, [WAKE, FILLER, THANKS_FIRST, POLITE, LEADING]);
  const unwished = strip(polite, [WAKE, FILLER, POLITE, LEADING, WISH]);
  const lets = /^let['’]?s\b/i.test(strip(thought, [LEADING, FILLER]));
  const plainly = respell(tidy(unwished));
  const said = FOR_ME.test(plainly) && !isHard(plainly) ? plainly.replace(/\s+for\s+me$/i, "") : plainly;
  return {
    thought,
    asked: asked && !REQUEST.test(strip(thought, [LEADING, FILLER])),
    said,
    lets,
    wish: unwished !== polite && WISH.test(polite),
    key: keyOf(said),
    raw,
    words: strip(awake, [/^(?:actually|oh|ah+|well|hm+|so)[\s,]+(?=\S)/i]),
    full: keyOf(tidy(strip(tidy(heard), [WAKE]))),
    keep: { kind: "capture", text: sentence(thought) || sentence(awake) },
  };
}
