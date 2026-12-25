// Stage 2, matching: how well words fit a task or a note, and which one clearly wins.
// May use types, words and dates. Every cap that makes a match a guess belongs here.
import type { BriefItem } from "../brief.ts";
import { plain } from "../voiceBrief.ts";
import type { VoiceContext, VoiceNote } from "./types.ts";
import {
  bareWords,
  DETERMINER,
  fold,
  GENERIC_STEMS,
  IRREGULAR,
  isCommon,
  keyOf,
  skeleton,
  sound,
  spelled,
  stem,
  strip,
  TARGET_WORDS,
  TASK_WORDS,
  text,
  titleTokens,
  tokens,
  VERBS,
  words,
} from "./words.ts";
import { finalDate, SPAN } from "./dates.ts";

export const WINNER = 0.75;
const LEAD = 0.15;
export const PLAUSIBLE = 0.45;
// "I finished…" is often no more than a thought, so a task must fit better.
export const CLAIM = 0.55;
/** Close enough that a note, not the world outside, is meant. */
export const CLOSE = 0.75;
/** At or above this the name is as good as exact (see voiceTrust). */
export const SURE = 0.9;
/** The most a note's name can score that was not said exactly. */
export const NEARLY = 0.85;
/** An order that names its task by words no other task has. */
export const ONLY = 0.8;
/** The most a sentence can score that does not name the task in its own words. */
export const GUESS = 0.7;
export const OFFER = 4;

/** Edit distance, or limit + 1 as soon as it cannot be within the limit. */
function distance(a: string, b: string, limit = Infinity) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...next) > limit) return limit + 1;
    row = next;
  }
  return row[b.length];
}

export function alike(a: string, b: string) {
  if (a === b) return 1;
  // Chapter 3 is not nearly chapter 4.
  if (/\d/.test(a + b) || Math.min(a.length, b.length) < 3) return 0;
  const longest = Math.max(a.length, b.length);
  // One letter apart is a different person in "Sam" and "Pam", a slip in "contrakt".
  if (longest < 5) return distance(a, b, 1) <= 1 ? 0.4 : 0;
  const similarity = 1 - distance(a, b, Math.floor(longest / 4)) / longest;
  if (similarity >= 0.75) return similarity * 0.85;
  // "Kathryn" and "Catherine" only sound alike. Enough to ask, never to act.
  const sound = longest - Math.min(a.length, b.length) < 4 ? skeleton(a) : "";
  return sound.length >= 3 && sound === skeleton(b) && !isCommon(a) && !isCommon(b) ? 0.6 : 0;
}
/** One sound apart after the same beginning: "invest", "inverse" and "invoice". */
function soundsNear(a: string, b: string) {
  if (a === b || a[0] !== b[0] || Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 2) return false;
  if (/\d/.test(a + b)) return false;
  const [x, y] = [sound(a), sound(b)];
  return Math.max(x.length, y.length) >= 3 && x.slice(0, 2) === y.slice(0, 2) && distance(x, y, 1) <= 1;
}

/** "web site" and "website" are the same word: join what the other side writes as one. */
function joined(from: string[], to: string[]) {
  const out: string[] = [];
  for (let i = 0; i < from.length; i++) {
    const next = from[i + 1];
    // Stems have lost a final e: "voice mail" is "voicemail".
    const one = next && to.find((t) => t === from[i] + next || t === from[i] + "e" + next);
    out.push(one || from[i]);
    if (one) i++;
  }
  return out;
}
// Said around a verb without naming another thing or another deed: "I already paid it now".
const ADVERBS = words("already just also finally today now");
/** These may turn a verb into another deed: "got the milk out" is not "got the milk". */
const PARTICLES = words("up off out in on over away back down along through around");
/** `strict`: any spoken word the title does not have caps the score, so it is asked about. */
function score(phrase: string[], title: string[], strict = false) {
  if (strict) [phrase, title] = [joined(phrase, title), joined(title, phrase)];
  if (!phrase.length || !title.length) return 0;
  if (phrase.join(" ") === title.join(" ")) return 1;
  const cover = (from: string[], to: string[]) => from.map((a) => Math.max(...to.map((b) => alike(a, b))));
  const spoken = cover(phrase, title);
  const mean = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;
  const spokenPart = mean(spoken);
  let total = 0.6 * spokenPart + 0.4 * mean(cover(title, phrase));
  const missingNumber = phrase.some((t, i) => /\d/.test(t) && !spoken[i]);
  const hits = phrase.filter((_, i) => spoken[i] > 0);
  if (hits.length && hits.every((t) => GENERIC_STEMS.has(t))) {
    // "call mom" shares only "call" with "Call the supplier".
    if (spokenPart < 1) total *= 0.8;
    if (hits.length === 1) total = Math.min(total, GUESS);
  }
  // "Tom" is not "Sam", and "the rent deposit" is not "the rent", however well the rest fits.
  // Each title word answers for one spoken word.
  const times = (list: string[], w: string) => list.filter((x) => x === w).length;
  const inexact =
    missingNumber || (strict && phrase.some((t, i) => !ADVERBS.has(t) && !PARTICLES.has(t) && (spoken[i] < 1 || times(phrase, t) > Math.max(1, times(title, t)))));
  if (inexact) total = Math.min(total, GUESS);
  // A long name with one slip in it. Never for tasks, where that slip may be another person.
  const a = phrase.join("");
  const b = title.join("");
  const longest = Math.max(a.length, b.length);
  if (!strict && !inexact && longest >= 7) {
    const similarity = 1 - distance(a, b, Math.floor(longest * 0.1)) / longest;
    if (similarity >= 0.9) total = Math.max(total, similarity * 0.89);
  }
  return Math.round(total * 1000) / 1000;
}
/** Words one final e apart share a stem, but Dan is not Dane and a plan is not a plane. */
function otherWord(phrase: string, title: string) {
  const known = bareWords(title);
  return [...bareWords(phrase)].some((w) => w.length > 2 && !known.has(w) && (known.has(w + "e") || (w.endsWith("e") && known.has(w.slice(0, -1)))));
}
const OPPOSITES = ["on off", "in out", "up down", "to from", "before after", "over under", "with without"].flatMap((pair) => {
  const [a, b] = pair.split(" ");
  return [[a, b], [b, a]];
});
const WHOSE: Record<string, string> = { my: "my", our: "our", your: "your", his: "his", him: "his", her: "her", hers: "her", their: "their", them: "their" };
export const LINKS = words("to from for with about");
/** What each preposition introduces: "from checking to savings". */
function linked(raw: string[]) {
  const roles = new Map<string, Set<string>>();
  let at: Set<string> | undefined;
  for (const w of raw) {
    if (LINKS.has(w)) {
      at = roles.get(w) ?? new Set();
      roles.set(w, at);
    } else if (/^(?:on|in|at|by|before|after|off|out|up|down)$/.test(w)) at = undefined;
    else for (const t of tokens(w)) at?.add(t);
  }
  return roles;
}
/** The same words, the other way round: on for off, his for her, from A to B for B to A. */
export function contrary(phrase: string, title: string) {
  const [said, own] = [spelled(phrase), spelled(title)];
  const [heard, known] = [new Set(said), new Set(own)];
  if (OPPOSITES.some(([a, b]) => heard.has(a) && known.has(b) && !known.has(a))) return true;
  const whose = (list: string[]) => new Set(list.flatMap((w) => (WHOSE[w] ? [WHOSE[w]] : [])));
  const [theirs, owners] = [whose(said), whose(own)];
  // "My rent" may be plain "the rent" in the list; "his rent" is another one.
  if ([...theirs].some((w) => !owners.has(w) && (owners.size || !/^(?:my|our)$/.test(w)))) return true;
  const [a, b] = [linked(said), linked(own)];
  const elsewhere = (link: string, t: string) => [...b].some(([other, set]) => other !== link && set.has(t));
  const all = new Set(titleTokens(title));
  for (const [link, things] of a)
    for (const t of things) if (!b.get(link)?.has(t) && (elsewhere(link, t) || (b.get(link)?.size && all.has(t)))) return true;
  return false;
}
/** Verb and particle that only say the thing is finished: "paid off", "sent it out". */
const FINISHING = new Set("pay off,finish up,finish off,wrap up,send off,send out,send in,hand in,turn in,tick off,check off,cross off,sort out".split(",").map((pair) => pair.split(" ").map((w, i) => (i ? w : stem(w))).join(" ")));
/** A particle the title does not have, after a verb it does not merely finish: "cleaned out" for "Clean". */
export function strays(phrase: string, title: string) {
  const said = spelled(phrase);
  const own = spelled(title);
  const deed = (w: string) => stem(IRREGULAR[w] ?? w);
  return said.some((w, i) => {
    if (i === 0 || !PARTICLES.has(w) || own.includes(w)) return false;
    // "In" and "on" are mostly prepositions: "paid the rent in cash". Beside the verb or at the end they are not.
    if (/^(?:in|on|around|through|along|over)$/.test(w) && i < said.length - 1 && !(i === 1 && VERBS.has(deed(said[0])))) return false;
    // "Picked up" for "Pickup".
    if (own.includes(said[i - 1] + w) || own.includes(deed(said[i - 1]) + w)) return false;
    return !said.slice(0, i).some((v) => FINISHING.has(deed(v) + " " + w));
  });
}
const INDEFINITE: Record<string, string> = { a: "a", an: "a", un: "a", una: "a", some: "some", another: "another", any: "any" };
type Named = { word: string; stem: string; by?: string; plural: boolean };
/** Every word with what introduces it: "a", "the", or nothing. */
function introduced(words: string): Named[] {
  const out: Named[] = [];
  let by: string | undefined;
  for (const raw of fold(plain(words)).split(/[^\p{L}\p{N}'’]+/u).filter(Boolean)) {
    const word = raw.replace(/['’]s$|['’]/g, "");
    if (INDEFINITE[word]) by = INDEFINITE[word];
    // "Anna's requests" are those requests, as "the requests" are.
    else if (DETERMINER.has(word)) by = "the";
    else if (CIRCUMSTANCE.has(word) || word === "and") by = undefined;
    else {
      out.push({ word, stem: tokens(word)[0] ?? "", by, plural: /[^su]s$/.test(word) });
      if (/['’]s$/.test(raw)) by = "the";
    }
  }
  return out;
}
/** "A report" and "reports" are any report. The task is about one, unless its own title says it the same way. */
function indefinite(phrase: string, title: string) {
  const said = introduced(phrase);
  if (!said.some((w) => w.plural || (w.by && w.by !== "the"))) return false;
  const own = introduced(title);
  return said.some((w) => {
    const same = own.filter((o) => o.stem && o.stem === w.stem);
    if (!same.length) return false;
    if (w.by && w.by !== "the") return !same.some((o) => o.by === w.by);
    return w.plural && !w.by && !same.some((o) => o.plural || o.word === w.word);
  });
}
/** Not the same thing, however many words agree. */
const elsewise = (phrase: string, title: string) => otherWord(phrase, title) || contrary(phrase, title) || strays(phrase, title) || indefinite(phrase, title);
export function matchTasks(phrase: string, tasks: BriefItem[]): { item: BriefItem; score: number }[] {
  const spoken = tokens(phrase);
  // A long story is about no task in particular.
  if (spoken.length > TASK_WORDS) return [];
  return tasks
    .map((item) => ({ item, score: score(spoken, titleTokens(item.title), true) }))
    .filter((m) => m.score > 0)
    .map((m) => (m.score > GUESS && elsewise(phrase, m.item.title) ? { ...m, score: GUESS } : m))
    .sort(
      (a, b) =>
        b.score - a.score ||
        text(a.item.date ?? "9999", b.item.date ?? "9999") ||
        text(a.item.title, b.item.title) ||
        text(a.item.id, b.item.id),
    );
}
export function matchNotes(phrase: string, notes: VoiceNote[]): { note: VoiceNote; score: number }[] {
  const spoken = tokens(phrase);
  if (spoken.length > TASK_WORDS) return [];
  return notes
    .map((note) => ({ note, score: score(spoken, titleTokens(note.title)) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || text(a.note.title, b.note.title) || text(a.note.path, b.note.path));
}
/** The one clear winner, or the few that could be meant. */
export function settle<T extends { score: number }>(ranked: T[], floor = PLAUSIBLE): { winner?: T; options: T[] } {
  const [first, second] = ranked;
  // Every word of one title, and of no other: a longer title that begins the same is another thing.
  if (first?.score === 1 && second?.score !== 1) return { winner: first, options: [] };
  if (first?.score >= WINNER && first.score - (second?.score ?? 0) >= LEAD - 1e-9)
    return { winner: first, options: [] };
  return { options: ranked.filter((m) => m.score >= floor).slice(0, OFFER) };
}
export type Ranked = { item: BriefItem; score: number }[];
/** Tasks whose key word sounds like one that was said: "the inverse" for the
 *  invoice. Only ever offered, because it may have been another word. */
export function nearby(phrase: string, tasks: BriefItem[], all: boolean): BriefItem[] {
  const spellings = [phrase, phrase.replace(/-/g, ""), phrase.replace(/\bin[\s-]+(?=\p{L})/giu, "in")];
  const found = new Map<BriefItem, number>();
  for (const spoken of new Set(spellings.map((p) => tokens(p).join(" ")))) {
    const heard = spoken.split(" ").filter(Boolean);
    if (!heard.length || heard.length > TARGET_WORDS) continue;
    for (const task of tasks) {
      const title = titleTokens(task.title);
      const near = heard.map((a) => title.some((b) => soundsNear(a, b)));
      const hits = heard.filter((a, i) => near[i] || title.some((b) => alike(a, b) > 0.5)).length;
      if (near.some(Boolean) && (all ? hits === heard.length : hits * 2 >= heard.length))
        found.set(task, Math.max(found.get(task) ?? 0, hits / heard.length));
    }
  }
  return [...found].sort((a, b) => b[1] - a[1] || byDate(a[0], b[0])).slice(0, OFFER).map(([task]) => task);
}
const COURT = words("to with from for and call email text message meet ask tell pay send remind phone ring see visit invite thank");
const nameCache = new WeakMap<BriefItem[], Set<string>>();
/** Capitals in the middle of a title. The same word is a name in another title too. */
function namesIn(tasks: BriefItem[]) {
  let known = nameCache.get(tasks);
  if (!known) {
    known = new Set(
      tasks.flatMap((t) => plain(t.title).split(/\s+/).slice(1)).flatMap((w) => (/^\p{Lu}\p{Ll}/u.test(w) && !isCommon(spelled(w)[0] ?? "") ? tokens(w) : [])),
    );
    nameCache.set(tasks, known);
  }
  return known;
}
/** The title names someone, or has a number, that the sentence did not. */
function leavesOut(phrase: string, title: string, tasks: BriefItem[]) {
  const spoken = joined(tokens(phrase), titleTokens(title));
  const list = plain(title).split(/\s+/);
  const lower = !/\p{Lu}/u.test(title);
  return list.some((word, i) => {
    const own = tokens(word);
    if (!own.length || own.every((t) => spoken.includes(t))) return false;
    if (own.some((t) => /\d/.test(t))) return true;
    const common = isCommon(spelled(word)[0] ?? "");
    const opens = i === 0 || /[.:!?–—-]$/.test(list[i - 1]);
    if (/^[^\p{L}]*\p{Lu}/u.test(word) && (!opens || (!common && (i > 0 || /['’]s$/.test(word))))) return true;
    return !common && i > 0 && (namesIn(tasks).has(own[0]) || (lower && COURT.has(fold(list[i - 1]))));
  });
}
/** A content word of the title that was not said. All of them count, names and numbers too, but the verb the
 *  title opens with: "the rent" is all of "Pay the rent", "the bill" is not all of "Pay electricity bill". */
export function leavesUnsaid(phrase: string, title: string) {
  const own = titleTokens(title);
  const spoken = joined(tokens(phrase), own);
  const verb = partsOf(title)[0]?.verb;
  const small = new Set([...CIRCUMSTANCE, ...PARTICLES, ...DETERMINER].flatMap((w) => tokens(w)));
  const content = joined(own, spoken).filter((t) => !small.has(t));
  const at = verb ? content.indexOf(verb) : -1;
  return content.some((t, i) => i !== at && !spoken.includes(t));
}
/** The words are only the name of a person in the title: "Sam is done" says that Sam is. */
export function onlyNames(phrase: string, title: string) {
  const names = plain(title).split(/\s+/).slice(1).filter((w) => /^\p{Lu}\p{Ll}/u.test(w)).flatMap((w) => tokens(w));
  return tokens(phrase).every((t) => names.includes(t));
}
/** "Drop off the parcel" is not done when it was dropped. */
function missesTurn(phrase: string, title: string) {
  const heard = spelled(phrase);
  return spelled(title).some((w) => /^(?:off|back|away|down)$/.test(w) && !heard.includes(w));
}
const TURNS = words("up off out down in on over away back through along together");
/** Where the thing itself ends and its circumstances begin: "for the party", "about the venue". */
export const CIRCUMSTANCE = words(
  "for about to with from at on in before after by until till of over under through via against during regarding re without if whether that when because who what how why so while near around between",
);
/** Said after the thing, naming no other: "call Sam back tomorrow". */
const AFTERWARDS = words(
  "back again today tonight tomorrow asap now soon early late up off out away down in on over together please properly monday tuesday wednesday thursday friday saturday sunday",
);
type Part = { verb?: string; head?: string };
const partsSeen = new Map<string, Part[]>();
/** Each thing a title is about: its verb and the head word of its direct object.
 *  "Buy milk and bread" has two, "Buy balloons for the party" only the balloons. */
export function partsOf(title: string): Part[] {
  const known = partsSeen.get(title);
  if (known) return known;
  const own = plain(title).replace(/\([^)]*\)/g, " ").replace(/^.*\S:\s+(?=\S)/, "");
  const pieces = own.split(/(\s+(?:and|then|plus|or|&|\+|[-–—])\s+|\s*\/\s*|[,;.!?]\s+)/i);
  /** The words of the last circumstance, while "and" may still go on with it: "for the board and the managers". */
  let trailing = "";
  const parts = pieces
    .filter((_, i) => i % 2 === 0)
    .map((piece, n): Part => {
      const list = spelled(piece.replace(/^\s*(?:(?:then|and|also|to|please)\s+)+/i, "").replace(/^(take\s+care|get\s+rid|get\s+hold|keep\s+track)\s+of\s/i, "take "));
      const opens = list.length > 1 && (DETERMINER.has(list[1]) || /^(?:up|off|out|down|away|back)$/.test(list[1]));
      let at = 0;
      let verb: string | undefined;
      if (list.length && (opens || VERBS.has(stem(list[0]))) && !DETERMINER.has(list[0])) {
        verb = tokens(list[0])[0];
        at = 1;
        while (at < list.length && TURNS.has(list[at])) at++;
      }
      const alike = (a: string, b: string) => /^(?:the|my|our|an?)\s/i.test(a) === /^(?:the|my|our|an?)\s/i.test(b) && /^\p{Lu}/u.test(a) === /^\p{Lu}/u.test(b);
      if (trailing && !verb && /^\s*and\s*$/i.test(pieces[n * 2 - 1]) && alike(trailing, piece)) return {};
      trailing = "";
      const group: string[] = [];
      for (const word of list.slice(at)) {
        if (CIRCUMSTANCE.has(word)) {
          if (!group.length) continue;
          trailing = piece.trim().split(/\s+(?:for|about|to|with|from|at|on|in|before|after)\s+/i).pop()!;
          break;
        } else if (tokens(word).length) group.push(word);
      }
      while (group.length > 1 && (AFTERWARDS.has(group[group.length - 1]) || /^\d+$/.test(group[group.length - 1]))) group.pop();
      return { verb, head: group.length ? tokens(group[group.length - 1])[0] : undefined };
    })
    .filter((p) => p.verb || p.head);
  if (partsSeen.size > 20_000) partsSeen.clear();
  partsSeen.set(title, parts);
  return parts;
}
/** The words name everything the task is about. "The party" does not name "Buy balloons for the
 *  party", nor the milk "Buy milk and bread", nor the washing "Wash the car". */
function namesObject(phrase: string, title: string) {
  const own = titleTokens(title);
  const spoken = tokens(phrase);
  const said = new Set(joined(spoken, own));
  if ([...said].join(" ") === own.join(" ")) return true;
  // "The website" for a title that writes "web site".
  own.forEach((t, i) => {
    const next = own[i + 1];
    if (next && spoken.some((w) => w === t + next || w === t + "e" + next)) said.add(t).add(next);
  });
  const parts = partsOf(title);
  // "I paid the rent and the gym" leaves "Pay the rent and cancel the gym" half done.
  const byVerb = !!parts[0]?.verb && said.has(parts[0].verb);
  return parts.length > 0 && parts.every(({ verb, head }) => (head ? said.has(head) && !(byVerb && verb && !said.has(verb)) : said.has(verb!)));
}
/** One open task has every spoken word. `last` also asks that no other has its last one. */
function onlyOne(phrase: string, item: BriefItem, tasks: BriefItem[], last: boolean) {
  const title = titleTokens(item.title);
  const spoken = joined(tokens(phrase), title);
  if (!spoken.length || new Set(spoken).size < spoken.length || !spoken.every((t) => title.includes(t))) return false;
  if (elsewise(phrase, item.title)) return false;
  // "Email" alone may be any kind of thing; "the email" is one of them.
  if (spoken.every((t) => GENERIC_STEMS.has(t)) && spoken.length === 1 && spoken[0] === title[0] && !/^(?:the|my|our|that|this)\s/i.test(phrase)) return false;
  const another = (needed: string[]) => tasks.some((t) => t !== item && needed.every((a) => titleTokens(t.title).some((b) => alike(a, b) >= 0.6)));
  return !another(spoken) && (!last || !another(spoken.slice(-1)));
}
/** The open task a thing plainly belongs to: "the rent" for "Pay the rent", when no other has the rent in it. */
export function refersTo(thing: string, tasks: BriefItem[]): BriefItem | undefined {
  const spoken = tokens(thing);
  if (!spoken.length || spoken.length > TARGET_WORDS) return;
  const [only, another] = tasks.filter((t) => namesObject(thing, t.title) && onlyOne(thing, t, tasks, false));
  return another ? undefined : only;
}
/** A match is clear only when the task's own object was named in full.
 *  What else was left unsaid counts against a statement. An order for the only task with those words is plain enough. */
export function judged(phrase: string, ranked: Ranked, tasks: BriefItem[], order: boolean, claim: boolean): Ranked {
  return ranked
    .map((m) => {
      const { title } = m.item;
      const names = m.score > PLAUSIBLE && leavesOut(phrase, title, tasks);
      if (!namesObject(phrase, title)) return { ...m, score: Math.min(m.score, GUESS) };
      if (order && onlyOne(phrase, m.item, tasks, names)) return { ...m, score: Math.max(m.score, ONLY) };
      return names || (claim && m.score > GUESS && (missesTurn(phrase, title) || leavesTopic(phrase, title))) ? { ...m, score: Math.min(m.score, GUESS) } : m;
    })
    .sort((a, b) => b.score - a.score);
}
export const byDate = (a: BriefItem, b: BriefItem) =>
  text(a.date ?? "9999", b.date ?? "9999") || a.priority - b.priority || text(a.title, b.title);

/** Names what the thing was about: "Email Sam about the venue", "Buy balloons for the party". */
const TOPIC = /^(.*\S)\s+(?:about|for|re|regarding)\s+(\S.*)$/i;
/** The title says what it is about, and the sentence has not one word of it: "I emailed Sam" may have been another email. */
function leavesTopic(phrase: string, title: string) {
  let topic = "";
  for (let rest = plain(title), m; (m = TOPIC.exec(rest)) && tokens(m[1]).length > 1; rest = m[1]) topic = m[2] + " " + topic;
  const own = tokens(topic);
  const spoken = joined(tokens(phrase), titleTokens(title));
  return own.length > 0 && !own.some((t) => spoken.includes(t));
}
/** The words that tell a task from the others are all there, whatever else was said. */
export function namesTask(phrase: string, tasks: BriefItem[]) {
  const spoken = new Set(tokens(phrase));
  return tasks.some((t) => {
    const own = titleTokens(t.title).filter((w) => !GENERIC_STEMS.has(w));
    return own.length > 0 && own.every((w) => spoken.has(w));
  }) || matchTasks(phrase, tasks)[0]?.score >= CLAIM;
}
/** Words after the target of an order that are no part of its name. */
const TRAILING =
  /[\s,]+(?:done|down|off|away|finished|completed?|undone|somehow|somewhere|again|back|up|forward|ahead|earlier|later|sooner|now|today|please|already|as|to|is|until|till|for|on|by|as\s+\S+|(?:the\s+)?(?:tasks?|note|reminder|to-?do)|(?:from|off)\s+(?:my|the)\s+(?:(?:to-?\s?do|task)\s+)?list)$/i;
/** Every spoken word is in one title, or the usual match would ask about it. */
export function fitsTask(phrase: string, tasks: BriefItem[]) {
  const spoken = tokens(phrase);
  if (!spoken.length || spoken.length > TARGET_WORDS) return false;
  if (matchTasks(phrase, tasks)[0]?.score >= GUESS) return true;
  if (spoken.every((t) => GENERIC_STEMS.has(t)) && !/^(?:the|my|our)\s/i.test(phrase)) return false;
  return tasks.some((t) => spoken.every((w) => titleTokens(t.title).includes(w)));
}
/** The last word before a day and the day itself stand together in a title: "Blue Monday" is what
 *  the task is called, and no day was given. */
export function dayInTitle(said: string, ctx: VoiceContext) {
  const day = finalDate(said, ctx.today);
  const before = day?.before.split(/\s+/).pop();
  if (!day || !before || /^(?:to|until|till|for|by|on|before|due|back|off)$/i.test(before)) return false;
  const name = ` ${keyOf(before + " " + day.phrase)} `;
  return ctx.tasks.some((t) => ` ${keyOf(plain(t.title))} `.includes(name));
}
/** The target of an order nobody could read: "the rent done tomorrow", "the rent or the milk". */
export function pointsAt(phrase: string, ctx: VoiceContext): boolean {
  const either = phrase.split(/\s*,?\s+or\s+/i);
  if (either.length > 1) return either.some((p) => pointsAt(p, ctx));
  if (fitsTask(phrase, ctx.tasks)) return true;
  const both = phrase.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i);
  if (both.length > 1) return both.every((p) => !!p && pointsAt(p, ctx));
  const ending = finalDate(phrase, ctx.today)?.before;
  const less = strip(ending ?? phrase, [TRAILING]).replace(SPAN, "").trim();
  return !!less && less !== phrase && pointsAt(less, ctx);
}
