// Stage 5, answers: to a question on screen (yes, no, a choice) and to an item being read aloud.
// A reply that is not clearly a yes never becomes one. May use every module but describe.
import { plain, type SessionCommand, sessionPrompt } from "../voiceBrief.ts";
import type { BriefItem } from "../brief.ts";
import { addDays, parseSpokenDate, sayDate, spokenRange, takeTime } from "../voiceDates.ts";
import type { Intent, VoiceContext } from "./types.ts";
import {
  FALSE_PAST,
  FINISHES,
  fold,
  IRREGULAR,
  keyOf,
  phrases,
  SMALL,
  spelled,
  stem,
  strip,
  TARGET_WORDS,
  tidy,
  titleTokens,
  tokens,
  UNFINISHED,
  VERBS,
  wordCount,
  words,
} from "./words.ts";
import { anyDate, DAY_NAME, finalDate, hoursOnly, snoozeUntil } from "./dates.ts";
import { alike, contrary, GUESS, pointsAt, strays, WINNER } from "./match.ts";
import {
  CANNOT_ANSWER,
  CANNOT_REOPEN,
  CANT_COUNT,
  DOING,
  doneOrDue,
  NOT_OFFERED,
  NOTHING_WAITING,
  ONE_AT_A_TIME,
  WHICH_END,
  WHICH_TASK,
} from "./messages.ts";
import {
  agreement,
  ASSENT,
  CANCEL,
  elsewhere,
  first,
  I_DID,
  IS_DONE,
  isIt,
  NOT_REFUSAL,
  NOTE,
  PAST_TAIL,
  PAUSE,
  position,
  REFUSE,
  SNOOZE_SLIP,
  STRONG,
  TAKE_BACK,
  UNDO,
  UNDO_SLIP,
  WEAK,
} from "./grammar.ts";
import { arranged, hear, type Heard } from "./normalize.ts";
import { correction } from "./corrections.ts";
import { command, SOMETHING, touched, unsure } from "./commands.ts";

const COUNTING = words("one two three four five six seven eight nine ten eleven twelve uno una dos tres cuatro");
const SPANISH: Record<string, string> = { uno: "1", una: "1", dos: "2", tres: "3", cuatro: "4" };
/** The number of a reply that is nothing but one: "two", "number 2", "the two one". Never "the second one". */
function bareNumber(key: string): string | undefined {
  if (key === "the one") return;
  const word = /^(?:(?:pick|choose|take|use|select|i mean|its) )?(?:the |el |la )?(?:(?:number|option) )?(\w+)(?: (?:one|option))?$/.exec(key)?.[1];
  if (!word || !(/^\d+$/.test(word) || COUNTING.has(word))) return;
  return String(Number(SPANISH[word] ?? SMALL[word] ?? word));
}
/** The numbers a label says: "chapter 2", "bug two", "v2". Not the 2 of "2nd", "2.5" or "twenty-two". */
function numbersIn(label: string) {
  const own = fold(plain(label));
  const digits = [...own.matchAll(/(?<!\d|\d[.,:/-])(\d+)(?!\d|[.,:/-]\d|(?:st|nd|rd|th)\b)/g)].map((m) => String(Number(m[1])));
  const spelt = [...own.matchAll(/(?<![\p{L}\p{N}]|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-])(\p{L}+)(?![\p{L}\p{N}])/gu)].flatMap((m) => SMALL[m[1]] ?? []);
  return new Set([...digits, ...spelt]);
}
const ORDINAL = "first second third fourth fifth sixth seventh eighth ninth tenth".split(" ");
/** What a bare number picks: the place in the list, unless another option is called by that number. */
function numbered(key: string, options: string[], offered: number): Intent | null {
  const called = /^(?:the )?(?:one|option) (?:with|called|named) (?:the )?(?:number )?(\w+)(?: in (?:its|the) (?:name|title))?$/.exec(key)?.[1];
  const number = bareNumber(called ?? key);
  if (!number) return null;
  const hits = options.flatMap((o, i) => (numbersIn(o).has(number) ? [i] : []));
  if (called) return hits.length === 1 ? { kind: "pick", index: hits[0] } : null;
  const place = Number(number) - 1;
  if (!(place >= 0 && place < Math.min(offered, ORDINAL.length))) return hits.length === 1 ? { kind: "pick", index: hits[0] } : null;
  if (hits.every((i) => i === place)) return { kind: "pick", index: place };
  const others = hits.filter((i) => i !== place);
  const places = [...new Set([place, ...others])].filter((i) => i < ORDINAL.length).sort((a, b) => a - b).map((i) => ORDINAL[i]);
  const say = places.slice(0, -1).join(", ") + " or " + places[places.length - 1];
  const word = Object.keys(SMALL).find((w) => SMALL[w] === number) ?? number;
  return { kind: "reprompt", message: `Number ${word} in the list, or ${others.length > 1 ? "one" : "the one"} with ${number} in its name? Say ${say}.` };
}
/** What may follow a yes and still be one. Anything else is asked again. */
const AGREES = new RegExp(
  "^(?:(?:and |then |so )?(?:" +
    "then|yes|yeah|yea|yah|ya|yep|yup|ok|okay|sure(?: thing)?|please(?: do)?|(?:lets )?do (?:it|that|this|so)|go(?: right)? ahead|go for it|lets go|" +
    "thanks(?: a lot| so much)?|thank you(?: (?:so|very) much)?|of course|by all means|absolutely|definitely|certainly|exactly|for me|now|right now|right away|" +
    "i (?:do|did(?: it| that)?|am(?: sure)?|agree|confirm)|im sure|it (?:is|does|was)|(?:thats|that is|its) (?:it|right|correct|fine|good|great|perfect|the one|that one)|" +
    "that one|this one|the one|sir|maam|you bet|why not|go on then|that works(?: for me)?|works for me|sounds good(?: to me)?|you got it|affirmative|indeed|good|great|perfect|fine|correct|right|cool|cortex|por favor|hazlo|si|claro|gracias" +
    ")(?: |$))+$",
);
const RESTATES: Record<NonNullable<VoiceContext["asked"]>["action"], RegExp> = {
  done: /^(?:(?:mark|set) (?:it|that|this)(?: one)?(?: (?:as|off))?(?: (?:done|completed?|finished))|(?:mark|check|tick) (?:it|that|this)(?: one)?|(?:mark|check|tick|cross) (?:it|that|this)(?: one)? off|(?:complete|finish) (?:it|that)|mark(?: as)? done|(?:(?:its|thats|it is|that is|that ones) )?(?:all |already )?(?:done|finished|completed?)|(?:(?:i|we) )?(?:already )?did(?: (?:it|that|this)(?: one)?)?|(?:i |we )?(?:got|have) (?:it|that) done|ive (?:already )?done (?:it|that)|(?:(?:its|thats) )?(?:been )?(?:all )?(?:sorted|handled|taken care of|dealt with)|(?:i |we )?(?:took care of|dealt with|sorted|handled) (?:it|that))$/,
  snooze: /^(?:snooze|postpone|push|move|delay) (?:it|that|this)(?: one)?(?: back)?$/,
  focus: /^(?:focus on (?:it|that|this)(?: one)?|make (?:it|that|this) my focus)$/,
  task: /^(?:(?:add|save|create) (?:it|that|this|the task)|remind me)$/,
  open: /^(?:open|show(?: me)?) (?:it|that|this)(?: one)?$/,
};
/** The question said again in the words of its own task: "mark it done", "I paid it", "it's paid". */
function restated(reply: string, ctx: VoiceContext): boolean {
  if (!ctx.asked) return false;
  const { action, id } = ctx.asked;
  const say = (words: string) => keyOf(words).replace(/^(?:please|ok|okay|and) /, "").replace(/ please$/, "");
  const keys = [say(reply), ...(action === "done" ? [say(strip(reply, [PAST_TAIL]))] : [])];
  if (keys.some((k) => RESTATES[action].test(k))) return true;
  if (action !== "done") return false;
  const item = ctx.tasks.find((t) => t.id === id);
  return keys.some((k) => {
    const verb =
      /^(?:(?:i|we|ive|weve|i have|we have) (?:just |already |finally )?)?(\w+) (?:it|that|this)(?: one)?$/.exec(k)?.[1] ??
      /^(?:its|thats|it is|that is|it was|it has been|its been) (?:now |just |already |all |finally )?(\w+)$/.exec(k)?.[1] ??
      /^(?:just |already |all |finally )?(\w+)(?: already)?$/.exec(k)?.[1];
    if (!verb) return false;
    if (/^(?:done|finished|completed|sorted)$/.test(verb)) return true;
    const base = IRREGULAR[verb] ?? verb;
    // "Pay it" is an order; only a past form says it happened.
    return !!item && (base !== verb || /ed$/.test(verb)) && stem(base) === titleTokens(item.title)[0];
  });
}
/** "Yes, the rent": nothing but words of the task in the question. */
function namesAsked(reply: string, ctx: VoiceContext) {
  const item = ctx.tasks.find((t) => t.id === ctx.asked?.id);
  const spoken = tokens(reply);
  const own = item ? titleTokens(item.title) : [];
  return !!item && spoken.length > 0 && spoken.every((t) => own.includes(t)) && !contrary(reply, item.title) && !strays(reply, item.title);
}
/** Words that say the thing has happened: "paid", "I did", "it's complete", also "I pay it" as it is misheard. */
function claimsDone(reply: string, item?: BriefItem) {
  const said = spelled(reply);
  const own = item ? spelled(item.title) : [];
  const lead = own.length ? stem(own[0]) : "";
  return said.some((w, i) => {
    const anyone = said.slice(0, i).some((s) => /^(?:i|we|ive|weve)$/.test(s));
    // "The signed contract" names the contract; "signed the contract" and "I signed contract" do not.
    const at = own.indexOf(w);
    if (at > 0 && !anyone && said[i + 1] && own[at + 1] === said[i + 1]) return false;
    if (w === "done" || w === "finished") return true;
    if (w === "complete") return i > 0 || said.length === 1;
    const verb = stem(IRREGULAR[w] ?? w);
    if (verb === lead && (anyone || /^(?:read|put|cut)$/.test(w))) return true;
    if (FALSE_PAST.test(w) || !((IRREGULAR[w] ?? w) !== w || /ed$/.test(w)) || /ing$/.test(w)) return false;
    return verb === lead || FINISHES.has(verb) || VERBS.has(verb);
  });
}
/** What the words after a yes order, when they are an order. */
const ORDERED: [NonNullable<VoiceContext["asked"]>["action"] | "other", RegExp][] = [
  ["snooze", /^(?:snooze|postpone|push|move|delay|defer|reschedule|bump|put\b.*\boff)\b|\b(?:later|not (?:now|today|yet)|can wait)\b/],
  ["done", /^(?:mark|check|tick|cross|complete|finish)\b/],
  ["focus", /^(?:focus|prioriti[sz]e|pin)\b/],
  ["open", /^(?:open|show)\b/],
  ["task", /^(?:add|save|create|remind)\b/],
  ["other", /^(?:delete|remove|erase|trash|rename|undo|change)\b/],
];
/** The question to ask again when the words after a yes speak of something else than what was asked:
 *  "Snooze the rent?" "Yes, I paid it." Undefined when they agree with it. */
function clash(reply: string, ctx: VoiceContext): string | undefined {
  if (!ctx.asked) return;
  const { action, id } = ctx.asked;
  const item = ctx.tasks.find((t) => t.id === id);
  const ask = (or: string) => `Yes to ${DOING[action]}, or ${or}? Say yes or no.`;
  // The whole name of the task is the task, whatever verb it begins with.
  const whole = !!item && tokens(reply).join(" ") === titleTokens(item.title).join(" ");
  if (action !== "done" && claimsDone(reply, item)) return ask("is it done");
  const key = keyOf(reply).replace(/^(?:(?:and|then|please|so|ok|okay|just|lets) )+/, "");
  const order = whole ? undefined : ORDERED.find(([, p]) => p.test(key))?.[0];
  // A day is a time to wait for, unless it was when the thing was done or is part of its name.
  const day = whole || claimsDone(reply, item) ? null : anyDate(reply, ctx.today)?.date;
  const dayed = !!day && day > ctx.today;
  if (action !== "snooze" && (order === "snooze" || dayed)) return wordCount(reply) <= REPLY_WORDS ? ask("should it wait") : "Yes or no?";
  if ((order && order !== action) || dayed) return "Yes or no?";
}
/** "I think so" after a yes takes half of it back. */
const HEDGE = /^(?:(?:and|well|but|or|oh) )*(?:i (?:think|guess|suppose|believe|hope|reckon|imagine|assume)|maybe|perhaps|probably|possibly|presumably|hopefully|(?:kind|sort) of|(?:it )?(?:might|should|could)(?: be)?)\b|\bi (?:think|guess|suppose|believe|hope|reckon)(?: so)?$/;
/** "It's not done", "I didn't pay it", "I haven't": a no to "Mark it done?". Any word of another
 *  task or deed makes it a sentence of its own. */
const DENIAL = words(
  "i we it its that thats this the my our one task well sorry actually oh still really even just yet not never have has had did do is are was were been be isnt arent wasnt hasnt havent hadnt didnt " +
    "done finished finish complete completed ive im am were now today no so far all",
);
const NEGATIVE = /^(?:not|never|isnt|arent|wasnt|hasnt|havent|hadnt|didnt)$/;
function denies(reply: string, ctx: VoiceContext) {
  const said = spelled(reply);
  // "I didn't not pay it" is anyone's guess.
  if (said.filter((w) => NEGATIVE.test(w)).length !== 1) return false;
  const item = ctx.tasks.find((t) => t.id === ctx.asked?.id);
  const own = item ? titleTokens(item.title) : [];
  return said.every((w) => DENIAL.has(w) || tokens(w).every((t) => own.includes(t)));
}
/** A refusal after a yes: "yeah, nah", "absolutely not". "Not sure" is neither. */
const TURNS_DOWN = /^(?:(?:and|or|oh|well|actually) )*(?:(?:no|nah|nope)(?! (?:one|body|idea|more|matter|longer|doubt|problem|worries)\b)|never ?mind|forget (?:it|that|about it)|leave (?:it|that)|cancel(?: (?:it|that|this))?$|dont(?! (?:know|forget|let me forget)\b)|do not(?! (?:know|forget|let me forget)\b)|not(?! (?:sure|certain|really|quite)\b))\b/;
/** New sentences that may follow "yes, and …". Never one that changes an existing task. */
const FOLLOWS = ["task", "capture", "decision", "create-note", "add-to-note", "answer", "brief", "navigate", "search", "help"];
const OBJECTION = /\b(?:but|not|no|dont|wait|instead|actually|except|unless|cancel|stop)\b/;
const REFUSE_ON = /^(?:no|nope|nah)(?:\s*[,.!]|\s+(?:i|dont|don['’]t|do|not|that|thats|that['’]s|its|it['’]s|wait|leave|thank|thanks|the|please|cancel)\b)/i;
const HESITATE = /^(?:not\b|do\s?n['’]?t(?!\s+(?:let\s+me\s+)?forget)\b|do\s+not(?!\s+(?:let\s+me\s+)?forget)\b|i\s+do\s?n['’]?t\s+think\s+so|leave\s+it|todav[ií]a\s+no)/i;
const NONE = phrases("none|none of them|none of these|none of those|neither|neither of them|ninguno|ninguna");
type Command = SessionCommand;
const SESSION: [Command, Set<string>][] = [
  [
    "next",
    phrases(
      "next|next one|the next one|go to the next one|skip to the next one|on to the next one|next item|next task|skip|skip it|skip that|skip this|skip this one|skip that one|pass|whats next|go on|move on|keep going|continue|leave it|leave it for now|siguiente|" +
        "skip for now|skip it for now|skip this for now|skip that for now|skip this one for now|skip that one for now|moving on|im moving on|lets move on|ill skip it|ill skip this one|move along|next for now|pass for now|pass on this|pass on this one|pass on that|" +
        // As the recogniser writes "skip".
        "kip|kip it|kip that|keep that|hip that",
    ),
  ],
  ["back", phrases("back|go back|previous|previous one|the previous one|go back one|one back|last one again|the last one again|the one before|the one before that|go back to the last one|go back to the previous one|go to the last one|go to the previous one|anterior|atras")],
  ["repeat", phrases("repeat|repeat that|again|say that again|say it again|what was that|read it again|come again|pardon|what did you say|repite|otra vez")],
  [
    "stop",
    phrases(
      "stop|stop it|stop reading|stop there|thats enough|enough|pause|quit|exit|end|no more|end the briefing|stop the briefing|end briefing|stop briefing|end it|the briefing|thats all for now|thats all for today|im done for today|im done for now|done for today|done for now",
    ),
  ],
  [
    "done",
    phrases(
      "done|its done|thats done|that ones done|already done|finished|its finished|done with this task|done with the task|im done with this task|thats finished|complete|completed|" +
        "mark it done|mark it as done|mark as done|mark done|mark that done|mark that as done|mark this done|mark this as done|" +
        "did it|did that|did that one|did that already|already did it|already did that|i did that|i did it|i did that one|i already did that|i already did it|" +
        "i did that already|i did it already|ive done that|ive done it|ive already done that|ive already done it|i finished it|i finished that|finished it|finished that|" +
        "done with that|done with it|im done with that|im done with it|check it off|check that off|got it done|hecho|listo|ya esta|" +
        "sorted|all sorted|its sorted|its all sorted|thats sorted|thats all sorted|sorted it|i sorted it|sorted that|taken care of|all taken care of|its taken care of|thats taken care of|its been taken care of|" +
        "took care of it|took care of that|i took care of it|i took care of that|ive taken care of it|dealt with|dealt with it|i dealt with it|its dealt with|handled|handled it|i handled it|its handled|its been done|been done",
    ),
  ],
  ["open", phrases("open|open it|open that|open this|open the note|show me|show it|show me that|show me this|show me it|show it to me|show that to me|show this to me|let me see it|let me see that|open it up|abrir")],
];
/** "Done" as the recogniser often writes it: a guess, however short the answer. */
const DONE_SLIP = phrases("dun|don|its dun|its don|thats dun|thats don");
const MOVED_ON = / (?:and )?(?:next|next one|move on|go on|continue|go ahead)$/;
/** Asks for the pending question to be read again. */
const DONE = SESSION.find(([command]) => command === "done")![1];
const SAY_AGAIN =
  /^(?:(?:sorry )?(?:what|pardon(?: me)?|come again|say (?:that|it) again|say again|again|repeat(?: (?:it|that|this|the question|yourself))?|(?:what was|whats|what is) (?:the question|that)|what did you (?:say|ask)|(?:sorry )?i didnt (?:hear|catch|get) (?:that|it|you)|read (?:it|that) again|one more time|repite|otra vez))(?: please)?$/;
const SNOOZE_IT =
  /^(?:snooze|later|maybe later|not now|postpone|(?:it|this|that)(?: one)? can wait|(?:snooze|push|move|postpone|delay|reschedule|bump|hide) (?:it|this|that)(?: one)?(?: back)?|remind me(?: (?:later|again|about (?:it|this|that)))?|(?:ill )?do (?:it|this|that) later)$/;
/** A day alone may be a stray word. "Tomorrow" is an answer of its own, and "until Friday" says what to do. */
const DAY_ANSWERS = /^(?:tomorrow|manana|(?:until|till|to|hasta)\s)/;
const AND_NEXT = /[\s,]+(?:(?:and|then)\s+)*(?:next(?:\s+one)?|move\s+on|go\s+on|continue|go\s+ahead)$/i;

// These wait only when a day is named: "leave it" alone skips the item.
const SNOOZE_DATED = /^(?:move|push|reschedule|change|bump|leave|(?:leave|change) (?:it|this|that)(?: one)?|(?:ill )?do (?:it|this|that)|make it)$/;
const NOT_TODAY = /^(?:no )?not today(?: (?:please|thanks))?$/;
const CANT_TODAY =
  /^(?:(?:no|sorry|well) )*(?:(?:(?:i|we|im|i am) )?(?:cant|cannot|can not|wont|will not|dont have time|do not have time|have no time|not going to|havent got time)(?: be able to)?(?: (?:to )?(?:do|finish|manage|get to|make|handle))?(?: (?:to|for))?(?: (?:it|this|that)(?: one)?)? today|(?:theres |there is )?no time(?: for (?:it|this|that))? today|not (?:happening|this one|this|that one|that|it) today)$/;
const HOW_MANY_LEFT = /^(?:(?:and|so) )?how (?:many|much)(?: (?:more|longer|items|things|of them|of these))*(?: (?:are|is|do i have|have i got))?(?: there)?(?: still)?(?: (?:left|to go|remaining|more))?(?: to go)?$/;
/** What may follow an answer in the same breath: "Done, and remind me to…". */
const AFTER_ANSWER = ["task", "decision", "create-note", "add-to-note"];
const NOT_QUITE = /^(?:(?:im|i am|its|it is|thats|that is) )?(?:almost|nearly|not quite|just about|half|partly)(?: (?:all )?(?:done|finished|complete|completed|there|did it|finished it|done with (?:it|that|this)))?$/;
const ENOUGH = phrases("im done|i am done|im all done|all done|im don|im finished|i am finished|thats all|that is all|thats it|that is it");
/** The option a reply names: its own title, or a part only it has. */
function named(reply: string, options: string[]) {
  const key = keyOf(reply);
  const same = options.flatMap((o, i) => (keyOf(plain(o)) === key ? [i] : []));
  if (same.length === 1) return { index: same[0], exact: true };
  const phrase = reply
    .replace(/^(?:(?:i\s+mean|it['’]?s|pick|choose|take|use|select)\s+)/i, "")
    .replace(/^(?:the\s+)?one\s+(?:(?:about|for|with|from|to|on|called|named)\s+)?/i, "")
    .replace(/\s+(?:one|please)$/i, "");
  const spoken = tokens(phrase);
  if (!spoken.length || spoken.length > TARGET_WORDS) return null;
  const covers = options.map((o, index) => {
    const title = tokens(o);
    const hit = spoken.reduce((sum, t) => sum + Math.max(0, ...title.map((w) => alike(t, w))), 0);
    return { index, cover: hit / spoken.length };
  });
  covers.sort((a, b) => b.cover - a.cover);
  const [top, next] = covers;
  return top && top.cover >= 0.65 && top.cover - (next?.cover ?? 0) >= 0.25 ? { index: top.index, exact: false } : null;
}

const REPLY_WORDS = 6;
/** The option named by its date: "the Friday one", "the one due tomorrow", "today's".
 *  Null when no date was named, index -1 when it fits none or several. */
function byDay(reply: string, ctx: VoiceContext): { index: number } | null {
  const said = tidy(reply.replace(/[\s,]+please[\s.!?]*$/i, "")).replace(/^(?:(?:i\s+mean|it['’]?s|pick|choose|take|use|select|do)\s+)/i, "");
  const day =
    /^(?:the\s+)?(?:one|task)(?:\s+(?:that|which)(?:\s+is|['’]s|\s+was)|\s+that['’]s)?\s+(?:(?:due|for|from|on|dated)\s+)+(.+)$/i.exec(said)?.[1] ??
    /^(?:the\s+)?(.+?)(?:['’]s)?\s+(?:one|task)$/i.exec(said)?.[1] ??
    /^(.+?)['’]s$/i.exec(said)?.[1];
  if (!day) return null;
  const { today } = ctx;
  const dates = ctx.optionDates ?? [];
  const bare = day.replace(/^(?:due|on|the|last|this)\s+/i, "");
  let fits: (date: string) => boolean;
  if (/^(?:over\s?due|late)$/i.test(day)) fits = (d) => d < today;
  else if (/^yesterday$/i.test(bare)) fits = (d) => d === addDays(today, -1);
  else {
    const range = spokenRange(bare, today) ?? spokenRange("on " + bare, today);
    if (!range) return null;
    const { from, to } = range;
    // "Monday" is also the one just past, as it is read back.
    const near = new RegExp(`^${DAY_NAME}$`, "i").test(bare) ? [addDays(from, -7), ...(from === addDays(today, 7) ? [] : [addDays(from, -14)])] : [];
    fits = (d) => (d >= from && d <= to) || (near.includes(d) && d >= addDays(today, -7));
  }
  const hits = dates.flatMap((d, i) => (d && fits(d) ? [i] : []));
  // "The Friday one" may also be the Friday report.
  const title = named(reply, ctx.options ?? []);
  if (title && !hits.includes(title.index)) return hits.length ? { index: -1 } : { index: title.index };
  return { index: hits.length === 1 ? hits[0] : -1 };
}
/** Clearly this task. Its whole name was in the question, so the answer may shorten it. */
const meant = (intent: { confidence: number; partial?: true }) => intent.confidence >= WINNER || !!intent.partial;
/** An answer to the question on screen, or null when this is a new sentence. */
export function reply(h: Heard, ctx: VoiceContext): Intent | null {
  const { key, raw } = h;
  const options = ctx.options ?? [];
  const offered = ctx.options ? options.length : (ctx.offered ?? 0);
  const choosing = offered > 0 && !ctx.confirming;
  const again: Intent = { kind: "reprompt", message: choosing ? "Which one?" : "Yes or no?" };
  const short = wordCount(raw) <= REPLY_WORDS;
  const pick = (index: number): Intent => ({ kind: "pick", index });
  // Here "scratch that" is about the question, not about something already done.
  if (CANCEL.has(key) || CANCEL.has(raw) || TAKE_BACK.test(raw)) return { kind: "cancel" };
  const at = (said: string) => position(keyOf(said).replace(/ please$/, ""), offered);
  if (offered) {
    const counted = numbered(keyOf(h.words).replace(/ please$/, ""), options, offered) ?? numbered(h.key.replace(/ please$/, ""), options, offered);
    if (counted) return counted;
    if (at(h.words) >= 0) return pick(at(h.words));
    if (at(h.said) >= 0) return pick(at(h.said));
    if (NONE.has(key)) return { kind: "cancel" };
    const exact = named(h.words, options);
    if (exact?.exact) return pick(exact.index);
  }
  if (SAY_AGAIN.test(raw) || SAY_AGAIN.test(key) || (h.asked && /^(?:sorry|huh|excuse me|eh)$/.test(raw))) return { kind: "session", command: "repeat" };

  const dayed = offered && ctx.optionDates ? byDay(h.words, ctx) : null;
  if (dayed) return dayed.index >= 0 ? pick(dayed.index) : again;

  // No first: "no, do it later" must not find its "do it".
  if (REFUSE.test(h.words) && !NOT_REFUSAL.test(h.words) && (short || REFUSE_ON.test(h.words))) return { kind: "no" };
  if (PAUSE.test(h.words) || (short && HESITATE.test(h.words))) return { kind: "no" };
  if (ctx.asked && !choosing && denies(h.words, ctx)) return ctx.asked.action === "done" && !h.asked ? { kind: "no" } : again;
  // "The rent is done", answering "Mark the rent done?".
  const thing = ctx.asked?.action === "done" ? IS_DONE.exec(strip(h.said, [PAST_TAIL]))?.[1] : undefined;
  if (!choosing && !h.asked && thing && namesAsked(thing, ctx)) return { kind: "yes" };
  if (!choosing && (short || wordCount(h.said) <= REPLY_WORDS) && (restated(h.words, ctx) || restated(h.said, ctx))) return h.asked ? again : { kind: "yes" };

  // A pronoun here could mean the task in the question or the one before it.
  const vague = { ...ctx, last: undefined };
  const recognised = (heard: Heard | null): Intent | null => {
    if (!heard) return null;
    const intent = command(heard, vague);
    if (intent.kind === "unsupported") return [WHICH_TASK, CANNOT_ANSWER, ONE_AT_A_TIME, NOT_OFFERED, NOTHING_WAITING].includes(intent.message) ? null : intent;
    if (intent.kind === "capture") return first(NOTE, heard.said) ? intent : null;
    return intent.kind === "nothing" || intent.kind === "empty" ? null : intent;
  };
  const yes = agreement(h.words);
  const agreed = !choosing ? ({ kind: "yes" } as const) : offered === 1 ? pick(0) : again;
  // "Yeah, right" is what people say when they do not believe it.
  if (/^(?:oh )?(?:yes|yeah|yep|yup|sure|ok|okay) right$/.test(h.full)) return again;
  if (yes && HEDGE.test(keyOf(yes.after))) return again;
  if (ASSENT.test(h.full)) return h.asked && !/\bwhy not\b/.test(h.full) ? again : agreed;
  if (yes) {
    const { strong, after: rest } = yes;
    const after = keyOf(rest);
    const other = choosing || !after ? undefined : clash(rest, ctx);
    const differs: Intent = other ? { kind: "reprompt", message: other } : again;
    // "Yes?" and "right?" ask; they do not answer.
    if (!after || AGREES.test(after)) return h.asked ? again : other ? differs : agreed;
    const counted = offered ? numbered(after.replace(/ please$/, ""), options, offered) : null;
    if (counted) return counted;
    if (offered && at(rest) >= 0) return pick(at(rest));
    if (TURNS_DOWN.test(after) && (short || strong)) return { kind: "no" };
    // An unknown remainder is never a yes, and a strong one still answers this question.
    const unsure = short || strong ? differs : null;
    if (OBJECTION.test(after.replace(/\b(?:dont|do not) (?:let me )?forget\b/, ""))) return unsure;
    const day = offered && ctx.optionDates ? byDay(rest, ctx) : null;
    if (day) return day.index >= 0 ? pick(day.index) : again;
    const choice = offered && short ? named(rest, options) : null;
    if (choice) return pick(choice.index);
    // "Yes, mark it done" repeats the question, unless it asked something else.
    // Without knowing what was asked, no restatement can be matched to it.
    const { action, id } = ctx.asked ?? { action: undefined, id: undefined };
    if (!choosing && action && (restated(rest, ctx) || namesAsked(rest, ctx))) return h.asked ? again : other ? differs : agreed;
    // "Yes, show me" is about the thing in the question; "yes, show me what is due" is not.
    if (other && /^(?:(?:and|please|so|then) )*(?:open|show)(?: (?:me|it|that|this))*$/.test(after)) return differs;
    const more = recognised(hear(rest));
    if (more && (FOLLOWS.includes(more.kind) || (more.kind === "many" && more.steps.every((s) => FOLLOWS.includes(s.kind))))) {
      // Without "and", a task may only be the question said again, or a change to it.
      const added = /^(?:and|also|then)\b/.test(after);
      const tasks = more.kind === "many" ? more.steps : [more];
      if (!added && tasks.some((s) => s.kind === "task" && (s.implied || action === "task"))) return unsure ?? again;
      return choosing ? (offered === 1 ? again : more) : { kind: "yes", then: more };
    }
    if (parseSpokenDate(rest, ctx.today) || takeTime(rest, ctx.today)) return unsure;
    if (!choosing && !other && id && more?.kind === "act" && more.action === action && more.item.id === id && meant(more)) return agreed;
    return unsure;
  }

  // "And do that" could be "undo that" or a yes.
  if (UNDO_SLIP.test(raw)) return again;
  const spoken = recognised(h);
  // "I finished the report", answering "Mark the report done?". A day said with it is a change.
  const same = !choosing && !h.asked && spoken?.kind === "act" && ctx.asked?.id === spoken.item.id && ctx.asked.action === spoken.action;
  if (same && meant(spoken) && !(spoken.action === "snooze" && parseSpokenDate(h.said, ctx.today))) return agreed;
  const order = short ? spoken : null;
  if (order) return order;
  if (offered && (short || /^(?:the\s+)?one\b/i.test(h.words))) {
    const choice = named(h.words, options);
    if (choice) return pick(choice.index);
  }
  return short ? again : null;
}

/** "Paid", "already sent": the item's own verb, or any with "already". */
function participle(key: string, ctx: VoiceContext) {
  const [, before, verb, after] = /^(?:its |thats |i |we |ive |weve )?(?:(already|just|all|finally) )?([a-z]+)(?: (already|now))?$/.exec(key) ?? [];
  if (!verb || !ctx.last || !(IRREGULAR[verb] || /[a-z]{2}ed$/.test(verb)) || /^(?:need|feed|seed|weed|speed|breed|indeed)$/.test(verb)) return false;
  const base = IRREGULAR[verb] ?? verb;
  const own = stem(base);
  const already = before === "already" || after === "already";
  if (titleTokens(ctx.last.title)[0] === own) return base !== verb || /ed$/.test(verb) || already;
  return already && VERBS.has(own) && !UNFINISHED.has(own);
}
/** The item being read is said to be done: in a word for it, or only in a known mishearing of one. */
function completes(said: string, ctx: VoiceContext): "word" | "slip" | null {
  const key = keyOf(said);
  // "Done, next" and "did it, go on": the reading goes on by itself.
  const on = key.replace(MOVED_ON, "");
  const keys = [key, keyOf(strip(said, [PAST_TAIL])), on];
  if (keys.some((k) => DONE.has(k)) || participle(key, ctx)) return "word";
  if (keys.some((k) => DONE_SLIP.has(k))) return "slip";
  return on !== key && ENOUGH.has(on) ? (/ don$/.test(on) ? "slip" : "word") : null;
}
const DONE_OR_DUE = /^Done, or due /;
/** The day still to come that a sentence ends with. "Done this week" is about the days behind us. */
function dayAhead(said: string, today: string) {
  const day = finalDate(takeTime(said, today)?.rest ?? said, today);
  return day && day.date > today && !/^this\s+week$/i.test(day.phrase) ? day : null;
}
/** "It's done on Friday" is one sound away from "it's due on Friday": the day still to come after a completion. */
function dayAfterDone(said: string, ctx: VoiceContext): string | null {
  const day = dayAhead(said, ctx.today);
  if (!day) return null;
  const before = day.before.replace(/[\s,.]+(?:(?:due|on|by|before|for|until|till|to|at|over|in)\b\s*)*$/i, "");
  return completes(before, ctx) || ENOUGH.has(keyOf(before)) ? day.date : null;
}
/** "Remind me in an hour" would snooze the item being read. "Remind me in an hour to call Ann" names a new task. */
function waitsHere(said: string, today: string) {
  if (!/^(?:remind|later|in|for|until)\b/i.test(said)) return true;
  const time = takeTime(said.replace(/\bfor\s+(?=.+\b(?:minutes?|mins?|hours?)$)/i, "in "), today);
  const rest = (time?.rest ?? "").replace(/^(?:remind\s+me|later|in|for|until)\b\s*/i, "").replace(/^(?:again|later)\b\s*/i, "").replace(/^(?:about|to\s+do|to|of)\b\s*/i, "");
  return !rest || isIt(rest) || /^(?:again|later)$/i.test(rest);
}
/** "Done, and remind me to call Bob tomorrow": the answer, then the new sentence. */
function answeredAnd(h: Heard, ctx: VoiceContext): Intent | null {
  for (const m of h.words.matchAll(/\s*[,.;!]\s+(?:(?:and|then|also)\s+)*|\s+(?:and|then)\s+(?:(?:also|then)\s+)*/gi)) {
    const before = h.words.slice(0, m.index);
    if (!before) continue;
    if (wordCount(before) > REPLY_WORDS) return null;
    const head = hear(before);
    const tail = arranged(hear(h.words.slice(m.index + m[0].length)), ctx.today);
    if (!head || !tail) continue;
    const answer = briefing(head, ctx);
    if (answer?.kind === "reprompt" && DONE_OR_DUE.test(answer.message)) return answer;
    if (answer?.kind !== "session" || answer.then || !["done", "next", "snooze"].includes(answer.command)) continue;
    // "Snooze it and remind me on Friday": the rest is about the same item.
    const then = command(tail, { ...ctx, last: undefined });
    if (AFTER_ANSWER.includes(then.kind) || (then.kind === "capture" && first(NOTE, tail.said))) return h.asked ? { ...answer, then: unsure(then) } : { ...answer, then };
  }
  return null;
}
/** "Done, no, snooze it to Friday": only the last answer counts, and it is asked about.
 *  Null when what was taken back was no answer. */
function correctedHere(h: Heard, ctx: VoiceContext): Intent | null {
  const fix = correction(h.said, ctx.today);
  const first = fix && hear(fix.before);
  if (!first || briefing(first, ctx)?.kind !== "session") return null;
  // "Done. Actually, remind me to call Bob": something new, and the answer stands.
  const both = /^\W*actually\W*$/i.test(fix.marker) ? answeredAnd(h, ctx) : null;
  if (both) return both;
  // "Next, actually done": an answer needs no more than itself.
  for (const words of fix.readings.length ? [fix.after, ...fix.readings] : []) {
    const heard = arranged(hear(words), ctx.today);
    const answer = heard && briefing(heard, ctx);
    if (answer?.kind === "act") return unsure(answer);
    if (answer?.kind !== "session" || answer.then) continue;
    if (answer.command !== "done" && answer.command !== "snooze") return answer;
    if (ctx.last) return { kind: "act", action: answer.command, item: ctx.last, ...(answer.until ? { until: answer.until } : answer.command === "snooze" ? { until: addDays(ctx.today, 1) } : {}), confidence: GUESS };
  }
  return { kind: "reprompt", message: sessionPrompt() };
}
/** "The last one is done", said while another item is read: how to get there, and nothing is changed. */
function anotherItem(h: Heard, ctx: VoiceContext): Intent | null {
  const other = elsewhere(h.words, ctx.tasks.map((t) => t.title));
  const heard = other && arranged(hear(other.said), ctx.today);
  if (!other || !heard) return null;
  const intent = briefing(heard, { ...ctx, last: SOMETHING });
  const did =
    intent?.kind === "session" ? (["done", "snooze", "open"].includes(intent.command) ? intent.command : undefined)
    : intent?.kind === "open" ? (intent.note.path === SOMETHING.path ? "open" : undefined)
    : intent && touched(intent);
  // "I didn't do the last one" is no more a thought than "I didn't do it".
  if (!did) return intent?.kind === "reprompt" && command(h, ctx).kind === "capture" ? intent : null;
  const then = did === "focus" ? "focus on it" : did;
  const place = keyOf(other.place);
  if (/\b(?:next|following|after|below)\b/.test(place)) return { kind: "reprompt", message: `Say “next” to go on to that one, then “${then}”.` };
  if (/\b(?:last|latest|previous|prior|preceding|before|earlier|above)\b/.test(place)) return { kind: "reprompt", message: `Say “back” to go to the one before, then “${then}”.` };
  return { kind: "reprompt", message: `I can only change the item being read. Say “back” or “next” to go to another one, then “${then}”.` };
}
/** An answer to one item of the briefing, or null when this is a new sentence. */
export function briefing(h: Heard, ctx: VoiceContext): Intent | null {
  const { today } = ctx;
  if (UNDO.test(h.raw) || UNDO_SLIP.test(h.raw) || UNDO.test(h.key) || TAKE_BACK.test(h.raw)) return { kind: "undo" };
  const bare = (said: string) => said.replace(/^(?:no|nope|nah|and|then|thanks|thank\s+you)(?=[\s,.])[\s,.]+/i, "").replace(/[\s,]+(?:please|thanks|thank\s+you)$/i, "");
  const yes = agreement(h.words);
  const told = [h.said, h.said.replace(SNOOZE_SLIP, "snooze"), h.words, bare(h.words), ...(yes ? [bare(h.words.replace(STRONG, "").replace(WEAK, ""))] : [])];
  told.push(...told.filter((t) => AND_NEXT.test(t) && /^(?:snooze|later|tomorrow|not now|postpone|push|move)\b/i.test(t)).map((t) => t.replace(AND_NEXT, "")));
  told.push(...told.flatMap((t) => { const day = /^(?:maybe|perhaps|probably|possibly)\s+(.+)$/i.exec(t)?.[1] ?? /^(.+?)[\s,]+(?:maybe|perhaps|then)$/i.exec(t)?.[1]; return day && parseSpokenDate(day, today)?.rest === "" ? [day] : []; }));
  const again: Intent = { kind: "reprompt", message: sessionPrompt() };
  if (HOW_MANY_LEFT.test(h.raw) && /\b(?:left|more|longer|to go|remaining)\b/.test(h.raw)) return { kind: "reprompt", message: `${CANT_COUNT} ${sessionPrompt()}` };
  if (SAY_AGAIN.test(h.raw) || SAY_AGAIN.test(h.key)) return { kind: "session", command: "repeat" };
  const instead = correctedHere(h, ctx);
  if (instead) return instead;
  const both = answeredAnd(h, ctx);
  if (both) return both;
  if (/^well done\b/.test(h.raw) || isIt(h.words) || /^with (?:this|the|that) task$/.test(h.raw)) return again;
  // "No, done" and "no snooze" refuse; "no, I did it" corrects.
  const against = REFUSE.test(h.words) && !/^(?:no|nope|nah)[\s,.!]+(?:i|i['’]ve|we|already)\s/i.test(h.words) && !NOT_TODAY.test(h.raw) && !CANT_TODAY.test(h.raw);
  // "News to Monday" was read as "snooze to Monday": a guess, whatever follows the first word.
  const slipped = SNOOZE_SLIP.test(h.said) ? ({ guess: true } as const) : {};
  for (const said of told) {
    const key = keyOf(said);
    const due = against ? null : dayAfterDone(said, ctx);
    if (due) return { kind: "reprompt", message: doneOrDue(sayDate(due, today)) };
    for (const [command, set] of SESSION) if (command !== "done" && set.has(key)) return { kind: "session", command };
    const finished = against ? null : completes(said, ctx);
    if (finished) return h.asked ? again : { kind: "session", command: "done", ...(finished === "slip" ? { guess: true } : {}) };
    if (ENOUGH.has(key)) return { kind: "reprompt", message: WHICH_END };
    if (NOT_QUITE.test(key)) return { kind: "reprompt", message: sessionPrompt() };
    if (NOT_TODAY.test(key) || CANT_TODAY.test(key)) return h.asked ? again : { kind: "session", command: "snooze", until: addDays(today, 1) };
    if (!key || against) continue;
    if (/^(?:snooze|push|move|postpone|delay|remind|later|in|for|until)\b/i.test(said) && hoursOnly(said, today) && waitsHere(said, today))
      return { kind: "reprompt", message: "Snoozing works in whole days. " + sessionPrompt() };
    const snooze = snoozeUntil(takeTime(said, today)?.rest ?? said, today);
    const waits = snooze && keyOf(snooze.target);
    if (snooze && !waits) {
      if (h.asked) return again;
      if (DAY_ANSWERS.test(fold(said))) return { kind: "session", command: "snooze", until: snooze.until, ...slipped };
      const day = sayDate(snooze.until, today);
      return { kind: "reprompt", message: `Snooze it until ${day}? Say “snooze to ${day}”.` };
    }
    if (snooze && (SNOOZE_IT.test(waits!) || (SNOOZE_DATED.test(waits!) && snooze.target !== said))) return h.asked ? again : { kind: "session", command: "snooze", until: snooze.until, ...slipped };
  }
  if (/^(?:(?:its|thats|it is|that is) )?not (?:yet )?\w+(?: yet)?$/.test(h.raw)) return again;
  const another = anotherItem(h, ctx);
  if (another) return another;
  const short = wordCount(h.raw) <= REPLY_WORDS;
  const intent = command(h, ctx);
  if (intent.kind === "nothing" || (intent.kind === "unsupported" && intent.message === NOTHING_WAITING)) return again;
  // "I sent it on Friday": last Friday, or this one?
  const ahead = intent.kind === "act" && intent.action === "done" ? dayAhead(h.said, today) : null;
  if (ahead && intent.kind === "act") return intent.item.id === ctx.last?.id ? { kind: "reprompt", message: doneOrDue(sayDate(ahead.date, today)) } : unsure(intent);
  // One lost word ("stuff") is a command nobody understood, not a thought.
  if (intent.kind === "capture" && wordCount(h.raw) === 1) return again;
  // "Later today" is no snooze: a snoozed task wakes on another day.
  if (intent.kind === "capture" && short && parseSpokenDate(takeTime(h.said, today)?.rest ?? h.said, today)?.rest === "") return again;
  if (intent.kind === "capture" && short && ((REFUSE.test(h.words) && !NOT_REFUSAL.test(h.words)) || yes)) return again;
  // "I started it" and "I postponed the rent" leave the item where it is.
  const did = intent.kind === "capture" ? I_DID.exec(strip(h.said, [PAST_TAIL])) : null;
  if (did && UNFINISHED.has(stem(IRREGULAR[fold(did[1])] ?? fold(did[1]))) && (isIt(did[2]) || pointsAt(did[2].replace(/^\S+ing\s+/i, ""), ctx))) return again;
  // "I haven't finished that": the item stays where it is.
  if (intent.kind === "unsupported" && intent.message === CANNOT_REOPEN) return again;
  if (intent.kind === "unsupported" && (short || intent.message === CANNOT_ANSWER)) return { kind: "reprompt", message: intent.message + " " + sessionPrompt() };
  return intent;
}
