// The fixed patterns of the commands, and the small functions that only read one pattern.
// No decisions: the order in which they are tried is in commands.ts. May use types, words, dates and match.
import type { BriefItem } from "../brief.ts";
import { plain } from "../voiceBrief.ts";
import type { Intent } from "./types.ts";
import {
  fold,
  IRREGULAR,
  keyOf,
  PAST_VERB,
  phrases,
  spelled,
  stem,
  UNFINISHED,
  wordCount,
  words,
} from "./words.ts";
import { finalDate, MONTH_NAME, SEASON, SPAN } from "./dates.ts";
import { LINKS } from "./match.ts";

const POSITIONS = [
  "first 1st one 1 top primero primera uno",
  "second 2nd two 2 segundo segunda dos",
  "third 3rd three 3 tercero tercera tres",
  "fourth 4th four 4 cuarto cuarta cuatro",
  "fifth 5th five 5",
  "sixth 6th six 6",
  "seventh 7th seven 7",
  "eighth 8th eight 8",
  "ninth 9th nine 9",
  "tenth 10th ten 10",
].map(words);
export function position(key: string, offered: number) {
  // "the one" names nothing.
  if (key === "the one") return -1;
  const word = /^(?:(?:pick|choose|take|use|select|i mean|its) )?(?:the |el |la )?(?:(?:number|option) )?(\w+)(?: (?:one|option))?(?: (?:in|on|from) the list)?$/.exec(
    key,
  )?.[1];
  if (!word) return -1;
  const index = /^(?:last|bottom|ultim[oa])$/.test(word) ? offered - 1 : POSITIONS.findIndex((p) => p.has(word));
  return index < offered ? index : -1;
}
// Affirmations are cut from the front of the words, so "yeah, do it" and
// "yes, the first one" keep what follows. Only the strong ones can carry an
// unknown remainder: "okay the roof leaks" does not agree to anything.
// "Ya está" and "ya no" are Spanish for something else.
export const STRONG = /^(?:yes|yeah|yea|yah|ya(?!\s+(?:know|no|lo|la|he|est[aá]|termin|acab)|\p{L})|yep|yup|absolutely|definitely|certainly|of\s+course|exactly|s[ií]|claro(?:\s+que\s+s[ií])?)(?=[\s,.!?]|$)[\s,.!?]*/iu;
export const WEAK =
  /^(?:sure(?:\s+thing)?|alright|all\s+right|okay|ok|vale|dale|go\s+(?:ahead|for\s+it)|do\s+(?:it|that)|please\s+do(?!\s+(?:it|that|this|so)\b)|correct|right|that(?:['’]?s|\s+is)\s+(?:right|correct|fine|the\s+one)|confirm(?:ed)?|sounds\s+good(?:\s+to\s+me)?|that\s+works(?:\s+for\s+me)?|works\s+for\s+me|affirmative|indeed|perfect|great|fine|hazlo)(?=[\s,.!?]|$)[\s,.!?]*/i;
const AGREEING = words(
  "yes yeah yah ya yep ok okay sure do it that this thats its the please go ahead mark done as complete finished snooze " +
    "focus on save add open one right correct thanks thank you of course i am im lets by all means absolutely " +
    "definitely for me now then so very much por favor hazlo si claro good great perfect fine task note just think",
);
/** Agreement that is no word for yes, alone in the whole reply. */
export const ASSENT = /^(?:(?:oh |yes |yeah |ok |okay )?(?:please(?: do(?: (?:it|that|this|so))?)?|you bet(?:cha)?|you got it|i guess so|i suppose so|m+ ?h+m+|mhm+|uh ?huh|a ?huh|yes (?:sir|maam|boss)|go on then|why not|(?:please )?do it please)(?: (?:please|thanks|thank you|do it|yes|yeah))*)$/;
export const REFUSE = /^(?:no|nope|nah|negative)(?=[\s,.!?]|$)/i;
// "No one told me" and "no milk left" are not answers.
export const NOT_REFUSAL = /^no\s+(?:one|body|idea|more|matter|longer|doubt|problem|worries)\b/i;
export const PAUSE = /^(?:wait|hold\s+on|hang\s+on|wrong|that(?:['’]?s|\s+is)\s+wrong|stop|espera|never)(?:[\s,.!]+(?:a|minute|second|sec|moment|no|please|that|one|it|not|yet|dont|don['’]t))*[\s.!]*$/i;
export const CANCEL = phrases("cancel|cancel that|cancel it|never mind|nevermind|stop|forget it|cancelar|cancela|stop listening|stop listening now|stop listening to me|quit listening|dont listen|you can stop listening");
export const UNDO =
  /^(?:(?:oops|whoops|oh|no|wait|sorry|actually|please) )*(?:undo(?: (?:it|this|that|last|the last (?:one|thing|action)|my last action|what you did))?|deshacer|deshaz(?:lo| eso)?)(?: please)?$/;
/** "Undo" as the recogniser often writes it. */
export const UNDO_SLIP = /^(?:and do|ando|undue|on do|un do)(?: that| it)?$/;
export const TAKE_BACK = /^(?:(?:oops|whoops|oh|no|wait|sorry|actually) )*(?:(?:scratch|crutch|crouch|crunch) that|take (?:that|it) back|put (?:that|it) back|revert(?: (?:that|it))?)(?: please)?$/;
export const HELP = phrases("help|help me|what can i say|what can you do|what can i do here|ayuda");
export const PLEASANTRY =
  /^(?:ok(?:ay)? |alright |all right |great |no |well |oh )*(?:thank you(?: (?:so|very) much)?|thanks(?: (?:a lot|so much|very much))?|many thanks|(?:thank you |thanks )(?:cortex|for watching)|(?:good)?bye(?: bye)?|good (?:night|afternoon|evening)|good (?:morning|afternoon|evening|night|day) cortex|see you(?: later)?|then|hm+|m+|ah+|oh+|well|huh|wow|nice|cool|awesome|hi|hey|hello|got it|i see|all good|thats (?:all|it)|gracias|muchas gracias|adios|hola)$/;
export const MAX_POSITION = 10;
/** "Trash" is also a thing: "trash is out", "trash day", "trash emptied". */
const TRASH = `trash(?!['’]s\\b|\\s+(?:is|was|are|were|has|had|have|needs?|goes|went|day|night|bags?|cans?|bins?|pick-?\\s?up|collection|out|full|and|on|for|to|already|${PAST_VERB})\\b)`;
// Session words said with no session: an answer to nothing, not a thought.
export const ADRIFT = phrases(
  "next|next one|next item|next please|skip|skip it|skip that|pass|back|go back|previous|repeat|again|say that again|say again|say it again|come again|done|done next|im done|finished|later|not now|continue|go on|move on|" +
    "none|none of them|none of these|neither",
);
/** Things that are written down, so "open" means a note and not a door. */
export const DOCUMENT = /\b(?:report|plan|budget|proposal|agenda|minutes|draft|summary|spreadsheet|presentation|slides|contract|checklist|brief)$/i;
export const REDO = /^(?:(?:oh|no|ok|okay|please) )*(?:re ?do(?: (?:it|that|this|last|the last (?:one|thing|action)))?|undo(?: (?:it|that|this|the last (?:one|thing|action)))? (?:again|twice|undo(?: (?:it|that|this|again))?)|undo (?:the|my|that|last|the last) undo)(?: please)?$/;
const UNDO_IT = "undo(?:\\s+(?:it|this|that|last|the\\s+last\\s+(?:one|thing|action)))?";
/** An undo in one breath with something else, before it or after it. */
export const UNDO_FIRST = new RegExp(`^${UNDO_IT}(?:\\s*[,.;!]\\s*|\\s+(?:and|then)\\s+)\\S`, "i");
export const UNDO_LAST = new RegExp(`(?:[,.;!]\\s*|\\s)(?:(?:and|then|also)\\s+)*(?<=(?:[,.;!]|and|then|also)\\s+)${UNDO_IT}$`, "i");
export const FOCUS_STATE =
  /^(?:(?:clear|remove|reset|unset|delete|drop|end|stop|cancel) (?:my |the |todays )?(?:current )?focus|unfocus(?: (?:it|that|this))?|stop focus(?:s)?ing|(?:whats|what is|what was|read(?: me)?|tell me|show(?: me)?) (?:my |the |todays )(?:current )?focus|(?:do i have|have i (?:got|set)|is there) (?:a|any) focus|what am i (?:focus(?:s)?ing|focus(?:s)?ed) on|clear what im focus(?:s)?ing on)(?: (?:for )?(?:today|now|right now))?$/;
/** Everything, or a whole pile of tasks, where one has to be named. */
const MASS =
  /^(?:(?:absolutely\s+)?every\s?thing(?:\s+else)?|them|these|those|(?:them|these|those)\s+all|(?:all|every|each|both|the|my)(?:\s+(?:of|them|these|those|the|my|our|open|overdue|other|due|late|single|remaining|whole|entire|two|three|four|five|\d+))*(?:\s+(?:tasks?|to-?\s?dos?|reminders|them|rest))|(?:all|every|each|both)(?:\s+(?:of|the|my|these|those|other|two|three|four|five|\d+))*\s+(?:things?|items?|ones?)|(?:the|my)\s+(?:whole|entire)\s+(?:to-?\s?do\s+)?list|all|each|both|the\s+rest)(?:\s+(?:due|for|from|on|that)\s.+)?$/i;
const ONE_NAMED = /^(?:the|my)\s+(?:task|thing|item|to-?\s?do)$/i;
/** "Everything except the rent" is still a pile. */
const EXCEPT = /\s+(?:except(?:ing)?(?:\s+for)?|but(?:\s+not)?|apart\s+from|other\s+than|besides|excluding)\s+.*?(?=\s+(?:(?:as\s+)?(?:done|completed?|finished)|off|to|until|till|for|by)\b|$)/i;
/** The target of an order over a whole pile: "snooze everything to Monday". */
export function massTarget(order: string, today: string) {
  const said = order.replace(EXCEPT, "");
  const target =
    first(MARK_DONE, said.replace(/\s+(?:today|now)$/i, "")) ??
    /^complete\s+(.+)$/i.exec(said)?.[1] ??
    first(FOCUS, said) ??
    /^(?:snooze|postpone|delay|defer|put\s+off)\s+(.+?)(?:\s+(?:back|off))?(?:\s+(?:to|until|till|for|by)\s.+)?$/i.exec(said)?.[1] ??
    (finalDate(said, today) || SPAN.test(said) ? /^(?:push|move|reschedule|bump|hide)\s+(.+?)(?:\s+back)?(?:\s+(?:to|until|till|for|by|on|a|an|\w+\s+(?:days?|weeks?|months?))(?:\s.+)?)?$/i.exec(said)?.[1] : undefined);
  return !!target && MASS.test(target) && !ONE_NAMED.test(target);
}

export const BRIEFS: ["today" | "overdue" | "week", RegExp][] = [
  [
    "today",
    /^(?:(?:good morning )?(?:(?:whats|what is) (?:due|on)(?: for)? today|what (?:do i have|have i got)(?: due)?(?: for)? today|whats on my plate(?: today)?|what is on my plate(?: today)?|brief me|whats on my (?:(?:to ?do|task) )?list(?: (?:for )?today)?|(?:(?:read|give|start|begin|play)(?: me)? )?(?:my |the )?(?:(?:daily|morning) )?briefing|(?:(?:read|tell|give)(?: me)? )(?:my|the) day|what (?:does|will) (?:my day|today) look like|how (?:does|will) (?:my day|today) look|how(?:s| is) my day(?: (?:looking|today))*)|good morning|buenos dias|que tengo (?:para )?hoy)$/,
  ],
  ["overdue", /^(?:whats overdue|what is overdue|what am i behind on|whats late|am i behind(?: on anything)?|que tengo atrasado)$/],
  [
    "week",
    /^(?:(?:whats|what is) (?:due|on) this week|(?:whats|what is) coming up(?: this week)?|what do i have(?: due)? this week|que tengo esta semana)$/,
  ],
];
const GO = "(?:open|show|show me|go to|go|take me to)";
export const PLACES: [Extract<Intent, { kind: "navigate" }>["to"], RegExp][] = [
  ["home", new RegExp(`^${GO} (?:the |my )?home(?: page| screen)?$`)],
  ["today-note", new RegExp(`^${GO} (?:my |the )?(?:todays (?:note|journal|page)|journal|daily note)$|^open (?:up )?today$`)],
  ["tasks", new RegExp(`^${GO} (?:all )?(?:my |the )?(?:open )?(?:tasks|task list|todos|to dos|to do list)$`)],
  ["weekly-review", new RegExp(`^(?:(?:${GO}|start|do) )?(?:my |the )?weekly review$`)],
  ["settings", new RegExp(`^${GO} (?:my |the )?(?:settings|preferences)$`)],
  [
    "mail",
    new RegExp(`^(?:${GO}|check) (?:my |the )?(?:mail|e ?mails?|inbox|gmail|(?:google )?calendar)$`),
  ],
];

const IT = /^(?:it|that|this|(?:that|this) one|(?:that|this|the) task|as|eso|esto)$/;
export const isIt = (target: string) => IT.test(keyOf(target));
const RANK = "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|[4-9]th|10th|next|previous|prior|preceding|earlier|other|last|latest|final|following|former|latter|top|bottom";
/** What may follow a name that ends on its own: "the previous is done", "the one before to Friday". */
const NAME_ENDS = "(?=\\s+(?:is|are|was|as|to|until|till|done|off|too|already|now|today|yesterday|this|for|on|by|can)\\b|['’]s\\s|[\\s.,;!?]*$)";
const BEFORE_IT = "(?:before|after|above|below|earlier)(?:\\s+(?:last|(?:that|this|it)(?:\\s+one)?))?";
/** Another item than the one being talked about: "the last one", "the one before that", "the other task".
 *  Never the current one, however the rest of the sentence reads. */
const ELSEWHERE = new RegExp(
  `(?:\\b(?:(?:the|that|this|my)\\s+(?:very\\s+|two\\s+|(?:second|next)\\s+to\\s+)?|another\\s+|(?=\\w+\\s+one\\b))(?:(?:${RANK})\\s+){0,2}(?<=(?:${RANK}|another)\\s+)(?:one|ones|two|three|task|item|thing|reminder)(?:\\s+${BEFORE_IT}${NAME_ENDS})?` +
    `|\\b(?:the\\s+)?(?:one|task|item)\\s+(?:(?:right|just|from)\\s+)*${BEFORE_IT}${NAME_ENDS}` +
    `|\\bthe\\s+(?:previous|former|latter|last|first|next|others?)${NAME_ENDS})(?!\\p{L})`,
  "giu",
);
const ITS_DONE = new RegExp(`^(?:that['’]?s\\s+)?it[\\s,]+(?=(?:(?:all|already|now)\\s+)*(?:done|finished|completed?|${PAST_VERB})(?:\\s|$))`, "i");
/** The sentence with "it" where it points at another item, and the words that did. Null when it does not. */
export function elsewhere(said: string, names: string[]): { place: string; said: string } | null {
  const [place] = said.match(ELSEWHERE) ?? [];
  if (!place) return null;
  const key = keyOf(place).replace(/^(?:the|that|this|my) /, "");
  // "Send the first one to Bob" is what a task is called.
  if (names.some((n) => ` ${keyOf(plain(n))} `.includes(` ${key} `))) return null;
  // "The last one, done", "that's the last one done"
  return { place, said: said.replace(ELSEWHERE, "it").replace(ITS_DONE, "it is ") };
}

// Orders. A target that fits no task is worth saying aloud.
export const MARK_DONE = [
  /^(?:mark|set)\s+(.+?)\s+(?:(?:as|to|is)\s+)?(?:done|completed?|finished)$/i,
  /^mark\s+(?:off\s+(.+)|(.+?)\s+off)$/i,
  /^(?:check|tick|cross)\s+off\s+(.+)$/i,
  /^(?:check|tick|cross)\s+(.+?)\s+off(?:\s+(?:my|the)\s+list)?$/i,
  /^marcar?\s+(.+?)\s+(?:como\s+)?(?:hech[oa]|terminad[oa]|completad[oa]|list[oa])$/i,
];
// Statements. Many are only thoughts, so without a good match they are kept.
export const SAID_DONE = [
  /^i(?:['’]ve|\s+have)?\s+(?:just\s+|already\s+|finally\s+)?(?:finished|completed)\s+(?:(?:with|up|off)\s+)?(.+)$/i,
  /^i(?:['’]ve|\s+have)\s+(?:just\s+|already\s+|finally\s+)?done\s+(?:with\s+)?(.+)$/i,
  /^i\s+(?:just\s+|already\s+|finally\s+)?did\s+(.+)$/i,
  /^(?:(?:i['’]m|i\s+am|we['’]re)\s+)?(?:all\s+)?(?:done|finished)\s+(?:(?:with|(?<=finished\s+)(?:up|off))\s+)?(.+)$/i,
  /^(?:finished|completed)\s+(?:(?:up|off)\s+)?(.+)$/i,
  /^(?:(?:i|we)(?:['’]ve|\s+have)?\s+)?(?:(?:just|already|finally)\s+)?got\s+(.+?)\s+(?:all\s+)?(?:done|finished|completed?|sorted(?:\s+out)?|out\s+of\s+the\s+way)$/i,
  /^(?:ya\s+)?(?:termin[eé]|he\s+terminado|acab[eé])\s+(?:de\s+|con\s+)?(.+)$/i,
];
export const IS_DONE = /^(.+?)(?:\s+(?:is|are)|['’]s)\s+(?:now\s+|all\s+|already\s+)?(?:done|finished|completed?|sorted\s+out|wrapped\s+up|(?:taken\s+care\s+of|dealt\s+with))$/i;
/** "I paid the rent", "sent Alex the contract" */
export const I_DID = new RegExp(
  `^(?:(?:i|we)(?:['’]ve|\\s+have)?\\s+)?(?:(?:just|already|finally|also)\\s+)?(${PAST_VERB})\\s+(?!to\\b)(.+)$`,
  "i",
);
/** "I talked to Sam". "I wanted to pay" and "I went to pay the rent" are no such thing. */
const I_DID_TO = new RegExp(I_DID.source.replace("(?!to\\b)(.+)", "(to\\s+.+)"), "i");
export function wentTo(said: string, tasks: BriefItem[]) {
  const m = I_DID_TO.exec(said);
  if (!m) return null;
  const own = stem(IRREGULAR[fold(m[1])] ?? fold(m[1]));
  return tasks.some((t) => {
    const [verb, link] = spelled(t.title);
    return !!verb && stem(verb) === own && (link === "to" || (LINKS.has(link) && !UNFINISHED.has(own)));
  })
    ? m
    : null;
}
/** "Rent paid", "Invoice sent", "Laundry done" */
export const ELLIPTIC = new RegExp(`^(.+?)\\s+(?:(?:now|already|all|finally)\\s+)*((?!(?:need|feed|seed|weed|speed|breed|shed|indeed)$)(?:done|finished|completed?|sorted|${PAST_VERB}))$`, "i");
export const NO_THING = /^(?:get|got|have|has|had|having|need|want|see|seen|keep|make|let|no|nothing|something|everything|everyone|someone|nobody|all|well|be|been|being|as|so|to)\b/i;
/** The other party may have done these: "the dentist called". */
export const RECIPROCAL = new Set("call email mail text message phone ring write reply respond visit meet ask tell invite contact pay help".split(" ").map(stem));
/** "the rent is paid", "the invoice has been sent" */
export const WAS_DONE = new RegExp(
  `^(.+?)(?:\\s+(?:is|are|was|were|got|(?:has|have)\\s+been)|['’]s(?:\\s+been)?)\\s+(?:now\\s+|already\\s+|finally\\s+)?(${PAST_VERB})$`,
  "i",
);
/** "mark the rent as paid" */
export const MARK_AS = new RegExp(`^mark\\s+(.+?)\\s+(?:as\\s+)?((?!(?:need|feed|seed|weed|speed|breed)$)${PAST_VERB})$`, "i");
export const PAST_TAIL =
  /[\s,]+(?:today|yesterday|just\s+now|already|finally|earlier(?:\s+today)?|this\s+(?:morning|afternoon|evening|week)|last\s+(?:night|week|\w+day)|on\s+\w+day|(?:an?|\w+)\s+(?:minutes?|hours?|days?)\s+ago|hoy|ayer|esta\s+ma[ñn]ana)$/i;
/** "Today I paid the rent" */
export const PAST_HEAD = /^(?:today|yesterday|just\s+now|earlier(?:\s+today)?|this\s+(?:morning|afternoon|evening)|last\s+(?:night|week))[\s,]+(?=(?:i|we)\b)/i;
export const RIGHT = /[\s,]+(?:right|correct|yeah|no|ok(?:ay)?|did\s?n['’]?t\s+(?:i|we)|is\s?n['’]?t\s+it)$/i;
export const GOT_DONE = /^(?:(?:i|we)(?:['’]ve|\s+have)?\s+)?(?:(?:just|already|finally)\s+)?got\s/i;
/** Other words for having finished a thing, whatever the thing is. */
export const WRAPPED = [
  /^(?:(?:i|we)(?:['’]ve|\s+have)?\s+)?(?:(?:just|already|finally|also)\s+)?(?:(?:took|taken)\s+care\s+of|dealt\s+with|(?:wrapped|finished)\s+(?:up|off)|sorted(?:\s+out)?|finished|completed|did|(?:ticked|checked|crossed)\s+off)\s+(.+)$/i,
  /^(?:(?:i|we)(?:['’]ve|\s+have)?\s+)?(?:(?:just|already|finally|also)\s+)?(?:wrapped\s+(.+?)\s+up|(?:sorted|ticked|checked|crossed)\s+(.+?)\s+(?:out|off))$/i,
];
/** Handing a thing over finishes a task that only names the thing. */
export const HANDED = /^(?:(?:i|we)(?:['’]ve|\s+have)?\s+)?(?:(?:just|already|finally|also)\s+)?(?:sent(?:\s+(?:in|off|out))?|submitted|(?:handed|turned)\s+in)\s+(.+)$/i;
// "I paid the rent but not the deposit" is not a clean completion.
export const HEDGED = /\b(?:not|never|but|if|until|unless|almost|nearly|half|except|wish)\b|n['’]t\b/i;
/** "Maybe the invoice" is not an order about the invoice. */
export const UNSURE = /\b(?:maybe|perhaps|possibly|probably|presumably|might)\b/i;
const OUT = "not|never|nor|but|except(?:ing)?|excluding|besides|apart\\s+from|other\\s+than|rather\\s+than|instead\\s+of|unless|do\\s?n['’]?t|maybe|perhaps|possibly|probably|presumably|might";
/** A name in a list that is taken out of it again, or put in only by half. */
export const TAKEN_OUT = new RegExp(`^(?:and\\s+)?(?:${OUT})\\b`, "i");
/** The same words, wherever they stand in a sentence. */
export const TAKES_OUT = new RegExp(`(?<![\\p{L}\\p{N}'’])(?:${OUT})(?![\\p{L}\\p{N}])`, "giu");
/** Orders about a task, up to its name. */
export const TASK_ORDER = /^(?:(?:mark|check|tick|cross)(?:\s+off)?|snooze|postpone|delay|defer|put\s+off|push|move|reschedule|bump|hide|focus\s+on|prioriti[sz]e|pin)\s+/i;
/** Something else done to what was just named: "pay it", "mark that done", "email it to Sam". Not "pay that invoice". */
export const DOES_TO_IT = new RegExp(
  "^(?:(?:i|we)(?:['’]ve|\\s+have)?\\s+)?(?:(?:just|also|then|already|please)\\s+)*(\\p{L}+)(?:\\s+(?:off|up|out|in|on|back|away|over|down|for|with|about|to|of|(?:care|rid)\\s+of))?\\s+(?:it|that|this)(?:\\s+one)?" +
    "(?=\\s*(?:$|[,.;!?])|\\s+(?:to|for|by|on|in|at|with|from|as|off|up|out|back|away|over|down|again|now|today|tonight|tomorrow|later|too|also|already|yesterday|done|finished|completed?|until|till|next|this|please|and|then|before|after|when|if)\\b)",
  "iu",
);
// "I don't think the report is done", "remind me when the wash is done"
export const DOUBT =
  /\b(?:not|never|until|when|if|once|after|before|whether|unless|think|hope|wish|sure|check|wait|who|what|how|remind|remember|add|task|todo|to-?do|note|need|have to|decided|decision|capture|write|jot|almost|nearly)\b|n['’]t\b/i;
export const KEEP_LISTENING = /^(?:(?:keep|stay|continue|start)(?: on)? listening|(?:dont|do not|never) stop listening|(?:always|keep on) listen(?:ing)?)(?: (?:to me|for (?:a )?follow ?ups?|for more|all the time|now))*$/;
/** A place in a list, where a name belongs. */
const PLACE = /^(?:the )?(?:(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|[4-9]th|10th|next|previous|other|top|bottom|last)(?: (?:one|task|item|thing|option|note))?|one (?:before|after)(?: (?:that|this|it|last)(?: one)?)?|(?:number|option|item) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten))(?: (?:in|on|from|of) (?:the|my) list)?$/;
export const isPlace = (target: string, names: string[]) => {
  const key = keyOf(target);
  return PLACE.test(key) && !names.some((n) => keyOf(plain(n)).replace(/^the /, "") === key.replace(/^the /, ""));
};
const AUX = "(?:is|are|was|were|am|do|does|did|can|could|should|shall|will|would|has|have|had)";
export const PLAIN_QUESTION = [
  // "Which is why I left" and "what I did" are not questions.
  new RegExp(`^(?:what|when|who|whom|whose|where|why|how|which)(?:(?:['’]?s|['’]re)\\s|\\s+${AUX}(?:n['’]?t)?\\b)(?!\\s*why\\b)`, "i"),
  new RegExp(`^[Ww](?:hat|hich|hose)\\s+(?!(?:if|we|you|he|she|they|it|an?|the|to|about)\\s)[a-z]{2,}\\s+${AUX}\\b`),
  /^how\s+(?:many|long|often|far|old|tall|big|soon|much(?!\s+(?:i|we|he|she|they|it|fun)\b))\s+\S/i,
  // "Was thinking about it", "should be fine" and "did the dishes" only drop their subject.
  /^(?:(?:is|are|was|were|am|does|did|has|should|could|would)(?:n['’]?t)?\s+(?!(?:not|never|an?|to|be|been|have|had|go|do|get|got|need|love|like|prefer|rather|just|so|really|too|very|all|some|up|(?!(?:any|some|every|no)thing\b)\w+(?:ing|ed))\b|(?<=did\s)(?:the|my|our|it|that|this)\b)\S|did\s+(?:the|my|our|it|that|this)\s+(?:\S+\s+)?(?:get|go|come|arrive|work|happen|finish|ship|land|pass|sell|start)\b|(?:do|have|don['’]?t)\s+(?:i|you|we|they|any(?:one|body)?)\s|(?:can|will|shall|may)\s+(?:i|you|we|he|she|it|they|there|this|that|the|my|our|your|his|her|their|any(?:one|body)?)\s)/i,
];
export const ASKED = /^(?:what|when|who|whom|whose|where|why|how|which|is|are|was|were|am|do|does|did|can|could|should|will|would|has|have)\b/i;
/** Captions the recogniser invents for silence and music. */
export const CAPTION =
  /^(?:the end|(?:im |i am )?(?:so )?sorry|(?:subtitles?|subtitled|(?:closed )?captions?|captioned|transcribed|transcription) by .+|(?:(?:thank you|thanks)(?: (?:so|very) much)? for (?:watching|listening)(?: (?:everyone|guys|(?:to )?(?:this|the) video|and .+))?)|(?:please )?(?:like and )?subscribe(?: to (?:my|our|the) channel)?|(?:music|applause|laughter)(?: playing)?|you)$/;
export const UNDONE = [
  /^(?:mark|set)\s+(.+?)\s+(?:(?:as|to|is)\s+)?(?:not\s+(?:yet\s+)?(?:done|finished|completed?)(?:\s+yet)?|undone|unfinished|incomplete|open(?:\s+again)?|un-?completed?)$/i,
  /^(?:un-?\s?mark|un-?\s?check|un-?\s?tick|re-?\s?open|un-?\s?complete)\s+(.+)$/i,
];
/** The due date itself is the thing to change, never "update the deadline spreadsheet". */
export const DUE_DATE = /^(?:change|set|move|update|edit|push|shift|adjust|reset|remove|clear|delete|bump)\s+((?:.*?\s)?(?:due\s+dates?|deadlines?))(?=\s*$|\s+(?:of|for|on|to|until|till|by|from|back|forward|up|out)\b)/i;
export const UNSNOOZE = /^(?:un-?\s?snooze|un-?\s?postpone|stop\s+snoozing)\b/i;
export const FORBID_ORDER = /^(?:do\s+not|do\s?n['’]?t|never)\s+(?:(?:mark|set)\s+.+\s+(?:done|completed?|finished)|snooze\b.*|(?:check|tick|cross)\s+off\b.*)$/i;
export const FORBID = /^(?:do\s+not|do\s?n['’]?t|never|stop)\s+(?:focus(?:ing)?\s+on|postpone|complete|finish|prioriti[sz]e|push|move|pin|hide)\s+(.+)$/i;
export const NOT_YET = [
  /^(?:i|we)(?:['’]ve\s+not|\s+(?:still\s+|also\s+|really\s+)?(?:have\s?n['’]?t|have\s+not|did\s?n['’]?t|did\s+not|never))\s+(?:yet\s+|even\s+|actually\s+)?(?:(?:finish(?:ed)?|complete[d]?|done|do|started?)\s+)?(?:with\s+)?(.+?)(?:\s+yet)?$/i,
  /^(?:i['’]?m|i\s+am|we['’]?re)\s+not\s+(?:yet\s+)?(?:done|finished)\s+(?:with\s+)?(.+?)(?:\s+yet)?$/i,
  new RegExp(
    `^(.+?)(?:\\s+(?:is|are|was)(?:\\s+still)?\\s+not|['’]s\\s+(?:still\\s+)?not|\\s+(?:is|are|was|has)n['’]?t(?:\\s+been)?|\\s+has\\s+not\\s+been)\\s+(?:yet\\s+)?(?:done|finished|completed?|${PAST_VERB})(?:\\s+yet)?$`,
    "i",
  ),
];
export const REMOVE = new RegExp(`^(?:delete|remove|erase|${TRASH}|rename|get\\s+rid\\s+of)\\s+(.+)$`, "i");
/** The new name in "rename the rent to mortgage" is no part of the task's own. */
export const NEW_NAME = /^(rename\s+.+?)\s+(?:to|as|into)\s+.+$/i;
/** Removing a task in other words. Unlike "delete", these count only for a task that is there. */
export const DROP_TASK = [
  /^(?:cancel|drop|scrap|discard)\s+(.+?)\s+(?:task|reminder|to-?do)$/i,
  /^(?:cancel|drop|scrap|discard)\s+the\s+(?:task|reminder|to-?do)\s+(?:(?:to|about|for|called)\s+)?(.+)$/i,
  /^take\s+(.+?)\s+off\s+(?:my|the)\s+(?:(?:to-?\s?do|task)\s+)?list$/i,
];
export const STOP_REMINDING =
  /^(?:(?:stop|quit)\s+(?:reminding|nagging|bugging|telling)\s+me|(?:do\s+not|do\s?n['’]?t|never)\s+(?:remind|nag)\s+me)\s+(?:again\s+)?(?:about|to|of|that)\s+(.+?)(?:\s+(?:again|any\s?more|ever))*$/i;

export const FOCUS = [
  /^(?:focus\s+on|prioriti[sz]e|pin)\s+(.+)$/i,
  /^(?:make|set)\s+(.+?)\s+(?:as\s+)?(?:my|the)\s+(?:(?:top|main)\s+)?(?:priority|focus)(?:\s+(?:for\s+)?today)?$/i,
  /^set\s+my\s+focus\s+(?:to|on)\s+(.+)$/i,
];
// "Snooze" is the word the recogniser loses most often.
export const SNOOZE_SLIP = /^(?:news|snews|snuze|snooz|snoose|snus|snu['’]s|snu\s+used|(?:it'?s\s+)?new\s+used|snused|snoozed|sneeze)(?=\s|$)/i;
/** "Work on the report" is about today, when there is such a task. */
export const WORK_ON = /^work\s+on\s+(.+)$/i;
export const SNOOZE = /^(?:snooze|postpone|delay|defer|put\s+off|remind\s+me\s+(?:again\s+)?about)(?:\s+(.+))?$/i;
export const HARD_TASK = [
  /^remind\s+me\s+(?:again\s+)?(?:(?:to|that)\s+)?(.+)$/i,
  /^(?:add|create|new|set|make)\s+(?:(?:a|an|another)\s+)?(?:new\s+)?(?:task|to-?do|reminder)\s*[:,.]?\s+(?:(?:to|for|called)\s+)?(.+)$/i,
  /^(?:add|put)\s+(.+?)\s+(?:to|on)\s+(?:my|the)\s+(?:tasks|(?:task\s+)?list|to-?dos?(?:\s+list)?|to\s+do\s+list)$/i,
  /^(?:to-?do|to\s+do)(?!\s+list\b)\s*[:,.]?\s+(.+)$/i,
  /^task\s*[:,.]\s*(.+)$/i,
  /^recu[eé]rdame\s+(?:que\s+)?(.+)$/i,
];
export const SOFT_TASK =
  /^(?:(?:i|we)\s+(?:need|have)\s+to|(?:i|we)\s+must|(?:i|we)['’]ve\s+got\s+to|i\s+gotta|do\s?n['’]?t\s+forget\s+to|do\s+not\s+forget\s+to|(?:do\s?n['’]?t|do\s+not)\s+let\s+me\s+forget\s+to|remember\s+to|(?:need|have|got)\s+to|gotta|make\s+sure\s+(?:i|to)|tengo\s+que)\s+(.+)$/i;
/** "I'll call Sam tomorrow" */
export const PLANNED = /^(?:(?:i|we)(?:['’]ll|\s+will|\s+shall)|(?:(?:i['’]?m|i\s+am|we['’]?re|we\s+are)\s+)?(?:going\s+to|gonna))\s+(?:(?:just|also)\s+)?(.+)$/i;
/** "I'd like to visit Lisbon in March" is a wish, not a plan. */
export const LONGING = /\bi(?:['’]?d|\s+would)\s+(?:really\s+)?like\s+to\b/i;
export const FAR_OFF = new RegExp(`\\b(?:month|year|${SEASON}|${MONTH_NAME})\\b`, "i");
export const DECISION = [
  /^(?:i|we)(?:['’]ve|\s+have)?\s+(?:just\s+|finally\s+)?decided\s+(?:(?:to|that|on)\s+)?(.+)$/i,
  /^(?:record|log|note|add|save)\s+(?:a\s+|the\s+|this\s+)?(?:new\s+)?decision\s*[:,.]?\s+(?:(?:to|that)\s+)?(.+)$/i,
  /^decision\s*[:,.]\s*(?:to\s+)?(.+)$/i,
];
export const NOTE = [
  /^(?:(?:take|make)\s+(?:a\s+)?note(?:\s+(?:of|about))?|note\s+to\s+self|note(?!\s+tak)|nota|capture|write\s+down|jot\s+down)\s*[:,.]?\s+(?:that\s+)?(.+)$/i,
  // "Remember when we went to Lisbon" is a memory.
  /^remember\s+(?!(?:when|how|(?:that|the|this)\s+(?:time|day|night|summer|one|first\s+time))\b)(?:that\s+)?(.+)$/i,
];

// "Call Sam tomorrow" needs no "remind me". Only plain to-do verbs in their
// base form count, and the word after must not turn the verb into a noun.
export const TO_DO = new RegExp(
  "^(?:" +
    "(?:call(?!\\s+it)|e-?mail|text(?!\\s+messages?)|message|phone|ring|buy|pay|send|book(?!\\s+(?:club|fair|launch))|cancel|renew|submit|write|review|check(?!\\s+(?:in|out)\\s+is)|schedule|" +
    "prepare|meet|ask|tell|print|sign|update|wash|collect|return|reply|respond|follow\\s+up|draft|register|visit|get|bring|pick\\s+up|drop\\s+off|take|read|cook|make|" +
    "deliver|publish|feed|confirm|arrange|organi[sz]e|contact|invite|install|replace|repair|try|start|stop\\s+by|" +
    "(?:talk|speak)\\s+(?:to|with)|go\\s+to(?!\\s+(?:bed|sleep|hell)\\b)|do(?!\\s+(?:it|that|this|so|not|you|we|they|i|he|she|people|any\\w*|every\\w*|some(?:thing|one)|nothing|what\\w*|well|better|as)\\b)|" +
    "llamar|comprar|pagar|enviar|escribir|llama|compra|paga|env[ií]a|escribe)\\s+" +
    "|(?:clean|water|fix|order|file|post|plan|watch|pack|move|set\\s+up|put)\\s+(?=(?:the|my|our|a|an|some|up|out|his|her|their|all|more|\\d+)\\b))" +
    "(?!(?:from|with|was|were|is|are|will|has|had|went|came|got|broke|fell|left|ran|club|\\w+ed)\\b)\\S",
  "i",
);
/** With "by" or "before" a day, more verbs can only be orders. */
export const ORDERS_WORK = new RegExp(
  TO_DO.source +
    "|^(?:find|finish|complete|get|do|fix|clean(?!\\s+energy)|order|file|pack|set\\s+up|put|open|show|go\\s+to|look\\s+(?:for|up)|" +
    "apply|choose|learn|return|mow|paint|build|test|ship|sell|hire|sort|give|remove|add|upload|download|create|design|edit|record|research|finali[sz]e|approve|settle|invoice|hand\\s+in|turn\\s+in|fill\\s+(?:in|out)|sign\\s+up)" +
    "\\s+(?!(?:from|with|was|were|is|are|will|has|had|by|before)\\b)\\S",
  "i",
);
const NOT_WORK =
  /^(?:(?:the|a|an|my|our|your|his|her|their|sam['’]s)\s+)?(?:nothing|something|anything|everything|all|none|nobody|no|any|some|more|ones?|stuff|things?|baby|train|flight|plane|bus|parcel|package|delivery|rain|snow|storm|most|both|what|when|home|back|out|away)\b/i;
/** "Report", "the invoice", "rent for March": something that can be due. */
export const isWork = (title: string) =>
  wordCount(title) <= 8 &&
  !NOT_WORK.test(title) &&
  !/\b(?:i|me|we|us|he|him|she|they|them|it|you|if|when|because|think|know|hope)\b/i.test(title) &&
  !title.split(/\s+/).some((w) => IRREGULAR[fold(w)] && !/^(?:read|put|cut|left|found|built|written)$/i.test(w));
// "I'll read it" and "I read it" sound alike when the day is today.
export const PAST_OR_PLAN = /^(?:read|put|set|cut)\b/i;
export const STATES = /\b(?:is|was|are|were|will|has|had|went|came|would|could|might|says?|said)\b|['’](?:ll|d|re|ve)\b/i;
export const SUBJECT = /^(?:i|we|he|she|they|it|you|there|this|that|these|those|who|do\s?n['’]?t|do\s+not|not|never)\b/i;

export const SEARCH = [
  /^search\s+(?:(?:through|in)\s+)?(?:all\s+)?(?:(?:my|the)\s+)?(?:notes|vault|pages)\s+(?:for|about)\s+(.+)$/i,
  /^(?:search(?:\s+(?:my\s+)?notes)?(?:\s+for)?|busca(?:r)?)\s+(.+)$/i,
  /^(?:find|look\s+(?:up|for)|look\s+(?:through|in)\s+my\s+notes\s+for)\s+(?:me\s+)?(?:(?:all|any|every|the|my|some|a)\s+)*(?:notes?|pages?)\s+(?:about|on|for|with|mentioning|from|that\s+(?:mentions?|says?))\s+(.+)$/i,
  /^look\s+(?:through|in)\s+(?:my\s+)?notes\s+for\s+(.+)$/i,
  /^show\s+(?:me\s+)?(?:(?:all|any|every|the|my)\s+)*(?:notes|pages)\s+(?:about|on|for|with|mentioning|from)\s+(.+)$/i,
];
export const first = (patterns: RegExp[], said: string) => {
  for (const p of patterns) {
    const m = p.exec(said);
    const target = (m?.[1] ?? m?.[2])?.trim();
    if (target) return target;
  }
};

export const ORDERS_DAY = /^(?:snooze|postpone|delay|defer|put\s+off|push|move|reschedule|bump|change|hide)\b/i;
export const ACTS_ON = new RegExp(`^(?:mark|check\\s+off|tick\\s+off|cross\\s+off|delete|remove|erase|${TRASH}|undo|push|move|snooze|postpone|hide|delay|defer|reschedule|bump|rename|change)\\s+(?!of\\b)(.+)$`, "i");

export const HAVE_TO_DO =
  /^(?:i|we)\s+(?:(?:just|already|finally)\s+)?(finish|complete|call|e-?mail|text|message|phone|buy|pay|send|book|cancel|renew|submit|write|review|schedule|print|sign|update|wash|return|draft|order|clean|water|fix|file|post)\s+(.+)$/i;
export const isHard = (said: string) => !!first(HARD_TASK, said);
export const CHORE = /^(?:finish|complete)\s+(?:(?:off|up)\s+)?(.+)$/i;
export const ORDER = /^(?:mark|set|check|tick|cross|complete|snooze|postpone|delay|defer|push|move|reschedule|bump|change|hide|focus|prioriti[sz]e|pin|remind|add)\b(?!\s+of\b)/i;

/** Agreement at the front of a reply, and what follows it. */
export function agreement(said: string): { strong: boolean; rest: string; after: string } | null {
  let rest = said;
  let strong = false;
  for (;;) {
    const next = rest.replace(STRONG, "");
    if (next !== rest) strong = true;
    const after = next.replace(WEAK, "");
    if (after === rest) break;
    rest = after;
  }
  if (rest === said) return null;
  return { strong, rest: keyOf(rest).split(" ").every((w) => !w || AGREEING.has(w)) ? "" : rest, after: rest };
}
export const NOTE_NOTHING = /^(?:(?:take|make|write|jot)(?: down)? (?:a |another )?note(?: (?:of|about|that|this|it))*|(?:note|write|jot|take) (?:that|this|it) down)$/;
/** Words that stand for a text nobody has said yet. */
export const NO_TEXT = /^(?:this|that|it|these|those|them|something|(?:an?\s+)?(?:new\s+)?(?:note|line|item|entry|comment|thing))$/i;
