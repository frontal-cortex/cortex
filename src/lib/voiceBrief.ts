import type { BriefItem } from "./brief.ts";
import { addDays, sayDate } from "./voiceDates.ts";

export interface SpokenBrief {
  intro: string;
  items: { item: BriefItem; line: string }[];
  outro: string;
}
const READ = 5;
const SPOKEN = 200;

/** Markdown reduced to its words. Also used to match and show task titles. */
export function plain(text: string): string {
  return text
    .replace(/@(?:due|completed)\([^)]*\)?/gi, " ")
    .replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) =>
      alias?.trim() ? alias : (target.replace(/#.*$/, "").split("/").pop() ?? ""),
    )
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(?:https?:\/\/|www\.)[^\s<>)\]]*[^\s<>)\].,;:!?]/gi, "link")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/^\s*(?:(?:[-*+]|\d+\.)\s+)?\[[ xX]\]\s*/gm, "")
    .replace(/^\s*(?:#{1,6}|[-*+>])\s+/gm, "")
    .replace(/\*+|~~|`+|==/g, "")
    .replace(/(^|[^\p{L}\p{N}])_+|_+(?=$|[^\p{L}\p{N}])/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** `limit`: the longest it may be; a cut never lands inside a word. */
export function speakable(text: string, limit = SPOKEN): string {
  const spoken = plain(text)
    // A path read aloud is noise.
    .replace(/(?:[\p{L}\p{N}_.-]+\/)+[\p{L}\p{N}_-]+\.\p{L}+/gu, "file")
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\u20e3\ufe0f]/gu, "")
    .replace(/(^|\s)#(?=\p{L})/gu, "$1")
    .replace(/&(?:amp;)?/gi, " and ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
  const chars = Array.from(spoken);
  if (chars.length <= limit) return spoken;
  const cut = chars.slice(0, limit + 1).join("");
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : chars.slice(0, limit).join("")).replace(/[\s,;:]+$/, "");
}

function spokenLine(item: BriefItem, index: number, today: string) {
  const title = speakable(item.title).replace(/[\s.,;:]+$/, "") || "Untitled task";
  const stop = /[!?]$/.test(title) ? "" : ".";
  if (item.date && item.date !== today) {
    const when = sayDate(item.date, today);
    return item.date < today
      ? `Overdue since ${when}: ${title}${stop}`
      : `${when[0].toUpperCase()}${when.slice(1)}: ${title}${stop}`;
  }
  return `${index ? "Next" : "First"}: ${title}${item.date ? ", due today." : stop}`;
}
const things = (n: number) => (n === 1 ? "1 thing is" : n + " things are");

export function spokenBrief(input: {
  today: string;
  hour: number;
  scope: "today" | "overdue" | "week";
  cards: BriefItem[];
  imminent: BriefItem[];
  overdue: BriefItem[];
  upcoming: BriefItem[];
}): SpokenBrief {
  const { today, hour, scope, cards, imminent, overdue, upcoming } = input;
  const due = imminent.filter((i) => i.date === today);
  // Seven days including today, so each weekday name means one date.
  const horizon = addDays(today, 6);
  const pools = {
    // Cards come first in their own order; the rest only counts or fills in.
    today: [...cards, ...due, ...overdue],
    overdue,
    week: [...imminent, ...upcoming.filter((i) => i.date && i.date <= horizon)],
  };
  const pool = [...new Map(pools[scope].map((i) => [i.id, i])).values()];
  const facts = {
    today: () => {
      const n = pool.filter((i) => i.date === today).length;
      const late = new Set([...cards.filter((i) => i.date && i.date < today), ...overdue].map((i) => i.id)).size;
      if (!n) return "Nothing is due today." + (late ? ` ${things(late)} overdue.` : "");
      return `${things(n)} due today${late ? ` and ${late} ${late === 1 ? "is" : "are"} overdue` : ""}.`;
    },
    overdue: () => (pool.length ? `${things(pool.length)} overdue.` : "Nothing is overdue."),
    week: () =>
      pool.length ? `${things(pool.length)} due in the next seven days.` : "Nothing is due this week.",
  };
  const part = hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";
  const items = pool.slice(0, READ).map((item, i) => ({ item, line: spokenLine(item, i, today) }));
  const more = pool.length - items.length;
  return {
    intro: `Good ${part}. ${facts[scope]()}`,
    items,
    outro: more ? `And ${more} more in All tasks.` : "That’s everything.",
  };
}

export interface Session {
  index: number;
  done: string[];
  snoozed: string[];
  ended: boolean;
}
export const startSession: Session = { index: 0, done: [], snoozed: [], ended: false };
export type SessionCommand = "next" | "repeat" | "stop" | "done" | "snooze" | "open" | "back";
/** What can be answered after each item, said when a reply was not one of these. */
export const sessionPrompt = () => "Done, snooze, open, next or stop?";
type Effect = "speak-current" | "finish-current" | "snooze-current" | "open-current" | "end";

// "current" in finish, snooze and open effects is the item at the OLD index. The
// reducer never sees IDs, so the UI adds them to done/snoozed once a write lands.
export function step(
  session: Session,
  command: SessionCommand,
  count: number,
): { session: Session; effect: Effect } {
  if (session.ended || session.index >= count || command === "stop")
    return { session: { ...session, ended: true }, effect: "end" };
  if (command === "repeat") return { session, effect: "speak-current" };
  if (command === "back")
    return { session: { ...session, index: Math.max(0, session.index - 1) }, effect: "speak-current" };
  const index = session.index + 1;
  const next = { ...session, index, ended: command === "open" || index >= count };
  // On the last item the write still has to happen, so ended carries the end.
  if (command === "done") return { session: next, effect: "finish-current" };
  if (command === "snooze") return { session: next, effect: "snooze-current" };
  if (command === "open") return { session: next, effect: "open-current" };
  return { session: next, effect: next.ended ? "end" : "speak-current" };
}
