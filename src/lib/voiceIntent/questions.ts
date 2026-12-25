// Stage 3b, questions about tasks. May use types, words, dates, match, grammar and messages.
import type { BriefItem } from "../brief.ts";
import { plain } from "../voiceBrief.ts";
import { sayDate, spokenRange } from "../voiceDates.ts";
import type { Intent, VoiceContext } from "./types.ts";
import { quote } from "./words.ts";
import { byDate, matchTasks, settle } from "./match.ts";
import { WHICH_TASK } from "./messages.ts";
import { isIt } from "./grammar.ts";

const READ = 5;
const TOP = 3;
const label = (item: BriefItem) => plain(item.title) || "Untitled task";
const some = (n: number) => (n === 0 ? "Nothing is" : n === 1 ? "1 thing is" : `${n} things are`);
function dueWords(item: BriefItem, today: string) {
  if (!item.date) return "has no date";
  const said = sayDate(item.date, today);
  return item.date < today ? `was due ${said}` : `is due ${said}`;
}
function listing(items: BriefItem[], what: string): Intent {
  const sorted = [...items].sort(byDate);
  const more = sorted.length - READ;
  return {
    kind: "answer",
    title: `${some(sorted.length)} ${what}` + (more > 0 ? `: the first ${READ}, and ${more} more.` : "."),
    lines: sorted.slice(0, READ).map(label),
    items: sorted.slice(0, READ),
  };
}

const LEAD_IN = /^(?:(?:show|tell|read|give)\s+me|show|tell|read|list|do\s+you\s+know|let\s+me\s+know|what\s+about|how\s+about)\s+/i;
const ASKS = /^(?:what|which|how\s+(?:many|much)|any|anything|is\s+(?:there|any(?:thing)?|something)|are\s+(?:there|any)|do\s+i|have\s+i|am\s+i|qu[eé]|cu[aá]nt[oa]s)(?=\s|$)/i;
const NAMES_TASKS = /\b(?:tasks?|to-?dos?|reminders?|deadlines?|tareas)\b/i;
const ABOUT_WORK = /\b(?:due|have|got|need|should|planned|scheduled|coming|happening|on|for|by|overdue|late|next|first|tasks?|things?|to-?dos?|do|tengo|vence|tareas)\b/i;
// Words that only frame the question. Whatever is left must be purely a date.
const FRAME =
  /^(?:what|which|how\s+(?:many|much)|is|are|am|do|does|i|have|has|got|get\s+done|need|to|there|any|anything|something|else|my|the|all|of|open|tasks?|things?|items?|stuff|work|to-?dos?|to\s+do|reminders?|deadlines?|due|on|for|planned|scheduled|happening|coming(?:\s+up)?|going\s+on|should|be|left|still|total|list|plate|agenda|next|now|first|most|important|urgent|qu[eé]|cu[aá]nt[oa]s|tareas|tengo|hay|vence|para)(?=\s|$)\s*/i;
export function question(said: string, ctx: VoiceContext): Intent | null {
  const { today, tasks } = ctx;
  const open = tasks.filter((t) => t.kind !== "insight");
  const lead = LEAD_IN.test(said);
  const q = said
    .replace(LEAD_IN, "")
    .replace(/^(what|when|which|how|who)['’]?s\b/i, "$1 is")
    .replace(/\s+/g, " ");

  // "When is the invoice due?"
  const about =
    /^(?:when|what\s+day|what\s+date|by\s+when)\s+(?:is|are|was|do\s+i\s+(?:need|have)\s+to|should\s+i|must\s+i)\s+(.+)$/i.exec(q)?.[1] ??
    /^what\s+is\s+the\s+(?:due\s+date|deadline)\s+(?:for|of|on)\s+(.+)$/i.exec(q)?.[1] ??
    /^(?:is|are)\s+((?!there\b|any(?:thing)?\b|something\b).+?\s+(?:over)?due)(?:\s.*)?$/i.exec(q)?.[1] ??
    /^cu[aá]ndo\s+(?:vence|toca)\s+(.+)$/i.exec(q)?.[1];
  if (about) {
    const phrase = about.replace(/\s+(?:(?:over)?due|supposed\s+to\s+be\s+(?:done|finished))$/i, "").trim();
    const sure = phrase !== about.trim() || !/^(?:when|what\s+day|what\s+date)\s+(?:is|are|was)\b/i.test(q);
    if (isIt(phrase)) {
      if (!ctx.last) return { kind: "unsupported", message: WHICH_TASK };
      return { kind: "answer", title: `${quote(ctx.last.title)} ${dueWords(ctx.last, today)}.`, lines: [], items: [ctx.last] };
    }
    const { winner, options } = settle(matchTasks(phrase, open));
    const hits = winner ? [winner.item] : options.map((o) => o.item);
    if (hits.length === 1 && (winner || sure))
      return { kind: "answer", title: `${quote(hits[0].title)} ${dueWords(hits[0], today)}.`, lines: [], items: hits };
    if (hits.length > 1 && sure)
      return {
        kind: "answer",
        title: `${hits.length} tasks could be “${phrase}”.`,
        lines: hits.map((i) => `${label(i)} ${dueWords(i, today)}`),
        items: hits,
      };
    return sure && !hits.length ? { kind: "answer", title: `No open task matches ${quote(phrase)}.`, lines: [] } : null;
  }

  // "What about tomorrow?"
  if (/^(?:what|how)\s+about\s/i.test(said) && spokenRange(q, today)) return question("what is due " + q, ctx);
  if (!ASKS.test(q) && !(lead && ABOUT_WORK.test(q)) && !/^(?:my\s+)?(?:tasks|things|to-?dos)\s+(?:due|for|on)\b|^due\s/i.test(q)) return null;
  if (!ABOUT_WORK.test(q)) return null;
  const count = /^(?:how\s+(?:many|much)|cu[aá]nt[oa]s)\b/i.test(q);
  for (let rest = q; ; ) {
    if (/^(?:overdue|late|past\s+due|behind(?:\s+on)?|atrasad[oa]s?)$/i.test(rest))
      return count ? listing(open.filter((t) => t.date && t.date < today), "overdue") : { kind: "brief", scope: "overdue" };
    const range = rest ? spokenRange(rest, today) : null;
    if (range && range.to >= today) {
      const { from, to, name } = range;
      const top = /\bshould\b/i.test(q) && to === today;
      if (!count && !top && from === today) {
        if (to === today) return { kind: "brief", scope: "today" };
        if (name?.endsWith("week") || name === "esta semana") return { kind: "brief", scope: "week" };
      }
      if (!top) {
        const when = name ?? (from < to ? "by " : "") + sayDate(to, today);
        return listing(open.filter((t) => t.date && t.date >= from && t.date <= to), "due " + when);
      }
      rest = "";
    }
    if (!rest) break;
    const next = rest.replace(FRAME, "");
    if (next === rest) return null;
    rest = next;
  }
  // Nothing but framing: the whole list, or where to start.
  if (!NAMES_TASKS.test(q) && !/\b(?:next|first|should|need|(?:have|got)\s+to\s+do|have\s+to|things|tengo)\b/i.test(q)) return null;
  const sorted = [...open].sort(byDate);
  if (!sorted.length) return { kind: "answer", title: "You have no open tasks.", lines: [] };
  const top = sorted.slice(0, TOP);
  return {
    kind: "answer",
    title:
      `You have ${sorted.length} open ${sorted.length === 1 ? "task" : "tasks"}.` +
      (sorted.length > TOP ? ` These ${TOP} come first.` : ""),
    lines: top.map((i) =>
      i.date ? `${label(i)}, ${i.date < today ? "overdue since" : "due"} ${sayDate(i.date, today)}` : label(i),
    ),
    items: top,
  };
}
