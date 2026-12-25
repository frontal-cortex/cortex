// Stage 0, days: what a sentence says about time, what is lost of it, and days that belong to a name.
// May use words (and ../voiceDates.ts, which reads one date).
import { addDays, parseSpokenDate, passedThisYear, takeRepeat, takeTime } from "../voiceDates.ts";
import { fold, wordCount, words } from "./words.ts";

/** The date only when it is the last thing said, with the words before it. */
export function finalDate(said: string, today: string) {
  const found = parseSpokenDate(said, today);
  if (!found || !said.endsWith(found.phrase)) return null;
  return { ...found, before: said.slice(0, said.length - found.phrase.length).trim() };
}
/** A date anywhere in an explicit reminder, unless it describes something:
 *  "the friday report", "ask Sam about friday". */
export function anyDate(said: string, today: string) {
  const found = parseSpokenDate(said, today);
  if (!found) return null;
  const at = said.lastIndexOf(found.phrase);
  return describes(said.slice(0, at), found.phrase, said.slice(at + found.phrase.length)) ? null : found;
}

const TIME_CAVEAT = "Cortex keeps the date, not the time.";
export const REPEAT_CAVEAT = "Repeating is not set by voice.";
const PART_OF_DAY = /morning|afternoon|evening|(?<!fort)night|tarde|noche|por\s+la/i;
const NO_DUE = "I didn’t catch the date, so it has no due date.";
const DAY_PASSED = "That day has passed, so it has no due date.";
export const MONTH_NAME = "(?:january|february|march|april|may|june|july|august|september|october|november|december)";
const AMOUNT = "(?:\\d+|an?|a\\s+few|a\\s+couple(?:\\s+of)?|one|two|three|four|five|six|seven|eight|nine|ten)";
const PAST_DAY = new RegExp(
  `\\b(?:yesterday|last\\s+(?:night|week|month|year|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|${AMOUNT}\\s+(?:days?|weeks?|months?|years?)\\s+ago|ayer)(?!['’]|\\p{L})`,
  "iu",
);
export const DAY_NAME = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
export const SEASON = "(?:spring|summer|autumn|fall|winter)";
const MONTH_SAID = `(?:${MONTH_NAME}|(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\.?)`;
const UNITS = "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth";
/** "Twenty second", "thirtieth": a day of the month, whether there is such a day or not. */
const SPELLED_DAY = `(?:(?:twenty|thirty|forty)[\\s-](?:${UNITS})|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|\\p{L}+teenth|(?:twen|thir)tieth)`;
const DAY_ORDINAL = "\\d{1,3}(?:st|nd|rd|th)";
/** Nothing follows that the word before could belong to: "on 1st", never "on 1st Street". */
const DAY_ENDS = "(?=\\s*(?:$|[,.;!?]|(?:at|to|for|with|about|because|if|when|please)\\b))";
const NOT_A_DAY = "(?<!\\b(?:the|an?|my|our|your|his|her|their|its|some|any|more|much|every|each|this|that|i|we|he|she|they|you|who|in|of)\\s+|['’]s\\s+)";
const WHEN = "(?:on|by|before|until|till|after|around|from|starting|due)";
/** Words that say a day in a way no rule reads. Together with LOST_DATE below: what is left of these after
 *  parsing means that the day was lost, so the task is never quietly due today. */
const UNREAD_DAY = [
  // "Feb 30", "30th of Feb", "in Feb", "next Dec"
  `${MONTH_SAID}\\s+(?:the\\s+)?\\d{1,3}(?:st|nd|rd|th)?`,
  `(?!may\\b)${MONTH_SAID}\\s+(?:the\\s+)?(?:first|second|${SPELLED_DAY})`,
  `(?:\\d{1,3}(?:st|nd|rd|th)?|first|second|${SPELLED_DAY})\\s+(?:of\\s+)?${MONTH_SAID}`,
  `(?:in|early|mid|late|next|this|during|end\\s+of|start\\s+of|beginning\\s+of|middle\\s+of|${WHEN})[\\s-]+${MONTH_SAID}${DAY_ENDS}`,
  // "On 1st", "by twenty second", "on the 22"
  `(?:${WHEN}|for)\\s+(?:the\\s+)?(?:${DAY_ORDINAL}|first|second|${SPELLED_DAY})${DAY_ENDS}`,
  `(?:on|until|till|before)\\s+(?:the\\s+)?(?:\\d{1,2}|(?:twenty|thirty)(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?)${DAY_ENDS}`,
  // "Call Sam 20th", "call Sam twenty second", "call Sam sat"
  `${NOT_A_DAY}(?:${DAY_ORDINAL}|(?:twenty|thirty|forty)[\\s-](?:${UNITS})|\\p{L}+teenth|(?:twen|thir)tieth)${DAY_ENDS}`,
  `${NOT_A_DAY}(?:sat|sun)(?=[\\s.,;!?]*$)`,
  // "On payday", "on his birthday", "on Frizday", "by thurs", "someday"
  `(?:${WHEN}|this|next)\\s+(?:(?:the|my|our|your|his|her|their|\\p{L}+['’]s)\\s+)?\\p{L}+day${DAY_ENDS}`,
  `(?:on|by|before|until|till|this|next)\\s+(?:sund|mond|tues?|tuesd|wedn(?:es)?|wednesd|thurs?|thursd|frid|satur?|saturd)${DAY_ENDS}`,
  `some\\s?day${DAY_ENDS}|one\\s+of\\s+these\\s+days`,
].join("|");
const LOST_DATE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${UNREAD_DAY}|(?:this|next)\\s+(?:month|year|quarter|${SEASON})|(?:in|on|by|before|after|until|till|for)\\s+(?:the\\s+)?(?:new\\s+year|${SEASON})` +
    `|(?:in|within)\\s+(?:the\\s+next\\s+)?(?:(?!last|past)[\\w-]+\\s+){1,3}(?:days?|weeks?|fortnights?|months?|years?)` +
    `|${AMOUNT}\\s+(?:days?|nights?|weeks?|fortnights?|months?|years?)\\s+(?:from|after|before|later|hence)` +
    `|(?:in|on|by|before|until|till|early|mid|late|next|this|after|around|during|end\\s+of|start\\s+of|beginning\\s+of|middle\\s+of|half\\s+of|week\\s+of|day\\s+of)[\\s-]+${MONTH_NAME}` +
    `|${MONTH_NAME}\\s+\\d{1,3}(?:st|nd|rd|th)?|\\d{1,3}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_NAME}` +
    `|the\\s+(?:day|night|morning|week|weekend|month)\\s+(?:after|before)|(?:in|by|before|until|this|next)\\s+q[1-4]|(?:on|by|before|this|next)\\s+(?:sat|sun)` +
    `|the\\s+(?:\\d{1,3}(?:st|nd|rd|th)|(?:(?:twenty|thirty|forty)[\\s-])?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|\\w+teenth|\\w+tieth))(?=\\s*(?:$|[,.;!?]|(?:at|to|and|of|for|with|about|because|or)\\b))` +
    `|(?:over|before|after|during|until|by|for)\\s+the\\s+holidays|mid[\\s-]?(?:week|month|year)|(?:month|quarter|year)[\\s-]end` +
    `|(?:end|start|beginning|middle)\\s+of\\s+(?:(?:the|this|next)\\s+)*(?:week|month|quarter|term|semester|year|season|${SEASON})` +
    `|(?<!end\\s)of\\s+(?:the|each|every)\\s+month|\\d{4}-\\d{1,2}-\\d{1,2}` +
    `|(?:de|en)\\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)|(?:mes|a[ñn]o)\\s+que\\s+viene|pr[oó]ximo\\s+(?:mes|a[ñn]o)|fin\\s+de\\s+(?:semana|mes|a[ñn]o)|navidad|nochebuena|nochevieja|semana\\s+santa` +
    `|(?<![\\d/])\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?(?=\\s*(?:$|[,;!?]|(?:at|to|and|for|with|about|because)\\b)))(?!['’/]|\\p{L})`,
  "giu",
);
const DESCRIBES = /\b(?:the|a|an|my|our|your|his|her|their|about|of|from|since|than|like|if|whether|that|which|what)\s*$/i;
export const HOLIDAY =
  "(?:christmas|new\\s+year['’]?s|boxing|valentine['’]?s|mother['’]?s|father['’]?s|independence|labou?r|memorial|veterans|st\\.?\\s+patrick['’]?s|may)\\s+(?:day|eve)|bank\\s+holidays?|easter\\s+(?:sunday|monday)|christmas|xmas|easter|thanksgiving|halloween|hanukkah|chanukah|passover|ramadan|eid|diwali|new\\s+year['’]?s";
const CALENDAR = new RegExp(`(?<![\\p{L}\\p{N}])(?:${HOLIDAY}|${DAY_NAME}s?|weekends?|weekdays?|weeks?|fortnight(?:s|ly)?|months?|tomorrow|tonight|today|yesterday)(?!\\p{L}|-\\p{L})`, "giu");
/** "Ask Sam about Friday", "last week's report": the day is a subject, not a time. */
const SUBJECT_OF = /\b(?:about|of|like|if|whether|regarding|called|named)\s+(?:(?:the|a|an|my|our|your|his|her|their|last|next|this|coming|past|whole)\s+)*$/i;
const PART_OF = /\b(?:start|beginning|end|middle|rest|half|weeks?|weekend|days?|morning|eve|as|first|last|\w+day)\s+of\s+(?:(?:the|next|this|last)\s+)*$/i;
const AT_TIME = /\b(?:on|by|before|after|until|till|in|at|due|next|this|coming|around|every|each)\s+$/i;
const GOES_ON = /^(?:at|and|to|for|with|about|because|or|if|by|on|in|of|after|before|from|when|so|but|then|please|until|till|through|as|not|instead|week|fortnight|next|last|first|the|a|an|my|morning|afternoon|evening|night|noon|sometime|sharp|too|again|latest|que|para|a|y)$/i;
/** The words before a day make it part of a name or a subject: "the friday report", "ask about friday".
 *  "Call her tomorrow" and "send that in January" end on a person or a thing instead. */
function describes(before: string, day: string, after: string) {
  const next = /^\s+([\p{L}\p{N}]+)/u.exec(after)?.[1];
  const named = !!next && !GOES_ON.test(next);
  // "The end of the month report"
  if (named && /^the\s/i.test(day) && before.trim() && !AT_TIME.test(before)) return true;
  if (!DESCRIBES.test(before) || /\bno\s+later\s+than\s*$/i.test(before)) return false;
  if (!/\b(?:her|that)\s*$/i.test(before)) return true;
  return named && !/^(?:in|on|by|before|after|the|this|next)\b/i.test(day);
}
/** Verbs that ask for an object: with the day taken out, "read" and "listen to" have lost theirs. */
const NEEDS_OBJECT = words("read listen look watch play buy get see hear open send write find check visit try download stream finish return bring take make renew review");
const TAKES_WORKS = words("listen watch read play hear stream");
/** Words before a person or a place: "call Sam Friday", "dinner with Sam Friday". */
const BEFORE_NAME = words("to with for from at in about and of on call email text message phone ring meet ask tell pay remind see visit invite thank send");
const TITLED = /\b(?:The|Day|After|Tomorrow|Today|Tonight|Next|This|Week|Weekend|Morning|Afternoon|Evening|Night|Month|Year|End)\b/;
// A capital inside the sentence belongs to a title: "The Day After Tomorrow".
const ANNOUNCED = /(?:^\s*(?:On|By|Before|After|Until|Till|In|From|Starting)|\b(?:on|by|before|after|until|till|due|for|in|over|starting|from|since|than))\s+$/;
/** The day is part of a proper name: "The Day After Tomorrow", "Blue Monday", "Monday dot com". */
function partOfName(words: string, at: number, day: string) {
  const before = words.slice(0, at);
  const after = words.slice(at + day.length);
  if (/^(?:\.|\s+dot\s+)(?:com|org|net|io|app|co|ai|dev)\b/i.test(after)) return true;
  if (!before.trim() || ANNOUNCED.test(before)) return false;
  if (TITLED.test(day.replace(new RegExp(HOLIDAY, "gi"), ""))) return true;
  if (!/^\p{Lu}/u.test(day)) return false;
  // "Friday Night Lights", but "Friday December 19" is a day.
  if (/^\s+\p{Lu}\p{Ll}/u.test(after) && !new RegExp(`^\\s+(?:${MONTH_NAME}|${DAY_NAME})`, "i").test(after)) return true;
  // The capitalised words just before the day, and the word they hang on.
  const run = /^(.*?\S)\s+(?:\p{Lu}\p{Ll}[\p{L}\p{N}-]*\s+)+$/u.exec(before.replace(new RegExp(`(?:${DAY_NAME}|${MONTH_NAME}),?\\s+$`, "i"), ""))?.[1];
  if (!run) return false;
  const list = fold(run).split(/\s+/);
  return !BEFORE_NAME.has(list[list.length - 1]) || TAKES_WORKS.has(list[0]);
}
/** Without its day nothing is left but a verb that wants something. */
function bereft(rest: string, before: string, day: string) {
  const [verb, ...more] = fold(rest).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!NEEDS_OBJECT.has(verb) || !more.every((w) => /^(?:to|at|for|into|with|about|the|an?)$/.test(w))) return false;
  // "Read tomorrow" and "read on Friday" say when; "read the day after tomorrow" may say what.
  return more.length > 0 || (!ANNOUNCED.test(before) && (/^\p{Lu}/u.test(day) || /^the\s/i.test(day)));
}
/** A day, week or holiday was given as a time, and it is still in the words.
 *  `dated`: another day was read, so one inside a proper name needs no caveat. */
function calendarWords(words: string, dated: boolean) {
  if ([...words.matchAll(LOST_DATE)].some((lost) => !(dated && partOfName(words, lost.index, lost[0])) && !describes(words.slice(0, lost.index), lost[0], words.slice(lost.index + lost[0].length)))) return true;
  return [...words.matchAll(CALENDAR)].some((m) => {
    const before = words.slice(0, m.index);
    const after = words.slice(m.index! + m[0].length);
    if (/^['’]/.test(after) || (dated && partOfName(words, m.index!, m[0])) || (SUBJECT_OF.test(before) && !PART_OF.test(before))) return false;
    // "The Friday report" and "Christmas presents" name a thing.
    const next = /^\s+([\p{L}\p{N}]+)/u.exec(after)?.[1];
    return !next || GOES_ON.test(next) || AT_TIME.test(before);
  });
}
/** Date words that no rule could turn into a day, and what to say about them. */
export function lostDate(words: string, dated = false) {
  const past = PAST_DAY.exec(words);
  if (past && !describes(words.slice(0, past.index), past[0], words.slice(past.index + past[0].length))) return DAY_PASSED;
  return calendarWords(words, dated) ? NO_DUE : undefined;
}
// "Call Bob the Friday after …": taking the day out would leave half a date behind.
const DANGLES =
  /\b(?:after|since|between|around|within|during|through|throughout|past|except|not|next|last|following|every|each|other|any|some|one|no|very|mid|middle|or|the|a|in|of|(?:good|black|ash|holy))(?:\s+(?:on|by|before))?\s*$/i;
const PASSED_YEAR = "That day has passed this year, so it is set for next year.";
const RUNS_ON = new RegExp(`^\\s+(?:(?:the\\s+)?\\d{1,3}(?:st|nd|rd|th)\\b|or\\s+(?:so|two|three|four|five|six|more|later|sooner|earlier|\\d+|tomorrow|the\\s+(?:day|week)|${DAY_NAME})\\b|(?:of|after|before|from)\\s+(?:the\\s+)?(?:next|last|this|${HOLIDAY}|${DAY_NAME}|weekend|week|month|${MONTH_NAME})\\b)`, "i");
const UNTIL = /\b(?:until|till|hasta)(?:\s+(?:the|about|around))?\s*$/i;
/**
 * The words of a new task without its day, its time and its repeat. When any part
 * of a date is left over, the words stay as said and no day is set. `until` is a
 * day to wait for, never a day something is due, unless the caller snoozes.
 */
interface Dated {
  text: string;
  date: string | null;
  caveat?: string;
  lost: boolean;
}
export function dated(words: string, today: string, find: typeof anyDate, snoozing = false): Dated {
  const vague = find === anyDate && /^(?:later|some\s?time|at\s+some\s+point|eventually)\s+to\s+(.+)$/i.exec(words)?.[1];
  if (vague) {
    const inner = dated(vague, today, find);
    return inner.date ? inner : { text: vague, date: null, caveat: inner.caveat ?? NO_DUE, lost: true };
  }
  // "Next year to renew the domain": no day can be made of it, and it is not what the task is called.
  const year = find === anyDate && /^(?:(?:some\s?time|early|late(?:r)?)\s+)?next\s+year\s+to\s+(.+)$/i.exec(words)?.[1];
  if (year) return { text: year, date: null, caveat: NO_DUE, lost: true };
  // "On Friday to book a table for Saturday": the first day is the reminder's.
  const [, head, body] = /^(.+?)[\s,]+(?:to|that)\s+(.+)$/i.exec(words) ?? [];
  if (find === anyDate && head && wordCount(head) <= 8 && !UNTIL.test(head.split(/\s+/)[0])) {
    const day = parseSpokenDate(takeTime(head, today)?.rest ?? head, today);
    if (day && !day.rest) {
      const timed = !!takeTime(head, today) || PART_OF_DAY.test(day.phrase);
      return { text: body, date: day.date, caveat: timed ? TIME_CAVEAT : undefined, lost: false };
    }
  }
  // "Ask what's on for Friday": the day belongs to the question.
  const topic = snoozing ? null : /\b(?:what|who|which\s+\S+)(?:['’]?s|\s+(?:is|are|was|were))\s/i.exec(words);
  if (topic && parseSpokenDate(words.slice(topic.index), today)) return { text: words, date: null, caveat: NO_DUE, lost: true };
  const repeat = takeRepeat(words, today);
  const time = takeTime(repeat?.rest ?? words, today);
  const rest = time?.rest ?? repeat?.rest ?? words;
  const found = find(rest, today);
  const at = found ? rest.lastIndexOf(found.phrase) : -1;
  const named = !!found && !snoozing && (partOfName(rest, at, found.phrase) || bereft(found.rest, rest.slice(0, at), found.phrase));
  if (named) return { text: words, date: null, caveat: NO_DUE, lost: true };
  const damaged =
    !!found &&
    (DANGLES.test(rest.slice(0, at)) || RUNS_ON.test(rest.slice(at + found.phrase.length)) || (!snoozing && UNTIL.test(rest.slice(0, at))));
  const lost = lostDate(found?.rest ?? rest, !!found) ?? (damaged ? NO_DUE : undefined);
  if (lost) return { text: words, date: null, caveat: lost, lost: true };
  const caveats = [
    ...(found && passedThisYear(found, today) ? [PASSED_YEAR] : []),
    ...(repeat ? [REPEAT_CAVEAT] : []),
    ...(time || (found && PART_OF_DAY.test(found.phrase)) ? [TIME_CAVEAT] : []),
  ];
  return {
    text: found?.rest ?? rest,
    // "Every Monday" is the day itself; "every month on the 5th" is not.
    date: (repeat?.fixed ? repeat.date : null) ?? found?.date ?? repeat?.date ?? time?.date ?? null,
    caveat: caveats.join(" ") || undefined,
    lost: false,
  };
}

export const SPAN =
  /(?<!\bin\s+(?:a\s+)?)(?:\b(?:for|by)\s+)?\b((?:\d+|an?|(?:a\s+)?couple(?:\s+of)?|a\s+few|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen|twenty|thirty)\s+(?:days?|weeks?|fortnights?|months?|years?))$/i;
type Until = { target: string; until: string; far?: boolean };
export function snoozeUntil(said: string, today: string): Until | null {
  // "for two days" is a length here, though not a date anywhere else.
  const span = said.replace(SPAN, "in $1");
  const found = finalDate(span, today);
  if (!found) return { target: said, until: addDays(today, 1) };
  // Waking a task today would not snooze it. Do not invent another day.
  if (found.date <= today) return null;
  return { target: found.before.replace(/\s*\b(?:back|to|until|till|for|on|by)$/i, "").trim(), until: found.date, ...(passedThisYear(found, today) ? { far: true } : {}) };
}
/** "for two hours", "until 5 pm": a wait Cortex cannot keep, unless a day was also said. */
export function hoursOnly(said: string, today: string) {
  const time = takeTime(said.replace(/\bfor\s+(?=.+\b(?:minutes?|mins?|hours?)$)/i, "in "), today);
  return !!time && !finalDate(time.rest, today);
}
/** A snooze this long is more often misheard than meant. */
export const LONG_SNOOZE = 90;
