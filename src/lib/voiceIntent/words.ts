// Stage 0, words: folding, stems, everyday vocabulary. Every other module may use it; it knows nothing
// of tasks, dates or commands and depends on no other module here.
import { plain } from "../voiceBrief.ts";

// Beyond this an utterance is a story, not a command or a task title.
export const TASK_WORDS = 25;
export const TARGET_WORDS = 12;

export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
export const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;
export const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

// One pass could splice a new marker together, so repeat until nothing is left.
export function unmark(text: string) {
  for (;;) {
    const next = text.replace(/@\s*(?:due|completed)\s*\([^)]*\)?/gi, " ");
    if (next === text) return text;
    text = next;
  }
}
export const tidy = (text: string) =>
  unmark(text)
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s.,;:!?¿¡…]+|[\s.,;:!?…]+$/g, "");
export function sentence(text: string) {
  const t = tidy(text);
  // "iPhone" keeps its own casing.
  return /^\p{Ll}(?!\p{Lu})/u.test(t) ? t[0].toUpperCase() + t.slice(1) : t;
}
/** Whole-utterance key: no case, accents, apostrophes or punctuation. */
export const keyOf = (text: string) =>
  fold(text)
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function strip(text: string, patterns: RegExp[]) {
  for (;;) {
    const next = patterns.reduce((t, p) => t.replace(p, ""), text);
    if (next === text) return text;
    text = next;
  }
}

export const STOP = words(
  "the a an my our your his her their to for about task thing of on in at with and it this that is are " +
    "i me please el la los las de del mi un una",
);
// Words that fit half the list. Sharing only one of these proves little.
const GENERIC = words(
  "email mail call send write report meeting meet review note update check fix buy get make do plan work " +
    "project read finish complete pay book prepare talk ask new list day week today tomorrow",
);
export const SMALL: Record<string, string> = Object.fromEntries(
  "one two three four five six seven eight nine ten eleven twelve"
    .split(" ")
    .map((w, i) => [w, String(i + 1)]),
);
// Past forms that say the same as the verb in a task title.
export const IRREGULAR: Record<string, string> = Object.fromEntries(
  (
    "paid:pay sent:send bought:buy brought:bring wrote:write written:write made:make took:take taken:take did:do " +
    "got:get gave:give given:give told:tell spoke:speak found:find met:meet built:build chose:choose drew:draw ran:run " +
    "forgot:forget forgotten:forget began:begin begun:begin dealt:deal gotten:get fed:feed left:leave hung:hang swept:sweep taught:teach sold:sell went:go caught:catch drove:drive cut:cut read:read put:put"
  )
    .split(" ")
    .map((pair) => pair.split(":")),
);
export function stem(word: string) {
  if (/\d/.test(word)) return word;
  let w = word;
  if (w.length > 4 && /ie[sd]$/.test(w)) w = w.slice(0, -3) + "y";
  else if (w.length > 3 && /[^suia]s$/.test(w)) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  // Applied to every form, so "call" and "calling" still agree.
  return w.length > 3 ? w.replace(/e$/, "").replace(/([^aeiou])\1$/, "$1") : w;
}
export const GENERIC_STEMS = new Set([...GENERIC].map(stem));

export function tokens(text: string) {
  const bare = plain(text.replace(/(?:https?:\/\/|www\.)\S+/gi, " "));
  return fold(bare)
    .replace(/['’]s\b/g, "")
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOP.has(w))
    .map((w) => stem(SMALL[w] ?? IRREGULAR[w] ?? w));
}
// Thousands of titles are compared with every sentence, and they rarely change.
const seen = new Map<string, string[]>();
export function titleTokens(title: string) {
  let known = seen.get(title);
  if (!known) {
    if (seen.size > 20_000) seen.clear();
    seen.set(title, (known = tokens(title)));
  }
  return known;
}

// Soft c included, so that "invoice" ends like "in-vase".
export const sound = (word: string) => skeleton(word.replace(/c(?=[eiy]|$)/g, "s"));

export const bareWords = (s: string) => new Set(fold(plain(s)).replace(/['’]s\b|['’]/g, "").split(/[^\p{L}\p{N}]+/u));
export const spelled = (s: string) =>
  fold(plain(s))
    .replace(/['’]s\b|['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => (w === "into" ? "in" : w === "onto" ? "on" : w));
export const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const phrases = (list: string) => new Set(list.split("|").map((s) => s.trim()));
export const PAST_VERB = `(?:${Object.keys(IRREGULAR).join("|")}|[a-z]{2,}ed)`;
/** Base forms that open a task title. */
const VERB_LIST = (
    "call email mail text message phone ring buy pay send book cancel renew submit write review check schedule prepare meet ask tell print sign update wash " +
    "collect return reply respond follow draft register visit get bring pick drop take read cook make deliver publish feed confirm arrange organize organise contact invite " +
    "install replace repair try start stop clean water fix order file post plan watch pack move set put find finish complete do open show go look apply choose learn mow paint " +
    "build test ship sell hire sort give remove add upload download create design edit record research finalize finalise approve settle invoice hand turn fill talk speak chat " +
    "discuss walk change cut trim sweep mop vacuum iron hang dust empty charge transfer donate lend borrow claim request apologize apologise thank congratulate remind wrap bake " +
    "mend sew plant weed dig rake prune shave shop pull push lift load unload unpack assemble measure count calculate compare study practise practice train exercise run swim " +
    "attend join leave lock close shut switch save back copy scan translate proofread rewrite archive delete clear tidy declutter recycle dispose throw investigate debug deploy " +
    "merge release refactor document configure enable disable reset restart upgrade migrate deal handle work help teach coach mentor interview order reorder restock refill " +
    "rent lease insure tax wire refund reimburse reschedule postpone snooze begin quit unsubscribe subscribe wait drive fetch grab log prep plan plug pump polish varnish seal"
  ).split(" ");
export const VERBS = new Set(VERB_LIST.map(stem));
/** The same verbs as they are said in an order: "write", never "writing" or "wrote". */
export const BASE = new Set(VERB_LIST);
/** They end like a past form and are none. */
export const FALSE_PAST = /^(?:need|feed|seed|weed|speed|breed|embed|heed|bleed|proceed|exceed|succeed)$/;
export const DETERMINER = words("the a an my our your his her their its some this that these those all");
/** Verbs that say a thing was NOT finished, or only begun, unless the task is that very verb. */
export const UNFINISHED = new Set(
  ("start stop begin resume continue postpone reschedule defer delay pause cancel avoid forget skip miss ignore neglect drop abandon quit dread " +
    "try attempt fail refuse decline reject plan want need hope promise intend consider procrastinate")
    .split(" ")
    .map(stem),
);
export const FINISHES = new Set("finish complete do sort handle resolve settle".split(" ").map(stem));

export function quote(value: string) {
  const chars = Array.from(plain(value));
  return "“" + (chars.length > 80 ? chars.slice(0, 79).join("").trimEnd() + "…" : chars.join("")) + "”";
}

// Without a dictionary, these keep everyday speech from turning into a similar name.
const COMMON = new Set(
  [
    "a about above after again against ago all almost alone along already also always am among an and another any anyone anything are around as ask at away",
    "back bad be because become been before began begin behind being believe below best better between big book both bought box bring brought build built but buy by",
    "call called came can cannot car care case change check city clean clear close cold come could country cup cut",
    "daily dark date daughter day dead deal dear decide decided deep did different dinner do doctor does dog doing done dont door down draft draw drive during",
    "each early easy eat eight else email end enough even evening ever every everyone everything example eye",
    "face fact fall family far fast father feel feet few field file fill final find fine finish fire first five fix floor follow food for found four free friday friend from front full",
    "game garden gave get girl give given go goal goes going gone good got great green group grow guess",
    "had half hand happen happy hard has have he head hear heard heart help her here high him his history hold home hope hot hour house how however hundred",
    "i idea if important in inside instead into is issue it its job journal just keep kept kind kitchen knew know known",
    "land large last late later learn least leave left less let letter life light like line list listen little live long look lost lot love lunch",
    "made mail make man manage manager many march mark market marked matter may maybe me mean meet meeting men message met mind minute miss moment monday money month more morning most mother move much music must my",
    "name near need never new next nice night nine no none north not note nothing notice now number",
    "of off office often old on once one only open or order other our out outside over own",
    "page paid paper parent part party pass past pay people perhaps person phone photo pick piece place plan plane planet plant play please point possible post power present print problem product project public pull push put",
    "question quick quiet quite rain ran rather read ready real really reason receive record red remember remind report rest review right river road room round run",
    "said same sat saturday save saw say school sea second see seem seen sell send sense sent serve set seven several shall she ship shop short should show side simple since sit six size sleep slow small so some someone something sometimes son song soon sorry sound south space speak spend stand start state stay step still stop store story street strong study such summer sun sunday supper sure system",
    "table take talk task teach team tell ten test than thank that the their them then there these they thing think this those thought three through thursday time to today together told tomorrow tonight too took top toward town travel tree tried trip true try tuesday turn two",
    "under understand until up us use usual vacation value very view visit voice wait walk wall want war warm was wash watch water way we weather wednesday week weekly weekend well went were west what when where which while white who whole why wife will window winter wish with without woman word work world would write wrong wrote",
    "yard year yes yesterday yet you young your",
    "hoy manana lunes martes miercoles jueves viernes sabado domingo que para como con una el la los las de en y por",
  ]
    .join(" ")
    .split(" "),
);
const COMMON_STEMS = new Set([...COMMON].map(stem));
export const isCommon = (word: string) => COMMON.has(word) || COMMON_STEMS.has(stem(word));

// How a word sounds, roughly: "Kathryn" and "Catherine" agree.
export const skeleton = (s: string) =>
  s
    .replace(/ph|v/g, "f")
    .replace(/ck|[cq]/g, "k")
    .replace(/x/g, "ks")
    .replace(/z/g, "s")
    .replace(/gh/g, "")
    .replace(/[aeiouyhw]/g, "")
    .replace(/(.)\1+/g, "$1");

/** Words that name nothing and tell nothing on their own. */
const FUNCTION = words(
  "and or nor but if then than so as because while until till since though although unless whether else also too just only even still yet again already ever never not no very really quite rather almost maybe perhaps " +
    "me we us you he him she they them mine ours yours hers theirs myself yourself itself himself herself themselves ourselves who whom whose what which when where why how here there now " +
    "am was were be been being do does did have has had can could will would shall should may might must cannot im ive ill id its youre were theyre weve thats theres dont doesnt didnt isnt arent wasnt cant wont " +
    "these those some any each every both all other another such up off out down over away back along through around by from into onto before after under between against during without within " +
    "oh ah eh uh um uhm er erm hm hmm huh okay ok well like y o que por para con en se es",
);
/** Verbs that order something and, with nothing after them, order nothing. Those that are as often a
 *  thing ("Call", "Email", "Water", "Book") are left out: alone they may be a thought. */
const BARE_ORDERS = words(
  "mark set check tick cross complete finish snooze postpone delay defer push move reschedule bump change hide focus prioritise prioritize pin remind add open show go find search note capture create make start stop " +
    "delete remove erase rename undo cancel put new do buy get bring take give send pay write read tell ask remember append jot",
);
/** Something was said: a word that is neither grammar nor an order without its object. "The", "And then" and "Open" say nothing. */
export function saysSomething(said: string) {
  const list = spelled(said).filter((w, i, all) => !(/^(?:and|then|so|also|now|but|or|please)$/.test(w) && all.slice(0, i).every((v) => FUNCTION.has(v) || STOP.has(v))));
  // An order opens the sentence. "I put it off" tells something.
  return list.some((w, i) => !STOP.has(w) && !FUNCTION.has(w) && !DETERMINER.has(w) && !(i === 0 && BARE_ORDERS.has(w)));
}
