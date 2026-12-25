// Stage 4, one new sentence, or several: the ordered command grammar. The first rule that fits wins.
// May use every module but replies and describe.
import { plain } from "../voiceBrief.ts";
import { addDays, parseSpokenDate, passedThisYear, takeRepeat, takeTime } from "../voiceDates.ts";
import type { BriefItem } from "../brief.ts";
import type { Intent, TaskAction, VoiceContext } from "./types.ts";
import {
  FALSE_PAST,
  FINISHES,
  fold,
  IRREGULAR,
  keyOf,
  quote,
  saysSomething,
  sentence,
  stem,
  strip,
  TARGET_WORDS,
  TASK_WORDS,
  titleTokens,
  tokens,
  VERBS,
  wordCount,
} from "./words.ts";
import {
  anyDate,
  dated,
  finalDate,
  hoursOnly,
  LONG_SNOOZE,
  lostDate,
  REPEAT_CAVEAT,
  snoozeUntil,
  SPAN,
} from "./dates.ts";
import {
  CLAIM,
  CLOSE,
  dayInTitle,
  fitsTask,
  GUESS,
  matchNotes,
  matchTasks,
  namesTask,
  OFFER,
  PLAUSIBLE,
  pointsAt,
  refersTo,
  settle,
  SURE,
} from "./match.ts";
import {
  ALREADY_OPEN,
  CANNOT_ANSWER,
  CANNOT_DELETE,
  CANNOT_DUE,
  CANNOT_REOPEN,
  CANNOT_STOP,
  CANNOT_WAKE,
  LISTENING,
  NO_FOCUS,
  NO_REDO,
  NO_SUCH_ORDER,
  noNote,
  NOT_ALL,
  NOT_LATER,
  NOT_OFFERED,
  NOTE_WHAT,
  NOTHING_WAITING,
  ONE_AT_A_TIME,
  ONE_UNDO,
  sayWhen,
  WHICH_DAY,
  WHICH_TASK,
  WHICH_THAT,
  whichDay,
  WHOLE_DAYS,
} from "./messages.ts";
import {
  ACTS_ON,
  ADRIFT,
  agreement,
  ASKED,
  ASSENT,
  BRIEFS,
  CAPTION,
  CHORE,
  DECISION,
  DOCUMENT,
  DOES_TO_IT,
  DOUBT,
  DROP_TASK,
  DUE_DATE,
  ELLIPTIC,
  elsewhere,
  FAR_OFF,
  first,
  FOCUS,
  FOCUS_STATE,
  FORBID,
  FORBID_ORDER,
  GOT_DONE,
  HANDED,
  HARD_TASK,
  HAVE_TO_DO,
  HEDGED,
  HELP,
  I_DID,
  IS_DONE,
  isHard,
  isIt,
  isPlace,
  isWork,
  KEEP_LISTENING,
  LONGING,
  MARK_AS,
  MARK_DONE,
  massTarget,
  MAX_POSITION,
  NEW_NAME,
  NO_TEXT,
  NO_THING,
  NOT_REFUSAL,
  NOT_YET,
  NOTE,
  NOTE_NOTHING,
  ORDER,
  ORDERS_WORK,
  PAST_HEAD,
  PAST_OR_PLAN,
  PAST_TAIL,
  PAUSE,
  PLACES,
  PLAIN_QUESTION,
  PLANNED,
  PLEASANTRY,
  position,
  REDO,
  REFUSE,
  REMOVE,
  RIGHT,
  SAID_DONE,
  SEARCH,
  SNOOZE,
  SNOOZE_SLIP,
  SOFT_TASK,
  STATES,
  STOP_REMINDING,
  SUBJECT,
  TAKE_BACK,
  TAKES_OUT,
  TASK_ORDER,
  TO_DO,
  UNDO,
  UNDO_FIRST,
  UNDO_LAST,
  UNDO_SLIP,
  UNDONE,
  UNSNOOZE,
  WAS_DONE,
  wentTo,
  WORK_ON,
  WRAPPED,
} from "./grammar.ts";
import { arranged, hear, type Heard } from "./normalize.ts";
import { correction, wavers } from "./corrections.ts";
import {
  act,
  type Claim,
  clauses,
  elliptic,
  finishedIt,
  finishedSaying,
  goesOn,
  NEAR,
  onLast,
  possessed,
  PRONOUN,
  PRONOUN_AND,
  SEPARATOR,
  STEPS,
} from "./claims.ts";
import { question } from "./questions.ts";
import { aboutNote } from "./notes.ts";

/** The most a repaired mishearing can score: below voiceTrust's CLEAR, so it is always confirmed. */
const MISHEARD = 0.7;
/** "Did that", without its "I", is no question. */
const DID_IT = /^did\s+(?:it|that|this)(?:\s+one)?(?:\s+(?:already|just\s+now|today|yesterday|this\s+(?:morning|afternoon|evening)))?$/i;
/** These may ask for the thing itself to happen on another day, not for its task to wait: always asked.
 *  "Snooze", "postpone", "push", "bump" and "hide" are said of the task. */
const RESCHEDULES = /^(?:move|reschedule|change)\b/i;
/** "Until 12/15", said on the 16th, is a year away: never without asking. */
const askIf = (far: boolean | undefined, intent: Intent): Intent => (far ? unsure(intent) : intent);

/** "Mark the rent, not the invoice, done": an order about a known task that takes something out again or is
 *  only half meant. Not when those words are part of the task's own name. */
function takesOut(said: string, ctx: VoiceContext): boolean {
  const order = TASK_ORDER.exec(said)?.[0];
  if (!order) return false;
  const target = said.slice(order.length);
  const hedges = target.match(TAKES_OUT);
  if (!hedges) return false;
  const heard = tokens(target);
  const own = ctx.tasks.some((t) => {
    const title = ` ${keyOf(plain(t.title))} `;
    return hedges.every((w) => title.includes(` ${keyOf(w)} `)) && titleTokens(t.title).filter((w) => heard.includes(w)).length > hedges.length;
  });
  return !own && target.split(TAKES_OUT).flatMap((p) => p.split(/\s*[,;]\s*|\s+and\s+/i)).some((p) => !!p.trim() && pointsAt(p.trim(), ctx));
}
/** Requests voice refuses, so that "not" can never turn into the opposite. */
function refused(h: Heard, ctx: VoiceContext): Intent | null {
  const { said } = h;
  const unsupported = (message: string): Intent => ({ kind: "unsupported", message });
  if (REDO.test(h.raw) || REDO.test(h.key)) return unsupported(NO_REDO);
  if (UNDO_FIRST.test(said) || (ORDER.test(said) && UNDO_LAST.test(said))) return unsupported(ONE_UNDO);
  if (FOCUS_STATE.test(h.key) || FOCUS_STATE.test(h.raw)) return unsupported(NO_FOCUS);
  if (!h.wish && massTarget(said, ctx.today) && !ctx.tasks.some((t) => keyOf(plain(t.title)) === h.key)) return unsupported(NOT_ALL);
  if (UNDONE.some((p) => p.test(said))) return unsupported(CANNOT_REOPEN);
  if (UNSNOOZE.test(said)) return unsupported(CANNOT_WAKE);
  const dated = DUE_DATE.exec(said)?.[1];
  if (dated && !(matchTasks(dated, ctx.tasks)[0]?.score >= SURE)) return unsupported(CANNOT_DUE);
  if (FORBID_ORDER.test(said)) return unsupported("Okay, nothing was changed.");
  const known = (phrase: string) =>
    isIt(phrase) || (wordCount(phrase) <= TARGET_WORDS && matchTasks(phrase, ctx.tasks)[0]?.score >= CLAIM);
  const forbidden = FORBID.exec(said)?.[1];
  if (forbidden) return known(forbidden) ? unsupported("Okay, nothing was changed.") : h.keep;
  const open = first(NOT_YET, said);
  if (open) return !DOUBT.test(open) && known(open) ? unsupported(CANNOT_REOPEN) : h.keep;
  if (takesOut(said, ctx)) return unsupported(ONE_AT_A_TIME);
  const undone = /^undo\s+(.+)$/i.exec(said)?.[1];
  if (undone && !UNDO.test(h.key) && (/^(?:everything|all|both|them|those|these|(?:the\s+)?(?:last|previous|first)\b.*|\w+\s+(?:things|actions|changes|times|steps))\b/i.test(undone) || pointsAt(undone, ctx)))
    return unsupported(ONE_UNDO);
  const stopped = STOP_REMINDING.exec(said)?.[1];
  if (stopped) return isIt(stopped) || pointsAt(stopped, ctx) ? unsupported(CANNOT_STOP) : h.keep;
  const dropped = first(DROP_TASK, said);
  if (dropped && pointsAt(dropped, ctx)) return unsupported(CANNOT_DELETE);
  const removed = REMOVE.exec(said.replace(NEW_NAME, "$1"))?.[1];
  if (removed && (isIt(removed) || /\b(?:tasks?|notes?|reminders?|to-?dos?|pages?)\b/i.test(removed) || pointsAt(removed, ctx)))
    return unsupported(CANNOT_DELETE);
  return null;
}

/**
 * One sentence that is not an answer to anything. The first rule that fits wins:
 *  1. undo, help, pleasantries and answers to nothing
 *  2. requests voice refuses, above all negated ones
 *  3. the briefing, going to a screen, questions about tasks
 *  4. done, snooze and focus on an existing task
 *  5. searching and opening
 *  6. a decision
 *  7. an explicit new task, or a soft one with a date
 *  8. an explicit note; then anything that ends in a deadline is a task
 *  9. "call Sam tomorrow"
 * 10. a question nothing here answers is refused; everything else is kept as it was said
 */
function single(h: Heard, ctx: VoiceContext): Intent {
  const { today } = ctx;
  const { said, key, raw, keep, wish } = h;

  // 1
  if (UNDO.test(raw) || UNDO_SLIP.test(raw) || UNDO.test(key) || TAKE_BACK.test(raw)) return { kind: "undo" };
  if (HELP.has(key) || HELP.has(raw)) return { kind: "help" };
  if (
    (PLEASANTRY.test(raw) && !ASSENT.test(h.full)) ||
    // "Subtitles by Friday" is something to do.
    (CAPTION.test(raw) && !finalDate(said, today)) ||
    PAUSE.test(h.words)
  )
    return { kind: "nothing" };
  const waiting = !!(ctx.confirming || ctx.briefing || (ctx.options?.length ?? ctx.offered));
  // "Okay, mark it done" with nothing asked is an order like any other.
  const ordered = !waiting && /^(?:mark|snooze|focus\s+on|open)\s+\S/i.test(said) && agreement(said) === null;
  // An answer. With nothing waiting for one that is said, never passed over in silence.
  if (!ordered && (
    ASSENT.test(h.full) ||
    ADRIFT.has(key) ||
    ADRIFT.has(raw) ||
    position(key, MAX_POSITION) >= 0 ||
    agreement(h.words)?.rest === "" ||
    (REFUSE.test(h.words) && wordCount(raw) <= 3 && !NOT_REFUSAL.test(h.words) && /^(?:no|nope|nah|negative)(?: (?:no|nope|thanks|gracias|wait|way|please))*$/.test(raw)) ||
    /^(?:not yet|dont|do not|dont do it|not (?:done|finished)(?: yet)?|maybe)$/.test(raw)
  ))
    return waiting ? { kind: "nothing" } : { kind: "unsupported", message: NOTHING_WAITING };
  if (!key) return { kind: "empty" };
  if (KEEP_LISTENING.test(key) || KEEP_LISTENING.test(raw)) return { kind: "unsupported", message: LISTENING };

  // 2
  const no = refused(h, ctx);
  if (no) return no;

  // 3
  for (const [scope, pattern] of BRIEFS) if (pattern.test(key)) return { kind: "brief", scope };
  for (const [to, pattern] of PLACES) if (pattern.test(key)) return { kind: "navigate", to };
  const short = wordCount(said) <= TASK_WORDS;
  const answer = short ? question(said, ctx) : null;
  if (answer) return answer;

  const timeless = (short && takeTime(said, today)?.rest) || said;
  const ending = finalDate(timeless, today);
  const dueSaid = /\bdue(?:\s+(?:on|by|before|no\s+later\s+than))?\s*$/i.test(ending ? ending.before : timeless);
  // `by`: the day is a deadline, so hiding the task until then would be wrong.
  const task = (words: string, due: string | null, caveat?: string, lost = false, implied = false, by = false): Intent => {
    const title = sentence(words.replace(/^to(?:\s+|$)/i, "").replace(/^that\s+(?=\S+\s)/i, ""));
    // "It" is not a task anyone could recognise tomorrow, and yesterday is no plan.
    if (!title || /^(?:it|this|that|they|these|those|later|again)$/i.test(title) || (due && due < today)) return keep;
    // Nobody could tell tomorrow what "finish that" was.
    if (/^(?:finish|complete|do)\s+(?:it|this|that)$/i.test(title)) return { kind: "unsupported", message: WHICH_THAT };
    // The task is there already: a day for it moves it, and never makes a second one.
    const same = !lost && !caveat?.includes(REPEAT_CAVEAT) ? matchTasks(title, ctx.tasks).filter((m) => m.score === 1).map((m) => m.item) : [];
    if (same.length && due && due > today && !by && !/\b(?:by|before|due|no\s+later\s+than)\s*$/i.test(ending?.before ?? ""))
      return same.length === 1
        ? { kind: "act", action: "snooze", item: same[0], until: due, confidence: GUESS }
        : { kind: "choose", action: "snooze", options: same.slice(0, OFFER), until: due, phrase: title };
    if (same.length) caveat = [ALREADY_OPEN, caveat].filter(Boolean).join(" ");
    // "Rent is due Friday" beside "Pay the rent": the same thing under a shorter name.
    const other = !same.length && !lost && dueSaid ? refersTo(title, ctx.tasks) : undefined;
    if (other) caveat = [`There is already an open task called ${quote(other.title)}.`, caveat].filter(Boolean).join(" ");
    return { kind: "task", text: title, ...(lost ? {} : { due: due ?? today }), ...(caveat ? { caveat } : {}), ...(implied ? { implied } : {}) };
  };
  // "Do laundry tomorrow" is an order, "do you…" is not.
  const asks = /^(?:what|when|who|which|why|how|where|is|are|do|does|did|can|should)\b/i.test(said) && !(/^do\s/i.test(said) && !h.asked && TO_DO.test(said)) && (h.asked || !DID_IT.test(said));
  const longing = wish && LONGING.test(h.thought);
  const deadline = (() => {
    if (!short || asks || longing) return null;
    const cutoff = ending?.rest && /\b(?:due(?:\s+(?:on|by|before|no\s+later\s+than))?|by|before|no\s+later\s+than)$/i.exec(ending.before)?.[0];
    const dueAtTime = !ending && timeless !== said && /\bdue$/i.test(timeless);
    if (!cutoff && !dueAtTime) return null;
    const { text, date, caveat } = dated(said, today, finalDate);
    if (!date) return null;
    let title = text.replace(/\s+due$/i, "").replace(/(?:\s+(?:is|are)|['’]s)$/i, "");
    // "Mark the rent due Friday" is an order about the rent, not a task to mark it.
    const marks = dueSaid ? /^(?:mark|set|make)\s+(.+?)(?:\s+(?:as|to\s+be))?$/i.exec(title)?.[1] : undefined;
    if (marks) {
      if (isIt(marks) || matchTasks(marks, ctx.tasks)[0]?.score === 1 || refersTo(marks, ctx.tasks)) return { kind: "unsupported", message: CANNOT_DUE } as Intent;
      title = marks;
    }
    // An order ("send it by friday"), or a thing said to be due. "Sam will send it
    // by friday" and "out by friday" only tell.
    if (SUBJECT.test(title) || STATES.test(title)) return null;
    if (!ORDERS_WORK.test(title) && !(/^due/i.test(cutoff || "due") && isWork(title))) return null;
    const intent = task(title, date, caveat, false, true, true);
    return intent.kind === "capture" ? null : intent;
  })();
  // "I want to focus on my health" is a wish unless a task fits.
  const orKeep = (intent: Intent) => (wish && intent.kind === "no-match" ? keep : intent);

  // 4
  const past = said.replace(/\s+(?:today|yesterday|just now|this morning|hoy|ayer)$/i, "");
  const marked = /^mark\s+done$/i.test(said) ? "it" : first(MARK_DONE, past);
  if (marked) {
    const before = /^(?:mark|check|tick|cross)\s+off\s/i.test(past);
    const intent = act("done", marked, ctx, { order: true, ...(before ? { leading: "order" as const } : {}) });
    if (before && intent.kind === "no-match" && goesOn(marked, true)) return { kind: "unsupported", message: ONE_AT_A_TIME };
    return intent.kind === "no-match" && wordCount(marked) > TARGET_WORDS ? keep : intent;
  }
  const over = strip(h.asked ? said.replace(RIGHT, "") : said, [PAST_TAIL, PAST_HEAD]);
  const claim = IS_DONE.exec(over)?.[1];
  // "Did I pay the rent" is a question about it.
  const told = asks ? undefined : first(SAID_DONE, over);
  const finished = told ?? (!asks && claim && !DOUBT.test(claim) ? claim : undefined);
  if (finished && isIt(finished)) return onLast("done", ctx);
  if (finished) return finishedSaying(finished, ctx, { state: !told, done: !told && /\sdone$|['’]s\s+(?:\w+\s+)?done$/i.test(over), shared: !!told && GOT_DONE.test(over), loosely: !!told && /\b(?:done|finished)\s+with\s/i.test(over) }) ?? keep;
  const acted = I_DID.exec(over) ?? wentTo(over, ctx.tasks);
  // "Feed the cat" only looks like a past form.
  const did = acted && FALSE_PAST.test(fold(acted[1])) ? null : acted;
  const markedAs = did ? null : MARK_AS.exec(over);
  const was = did ? null : (markedAs ?? WAS_DONE.exec(over));
  // "Read the report" may be an order; "I read the report" is not.
  if (!asks && (did || (was && !DOUBT.test(was[1]))) && !finalDate(over, today) && !(did && PAST_OR_PLAN.test(over))) {
    const [verb, object] = did ? [did[1], did[2]] : [was![2], was![1]];
    const how: Claim = {
      verb,
      state: !did && !markedAs,
      order: !!markedAs,
      wrapped: did ? first(WRAPPED, over) : /^sorted$/i.test(verb) ? object : undefined,
      handed: did ? HANDED.test(over) || /^(?:handed|turned)\s+\S+\s+in$/i.test(`${verb} ${object}`) : /^(?:sent|submitted)$/i.test(verb),
    };
    const about = how.wrapped && PRONOUN.test(how.wrapped) ? how.wrapped : object;
    if (PRONOUN.test(about) || (ctx.last && PRONOUN_AND.test(about))) return finishedIt(about, about === how.wrapped ? how : { ...how, wrapped: undefined }, ctx) ?? keep;
    const intent = finishedSaying(object, ctx, how);
    // "Sam's paid" says that Sam did.
    if (intent) return /['’]s$/i.test(over.slice(0, object.length + 2)) && !did ? possessed(intent, object) : intent;
  }
  const [, thing, state] = (!asks && !did && !was && ELLIPTIC.exec(over)) || [];
  if (thing && wordCount(thing) <= 6 && !isIt(thing) && ![DOUBT, SUBJECT, STATES, NO_THING].some((p) => p.test(thing))) {
    const intent = elliptic(thing, state, ctx);
    if (intent) return intent;
  }
  const finish = /^(finish|complete)\s+(?:(?:off|up)\s+)?(.+)$/i.exec(said);
  if (finish) {
    // With a date this is a plan, even when a similar task exists.
    if (ending || timeless !== said || lostDate(finish[2])) {
      if (!short) return keep;
      const { text, date, caveat } = dated(said, today, finalDate);
      return date && !longing ? task(text, date, caveat, false, true) : keep;
    }
    if (wish || h.lets) return keep;
    // An order to do it, or "finished" misheard: always asked. A list of things to do is a note.
    const intent = unsure(act("done", finish[2], ctx, { leading: "order" }));
    return intent.kind === "no-match" && (goesOn(finish[2], true) || /^finish/i.test(finish[1]) || wordCount(finish[2]) > TARGET_WORDS) ? keep : intent;
  }
  if (ending && /^do\s+(?:it|this|that)(?:\s+(?:on|by|before))?$/i.test(ending.before)) return { kind: "unsupported", message: WHICH_THAT };
  // "The rent can wait until Friday" is said of the task, so it is asked.
  const [, waiter] = /^(.+?)\s+can\s+(?:(?:probably|just|also|easily|safely)\s+)?wait\s+(?:until|till|til|to|for)\s+\S/i.exec(said) ?? [];
  if (waiter && short && !asks && !HEDGED.test(waiter) && !SUBJECT.test(waiter.replace(/^(?:this|that|it)$/i, "")) && !/\b(?:think|hope|guess|whether|who|what|how)\b/i.test(waiter)) {
    const words = said.slice(waiter.length).replace(/^\s+can\s+(?:\w+\s+)?wait\s+/i, "");
    const known = isIt(waiter) ? !!ctx.last : pointsAt(waiter, ctx);
    if (known && hoursOnly(words, today)) return { kind: "unsupported", message: WHOLE_DAYS };
    const day = (takeTime(words, today)?.rest ?? words).replace(SPAN, "in $1");
    const dayed = finalDate(day, today);
    if (known && !(dayed && /^(?:until|till|til|to|for)?$/i.test(dayed.before))) return { kind: "unsupported", message: WHICH_DAY };
    if (known && dayed!.date <= today) return { kind: "unsupported", message: NOT_LATER };
    const intent = known ? act("snooze", waiter, ctx, { until: dayed!.date, guess: false }) : null;
    if (intent && intent.kind !== "no-match") return intent.kind === "act" && intent.confidence >= SURE && !isIt(waiter) && !passedThisYear(dayed!, today) ? intent : unsure(intent);
  }
  const later = SNOOZE.exec(said);
  if (later) {
    const about = /^remind\b/i.test(said);
    const words = later[1] ?? "";
    // "Snooze Blue Monday", for a task called that: no day was said, so it waits until tomorrow, and that is asked.
    if (dayInTitle(words, ctx)) {
      if (about) return { kind: "unsupported", message: sayWhen(words) };
      const intent = unsure(act("snooze", words, ctx, { until: addDays(today, 1), order: true }));
      if (intent.kind !== "no-match") return intent;
    }
    const { text: what, date, caveat, lost: unclear } = dated(words.replace(SPAN, "in $1"), today, finalDate, true);
    if (hoursOnly(words, today)) {
      const target = what.replace(/\s+(?:for|until|till|to)$/i, "");
      // "Remind me about the dentist at 5" is a new reminder for today.
      if (about && !isIt(target)) return task(target, date, caveat, unclear);
      return { kind: "unsupported", message: WHOLE_DAYS };
    }
    const snooze = snoozeUntil(takeTime(words, today)?.rest ?? words, today);
    if (!snooze) return { kind: "unsupported", message: NOT_LATER };
    const fits = (phrase: string) => matchTasks(phrase, ctx.tasks)[0]?.score ?? 0;
    const known = isIt(snooze.target) || fits(snooze.target) >= CLAIM;
    // "Snooze the Christmas shopping" names its task with a day in it.
    if (unclear && !(fits(words) >= SURE) && !dayInTitle(snooze.target, ctx))
      return about && !(isIt(what) || namesTask(what, ctx.tasks)) ? task(what, null, caveat, true) : { kind: "unsupported", message: WHICH_DAY };
    const dayless = !finalDate(takeTime(words, today)?.rest ?? words, today) && !SPAN.test(words);
    if (about && dayless && known) return { kind: "unsupported", message: sayWhen(snooze.target) };
    // "…to Freity": a day was said and lost. Tomorrow would be a guess.
    // "Snooze talk to Sam" names its task better with the last words than without.
    const lost =
      dayless &&
      [...snooze.target.matchAll(/(?:^|\s)(?:to|until|till|for)(?=\s)/gi)].some((m) => fits(snooze.target) <= fits(snooze.target.slice(0, m.index)));
    if (!about && lost) return { kind: "unsupported", message: WHICH_DAY };
    const target = snooze.target.replace(/^(?:until|till|to|for)$/i, "");
    if (!target) return about ? keep : onLast("snooze", ctx, snooze.until);
    const intent = act("snooze", target, ctx, { until: snooze.until, guess: !about, order: !about });
    // "Remind me about the dentist tomorrow" with no such task asks for a new
    // one. Refusing would lose the reminder the user just asked for.
    if (intent.kind === "no-match" && about) return task(snooze.target, snooze.until, caveat);
    return orKeep(askIf(snooze.far, intent));
  }
  // "Push the rent back two days"
  const [, shifted, span] = new RegExp(`^(?:push|move|bump|reschedule|hide)\\s+(.+?)(?:\\s+back)?\\s+(${SPAN.source.replace(/\$$/, "")})$`, "i").exec(said) ?? [];
  if (shifted && !/\b(?:up|forward|ahead|earlier|in)$/i.test(shifted)) {
    const later = snoozeUntil(span, today);
    const intent = later && act("snooze", shifted, ctx, { until: later.until, order: true });
    if (intent && intent.kind !== "no-match") return orKeep(RESCHEDULES.test(said) ? unsure(intent) : intent);
  }
  // "move the sofa to the garage" has no day, so it is not a snooze.
  const [, how, moved, link] = /^(push|move|reschedule|bump|put|change|hide)\s+(?!of\b)(.+)\s+(to|until|till|for|on)$/i.exec(ending?.before ?? "") ?? [];
  const off = /^put\s+(.+)\s+off(?:\s+(?:to|until|till))?$/i.exec(ending?.before ?? "")?.[1];
  // "Put the bins out on Friday" is a plan. "Move the sofa on Friday" is one too, unless a task fits.
  const loose = /^(?:for|on)$/i.test(link ?? "");
  const target = off ?? (loose && /^put$/i.test(how) ? undefined : moved);
  if (target && ending) {
    if (ending.date <= today) return keep;
    const intent = act("snooze", target.replace(/\s+(?:back|off)$/i, ""), ctx, { until: ending.date, order: !loose && !/^change$/i.test(how ?? "") });
    const far = passedThisYear(ending, today);
    // "Hide the presents until Christmas" is no order about a task, unless one fits.
    if (intent.kind !== "no-match" || !(loose || /^(?:change|hide)$/i.test(how ?? ""))) return orKeep(askIf(far || RESCHEDULES.test(how ?? ""), intent));
  }
  const [, moving, stay] = /^(push|move|reschedule|bump|hide)\s+(.+?)(?:\s+back)?$/i.exec(said) ?? [];
  if (stay && (!ending || dayInTitle(stay, ctx)) && (isIt(stay) ? !!ctx.last : fitsTask(stay, ctx.tasks))) return { kind: "unsupported", message: whichDay(moving, stay) };
  // "Remind me tomorrow", said about the task just handled.
  const again = /^remind\s+me(?:\s+to\s+do\s+(?:it|that|this))?(?:\s+(?:again|later))*$/i;
  if (ctx.last && (again.test(ending?.before ?? "") || (again.test(said) && !/^remind\s+me$/i.test(said))) && !(ending && ending.date <= today))
    return onLast("snooze", ctx, ending?.date ?? addDays(today, 1));
  const focus = first(FOCUS, said);
  if (focus) {
    const target = focus.replace(/\s+(?:for\s+)?today$/i, "");
    // Focus is about today. "Focus on the plan next week" is a thought.
    return finalDate(target, today) && !dayInTitle(target, ctx) ? keep : orKeep(act("focus", target, ctx, { order: true }));
  }
  const work = wish ? undefined : WORK_ON.exec(said)?.[1].replace(/\s+(?:for\s+)?today$/i, "");
  // "Work on my tan" is no task of anyone's list, and with a day it is a plan.
  if (work && !(finalDate(work, today) && !dayInTitle(work, ctx)) && !goesOn(work, true) && (!isIt(work) || ctx.last)) {
    const intent = act("focus", work, ctx, { order: true, guess: false });
    if (intent.kind === "act" || intent.kind === "choose" || intent.kind === "many") return intent;
  }

  // 5
  const query = first(SEARCH, said)?.replace(/\s+in\s+(?:my|the|all)\s+(?:my\s+)?notes$/i, "");
  if (query) return { kind: "search", query };
  const noted = (phrase: string) => (wordCount(phrase) > TARGET_WORDS ? [] : matchNotes(phrase, ctx.notes));
  const look = /^(?:find(?!\s+out\b)|look\s+(?:up|for))\s+(.+)$/i.exec(said)?.[1];
  if (look) {
    // "Find my keys" and "find a plumber by friday" are things to do.
    if (deadline) return deadline;
    if (!wish && noted(look)[0]?.score >= CLOSE) return { kind: "search", query: look };
  }
  const open = /^(open|go\s+to|show(?:\s+me)?|pull\s+up)\s+(?:(?:the|my|its)\s+)?((?:note|page)\s+(?:(?:called|titled|named|about|on)\s+)?)?(.*)$/i.exec(said);
  if (open) {
    const [, verb, noun, rest] = open;
    const target = rest.trim().replace(/^(it|this|that)\s+to\s+me$/i, "$1");
    if (isIt(target) || (!target && noun) || /^(?:(?:that|this)\s+)?(?:note|page)$/i.test(target)) {
      if (!ctx.last) return { kind: "unsupported", message: WHICH_TASK };
      const { path, title } = ctx.last;
      // Opening changes nothing, so a pronoun here is not worth a question.
      return { kind: "open", note: ctx.notes.find((n) => n.path === path) ?? { path, title: plain(title) }, confidence: 1 };
    }
    if (target && !/^go/i.test(verb) && isPlace(target, [...ctx.notes, ...ctx.tasks].map((n) => n.title))) return { kind: "unsupported", message: NOT_OFFERED };
    if (target) {
      const of = /^(.+?)(?:['’]s)?\s+(?:task|to-?do)(?:\s+note)?$/i.exec(target)?.[1];
      const forTask = of ? settle(matchTasks(of, ctx.tasks)).winner : undefined;
      if (forTask) return { kind: "open", note: { path: forTask.item.path, title: plain(forTask.item.title) }, confidence: forTask.score };
      const named = /\s+(?:note|page|file|document|doc)$/i;
      const full = noted(target);
      const ranked = settle(full).winner || !named.test(target) ? full : noted(target.replace(named, ""));
      const { winner, options } = settle(ranked, /^go/i.test(verb) ? CLOSE : PLAUSIBLE);
      if (winner) return { kind: "open", note: winner.note, confidence: winner.score };
      if (deadline) return deadline;
      if (options.length) return { kind: "choose-note", options: options.map((o) => o.note), phrase: target };
      // "Open the door" is a thought; "open the zebra file" is a lost note.
      if (!wish && !ending && !noun && /^(?:open|pull)/i.test(verb) && (DOCUMENT.test(target) || fitsTask(target, ctx.tasks))) return { kind: "unsupported", message: noNote(target) };
      if (!wish && !ending && (noun || named.test(target) || /^(?:show|pull)/i.test(verb))) return { kind: "search", query: target };
    }
    // "Go to the bank tomorrow" is a plan.
    if (!/^go/i.test(verb) || !ending) return keep;
  }

  // 6
  const decision = first(DECISION, said);
  if (decision) return { kind: "decision", title: sentence(decision) };

  // 7
  const hard = first(HARD_TASK, said);
  if (hard) {
    // "to do this well we need…" is a story.
    if (/^to\s+do\s/i.test(said) && !short) return keep;
    const { text, date, caveat, lost } = dated(hard, today, anyDate);
    return task(text.replace(/(\s)(?:is|are)$/i, ""), date, caveat, lost);
  }
  // "We should leave by Friday" is a remark; "I should call Sam on Friday" may be a task.
  const should = /^(?:i|we)\s+should\s+(.+)$/i.exec(said)?.[1];
  const will = PLANNED.exec(said)?.[1];
  const soft = SOFT_TASK.exec(said)?.[1] ?? (should && TO_DO.test(should) ? should : undefined) ?? (will && ORDERS_WORK.test(will) && !/\byou\b|^\S+\s+(?:it|that|this)\b/i.test(will) ? will : undefined);
  if (soft && !longing) {
    const { text, date, caveat } = short ? dated(soft, today, finalDate) : { text: "", date: null, caveat: undefined };
    // "I have to get up early every day" is a complaint.
    return date && !/^i\b/i.test(caveat?.includes(REPEAT_CAVEAT) ? said : "") ? task(text, date, caveat, false, !!should || !!will || /^(?:we|need|have|got|gotta)\b/i.test(said)) : keep;
  }

  // 8, before the bare deadline so "note that rent is due friday" stays a note
  const note = first(NOTE, said);
  if ((note && NO_TEXT.test(note)) || NOTE_NOTHING.test(key)) return { kind: "unsupported", message: NOTE_WHAT };
  if (note) return { kind: "capture", text: sentence(note) || sentence(h.thought) };
  if (deadline) return deadline;

  // 9
  if (short && !asks && !longing) {
    const { text, date, caveat } = dated(said, today, anyDate);
    const far = wish && FAR_OFF.test(parseSpokenDate(said, today)?.phrase ?? "");
    const early = text.split(" ").slice(0, 6).join(" ");
    if (
      date &&
      !far &&
      TO_DO.test(text) &&
      !STATES.test(early) &&
      !(PAST_OR_PLAN.test(text) && date === today)
    )
      return task(text, date, caveat, false, true);
  }
  // 10
  if (PLAIN_QUESTION.some((p) => p.test(said) || (/^will\s/i.test(h.thought) && p.test(h.thought))) || (h.asked && ASKED.test(said))) return { kind: "unsupported", message: CANNOT_ANSWER };
  return keep;
}
/**
 * A second reading for a sentence that would otherwise only be kept. The usual
 * mishearings are undone in the command's own words, and the result counts only
 * if it then reaches a task or a question. Its confidence stays below CLEAR, so it is always asked about.
 */
function repaired(h: Heard, ctx: VoiceContext): Intent | null {
  const { said } = h;
  if (h.wish || wordCount(said) > TASK_WORDS || new RegExp(`\\b(?:and|then)\\s+${ORDER.source.slice(1)}`, "i").test(said)) return null;
  const again = (words: string) => {
    const heard = hear(words);
    return heard && single(heard, ctx);
  };
  const accept = (intent: Intent | null): Intent | null => {
    if (intent?.kind === "act") return { ...intent, confidence: Math.min(intent.confidence, MISHEARD) };
    if (intent?.kind === "many")
      return { ...intent, steps: intent.steps.map((s) => (s.kind === "act" ? { ...s, confidence: Math.min(s.confidence, MISHEARD) } : s)) };
    return intent?.kind === "choose" || (intent?.kind === "unsupported" && intent.message === WHICH_TASK) ? intent : null;
  };

  if (SNOOZE_SLIP.test(said)) {
    const rest = said.replace(SNOOZE_SLIP, "").trim();
    const ending = finalDate(takeTime(rest, ctx.today)?.rest ?? rest, ctx.today);
    const target = (ending?.before ?? rest).replace(/\s*\b(?:to|until|till|for|by)$/i, "");
    const dayed = !!ending && (/\b(?:to|until|till|for|by)$/i.test(ending.before) || !target);
    // "News about the merger" and "news that Sam left" are news.
    if (/^(?:about|from|of|on|in|at|with)\b/i.test(rest)) return null;
    if (!target ? !(dayed && ctx.last) : !(isIt(target) || dayed || /^(?:the|my)\s/i.test(target))) return null;
    return accept(again("snooze " + rest));
  }
  const marked = /^mark\s+(.+?)\s+(?:(?:as|is)\s+)?(?:done|down|don|dun)$/i.exec(said)?.[1];
  if (marked) return accept(again(`mark ${/^said$/i.test(marked) ? "that" : marked} done`));
  const asked =
    /^(when\s+(?:is|are|was)\s+.+|when['’]?s\s+.+)\s+(?:to+|two|do|dew|du)$/i.exec(said)?.[1] ??
    /^(what(?:['’]?s|\s+is))\s+(?:to+|do|dew)\s+(?=\S)/i.exec(said)?.[1];
  if (asked) {
    const tail = /^what/i.test(asked) ? said.slice(asked.length).trim().replace(/^\S+\s*/, "") : "";
    const intent = again(`${asked} due ${tail}`);
    return intent && ["answer", "brief"].includes(intent.kind) ? intent : null;
  }
  // "I email the landlord", for "I emailed the landlord". With a day or a
  // repeat it is a plan or a habit.
  const over = strip(said, [PAST_TAIL]);
  const did = HAVE_TO_DO.exec(over);
  if (did && isIt(did[2]) && !FINISHES.has(stem(fold(did[1])))) return ctx.last ? accept(finishedIt(did[2], { verb: did[1] }, ctx)) : null;
  if (did && !parseSpokenDate(over, ctx.today) && !takeRepeat(over, ctx.today))
    return accept(finishedSaying(did[2], ctx, /^(?:finish|complete)$/i.test(did[1]) ? {} : { verb: did[1] }));
  return null;
}
/** One sentence, with a second try at what the recogniser may have misheard. */
function one(h: Heard, ctx: VoiceContext): Intent {
  // "News the report until next week" would otherwise pass for a deadline.
  const snoozed = SNOOZE_SLIP.test(h.said) ? repaired(h, ctx) : null;
  if (snoozed) return snoozed;
  const intent = single(h, ctx);
  const unread = intent.kind === "capture" || intent.kind === "no-match" || (intent.kind === "unsupported" && intent.message === CANNOT_ANSWER);
  return unread ? (repaired(h, ctx) ?? intent) : intent;
}
const ATOMS = 6;
const COMPOUND_WORDS = 40;
/** "I sent the invoice. Mark it done." is one step said twice. How sure it is depends on the
 *  first, which named the task; the day is the one said last. */
function collapsed(steps: Intent[]): Intent {
  const out: Intent[] = [];
  for (const s of steps) {
    const at = out.findIndex((o) => s.kind === "act" && o.kind === "act" && o.action === s.action && o.item.id === s.item.id);
    if (at < 0) out.push(s);
    else if (s.kind === "act" && s.until) out[at] = { ...(out[at] as typeof s), until: s.until };
  }
  return out.length === 1 ? out[0] : { kind: "many", steps: out };
}
/** "Mark the report and the rent done" is two steps said with one verb. */
const stepsOf = (intent: Intent) => (intent.kind === "many" ? intent.steps : [intent]);
type Act = Extract<Intent, { kind: "act" }>;
/** Nothing but acts on tasks, one or several of them, when `action` is given all of that kind. */
const acted = (intent: Intent | undefined, action?: TaskAction): intent is Intent => !!intent && stepsOf(intent).every((s) => s.kind === "act" && (!action || s.action === action));
/** Orders that are never the start of a thought, so words that follow one never turn it into a note. */
const FIRM_ORDER = /^(?:mark|snooze|check\s+off|tick\s+off|cross\s+off)\b/i;
/** "Remind me to call Sam tomorrow and buy milk on Friday" as its two steps. */
function several(h: Heard, ctx: VoiceContext, whole: Intent): Intent | null {
  // A task or note whose own name contains "and".
  if ((whole.kind === "act" || whole.kind === "open") && whole.confidence >= SURE) return null;
  const { said } = h;
  if (h.wish || wordCount(said) > COMPOUND_WORDS) return null;
  const cuts = [...said.matchAll(SEPARATOR)].map((m) => ({
    end: m.index!,
    start: m.index! + m[0].length,
    // "Then" and a full stop start afresh; "and" may still belong to the reminder.
    fresh: /then|also|luego|[.;!?]/i.test(m[0]),
    stop: /[.!?]/.test(m[0]),
  }));
  if (!cuts.length || cuts.length >= ATOMS) return null;
  const n = cuts.length;
  const heard = new Map<string, Heard | null>();
  const part = (from: number, to: number) => {
    const words = said.slice(from ? cuts[from - 1].start : 0, to < n ? cuts[to].end : said.length);
    if (!heard.has(words)) heard.set(words, arranged(hear(words), ctx.today));
    return heard.get(words)!;
  };
  type Step = { intent: Intent; said: string; from: number };
  /** "Snooze the dentist and the rent to Monday": the day is said once, at the end. */
  const dayed = (s: Step) => !!finalDate(takeTime(s.said, ctx.today)?.rest ?? s.said, ctx.today) || SPAN.test(s.said);
  const shared = (steps: Step[]) =>
    steps.map((s, i): Intent => {
      if (!acted(s.intent, "snooze") || dayed(s)) return s.intent;
      const giver = steps.slice(i + 1).find((o) => acted(o.intent, "snooze") && dayed(o));
      if (!giver || cuts.slice(s.from, giver.from).some((c) => c.stop)) return s.intent;
      const { until } = stepsOf(giver.intent)[0] as Act;
      return s.intent.kind === "many" ? { ...s.intent, steps: s.intent.steps.map((o) => ({ ...(o as Act), until })) } : { ...(s.intent as Act), until };
    });
  const size = (steps: Step[]) => steps.reduce((sum, s) => sum + stepsOf(s.intent).length, 0);
  const read = (from: number, to: number, prev?: Step): Step | null => {
    const p = part(from, to);
    if (!p || p.wish) return null;
    // "It" may point at the step before, never past it.
    const last = !prev ? ctx.last : prev.intent.kind === "act" ? prev.intent.item : undefined;
    let found = one(p, { ...ctx, last });
    // Beside something else, "finish the tax return" is one more thing to do.
    const chore = CHORE.exec(p.said)?.[1];
    if (chore && !isIt(chore) && ((found.kind === "many" && acted(found, "done")) || ((found.kind === "act" || found.kind === "choose" || found.kind === "no-match") && found.action === "done"))) found = p.keep;
    // "Snooze the rent to Friday and the invoice to Monday": the verb is said once.
    if (acted(prev?.intent, "snooze") && !ORDER.test(p.said) && /\s(?:to|until|till)$/i.test(finalDate(p.said, ctx.today)?.before ?? "")) {
      const again = hear("snooze " + p.said);
      if (again) found = one(again, { ...ctx, last });
    }
    // One near match inside a longer order: carry it as a guess, so the whole
    // set is asked about once instead of being refused.
    const intent: Intent =
      found.kind === "choose" && found.options.length === 1
        ? { kind: "act", action: found.action, item: found.options[0], until: found.until, confidence: NEAR }
        : found;
    const step = { intent, said: p.said, from };
    const note = !!first(NOTE, p.said);
    // "Mark the rent done and buy milk": the second half is kept as it was said.
    if (intent.kind === "capture" && !note && prev && acted(prev.intent) && ORDER.test(prev.said) && (chore || TO_DO.test(p.said))) return step;
    if (intent.kind === "capture" ? !note : !(["act", "task", "open"].includes(intent.kind) || (intent.kind === "many" && acted(intent)))) return null;
    if (!prev || note || isHard(p.said)) return step;
    const fresh = cuts[from - 1].fresh;
    // What follows "note that…" is still being dictated.
    if (prev.intent.kind === "capture") return fresh ? step : null;
    // "Remind me to call Sam and buy milk tomorrow" is one reminder.
    if (prev.intent.kind === "task" && !fresh) {
      const { date } = dated(prev.said, ctx.today, anyDate);
      if (!date) return null;
    }
    return step;
  };
  let best: Intent[] | null = null;
  const walk = (from: number, steps: Step[]) => {
    if (from > n) {
      if (steps.length > 1 && size(steps) > (best?.length ?? 0)) best = shared(steps).flatMap(stepsOf);
      return;
    }
    if (size(steps) >= STEPS) return;
    for (let to = from; to <= n; to++) {
      const step = read(from, to, steps[steps.length - 1]);
      if (step && size([...steps, step]) <= STEPS) walk(to + 1, [...steps, step]);
    }
  };
  walk(0, []);
  if (best) {
    const steps = collapsed(best);
    // "Snooze the milk and the bread" is one task said in full, though each half alone is a guess.
    const same = steps.kind === "act" && whole.kind === "act" && steps.item.id === whole.item.id && steps.action === whole.action && steps.until === whole.until;
    return same && whole.confidence > steps.confidence ? null : steps;
  }
  // "Mark the report and the rent done and …": an order with a list of its own is understood, so what
  // stands beside it is never a reason to file it.
  const orderly = () => {
    if (!["capture", "unsupported", "no-match"].includes(whole.kind) || first(NOTE, said) || first(DECISION, said)) return false;
    for (let from = 0; from <= n; from++)
      for (let to = from + 1; to <= n; to++) {
        if (!from && to === n) continue;
        const p = part(from, to);
        if (!p || !ORDER.test(p.said) || CHORE.test(p.said)) continue;
        const found = one(p, { ...ctx, last: undefined });
        if (found.kind === "many" || (found.kind === "unsupported" && found.message === ONE_AT_A_TIME)) return true;
        if (FIRM_ORDER.test(p.said) && (found.kind === "choose" || found.kind === "no-match" || found.kind === "act")) return true;
      }
    return false;
  };
  if (orderly()) return { kind: "unsupported", message: ONE_AT_A_TIME };
  // Two orders that cannot both be carried out: do neither, rather than half
  // of one with the words of the other in its target.
  const plan = CHORE.test(said);
  const opening = part(0, 0);
  // "Call Sam and mark the invoice done": something to do, then an order that would be lost in a note.
  const planned = (whole.kind === "capture" || whole.kind === "task") && !!opening && !ORDER.test(opening.said) && [TO_DO, ORDERS_WORK, SOFT_TASK, PLANNED].some((p) => p.test(opening.said));
  if (["act", "choose", "no-match", "capture"].includes(whole.kind) || ((plan || planned) && whole.kind === "task")) {
    const orders = Array.from({ length: n + 1 }, (_, i) => part(i, i)).filter((p) => {
      if (!p || !ORDER.test(p.said) || CHORE.test(p.said)) return false;
      const read = one(p, { ...ctx, last: undefined });
      const { kind } = read;
      // "Buy eggs and mark it done"
      if (read.kind === "unsupported" && read.message === WHICH_TASK) return true;
      return kind === "act" || kind === "choose" || kind === "no-match" || (kind === "task" && isHard(p.said));
    });
    const start = part(0, 0);
    const first = start && one(start, ctx);
    // An order that was understood is not filed as a note for what follows it.
    const dropped = whole.kind === "capture" && !!start && FIRM_ORDER.test(start.said) && !!first && (first.kind === "act" || (first.kind === "unsupported" && first.message === NOT_ALL));
    // "Finish chapter 3 and mark the invoice done": the order is not filed with the plan.
    if (dropped || ((plan || planned) && orders.length > 0) || (orders.length > 1 && orders[0] === start)) return { kind: "unsupported", message: ONE_AT_A_TIME };
  }
  return null;
}

/** A stand-in for a task nobody named, to see whether a sentence would change it. */
export const SOMETHING: BriefItem = { id: "\u0000", title: "", date: null, path: "\u0000", kind: "task", priority: 1, occurrence: 1, reason: "" };
/** What an intent would do to the stand-in. */
export function touched(intent: Intent): TaskAction | undefined {
  if (intent.kind === "act") return intent.item === SOMETHING ? intent.action : undefined;
  if (intent.kind === "many") return intent.steps.map(touched).find(Boolean);
}
/** "The rent, I mean the milk": the sentence is about the last thing said, and always asked. Null when nothing
 *  that could be ordered was taken back. */
function corrected(h: Heard, ctx: VoiceContext): Intent | null {
  const { said, keep } = h;
  const fix = correction(said, ctx.today);
  if (!fix || isHard(said) || first(NOTE, said) || first(DECISION, said) || ASKED.test(said)) return null;
  const refuse: Intent = { kind: "unsupported", message: ONE_AT_A_TIME };
  const read = (words: string, last = ctx.last) => {
    const heard = arranged(hear(words), ctx.today);
    return heard && command(heard, { ...ctx, last });
  };
  const ordered = ORDER.test(said) || !!WORK_ON.exec(said);
  const before = read(fix.before);
  const acts = before?.kind === "act" || before?.kind === "choose" || before?.kind === "many";
  if (!acts && !ordered && !(fix.framed && !fix.target) && !fitsTask(fix.before, ctx.tasks) && !(fix.framed && fitsTask(fix.target, ctx.tasks))) return null;
  // Two things were named before one was taken back: which of them it was is anyone's guess.
  const names = fix.target.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).filter(Boolean);
  const several = before?.kind === "many" || (names.length > 1 && names.every((n) => fitsTask(n, ctx.tasks)));
  let other = false;
  for (const words of several ? [] : fix.readings) {
    const intent = read(words, before?.kind === "act" ? before.item : ctx.last);
    if (intent?.kind === "act" || intent?.kind === "choose") return unsure(intent);
    other ||= !!intent && !["capture", "nothing", "empty", "no-match"].includes(intent.kind) && !(intent.kind === "unsupported" && intent.message === NOTHING_WAITING);
  }
  return ordered || other ? refuse : keep;
}
/** "Mark the last one done", with nothing on screen to count in. */
function unlisted(h: Heard, ctx: VoiceContext): Intent | null {
  const other = elsewhere(h.said, [...ctx.tasks, ...ctx.notes].map((t) => t.title));
  const heard = other && arranged(hear(other.said), ctx.today);
  if (!heard) return null;
  const intent = command(heard, { ...ctx, last: SOMETHING });
  if (touched(intent)) return { kind: "unsupported", message: NOT_OFFERED };
  // "Delete the last one" is refused as "delete it" is, and never kept as a note.
  return intent.kind === "unsupported" && !first(NOTE, h.said) && sentenceOf(h, ctx).kind === "capture" ? intent : null;
}

export function command(h: Heard, ctx: VoiceContext): Intent {
  const note = aboutNote(h, ctx, (words) => {
    const next = arranged(hear(words), ctx.today);
    return next && command(next, { ...ctx, last: undefined });
  });
  if (note) return note;
  if (!wavers(h.said)) return unlisted(h, ctx) ?? sentenceOf(h, ctx);
  const whole = one(h, ctx);
  // The task's own name has the word in it: "Return the sorry card".
  if (whole.kind === "act" && whole.confidence >= SURE && wavers(plain(whole.item.title))) return whole;
  const intent = corrected(h, ctx) ?? unlisted(h, ctx) ?? sentenceOf(h, ctx);
  return intent.kind === "many" && correction(h.said, ctx.today) ? { kind: "unsupported", message: ONE_AT_A_TIME } : unsure(intent);
}
/** "Snooze the rent and pay it": a second thing done to the task just named. "I paid the rent. Mark it done." only
 *  says the first again, and opening it changes nothing. */
function twoOnOne(h: Heard, ctx: VoiceContext): boolean {
  const { said } = h;
  if (wordCount(said) > COMPOUND_WORDS) return false;
  const cuts = [...said.matchAll(SEPARATOR)];
  if (!cuts.length || cuts.length >= ATOMS) return false;
  const base = (verb: string) => stem(IRREGULAR[fold(verb)] ?? fold(verb));
  return cuts.some((cut, n) => {
    const after = said.slice(cut.index + cut[0].length);
    const verb = DOES_TO_IT.exec(after)?.[1];
    if (!verb || first(NOTE, after) || !(VERBS.has(base(verb)) || TASK_ORDER.test(after))) return false;
    // "Print the form and sign it" is what a task is called.
    if (ctx.tasks.some((t) => clauses(plain(t.title)).slice(1).some((c) => base(DOES_TO_IT.exec(c)?.[1] ?? "") === base(verb)))) return false;
    for (let from = 0; from <= n; from++) {
      const before = arranged(hear(said.slice(from ? cuts[from - 1].index + cuts[from - 1][0].length : 0, cut.index)), ctx.today);
      const did = before && one(before, ctx);
      if (did?.kind !== "act" && did?.kind !== "choose" && !(did?.kind === "many" && acted(did))) continue;
      const next = cuts[n + 1];
      const tail = arranged(hear(next ? after.slice(0, next.index - cut.index - cut[0].length) : after), ctx.today);
      const then = tail && one(tail, { ...ctx, last: did.kind === "act" ? did.item : did.kind === "choose" ? did.options[0] : undefined });
      const same = then?.kind === "open" || (then?.kind === "act" && did.kind !== "many" && then.action === did.action);
      if (!same) return true;
    }
    return false;
  });
}
function sentenceOf(h: Heard, ctx: VoiceContext): Intent {
  const said = readSentence(h, ctx);
  // Nothing but small words, or an order without its object, is no note.
  if (said.kind !== "capture" || saysSomething(said.text)) return said;
  return first(NOTE, h.said) ? { kind: "unsupported", message: NOTE_WHAT } : { kind: "nothing" };
}
function readSentence(h: Heard, ctx: VoiceContext): Intent {
  if (twoOnOne(h, ctx)) return { kind: "unsupported", message: ONE_AT_A_TIME };
  const whole = one(h, ctx);
  const intent = several(h, ctx, whole) ?? whole;
  // An order about a known task that no rule could read is refused, not filed.
  const order = intent.kind === "capture" && !h.wish ? ACTS_ON.exec(h.said)?.[1] : undefined;
  return order && wordCount(order) <= TASK_WORDS && pointsAt(order, ctx) ? { kind: "unsupported", message: NO_SUCH_ORDER } : intent;
}
/** Out of sight for years is never without asking. */
export function longer(intent: Intent, today: string): Intent {
  if (intent.kind === "act" && intent.action === "snooze" && intent.until && intent.until > addDays(today, LONG_SNOOZE)) return unsure(intent);
  if (intent.kind === "many") return { ...intent, steps: intent.steps.map((s) => longer(s, today)) };
  return intent;
}
/** "Paid the rent?" asks. What it would do is a guess, however well the task is named. */
export function unsure(intent: Intent): Intent {
  // Another reason to ask, so it is no longer only the words that were left out.
  if (intent.kind === "act") {
    const { partial: _, ...rest } = intent;
    return { ...rest, confidence: Math.min(intent.confidence, GUESS) };
  }
  if (intent.kind === "many") return { ...intent, steps: intent.steps.map(unsure) };
  return intent;
}
