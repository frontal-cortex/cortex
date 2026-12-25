import { day } from "./brief.ts";

export interface SpokenDate {
  date: string;
  phrase: string;
  rest: string;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DIAS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const NUMBERS = "one two three four five six seven eight nine ten eleven twelve".split(" ");
// More counts than hours: "in twenty days", never "at twenty".
const COUNTS = [...NUMBERS, ..."thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ")];
const TENS: Record<string, number> = { thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90 };
const NUMEROS = "uno dos tres cuatro cinco seis siete ocho nueve diez once doce".split(" ");
const ORDINALS = (
  "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth " +
  "fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth twenty-first " +
  "twenty-second twenty-third twenty-fourth twenty-fifth twenty-sixth twenty-seventh " +
  "twenty-eighth twenty-ninth thirtieth thirty-first"
).split(" ");

// Noon anchored, like day(): a DST change can never move the calendar date.
const noon = (date: string) => new Date(date + "T12:00:00");
export const addDays = (date: string, days: number) => day(noon(date), days);
const weekday = (date: string) => noon(date).getDay();
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

// Null for dates that do not exist, instead of Date's silent roll into March.
function calendar(year: number, month: number, date: number) {
  const d = new Date(year, month, date, 12);
  return d.getMonth() === month && d.getDate() === date ? day(d) : null;
}
function addMonths(date: string, months: number) {
  const d = noon(date);
  const last = new Date(d.getFullYear(), d.getMonth() + months + 1, 0, 12);
  return day(new Date(last.getFullYear(), last.getMonth(), Math.min(d.getDate(), last.getDate()), 12));
}
const monthEnd = (date: string, months = 0) => {
  const d = noon(date);
  return day(new Date(d.getFullYear(), d.getMonth() + months + 1, 0, 12));
};
// Weeks start on Monday, as in the weekly review.
const nextMonday = (today: string) => addDays(today, ((8 - weekday(today)) % 7) || 7);
const upcoming = (today: string, target: number) =>
  addDays(today, ((target - weekday(today) + 7) % 7) || 7);
// Friday to Sunday the working week is already ending: "this week" means now.
function weekEnd(today: string) {
  const d = weekday(today);
  return d === 0 || d >= 5 ? today : addDays(today, 5 - d);
}

function monthDay(today: string, month: number, date: number, year?: string) {
  if (year) return calendar(+year, month, date);
  const first = noon(today).getFullYear();
  // 29 February may be up to eight years away.
  for (let y = first; y <= first + 8; y++) {
    const found = calendar(y, month, date);
    if (found && found >= today) return found;
  }
  return null;
}
/** The first day of the next such month. The running month ends on its last day. */
function monthStart(today: string, month: number, year?: string, next = false) {
  const d = noon(today);
  if (!year && !next && month === d.getMonth()) return monthEnd(today);
  if (year && +year === d.getFullYear() && month === d.getMonth()) return monthEnd(today);
  return day(new Date(year ? +year : d.getFullYear() + (month > d.getMonth() ? 0 : 1), month, 1, 12));
}
/** 12/20 is month first. 20/12 can only be the other way round. */
function numeric(today: string, a: string, b: string, year?: string) {
  const [month, date] = +a > 12 ? [+b, +a] : [+a, +b];
  return month >= 1 && month <= 12 ? monthDay(today, month - 1, date, year?.length === 2 ? "20" + year : year) : null;
}
function dayOfMonth(today: string, date: number) {
  const d = noon(today);
  for (let m = 0; m < 12; m++) {
    const at = new Date(d.getFullYear(), d.getMonth() + m, 1, 12);
    const found = calendar(at.getFullYear(), at.getMonth(), date);
    if (found && found >= today) return found;
  }
  return null;
}
function ordinal(word: string) {
  const i = ORDINALS.indexOf(word.toLowerCase().replace(/\s+/, "-"));
  return i >= 0 ? i + 1 : parseInt(word, 10);
}
function ahead(today: string, amount: string, unit: string) {
  const word = fold(amount);
  const at = TENS[word] ? TENS[word] - 1 : Math.max(COUNTS.indexOf(word), NUMEROS.indexOf(word));
  const some = /^(?:a )?couple/.test(word) ? 2 : /few$/.test(word) ? 3 : 1; // a, an, un, una
  const n = /^\d/.test(word) ? +word : at >= 0 ? at + 1 : some;
  const u = fold(unit);
  if (u.startsWith("m")) return addMonths(today, n);
  if (u.startsWith("y")) return addMonths(today, n * 12);
  return addDays(today, u.startsWith("f") ? n * 14 : /^[ws]/.test(u) ? n * 7 : n);
}
/** The nth such weekday of a month, or its last one. Null for a fifth Friday that is not there. */
function nthWeekday(year: number, month: number, nth: string, target: number) {
  const at = (date: number) => new Date(year, month, date, 12);
  const n = ["first", "second", "third", "fourth"].indexOf(nth.toLowerCase());
  if (n < 0) {
    const last = new Date(year, month + 1, 0, 12);
    return addDays(day(last), -((last.getDay() - target + 7) % 7));
  }
  return day(at(1 + ((target - at(1).getDay() + 7) % 7) + n * 7));
}

const START = "(?<![\\p{L}\\p{N}_@/-])";
// "today's" and "friday-ish" are other words.
const END = "(?![\\p{L}\\p{N}_]|['’]\\p{L}|-[\\p{L}\\p{N}])";
// "a week from friday" is not friday. No date is better than the wrong one.
// Nor is "after friday" friday.
const OFFSET =
  "(?<!\\b(?:days?|nights?|weeks?|weekends?|fortnights?|months?)\\s+(?:from|after|before)\\s+)(?<!\\b(?:after|since)\\s+(?:the\\s+)?)";
// Past or recurring days are not the next occurrence.
const OTHER_DAY =
  "(?<!\\b(?:last|past|previous|every|each|other|first|second|third|fourth|good|black|ash|easter|cyber|shrove|palm|cada)\\s+)";
const TIME = "(?:\\s+(?:morning|afternoon|evening|night))?";
const FULL = "sunday|monday|tuesday|wednesday|thursday|friday|saturday";
// "sat" and "sun" are ordinary words far more often than weekdays.
const WEEKDAY = `(${FULL}|mon|tues?|wed|thu(?:rs?)?|fri)`;
// Near misses that are no words of their own. "Freity" could be anything.
const SLIPS: Record<string, string> = {
  mundy: "monday", munday: "monday", mondy: "monday", tusday: "tuesday", teusday: "tuesday", tuseday: "tuesday",
  wensday: "wednesday", wendsday: "wednesday", wednsday: "wednesday", thirsday: "thursday", thersday: "thursday",
  thurday: "thursday", fryday: "friday", friady: "friday", saterday: "saturday", satuday: "saturday", sundy: "sunday",
};
/** The weekday a misheard word stands for, or the word itself. */
export const weekdaySlip = (word: string) => SLIPS[word.toLowerCase()] ?? word;
const DIA = "(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)";
const MONTH =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WHOLE_MONTH = `(${MONTHS.join("|").toLowerCase()})`;
const NTH = "\\d{1,2}(?:st|nd|rd|th)";
const SPELLED = [...ORDINALS].reverse().join("|").replace(/-/g, "[- ]");
const YEAR = "(?:,?\\s+(20\\d\\d))?";
const COUNT = `(\\d{1,3}|${[...COUNTS].reverse().join("|")}|${Object.keys(TENS).join("|")}|a\\s+few|(?:a\\s+)?couple(?:\\s+of)?|an?)`;
const CUENTA = `(\\d{1,3}|${NUMEROS.join("|")}|una?)`;
const UNIT = "(days?|weeks?|fortnights?|months?|years?)";
const LINKED = /^\s*(?:$|[.,;:!?]|(?:at|and|to|for|with|about|because|or|in|on)\b)/i;
/** Fixed holidays: words, month, day, and whether they need "on" or "before" to be a date. */
const HOLIDAYS: [string, number, number, boolean][] = [
  ["christmas\\s+day", 11, 25, false],
  ["christmas\\s+eve", 11, 24, false],
  ["boxing\\s+day", 11, 26, false],
  ["new\\s+year['’]?s\\s+eve", 11, 31, false],
  ["new\\s+year['’]?s\\s+day", 0, 1, false],
  ["valentine['’]?s\\s+day", 1, 14, false],
  ["christmas|xmas", 11, 25, true],
  ["new\\s+year['’]?s", 0, 1, true],
  ["halloween", 9, 31, true],
];
const DAY_PREFIX = `(?:(?:${WEEKDAY.slice(1, -1)}),?\\s+)?(?:the\\s+)?`;

const weekdayIndex = (word: string) =>
  DAYS.findIndex((d) => d.startsWith(word.toLowerCase().slice(0, 3)));
const monthIndex = (word: string) =>
  MONTHS.findIndex((m) => m.toLowerCase().startsWith(word.toLowerCase().slice(0, 3)));

type Resolve = (m: string[], today: string, after: string) => string | null;
const rules: [RegExp, Resolve][] = (
  [
    ["today|tonight|later\\s+today|this\\s+(?:afternoon|evening)", (_, t) => t],
    ["tomorrow" + TIME, (_, t) => addDays(t, 1)],
    ["(?:the\\s+)?(?:end|close)\\s+of\\s+(?:the\\s+|this\\s+)?(?:day|business)", (_, t) => t],
    [
      "this\\s+weekend|(?<=\\b(?:at|on|over|by|before|until|till)\\s+)the\\s+weekend",
      (_, t) => (weekday(t) % 6 ? upcoming(t, 6) : t),
    ],
    // The weekend of the next Monday-based week, as with "next friday".
    ["(?<!\\bthe\\s+)next\\s+weekend", (_, t) => addDays(nextMonday(t), 5)],
    ["(?:the\\s+)?weekend\\s+after\\s+next", (_, t) => addDays(nextMonday(t), 12)],
    ["(?:the\\s+)?week\\s+after\\s+next", (_, t) => addDays(nextMonday(t), 7)],
    ["(?:the\\s+)?month\\s+after\\s+next", (_, t) => addDays(monthEnd(t, 1), 1)],
    [`(?:the\\s+)?${WEEKDAY}\\s+after\\s+next`, (m, t) => addDays(nextMonday(t), 7 + ((weekdayIndex(m[1]) + 6) % 7))],
    [`${WEEKDAY}\\s+next`, (m, t, after) => (LINKED.test(after) ? addDays(nextMonday(t), (weekdayIndex(m[1]) + 6) % 7) : null)],
    ["(?<=\\b(?:on|before|until|till|due)\\s+)(sat|sun)", (m, t, after) => (LINKED.test(after) ? upcoming(t, weekdayIndex(m[1])) : null)],
    ["late(?:r)?\\s+next\\s+week", (_, t) => addDays(nextMonday(t), 4)],
    ["late(?:r)?\\s+next\\s+month", (_, t) => monthEnd(t, 1)],
    ["early\\s+next\\s+(?:week|(month))", (m, t) => (m[1] ? addDays(monthEnd(t), 1) : nextMonday(t))],
    [`(?:the\\s+)?${WEEKDAY}\\s+(?:of\\s+)?next\\s+week`, (m, t) => addDays(nextMonday(t), (weekdayIndex(m[1]) + 6) % 7)],
    // "Friday week", "a week on Friday" and "two weeks from Friday"
    [`${OTHER_DAY}(?:(${FULL})|(tomorrow|today))\\s+week`, (m, t) => addDays(m[1] ? upcoming(t, weekdayIndex(m[1])) : t, /^tom/i.test(m[2] ?? "") ? 8 : 7)],
    [`a\\s+week\\s+on\\s+${WEEKDAY}`, (m, t) => addDays(upcoming(t, weekdayIndex(m[1])), 7)],
    [
      `(?:in\\s+)?${COUNT}\\s+${UNIT}\\s+(?:from|after)\\s+(?:${WEEKDAY}|(today|tomorrow))`,
      (m, t) => ahead(m[3] ? upcoming(t, weekdayIndex(m[3])) : /^tom/i.test(m[4]) ? addDays(t, 1) : t, m[1], m[2]),
    ],
    [
      `(?:the\\s+)?(first|second|third|fourth|last)\\s+(${FULL})\\s+(?:of|in)\\s+(?:(the|this|next)\\s+month|${WHOLE_MONTH}${YEAR})`,
      (m, t) => {
        const d = noon(t);
        const [year, month, target] = [d.getFullYear(), d.getMonth(), weekdayIndex(m[2])];
        if (m[4]) {
          const at = monthIndex(m[4]);
          const found = nthWeekday(m[5] ? +m[5] : year, at, m[1], target);
          return found >= t || m[5] ? found : nthWeekday(year + 1, at, m[1], target);
        }
        const found = nthWeekday(year, month + (/^next$/i.test(m[3]) ? 1 : 0), m[1], target);
        return found >= t ? found : /^the$/i.test(m[3]) ? nthWeekday(year, month + 1, m[1], target) : null;
      },
    ],
    ...HOLIDAYS.map(([name, month, date, needsLink]): [string, Resolve] => [
      `${needsLink ? "(?:(?<=\\b(?:on|by|before|until|till|at|due)\\s+)|(?<=^\\s*)|this\\s+)" : ""}(?:${name})${TIME}`,
      (_, t, after) => (LINKED.test(after) ? monthDay(t, month, date) : null),
    ]),
    ["(?:the\\s+)?day\\s+after\\s+tomorrow", (_, t) => addDays(t, 2)],
    [
      `${OTHER_DAY}(?:(?:this|the)\\s+coming\\s+|this\\s+|coming\\s+)?${WEEKDAY}${TIME}(?!\\s+(?:of|in)\\s)`,
      (m, t) => upcoming(t, weekdayIndex(m[1])),
    ],
    // "next friday" is always the Friday of the next Monday-based week, so on a
    // Wednesday it is nine days away while "friday" and "this friday" are two.
    [
      `next\\s+${WEEKDAY}${TIME}`,
      (m, t) => addDays(nextMonday(t), (weekdayIndex(m[1]) + 6) % 7),
    ],
    // Mundy is also a surname, so a slip needs a word that announces a day.
    [
      `(?:(?<=\\b(?:on|by|until|till|before|due|this)\\s+)|(?<=^\\s*))(${Object.keys(SLIPS).join("|")})${TIME}`,
      (m, t) => upcoming(t, DAYS.indexOf(weekdaySlip(m[1]))),
    ],
    [
      `next\\s+(${Object.keys(SLIPS).join("|")})${TIME}`,
      (m, t) => addDays(nextMonday(t), (DAYS.indexOf(weekdaySlip(m[1])) + 6) % 7),
    ],
    ["(?<!\\bthe\\s+)next\\s+week|(?:the\\s+)?(?:start|beginning)\\s+of\\s+next\\s+week", (_, t) => nextMonday(t)],
    ["(?:the\\s+)?end\\s+of\\s+next\\s+week", (_, t) => addDays(nextMonday(t), 4)],
    [
      "(?:the\\s+)?end\\s+of\\s+(?:the\\s+|this\\s+)?week|(?:later\\s+)?this\\s+week",
      (_, t) => weekEnd(t),
    ],
    ["(?:the\\s+)?(?:end|last\\s+day)\\s+of\\s+(?:the\\s+|this\\s+)?month", (_, t) => monthEnd(t)],
    [`(?:the\\s+)?(?:end|last\\s+day)\\s+of\\s+${WHOLE_MONTH}${YEAR}`, (m, t) => monthEnd(monthStart(t, monthIndex(m[1]), m[2]))],
    [`(?:the\\s+)?(?:start|beginning)\\s+of\\s+(?:${WHOLE_MONTH}|next\\s+month)`, (m, t) => (m[1] ? monthDay(t, monthIndex(m[1]), 1) : addDays(monthEnd(t), 1))],
    ["(?:the\\s+)?end\\s+of\\s+(?:the\\s+|this\\s+)?year", (_, t) => monthDay(t, 11, 31)],
    ["(?:the\\s+)?(?:end|last\\s+day)\\s+of\\s+next\\s+month", (_, t) => monthEnd(t, 1)],
    ["(?<!\\bthe\\s+)next\\s+month", (_, t) => addDays(monthEnd(t), 1)],
    // Without its preposition "May" or "April" may be a word or a person.
    [`in\\s+(?:early\\s+)?(next\\s+)?${WHOLE_MONTH}${YEAR}`, (m, t) => monthStart(t, monthIndex(m[2]), m[3], !!m[1])],
    [
      `(?<=\\b(?:by|before|until|till)\\s+)(next\\s+)?${WHOLE_MONTH}${YEAR}`,
      (m, t) => monthStart(t, monthIndex(m[2]), m[3], !!m[1]),
    ],
    [
      "(?<=\\b(?:on|by|before|due|until|till)\\s+)(\\d{1,2})/(\\d{1,2})(?:/(20\\d\\d|\\d\\d))?(?!/)",
      (m, t, after) =>
        /^\s*(?:$|[.,;:!?]|(?:at|and|to|for|with|about|because)\b)/i.test(after) ? numeric(t, m[1], m[2], m[3]) : null,
    ],
    [`in\\s+${COUNT}\\s+${UNIT}(?:['’]?s?['’]?\\s+time)?`, (m, t) => ahead(t, m[1], m[2])],
    [`${COUNT}\\s+${UNIT}\\s+from\\s+now`, (m, t) => ahead(t, m[1], m[2])],
    ["(\\d{4})-(\\d{2})-(\\d{2})", (m) => calendar(+m[1], +m[2] - 1, +m[3])],
    [
      `${DAY_PREFIX}${MONTH}\\s+(?:the\\s+)?(${NTH}|\\d{1,2}|${SPELLED})${YEAR}`,
      (m, t, after) => {
        // "we may first need", "may 5 people come"
        if (/^may$/i.test(m[1]) && /^[a-z]/i.test(m[2]) && !m[3] && /^\s*\p{L}/u.test(after)) return null;
        if (/^\d+$/.test(m[2]) && /^\s+(?:times|people|minutes|hours|pages|percent)\b/i.test(after))
          return null;
        return monthDay(t, monthIndex(m[1]), ordinal(m[2]), m[3]);
      },
    ],
    [
      `${DAY_PREFIX}(?:(${NTH}|\\d{1,2})(\\s+of)?|(${SPELLED})\\s+of)\\s+${MONTH}${YEAR}`,
      (m, t, after) => {
        // "the 2nd may be wrong"
        const spelled = m[2] || m[3] || m[5];
        if (/^may$/i.test(m[4]) && !spelled && /^\s+(?!(?:at|to|and|for|with|in|on)\b)\p{L}/iu.test(after))
          return null;
        return monthDay(t, monthIndex(m[4]), ordinal(m[1] ?? m[3]), m[5]);
      },
    ],
    [
      `(?:the\\s+)?(${NTH}|${SPELLED})\\s+of\\s+(next|this|the)\\s+month`,
      (m, t) => {
        const d = noon(t);
        const found = calendar(d.getFullYear(), d.getMonth(), ordinal(m[1]));
        if (/^next$/i.test(m[2])) {
          const first = noon(addDays(monthEnd(t), 1));
          return calendar(first.getFullYear(), first.getMonth(), ordinal(m[1]));
        }
        return found && found >= t ? found : /^the$/i.test(m[2]) ? dayOfMonth(t, ordinal(m[1])) : null;
      },
    ],
    [
      `(?:(?<=\\b(?:on|by|before|due|until|till|for)\\s+)|(?<=^\\s*)|${WEEKDAY},?\\s+)the\\s+(${NTH}|${SPELLED})`,
      (m, t, after) => {
        // "on the 5th floor" is a place.
        const ends = /^[\s.,;:!?]*$/.test(after);
        const linked = /^\d/.test(m[2]) && /^(?:[,;.]|\s+(?:at|and|to|for|with|about|because)\b)/i.test(after);
        return ends || linked ? dayOfMonth(t, ordinal(m[2])) : null;
      },
    ],
    ["hoy|esta\\s+(?:tarde|noche)", (_, t) => t],
    // "a las 8 de la mañana" is a time of day.
    [
      "(?<!\\b(?:la|esta)\\s+)ma[ñn]ana(?:\\s+por\\s+la\\s+(?:ma[ñn]ana|tarde|noche))?",
      (_, t) => addDays(t, 1),
    ],
    ["pasado\\s+ma[ñn]ana", (_, t) => addDays(t, 2)],
    [
      `${OTHER_DAY}(?:(?:el|este)\\s+)?(?:pr[oó]ximo\\s+)?${DIA}(?:\\s+que\\s+viene)?(?!\\s+pasado)`,
      (m, t) => upcoming(t, DIAS.indexOf(fold(m[1]))),
    ],
    ["(?:la\\s+)?(?:pr[oó]xima\\s+semana|semana\\s+que\\s+viene)", (_, t) => nextMonday(t)],
    [
      `(?:en|dentro\\s+de)\\s+${CUENTA}\\s+(d[ií]as?|semanas?|mes(?:es)?)`,
      (m, t) => ahead(t, m[1], m[2]),
    ],
  ] as [string, Resolve][]
).map(([source, resolve]) => [new RegExp(START + OFFSET + "(?:" + source + ")" + END, "giu"), resolve]);

const CONNECTOR =
  /(?:^|\s)(?:no\s+later\s+than|due(?:\s+(?:by|on|before))?|by|on|at|over|before|until|till|for|starting(?:\s+(?:on|from))?|beginning(?:\s+on)?|hasta|para|antes\s+del?)[\s:,]*$/iu;

/** Words around a day that add nothing a due date can hold. */
const LOOSE = /(?:^|\s)(?:some\s?time|(?:the\s+)?(?:end|close)\s+of\s+(?:play|day|business))\s*$/i;

/** A weekday said together with a day of the month. */
const NAMED_DAY = new RegExp(`^${WEEKDAY},?\\s+(?:the\\s+)?(?:\\d|${MONTH}|${SPELLED})`, "i");
const WRITTEN = new RegExp(`(?<![\\d/])\\d{1,2}/\\d{1,2}(?!/|\\d)|(?:${MONTH}\\s+(?:the\\s+)?(?:\\d|${SPELLED})|(?:\\d|${SPELLED})\\S*\\s+(?:of\\s+)?${MONTH})`, "i");
/** A day without a year that had just gone by, so it was read as next year's: "12/15" on the 16th.
 *  "January 5th" in December is simply the next one. */
export function passedThisYear(found: { date: string; phrase: string }, today: string): boolean {
  if (!WRITTEN.test(found.phrase) || /\b20\d\d\b/.test(found.phrase) || found.date.slice(0, 4) <= today.slice(0, 4)) return false;
  return /\//.test(found.phrase) || found.date > addDays(today, 270);
}

/** Find a spoken date. The phrase that ends last wins, then the longest one. */
export function parseSpokenDate(text: string, today: string): SpokenDate | null {
  const source = text.normalize("NFC").replace(/\s+/g, " ").trim();
  let best: { start: number; end: number; date: string } | null = null;
  for (const [pattern, resolve] of rules) {
    for (const m of source.matchAll(pattern)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (best && (end < best.end || (end === best.end && start >= best.start))) continue;
      const date = resolve(m, today, source.slice(end));
      // "Friday the 19th" on a Saturday: one of the two is wrong, and nobody can tell which.
      const named = date && NAMED_DAY.exec(m[0])?.[1];
      if (named && weekdayIndex(named) !== weekday(date)) return null;
      if (date) best = { start, end, date };
    }
  }
  if (!best) return null;
  const before = source.slice(0, best.start).replace(CONNECTOR, "").replace(LOOSE, "").replace(CONNECTOR, "");
  const after = source.slice(best.end).replace(/^\s+at\s+the\s+(?:very\s+)?latest\b/i, "").replace(/^[\s.,;:!?]+$/, "");
  const rest = (before.trim() + " " + after.trim())
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,;:.]+|[\s,;:]+$/g, "");
  return { date: best.date, phrase: source.slice(best.start, best.end), rest };
}

/** "Until after Christmas" is until the day after it. A week or a month has no such day, so those stay as said. */
export function untilAfter(text: string, today: string): string {
  const m = /^(.*?)(?:^|\s)(?:to|until|till|hasta)\s+after\s+(.+?)[\s.,;:!?]*$/i.exec(text);
  if (!m) return text;
  const weekend = /^(?:the\s+|this\s+|next\s+)?weekend$/i.test(m[2]);
  if (!weekend && /\b(?:days?|weeks?|fortnights?|months?|years?|weekends?|business)$/i.test(m[2]) && !/\b(?:christmas|boxing|new\s+year['’]?s|valentine['’]?s)\s+day$/i.test(m[2])) return text;
  const found = parseSpokenDate(weekend ? "over " + m[2] : m[2], today);
  if (!found || (found.rest && !weekend) || MONTHS.some((name) => name.toLowerCase() === m[2].toLowerCase())) return text;
  return `${m[1]} until ${weekend ? nextMonday(found.date) : addDays(found.date, 1)}`.trim();
}

const HOUR = `(?:\\d{1,2}|${NUMBERS.join("|")})`;
const PAST = "(?:(?:a\\s+)?(?:quarter|half|twenty|ten|five)\\s+(?:past|to|after)\\s+)?";
const MINUTES = "(?:[:.][0-5]\\d|\\s+(?:o['’]?\\s?clock|fifteen|thirty|forty[- ]five))";
const HALF_DAY = "\\s*(?:[ap]\\.?\\s?m\\b\\.?|in\\s+the\\s+(?:morning|afternoon|evening)|at\\s+night)";
const AT = "(?:at|by|before|after|around|about|until|from)\\s+(?:around\\s+|about\\s+|exactly\\s+)?";
// "at five" is a time only when the sentence moves on: "at five houses" is not.
const MOVES_ON = `(?=\\s*(?:$|[,.;!?]|(?:sharp|to|on|tomorrow|today|tonight|this|next|every|about|that|and|with|for|${WEEKDAY.slice(1, -1)})\\b))`;
const LENGTH = `(?:\\d{1,3}|${NUMBERS.join("|")}|fifteen|twenty|thirty|forty(?:[- ]five)?|sixty|ninety|(?:a\\s+)?couple(?:\\s+of)?|a\\s+few|an?|half\\s+an?)`;
const MORNING = /^(?:first\s+thing\s+)?in\s+the\s+morning$/i;
const TIMES = [
  `(?:in\\s+)${LENGTH}\\s+(?:and\\s+a\\s+half\\s+)?(?:minutes?|mins?|hours?|hrs?)(?:\\s+and\\s+a\\s+half)?(?:\\s+from\\s+now)?`,
  `${LENGTH}\\s+(?:minutes?|hours?)\\s+from\\s+now`,
  `${AT}${PAST}${HOUR}(?:${MINUTES})?${HALF_DAY}`,
  `${AT}(?:${PAST}${HOUR}${MINUTES}|[01]?\\d:[0-5]\\d|2[0-3]:[0-5]\\d)${MOVES_ON}`,
  `${AT}${HOUR}\\s+o['’]?\\s?clock`,
  `at\\s+${PAST}${HOUR}(?:\\s+sharp)?${MOVES_ON}`,
  `(?<!\\b(?:the|an?|my|our|your|his|her|their)\\s+)${HOUR}(?:${MINUTES})?\\s*[ap]\\.?m\\b\\.?${MOVES_ON}`,
  `${AT}(?:noon|midday|midnight|lunch\\s?time)`,
  `(?:at|by|before|after)\\s+lunch${MOVES_ON}|at\\s+night${MOVES_ON}|noon${MOVES_ON}`,
  `(?:first\\s+thing\\s+)?in\\s+the\\s+(?:morning|afternoon|evening)${MOVES_ON}`,
  `first\\s+thing(?=\\s+(?:tomorrow|on|${WEEKDAY.slice(1, -1)})\\b)`,
  `(?:en|dentro\\s+de)\\s+(?:\\d{1,3}|${NUMEROS.join("|")}|una?|media)\\s+(?:minutos?|horas?)`,
  `a\\s+las?\\s+(?:\\d{1,2}(?::[0-5]\\d)?|${NUMEROS.join("|")}|una)(?:\\s+y\\s+(?:media|cuarto))?(?:\\s+(?:de|por)\\s+la\\s+(?:ma[ñn]ana|tarde|noche))?`,
  "al\\s+mediod[ií]a",
].map((source) => new RegExp(START + "(?:" + source + ")" + END, "iu"));

const join = (before: string, after: string) =>
  (before.trim() + " " + after.trim())
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,;:.]+|[\s,;:]+$/g, "")
    .trim();

/**
 * Take a time of day out of a sentence. Cortex dates tasks by the day, so the
 * time can only be reported back. `date` is the day the time alone implies.
 */
export function takeTime(text: string, today: string): { rest: string; date: string } | null {
  let rest = text.normalize("NFC").replace(/\s+/g, " ").trim();
  let date: string | null = null;
  // "At 5 pm in the evening" is said in two pieces.
  for (const pattern of TIMES) {
    const m = pattern.exec(rest);
    if (!m) continue;
    // Said in the evening as often as at dawn: "in the morning" is the next one.
    date ??= MORNING.test(m[0]) ? addDays(today, 1) : today;
    rest = join(rest.slice(0, m.index), rest.slice(m.index + m[0].length));
  }
  return date ? { rest, date } : null;
}

const DAYS_OF = `(?:${FULL})s?`;
const REPEAT = new RegExp(
  START +
    `(?:(?:on\\s+)?(?:every|each)\\s+(?:(?:other|single|second)\\s+)?(?:(${DAYS_OF}(?:(?:\\s*,\\s*|\\s+and\\s+|\\s*,\\s*and\\s+)${DAYS_OF})*)${TIME}|(?:${COUNT}\\s+)?(day|morning|afternoon|evening|night|weekday|weekend|week|month|year|hour)s?)` +
    `|on\\s+((?:${FULL})s(?:\\s+and\\s+(?:${FULL})s)*)` +
    `|(?:cada|todos\\s+los)\\s+(?:(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?)|(?:d[ií]as?|semana|mes(?:es)?|a[ñn]os?))` +
    `|(?:daily|weekly|monthly|yearly)(?=[\\s.,;:!?]*$))` +
    END,
  "iu",
);
/** Take "every Monday" out of a sentence, with the first day it falls on. */
export function takeRepeat(text: string, today: string): { rest: string; date: string; fixed: boolean } | null {
  const source = text.normalize("NFC").replace(/\s+/g, " ").trim();
  const m = REPEAT.exec(source);
  if (!m) return null;
  const named = m[1] ?? m[4];
  const days = named
    ? (named.match(new RegExp(FULL, "gi")) ?? []).map((d) => upcoming(today, weekdayIndex(d)))
    : m[5]
      ? [upcoming(today, DIAS.indexOf(fold(m[5]).replace(/^(sabado|domingo)s$/, "$1")))]
      : [];
  const unit = m[3]?.toLowerCase();
  const weekend = weekday(today) % 6 === 0;
  const first =
    unit === "weekend"
      ? weekend
        ? today
        : upcoming(today, 6)
      : unit === "weekday" && weekend
        ? nextMonday(today)
        : today;
  return {
    rest: join(source.slice(0, m.index), source.slice(m.index + m[0].length)),
    date: days.sort()[0] ?? first,
    fixed: days.length > 0,
  };
}

const RANGE: [RegExp, (today: string) => [string, string]][] = [
  // Seven days including today, like the spoken briefing.
  [/^(?:(?:for|on|in)\s+)?(?:this|the)\s+week$|^esta\s+semana$/i, (t) => [t, addDays(t, 6)]],
  [/^(?:(?:for|on|in)\s+)?next\s+week$|^la\s+(?:semana\s+que\s+viene|pr[oó]xima\s+semana)$/i, (t) => [nextMonday(t), addDays(nextMonday(t), 6)]],
  [
    /^(?:(?:for|on|over|at)\s+)?(?:this\s+|the\s+)?weekend$/i,
    (t) => (weekday(t) === 0 ? [t, t] : [weekday(t) === 6 ? t : upcoming(t, 6), upcoming(t, 0)]),
  ],
  [/^(?:(?:for|on|over|at)\s+)?next\s+weekend$/i, (t) => [addDays(nextMonday(t), 5), addDays(nextMonday(t), 6)]],
  [/^(?:(?:for|in)\s+)?this\s+month$/i, (t) => [t, monthEnd(t)]],
  [/^(?:(?:for|in)\s+)?next\s+month$/i, (t) => [addDays(monthEnd(t), 1), monthEnd(t, 1)]],
];
/** The days a question asks about, or null when the words are not purely a date. */
export function spokenRange(text: string, today: string): { from: string; to: string; name?: string } | null {
  const said = text.replace(/\s+/g, " ").trim().replace(/^due\s+/i, "").replace(/['’]s$/i, "");
  for (const [pattern, resolve] of RANGE)
    if (pattern.test(said)) {
      const [from, to] = resolve(today);
      return { from, to, name: said.replace(/^(?:for|on|in|over|at)\s+/i, "").toLowerCase() };
    }
  const month = new RegExp(`^(?:(?:for|in|during)\\s+)?${WHOLE_MONTH}$`, "i").exec(said);
  if (month) {
    const at = monthIndex(month[1]);
    const first = at === noon(today).getMonth() ? today : monthStart(today, at);
    return { from: first, to: monthEnd(first), name: "in " + MONTHS[at] };
  }
  const found = parseSpokenDate(said, today);
  if (!found || found.rest) return null;
  return { from: /^(?:by|before|until)\b/i.test(said) && found.date > today ? today : found.date, to: found.date };
}

/** How a date is read back. A bare weekday is only used within six days. */
export function sayDate(date: string, today: string): string {
  const d = noon(date);
  if (Number.isNaN(d.getTime())) return date;
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  if (date === addDays(today, -1)) return "yesterday";
  const name = DAYS[d.getDay()];
  const label = name[0].toUpperCase() + name.slice(1);
  if (date >= addDays(today, -6) && date <= addDays(today, 6)) return label;
  const written = d.getDate() + " " + MONTHS[d.getMonth()];
  // Keep the weekday across New Year: "Friday" is what the user said.
  return d.getFullYear() === noon(today).getFullYear()
    ? label + " " + written
    : label + " " + written + " " + d.getFullYear();
}
