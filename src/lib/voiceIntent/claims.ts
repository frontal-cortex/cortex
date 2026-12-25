// Stage 3a, acting on a task: orders with a target, and sentences that say something is finished.
// May use everything up to grammar, and messages.
import { plain } from "../voiceBrief.ts";
import type { BriefItem } from "../brief.ts";
import type { Intent, TaskAction, VoiceContext } from "./types.ts";
import {
  BASE,
  DETERMINER,
  FALSE_PAST,
  FINISHES,
  fold,
  IRREGULAR,
  spelled,
  stem,
  TARGET_WORDS,
  titleTokens,
  tokens,
  UNFINISHED,
  VERBS,
  wordCount,
} from "./words.ts";
import {
  CIRCUMSTANCE,
  CLAIM,
  contrary,
  GUESS,
  judged,
  leavesUnsaid,
  matchTasks,
  nearby,
  ONLY,
  onlyNames,
  partsOf,
  PLAUSIBLE,
  type Ranked,
  settle,
  strays,
  SURE,
} from "./match.ts";
import { NOT_OFFERED, ONE_AT_A_TIME, WHICH_TASK } from "./messages.ts";
import { HEDGED, isIt, isPlace, ORDER, RECIPROCAL, TAKEN_OUT, UNSURE } from "./grammar.ts";

/** How sure a pronoun can be: an answer while the task is being read out, always a guess at any other time. */
const pointed = (ctx: VoiceContext) => (ctx.briefing ? ONLY : GUESS);
/** An action on "it": the task just handled or being read. */
export function onLast(action: TaskAction, ctx: VoiceContext, until?: string): Intent {
  if (!ctx.last) return { kind: "unsupported", message: WHICH_TASK };
  return { kind: "act", action, item: ctx.last, ...(until ? { until } : {}), confidence: pointed(ctx) };
}
const PLAN_LEAD = /^(?:(?:i|we|you)(?:['’](?:ll|m|re|ve))?\s+)?(?:(?:still|also|just|then|now|next|please|am|are|have|had|got|need|want|must|should|shall|will|can|could|going|gonna|gotta|to)\s+)+/i;
/** "Call Sam" beside "I finished chapter 3" is something to do, not a second thing that was done.
 *  `order`: after a bare "finish …", where "read chapter 4" cannot be the past. */
function ownClause(piece: string, order: boolean) {
  const lead = PLAN_LEAD.exec(piece)?.[0] ?? "";
  const list = spelled(piece.slice(lead.length).replace(/^(?:i|we|you)\s+/i, ""));
  if (list.length < (lead ? 1 : 2)) return false;
  const [verb, next] = list;
  if (/\b(?:need|want|must|should|shall|will|can|could|going|gonna|gotta|to)\s/i.test(lead) || /['’]ll\s/i.test(lead)) return true;
  if (/^(?:read|put|cut)$/.test(verb)) return order || !!lead;
  if (BASE.has(verb) || FALSE_PAST.test(verb) || ORDER.test(piece)) return true;
  // "Skype the team": no noun stands before "the".
  return DETERMINER.has(next) && !DETERMINER.has(verb) && !CIRCUMSTANCE.has(verb) && !IRREGULAR[verb] && !/(?:ed|ing)$|^(?:all|both|half|and|not)$/.test(verb);
}
export const clauses = (phrase: string) => phrase.split(SEPARATOR).filter((p) => p.trim());
/** A list that goes from what is finished to what is still to do. */
export const goesOn = (phrase: string, order: boolean) => clauses(phrase).slice(1).some((p) => ownClause(p, order));
interface Acting {
  /** "Done" was said before the things it is about, so it reaches no clause of its own after them. */
  leading?: "claim" | "order";
  until?: string;
  ranked?: Ranked;
  floor?: number;
  /** Also offer tasks that only sound like what was said. */
  guess?: boolean;
  weigh?: (phrase: string, ranked: Ranked) => Ranked;
  /** An explicit order: "mark … done", "snooze …", "focus on …". */
  order?: boolean;
}
export function act(action: TaskAction, phrase: string, ctx: VoiceContext, how: Acting = {}): Intent {
  const { until, ranked, floor, guess = true, order = false } = how;
  const weigh = (words: string, found: Ranked) => judged(words, how.weigh?.(words, found) ?? found, ctx.tasks, order, floor === CLAIM);
  if (isIt(phrase)) return onLast(action, ctx, until);
  // "Mark the first one done" with no list on screen is about no task at all.
  if (phrase.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).some((n) => isPlace(n, ctx.tasks.map((t) => t.title))))
    return floor === CLAIM ? { kind: "no-match", action, phrase } : { kind: "unsupported", message: NOT_OFFERED };
  const scored = weigh(phrase, ranked ?? matchTasks(phrase, ctx.tasks));
  const { winner, options } = settle(scored, floor);
  const extra = until ? { until } : {};
  /** Which task it is stays as clear as it was; that all of it was meant does not. */
  const sureness = (words: string, m: Ranked[number]) =>
    m.score > GUESS && leavesUnsaid(words, m.item.title) ? { confidence: GUESS, partial: true as const } : { confidence: m.score };
  if (how.leading && !(winner && winner.score >= SURE) && goesOn(phrase, how.leading === "order")) return { kind: "no-match", action, phrase };
  // "The invoice and the report" can name two tasks at once.
  if (!(winner && winner.score >= SURE)) {
    const names = phrase.split(/\s*,\s*(?:and\s+)?|\s+(?:and|y)\s+/i).filter(Boolean).map((n) => n.replace(/^(?:also|then)\s+(?=\S)/i, ""));
    // "The rent, not the invoice": what was taken out is never proposed.
    if (names.slice(1).some((n) => TAKEN_OUT.test(n))) return floor === CLAIM ? { kind: "no-match", action, phrase } : { kind: "unsupported", message: ONE_AT_A_TIME };
    if (names.length > 1 && names.length <= STEPS) {
      const pool = ranked ? ranked.map((m) => m.item) : ctx.tasks;
      // "I finished chapter 3 and Skype Bob": a title said in full may be an order.
      const order = (n: string, i: number, title: string) => !!how.leading && i > 0 && wordCount(n) > 1 && spelled(n)[0] === spelled(title)[0] && !DETERMINER.has(spelled(n)[0]);
      const each = names.map((n, i) => weigh(n, matchTasks(n, pool)).map((m) => (order(n, i, m.item.title) ? { ...m, score: Math.min(m.score, GUESS) } : m)));
      // Each name is matched as if it had been said alone; one near match is a guess.
      const steps = each.map((m, i) => {
        const { winner: one, options: few } = settle(m, floor);
        const item = one?.item ?? (few.length === 1 ? few[0].item : undefined);
        return item && { kind: "act" as const, action, item, ...extra, ...(one ? sureness(names[i], one) : { confidence: NEAR }) };
      });
      const sameTask = !!winner && each.every((m) => m.some((o) => o.item === winner.item));
      if (!sameTask) {
        const ids = new Set(steps.map((s) => s?.item.id));
        if (steps.every((s) => !!s) && ids.size === names.length) return { kind: "many", steps: steps as Intent[] };
        // One part names nothing: never act on the other alone.
        if (each.some((m) => m[0]?.score >= PLAUSIBLE))
          return floor === CLAIM ? { kind: "no-match", action, phrase } : { kind: "unsupported", message: ONE_AT_A_TIME };
      }
    }
  }
  if (winner) return { kind: "act", action, item: winner.item, ...extra, ...sureness(phrase, winner) };
  if (options.length)
    return { kind: "choose", action, options: options.map((o) => o.item), ...extra, phrase };
  const near = guess ? nearby(phrase, ctx.tasks, floor === CLAIM) : [];
  if (near.length) return { kind: "choose", action, options: near, ...extra, phrase };
  return { kind: "no-match", action, phrase };
}
// Finishing the milk is not buying it.
const HAND_OVER = new Set("buy get order bring collect pick return sell donate".split(" ").map(stem));
/** A claim about a thing whose task has another verb is a guess: "the milk is finished"
 *  for "Buy milk". `state`: the thing was said to be done, not that anyone did it. */
const unspoken = (state: boolean) => (phrase: string, ranked: Ranked) => {
  const spoken = tokens(phrase);
  return ranked.map((m) => {
    const verb = titleTokens(m.item.title)[0];
    return spoken.includes(verb) || !(state || HAND_OVER.has(verb)) ? m : { ...m, score: Math.min(m.score, GUESS) };
  });
};
/** "I'm done with the dentist" for "Call the dentist": the verb of the task was not said. */
const unnamed = (phrase: string, ranked: Ranked) => {
  const spoken = tokens(phrase);
  return ranked.map((m) => {
    const verb = partsOf(m.item.title)[0]?.verb;
    return !verb || spoken.includes(verb) || FINISHES.has(verb) ? m : { ...m, score: Math.min(m.score, GUESS) };
  });
};
/** "Called off", "put off", "gave up", "left out": the small word turns the verb around. */
const TURNED = /^(?:(?:call(?:ed)?|put|write|wrote|written|leave|left|back(?:ed)?)\b.*\b(?:off|out)|(?:give|gave|given|make|made|hold|held|broke|broken|threw|messed|screwed)\b.*\bup|(?:throw|threw|thrown|missed)\b.*\bout)\b/i;
const ACQUIRE = "buy get pick collect grab fetch".split(" ");
/** "The rent is done" says it of the task by its thing. "Sam is done" says it of Sam. */
const toldDone = (phrase: string, ranked: Ranked) => ranked.map((m) => (onlyNames(phrase, m.item.title) ? { ...m, score: Math.min(m.score, GUESS) } : m));
export interface Claim {
  verb?: string;
  /** The thing was said to be done, not that anyone did it. */
  state?: boolean;
  /** It was said with the word "done", which is said of a task. Milk that is "finished" is used up. */
  done?: boolean;
  order?: boolean;
  /** The words after "sorted", "took care of" and the like. */
  wrapped?: string;
  handed?: boolean;
  /** "Got the rent and the invoice done": the word comes last and is about all of it. */
  shared?: boolean;
  /** "Done with the dentist" does not say what was done. */
  loosely?: boolean;
}
/** Something the user says is finished. Null when no task fits: then it is a thought. */
export function finishedSaying(phrase: string, ctx: VoiceContext, { verb, state = false, done, order, wrapped, handed, shared, loosely }: Claim = {}): Intent | null {
  const leading = state || order || shared ? undefined : ("claim" as const);
  if (HEDGED.test(phrase) || UNSURE.test(phrase) || wordCount(phrase) > TARGET_WORDS) return null;
  const leads = (title: string, base: string) => titleTokens(title)[0] === base;
  const settled = (intent: Intent) => (intent.kind === "no-match" ? null : intent);
  if (verb) {
    // "I called Sam" says nothing about "Email Sam": the verb must be the task's own.
    const base = IRREGULAR[fold(verb)] ?? fold(verb);
    const own = stem(base);
    const said = verb + " " + phrase;
    const undone = UNFINISHED.has(own);
    const turned = TURNED.exec(said)?.[0].split(/\s+/).pop()?.toLowerCase();
    let ranked = matchTasks(said, ctx.tasks).filter(
      (m) => titleTokens(m.item.title).includes(own) && (!undone || leads(m.item.title, own)) && (!turned || spelled(m.item.title).includes(turned)),
    );
    // The verb inside "Review the signed contract", or the second half of a task.
    ranked = ranked.map((m) => (leads(m.item.title, own) ? m : { ...m, score: Math.min(m.score, GUESS) }));
    if (own === "get")
      for (const other of ACQUIRE.filter((v) => v !== "get"))
        ranked.push(...matchTasks(other + " " + phrase, ctx.tasks.filter((t) => leads(t.title, stem(other)))));
    ranked.sort((a, b) => b.score - a.score);
    const intent = settled(act("done", said, ctx, { ranked, floor: CLAIM, order, guess: !undone && !turned, leading }));
    if (intent || undone || turned) return intent;
    if (!wrapped) {
      // A task named only by its object: "Quarterly report". Handing it over finishes it; anything else is a guess.
      const doing = /^\p{L}+ing\b/iu.test(phrase);
      const things = matchTasks(phrase, ctx.tasks)
        .filter((m) => m.score === 1 && !(doing && !/^\S+ing\b/i.test(plain(m.item.title))))
        .map((m) => ({ ...m, score: handed ? 0.8 : GUESS }));
      return settled(act("done", phrase, ctx, { ranked: things, floor: CLAIM, guess: false, leading }));
    }
    phrase = wrapped;
  }
  // "I did start the report", "I finished postponing the rent"
  const lead = fold(phrase).split(/\s+/)[0];
  const begun = stem(IRREGULAR[lead] ?? lead);
  const around = TURNED.exec(phrase)?.[0].split(/\s+/).pop()?.toLowerCase();
  if ((around || UNFINISHED.has(begun)) && !ctx.tasks.some((t) => leads(t.title, begun) && (!around || spelled(t.title).includes(around)))) return null;
  return settled(act("done", phrase, ctx, { floor: CLAIM, weigh: loosely ? unnamed : done ? toldDone : unspoken(state), leading }));
}

/** "Rent paid": a claim only when a task fits. "Sam called" says what Sam did. */
export function elliptic(thing: string, verb: string, ctx: VoiceContext): Intent | null {
  if (/^(?:done|finished|completed?|sorted)$/i.test(verb)) return finishedSaying(thing, ctx, { state: true });
  const own = stem(IRREGULAR[fold(verb)] ?? fold(verb));
  const intent = finishedSaying(thing, ctx, { verb, state: true, handed: /^(?:sent|submitted)$/i.test(verb) });
  const steps = intent?.kind === "many" ? intent.steps : intent ? [intent] : [];
  const items = steps.flatMap((s) => (s.kind === "act" ? [s.item] : s.kind === "choose" ? s.options : []));
  const heard = tokens(thing);
  // A capital inside the title: a person, or a title written in capitals.
  const person = RECIPROCAL.has(own) && items.some((i) => plain(i.title).split(/\s+/).slice(1).some((w) => /^\p{Lu}/u.test(w) && tokens(w).some((t) => heard.includes(t))));
  if (!items.length || (person && own !== "pay")) return null;
  // The verb must be the task's own, or the title only names the thing.
  if (!items.every((i) => titleTokens(i.title)[0] === own || !partsOf(i.title)[0]?.verb)) return null;
  const guess = (i: Intent): Intent => (i.kind === "act" ? { ...i, confidence: Math.min(i.confidence, GUESS) } : i.kind === "many" ? { ...i, steps: i.steps.map(guess) } : i);
  return person || (RECIPROCAL.has(own) && own !== "pay") ? guess(intent!) : intent;
}
export const PRONOUN = /^(?:it|this|that|(?:this|that)\s+one|(?:this|that|the)\s+task)(?:\s+(off|out|up|in|on|back|down|away|over))?$/i;
/** "I sent it to Sam": still "it", with more said about it. */
export const PRONOUN_AND = /^(?:it|this|that|(?:this|that)\s+one)\s+(?:to|for|by|from|in|on|at|with|over|before|after|through|via)\s+\S/i;
/** Said of a thing without having done anything about it. */
const REMARK = new Set("love like hate enjoy mention remember notice suggest discuss expect deserve see hear feel say know think mean appreciate realize realise wonder".split(" ").map(stem));
/** "I paid it", "it's sent": always about the task last named, never about another with that verb.
 *  Null when the sentence says nothing about finishing. */
export function finishedIt(object: string, { verb = "", state = false, wrapped, handed }: Claim, ctx: VoiceContext): Intent | null {
  const own = stem(IRREGULAR[fold(verb)] ?? fold(verb));
  const said = `${verb} ${object}`;
  const { last } = ctx;
  const title = last?.title ?? "";
  const leads = !!last && titleTokens(title)[0] === own;
  const turn = PRONOUN.exec(object)?.[1]?.toLowerCase();
  if (UNFINISHED.has(own) && !leads) return null;
  if (TURNED.test(said) && !(leads && turn && spelled(title).includes(turn))) return null;
  const finishes = FINISHES.has(own) || !!wrapped;
  if (REMARK.has(own) && !leads) return null;
  // "It's complicated" is a remark; "it's sent" is not.
  if (state && !leads && !finishes && !VERBS.has(own)) return null;
  if (!last) return { kind: "unsupported", message: WHICH_TASK };
  const sure = PRONOUN.test(object) || !!wrapped;
  const plainly = sure && (leads || finishes || (!!handed && !partsOf(title)[0]?.verb)) && !contrary(said, title) && !strays(said, title);
  return { kind: "act", action: "done", item: last, confidence: plainly ? pointed(ctx) : GUESS };
}
/** "Sam's paid" may mean that Sam paid. A thing cannot, but a name is asked about. */
export function possessed(intent: Intent, object: string): Intent {
  const named = (item: BriefItem) => plain(item.title).split(/\s+/).slice(1).some((w) => /^\p{Lu}/u.test(w) && tokens(w).some((t) => tokens(object).includes(t)));
  return intent.kind === "act" && named(intent.item) ? { ...intent, confidence: Math.min(intent.confidence, GUESS) } : intent;
}

/** A single near match: never sure enough to act on without asking. */
export const NEAR = 0.7;
export const STEPS = 4;
export const SEPARATOR = /\s*(?:[,;]\s*(?:and\s+)?(?:then\s+|also\s+)?|(?<![ap]\.m)[.!?]\s+(?:and\s+)?(?:then\s+|also\s+)?|\s(?:and|y)\s+(?:then\s+|also\s+|luego\s+)?|\s(?:then|also)\s+)/gi;
