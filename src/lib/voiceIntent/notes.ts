// Stage 3c, new notes and lines for a note. May use types, words, match, grammar, normalize and messages.
import { plain } from "../voiceBrief.ts";
import type { Intent, VoiceContext } from "./types.ts";
import {
  BASE,
  fold,
  GENERIC_STEMS,
  keyOf,
  sentence,
  TARGET_WORDS,
  tidy,
  titleTokens,
  tokens,
  wordCount,
} from "./words.ts";
import { GUESS, matchNotes, NEARLY, settle } from "./match.ts";
import { ADD_WHAT, CANNOT_ANSWER, NAME_IT, noNote, NOTHING_WAITING, ONE_AT_A_TIME } from "./messages.ts";
import { first, isHard, NO_TEXT, ORDERS_WORK } from "./grammar.ts";
import type { Heard } from "./normalize.ts";

// "Make a note that the roof leaks" is a thought; it needs "called" to be a title.
const NEW_NOTE = [
  /^(?:(?:make|create|start|begin|write)\s+(?:me\s+)?)?(?:an?\s+)?(?:new\s+)?(?:note|page)\s+(?:called|titled|named)\s+(.+)$/i,
  /^(?:(?:make|create|start|begin|write)\s+(?:me\s+)?(?:an?\s+)?new|create\s+(?:me\s+)?an?|(?:a\s+)?new)\s+(?:note|page)\s+(?!(?:that|to|from|taking|is|was|looks?|cold)\b)(?:(?:about|on|for)\s+)?(.+)$/i,
];
/** Where a new note's name ends and its first line begins. After "and", only words that hand over a
 *  text count: "and add milk", "and note that …", "and write that …". "Read and write" is a name. */
const FIRST_LINE =
  /^(.+?)(?:\s*[:;]\s+|,?\s+(?:saying(?:\s+that)?|that\s+says|with\s+the\s+(?:text|words|line|note))\s+|(?:\s*,\s*(?:and\s+)?|\s+and\s+)(?:then\s+)?(?:(?:note|add|write|say|put)\s+(?:down\s+|in\s+it\s+)?that\s+|(?:add|note(?!\s+(?:tak|book|pad|card)))\s+(?:(?:to\s+it|in\s+it|down)\s+)?))(.+)$/i;
/** A full stop ends a name. "Dr. Smith" and "J. Bach" go on. */
const STOPPED = /(?<!\b(?:dr|mr|mrs|ms|st|vs|prof|jr|sr|no|etc|approx|inc|\p{L}|[ei]\.[ge]))\.\s+(?=\S)|[!?]\s+(?=\S)/giu;
/** Where another sentence may begin inside what was said after "called". */
const GOES_ON = /\s*[,;]\s*(?:and\s+)?(?:(?:then|also)\s+)?|\s+(?:and|then|also)\s+(?:(?:then|also)\s+)?/gi;
/** Verbs and question words. "Weekly review", "my tasks for Friday" and "report due Friday" are things, and part of a name. */
const SPEAKS = /^(?:open|show|go|take|start|do|check|read|give|begin|play|brief|tell|list|search|find|look|what|when|which|how|who|is|are|am|any)\b/i;
/** Words that are a sentence of their own, an order, a claim or a question, and no part of a note's name. */
function commands(words: string, follow: (words: string) => Intent | null): boolean {
  if (wordCount(words) < 2) return false;
  const intent = follow(words);
  switch (intent?.kind) {
    case "act":
    case "choose":
    case "many":
    case "decision":
    case "create-note":
    case "add-to-note":
    case "undo":
      return true;
    case "no-match":
      return intent.action !== "focus";
    case "task":
      return !intent.implied || ORDERS_WORK.test(words);
    case "unsupported":
      return ![CANNOT_ANSWER, NOTHING_WAITING].includes(intent.message);
    case "open":
      // "Create a note called Ideas", when there is one.
      return SPEAKS.test(words) || !!first(NEW_NOTE, words);
    case "choose-note":
    case "search":
    case "navigate":
    case "brief":
    case "answer":
      return SPEAKS.test(words);
    default:
      return false;
  }
}
/**
 * The name and first line of a new note, or null when a second command was said with it.
 * The name ends at a full stop, "!" or "?", at the words that hand over a first line, or before
 * anything that is a sentence of its own. Plain text after a full stop is the first line.
 */
function namedNote(made: string, follow: (words: string) => Intent | null): { name: string; body: string } | null {
  const line = FIRST_LINE.exec(made);
  const stop = [...made.matchAll(STOPPED)][0];
  const at = line ? line[1].length : made.length;
  const end = stop && stop.index < at ? stop.index : at;
  // The words after a colon or "saying" are dictated, whatever they say.
  const dictated = !!line && end === at && /^(?:\s*[:;]|,?\s+(?:saying|that\s+says|with\s+the)\b)/i.test(made.slice(at));
  for (const m of made.matchAll(GOES_ON)) if (m.index < end || (m.index === end && !dictated)) if (commands(made.slice(m.index + m[0].length), follow)) return null;
  if (!dictated) for (const m of made.matchAll(STOPPED)) if (commands(made.slice(m.index + m[0].length), follow)) return null;
  if (end < at) return { name: made.slice(0, end), body: made.slice(end + stop[0].length) };
  return { name: line?.[1] ?? made, body: line?.[2] ?? "" };
}
/** "Note in Project Atlas that …", "add a note to Project Atlas saying …" */
const NOTE_IN =
  /^(?:(?:add|append|make|take|leave|put|write|drop|jot\s+down)\s+(?:an?|another)\s+(?:(?:new|quick|short|little)\s+)?(?:note|line)|note)\s+(?:in|into|on|to|under)\s+(?!(?:self|myself)\b)(?:(?:the|my)\s+)?(\S.*)$/i;
const ADD_SAYING = /^(?:add|append)\s+(?:to|in|into|on)\s+(?:(?:the|my)\s+)?(\S.*\ssaying\s.*)$/i;
const SAYING = /\s*:\s+|,?\s+(?:that\s+says|saying(?:\s+that)?|to\s+say(?:\s+that)?|that)\s+(?=\S)/gi;
const unquoted = (words: string) => words.replace(/^[\s"“”„«»'‘]+|[\s"“”„«»'’.,]+$/g, "");
const ADD_TO = /^(add|append|put|write)\s+(?:(?:this|that|it)\s+|(?<=^(?:add|append)\s+)a\s+(?:new\s+)?(?:note|line)\s+)?(?:to|in|into|on)\s+(?:(?:the|my)\s+)?(.+)$/i;
const ADD_X_TO = /^(?:(?:add|append)|put)\s+(.+)\s+(?:to|in|into|on)\s+(?:(?:the|my)\s+)?(.+?)(?:\s+(?:note|page))?$/i;
/** Lists that hold tasks here, not a note of that name. */
const TASK_LIST = /^(?:(?:to-?\s?do|task)s?(?:\s+list)?|list)$/i;

const NAMELESS = /^(?:(?:please )?(?:make|create|start|begin)(?: me)? (?:an? )?(?:new )?|(?:an? )?new |write (?:an? )?new )(?:note|page)(?: (?:called|titled|named|about|on|for))?$|^(?:an? )?(?:note|page) (?:called|titled|named)$/;

/** "New note called …" and "add to <note>: …". Null when the sentence is about something else.
 *  `follow` reads words as a sentence of their own (commands.ts, which this module may not use). */
export function aboutNote(h: Heard, ctx: VoiceContext, follow: (words: string) => Intent | null): Intent | null {
  if (NAMELESS.test(h.key)) return { kind: "unsupported", message: NAME_IT };
  const made = first(NEW_NOTE, h.said);
  // Fixed words such as "the new page is live" are statements, not titles.
  if (made && !/^\S+\s+(?:is|are|was|were|has|had|looks?)\b/i.test(made)) {
    // "…called Supplier ideas: check lead times" carries its first line.
    const parts = namedNote(made, follow);
    if (!parts) return { kind: "unsupported", message: ONE_AT_A_TIME };
    const { name, body } = parts;
    const title = sentence(unquoted(name));
    // It is there already: offered, never made twice. A first line would go to its end.
    const there = title && ctx.notes.find((n) => keyOf(plain(n.title)) === keyOf(title));
    if (there) return body ? { kind: "add-to-note", note: there, text: sentence(body), confidence: GUESS } : { kind: "open", note: there, confidence: GUESS };
    if (title && wordCount(title) <= TARGET_WORDS) return { kind: "create-note", title, ...(body ? { body: sentence(body) } : {}) };
  }
  // "Add a task to call Sarah" is a task, even with a note called "Call Sarah".
  if (isHard(h.said)) return null;
  const bareName = (name: string) => keyOf(plain(name)).replace(/^(?:the|my) /, "");
  /** `whole`: only the note of exactly this name. */
  const into = (name: string, text: string, whole = false): Intent | null => {
    const line = tidy(text);
    if (!line || wordCount(name) > TARGET_WORDS) return null;
    const called = name.replace(/\s+(?:note|page)$/i, "");
    const exact = [name, called].map((n) => ctx.notes.filter((note) => bareName(note.title) === bareName(n))).find((n) => n.length === 1)?.[0];
    if (exact) return { kind: "add-to-note", note: exact, text: line, confidence: 1 };
    const { winner } = whole ? { winner: undefined } : settle(matchNotes(called, ctx.notes));
    // "Project at Atlas" has every word and one more: near enough to ask.
    return winner ? { kind: "add-to-note", note: winner.note, text: line, confidence: Math.min(winner.score, NEARLY) } : null;
  };
  /** A title with a colon or a comma of its own: "Budget: 2026". */
  const titled = (cuts: { name: string; text: string }[]) => {
    for (const { name, text } of cuts.slice(1)) {
      const found = into(name, text, true);
      if (found?.kind === "add-to-note" && /[:;,.]\s/.test(plain(found.note.title))) return found;
    }
    return null;
  };
  // "That" is part of the frame here, so the line starts a sentence of its own.
  const spot = NOTE_IN.exec(h.said)?.[1] ?? ADD_SAYING.exec(h.said)?.[1];
  const said = spot ? [...spot.matchAll(SAYING)].map((m) => ({ mark: m[0].trim(), name: spot.slice(0, m.index), text: spot.slice(m.index + m[0].length) })) : [];
  // The forms the rules below already read keep their words as they are.
  if (said.length && (!ADD_TO.test(h.said) || /\bsay(?:s|ing)?\b/i.test(said[0].mark))) {
    for (const whole of [true, false])
      for (const { name, text } of whole ? said : said.slice(0, 1)) {
        const found = into(name, sentence(text), whole);
        if (found) return found;
      }
    // "Note in passing that Sam called" is a thought; "add … saying" names a note.
    if (/^(?:add|append)\b/i.test(h.said) && !BASE.has(fold(said[0].name.split(/\s+/)[0])) && !TASK_LIST.test(said[0].name)) return { kind: "unsupported", message: noNote(said[0].name.replace(/\s+(?:note|page)$/i, "")) };
  }
  // "In Project Atlas note that the supplier called"
  const inside = /^(?:in|into|on|to|under)\s+(?:(?:the|my)\s+)?(\S.*)$/i.exec(h.said)?.[1];
  if (inside) {
    const spots = [...inside.matchAll(/,?\s+(?:please\s+)?(?:(?:note\s+)?(?:(?:write|jot|put|add)(?:\s+down)?(?:\s*:|\s+that)|(?:write|jot)\s+down)|note(?:\s+down)?(?:\s*:|\s+that)?)\s+(?=\S)/gi)].map((m) => ({ name: inside.slice(0, m.index), text: inside.slice(m.index + m[0].length) }));
    for (const whole of [true, false])
      for (const { name, text } of spots) {
        const found = NO_TEXT.test(text) ? null : into(name, sentence(text), whole);
        if (found) return found;
      }
  }
  const [, verb = "", rest] = ADD_TO.exec(h.said) ?? [];
  if (rest) {
    // With punctuation the note's name ends there; without it, a note whose
    // own title opens the rest names itself.
    // "Write to Sarah" is a letter: these verbs need a colon or the word "note".
    const loose = /^(?:put|write)$/i.test(verb);
    const cuts = [...rest.matchAll(/\s*([:;,.])\s+(?=\S)/g)].map((m) => ({ mark: m[1], name: rest.slice(0, m.index), text: rest.slice(m.index + m[0].length) }));
    const cut = cuts.find((c) => c.name);
    const firm = !!cut && (!loose || cut.mark === ":" || /\s(?:note|page)$/i.test(cut.name));
    const named = firm ? (into(cut.name, cut.text, true) ?? titled(cuts)) : null;
    if (named) return named;
    const key = keyOf(rest);
    const heads = ctx.notes
      .map((note) => ({ note, head: keyOf(plain(note.title)) }))
      .filter(({ head }) => head && key.startsWith(head + (loose ? " note " : " ")))
      .sort((a, b) => b.head.length - a.head.length);
    // "Add to shopping list milk, eggs and bread" is a list. What a colon follows is a name, and
    // so is "Sarah Connor, …": the note called Sarah is somebody else's.
    const extra = cut && heads[0] ? cut.name.split(/\s+/).slice(heads[0].head.split(" ").length) : [];
    const listed = !firm || (/[,.]/.test(cut!.mark) && extra.length > 0 && !/^\p{Lu}\p{Ll}/u.test(extra[0]));
    if (heads[0] && listed) {
      const skip = heads[0].head.split(" ").length;
      const said = rest.split(/\s+/);
      const text = tidy(said.slice(skip).join(" ").replace(/^(?:note|page)\b[\s:,]*/i, "").replace(/^that\s+/i, ""));
      // One comma may as well close a longer name.
      const sure = !firm || cuts.length > 1 || /\s(?:and|or)\s/i.test(cut!.text) || wordCount(cut!.name) - skip > 2;
      if (text) return { kind: "add-to-note", note: heads[0].note, text, confidence: sure ? 1 : GUESS };
    }
    // "Add to Atlas call the supplier": the longest beginning that is only words of one note's name.
    if (!firm && !loose && !heads[0]) {
      const said = rest.split(/\s+/);
      for (let n = Math.min(said.length - 1, TARGET_WORDS); n > 0; n--) {
        const name = said.slice(0, n).join(" ");
        const spoken = tokens(name);
        const found = spoken.length ? into(name, said.slice(n).join(" ").replace(/^(?:note|page)\b[\s:,]*/i, "").replace(/^that\s+/i, "")) : null;
        if (found?.kind === "add-to-note" && spoken.every((t) => titleTokens(found.note.title).includes(t)) && !spoken.every((t) => GENERIC_STEMS.has(t)) && tokens(said[n - 1]).length)
          return { ...found, confidence: Math.min(found.confidence, GUESS) };
      }
    }
    const near = firm ? into(cut!.name, cut!.text) : null;
    if (near) return near;
    if (firm && (!loose || /\s(?:note|page)$/i.test(cut!.name)) && !TASK_LIST.test(cut!.name) && (cut!.mark !== "." || heads[0])) return { kind: "unsupported", message: noNote(cut!.name.replace(/\s+(?:note|page)$/i, "")) };
    if (!loose && into(rest, "x")) return { kind: "unsupported", message: ADD_WHAT };
  }
  // "Add milk to the shopping list": only when the list is a note of that name.
  const moved = ADD_X_TO.exec(h.said);
  if (!moved) return null;
  // "Put the chairs in the garden": things are put in places too, so only an exact name counts.
  if (/^put\b/i.test(h.said) && !/\s(?:note|page)$/i.test(h.said)) {
    const name = keyOf(moved[2]);
    const note = ctx.notes.find((n) => keyOf(plain(n.title)) === name);
    if (!note || NO_TEXT.test(moved[1])) return null;
    return { kind: "add-to-note", note, text: tidy(moved[1]), confidence: name.includes(" ") ? 1 : GUESS };
  }
  // "Milk to Project Atlas and eggs to Sarah" is two lines for two notes.
  for (const m of h.said.matchAll(/\s*(?:,\s*(?:and\s+)?|\s(?:and|then)\s+)(?:add\s+)?/gi)) {
    const [left, right] = [ADD_X_TO.exec(h.said.slice(0, m.index)), ADD_X_TO.exec("add " + h.said.slice(m.index! + m[0].length))];
    const one = left && into(left[2], left[1]);
    if (!one) continue;
    const two = right && into(right[2], right[1]);
    const whole = (part: RegExpExecArray) => !NO_TEXT.test(part[1]) && !/\s(?:to|into)\s/i.test(part[1]);
    if (two && whole(left) && whole(right)) return { kind: "many", steps: [one, two] };
    return { kind: "unsupported", message: ONE_AT_A_TIME };
  }
  const added = into(moved[2], moved[1]);
  return added && NO_TEXT.test(moved[1]) ? { kind: "unsupported", message: ADD_WHAT } : added;
}
