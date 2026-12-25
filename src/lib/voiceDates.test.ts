import test from "node:test";
import assert from "node:assert/strict";
import { parseSpokenDate, passedThisYear, sayDate, spokenRange, takeRepeat, takeTime, untilAfter } from "./voiceDates.ts";

const WED = "2026-12-16";
const on = (today: string, table: Record<string, string | null>) => {
  for (const [said, date] of Object.entries(table))
    assert.equal(parseSpokenDate(said, today)?.date ?? null, date, `${said} (${today})`);
};

test("relative days", () => {
  on(WED, {
    today: "2026-12-16",
    tonight: "2026-12-16",
    "this evening": "2026-12-16",
    Tomorrow: "2026-12-17",
    "tomorrow morning": "2026-12-17",
    "the day after tomorrow": "2026-12-18",
    "day after tomorrow": "2026-12-18",
  });
});
test("a weekday is its next occurrence, never today", () => {
  on(WED, {
    friday: "2026-12-18",
    "this friday": "2026-12-18",
    "friday morning": "2026-12-18",
    wednesday: "2026-12-23",
    monday: "2026-12-21",
    tues: "2026-12-22",
    thurs: "2026-12-17",
    fri: "2026-12-18",
    sunday: "2026-12-20",
  });
});
test("next weekday is in the next Monday-based week", () => {
  on(WED, { "next friday": "2026-12-25", "next monday": "2026-12-21", "next sunday": "2026-12-27" });
  on("2026-12-18", { "next friday": "2026-12-25", friday: "2026-12-25" });
  on("2026-12-20", { "next friday": "2026-12-25", "next monday": "2026-12-21" });
});
test("weeks and months", () => {
  on(WED, {
    "next week": "2026-12-21",
    "end of the week": "2026-12-18",
    "this week": "2026-12-18",
    "the end of next week": "2026-12-25",
    "end of the month": "2026-12-31",
    "end of next month": "2027-01-31",
  });
  on("2026-12-14", { "next week": "2026-12-21" });
  for (const today of ["2026-12-18", "2026-12-19", "2026-12-20"]) on(today, { "this week": today });
});
test("lengths of time", () => {
  on(WED, {
    "in 3 days": "2026-12-19",
    "in three days": "2026-12-19",
    "in a week": "2026-12-23",
    "in two weeks": "2026-12-30",
    "in a month": "2027-01-16",
    "in twelve months": "2027-12-16",
    "10 days from now": "2026-12-26",
    "a week from now": "2026-12-23",
  });
  on("2027-01-31", { "in a month": "2027-02-28", "end of next month": "2027-02-28" });
});
test("calendar dates roll into the next year once past", () => {
  on(WED, {
    "january 5": "2027-01-05",
    "5th of january": "2027-01-05",
    "jan 5th": "2027-01-05",
    "the fifth of january": "2027-01-05",
    "january twenty-first": "2027-01-21",
    "december 16": "2026-12-16",
    "15 december": "2027-12-15",
    "friday january 8": "2027-01-08",
    "2 january 2028": "2028-01-02",
    "january 2, 2028": "2028-01-02",
    "2027-01-05": "2027-01-05",
    "2027-02-30": null,
    "february 30": null,
    "12/31": null,
  });
});
test("a day of the month needs its connector", () => {
  on(WED, {
    "pay rent on the 5th": "2027-01-05",
    "pay rent on the 16th": "2026-12-16",
    "pay rent on the 31st": "2026-12-31",
    "pay rent on the 5th at noon": "2027-01-05",
    "i live on the 5th floor": null,
    "the 5th item": null,
  });
  on("2027-02-01", { "on the 31st": "2027-03-31" });
});
test("leap days and clock changes keep the calendar date", () => {
  on("2028-02-28", { tomorrow: "2028-02-29", "in 2 days": "2028-03-01", "end of the month": "2028-02-29" });
  on(WED, { "february 29": "2028-02-29" });
  // US and EU changes, spring and autumn
  on("2026-03-07", { tomorrow: "2026-03-08", "in 2 days": "2026-03-09", "in a week": "2026-03-14" });
  on("2026-03-28", { tomorrow: "2026-03-29", monday: "2026-03-30" });
  on("2026-10-24", { tomorrow: "2026-10-25", "in 2 days": "2026-10-26" });
  on("2026-10-31", { "day after tomorrow": "2026-11-02", "next week": "2026-11-02" });
  on("2026-12-31", { tomorrow: "2027-01-01", friday: "2027-01-01", "in a month": "2027-01-31" });
});
test("Spanish", () => {
  on(WED, {
    hoy: "2026-12-16",
    mañana: "2026-12-17",
    "man\u0303ana": "2026-12-17",
    manana: "2026-12-17",
    "mañana por la mañana": "2026-12-17",
    "pasado mañana": "2026-12-18",
    lunes: "2026-12-21",
    "el miércoles": "2026-12-23",
    miercoles: "2026-12-23",
    sábado: "2026-12-19",
    sabado: "2026-12-19",
    domingo: "2026-12-20",
    "la próxima semana": "2026-12-21",
    "la semana que viene": "2026-12-21",
    "en 3 días": "2026-12-19",
    "en dos semanas": "2026-12-30",
    "a las 8 de la mañana": null,
  });
});
test("ordinary words and past or offset days are not dates", () => {
  on(WED, {
    "I may go": null,
    "it may be late": null,
    "we may first need help": null,
    "the 2nd may be wrong": null,
    "may 5": "2027-05-05",
    "the 5th of may": "2027-05-05",
    "she sat in the sun": null,
    "todayish mondays": null,
    "today's note": null,
    "last friday": null,
    "every monday": null,
    "after friday": null,
    "good friday": null,
    "buy milk": null,
    "": null,
  });
});
test("the last phrase wins and leaves tidy text", () => {
  assert.deepEqual(parseSpokenDate("send  the report by Friday.", WED), {
    date: "2026-12-18",
    phrase: "Friday",
    rest: "send the report",
  });
  assert.equal(parseSpokenDate("move today's call to monday or tomorrow", WED)?.phrase, "tomorrow");
  assert.equal(parseSpokenDate("Tomorrow, call Sam", WED)?.rest, "call Sam");
  assert.equal(parseSpokenDate("call Sam friday at 3pm", WED)?.rest, "call Sam at 3pm");
  assert.equal(parseSpokenDate("report due on friday", WED)?.rest, "report");
  assert.equal(parseSpokenDate("tomorrow", WED)?.rest, "");
});
test("dates are read back relative to today", () => {
  for (const [date, said] of [
    [WED, "today"],
    ["2026-12-17", "tomorrow"],
    ["2026-12-15", "yesterday"],
    ["2026-12-18", "Friday"],
    ["2026-12-14", "Monday"],
    ["2026-12-23", "Wednesday 23 December"],
    ["2027-01-02", "Saturday 2 January 2027"],
    ["nonsense", "nonsense"],
  ])
    assert.equal(sayDate(date, WED), said);
  assert.equal(sayDate("2026-01-02", "2026-01-20"), "Friday 2 January");
});
test("more ways to say a day", () => {
  on(WED, { "end of day": WED, "this weekend": "2026-12-19", "in a couple of days": "2026-12-18", "in a few days": "2026-12-19" });
  on("2026-12-19", { "this weekend": "2026-12-19" });
});
test("a time of day is lifted out", () => {
  for (const [said, rest] of [
    ["call Sam at 5 pm", "call Sam"],
    ["at five o'clock call Sam", "call Sam"],
    ["leave at quarter past five", "leave"],
    ["leave at 17:30 tomorrow", "leave tomorrow"],
    ["in an hour and a half call Sam", "call Sam"],
    ["leave by midnight", "leave"],
    ["salir a las 5 de la tarde", "salir"],
  ])
    assert.deepEqual(takeTime(said, WED), { rest, date: WED }, said);
  assert.equal(takeTime("call Sam in the morning", WED)?.date, "2026-12-17");
  for (const said of ["look at five houses", "buy 5 apples", "the 5 pm show", "run for 20 minutes", "call 555 1234", "in two days", ""])
    assert.equal(takeTime(said, WED), null, said);
});
test("a repeat is lifted out with its first day", () => {
  for (const [said, date] of [
    ["every Monday water plants", "2026-12-21"],
    ["water plants every Monday and Thursday", "2026-12-17"],
    ["water plants on Mondays", "2026-12-21"],
    ["water plants every day", WED],
    ["water plants weekly", WED],
    ["water plants cada lunes", "2026-12-21"],
  ])
    assert.deepEqual([takeRepeat(said, WED)?.rest, takeRepeat(said, WED)?.date], ["water plants", date], said);
  assert.equal(takeRepeat("send the daily report", WED), null);
  assert.equal(takeRepeat("review every invoice", WED), null);
});
test("a question's days", () => {
  assert.deepEqual(spokenRange("friday", WED), { from: "2026-12-18", to: "2026-12-18" });
  assert.deepEqual(spokenRange("by friday", WED), { from: WED, to: "2026-12-18" });
  assert.deepEqual(spokenRange("next week", WED), { from: "2026-12-21", to: "2026-12-27", name: "next week" });
  assert.deepEqual(spokenRange("this weekend", WED), { from: "2026-12-19", to: "2026-12-20", name: "this weekend" });
  assert.deepEqual(spokenRange("next weekend", WED), { from: "2026-12-26", to: "2026-12-27", name: "next weekend" });
  assert.equal(spokenRange("the party on friday", WED), null);
});
test("near misses of a weekday", () => {
  on(WED, { mundy: "2026-12-21", "on Mundy": "2026-12-21", "next wensday": "2026-12-23", "by fryday": "2026-12-18", freity: null, "talk to Mundy": null });
});
test("whole months and numeric dates", () => {
  on(WED, {
    "in January": "2027-01-01",
    "by march": "2027-03-01",
    "until May": "2027-05-01",
    "in January 2028": "2028-01-01",
    // The running month is not a year away.
    "in December": "2026-12-31",
    "in next December": "2027-12-01",
    "next month": "2027-01-01",
    "on 12/20": "2026-12-20",
    "by 1/5": "2027-01-05",
    "on 20/12": "2026-12-20",
    "due 12/20/27": "2027-12-20",
    "on 2/30": null,
    "on 13/45": null,
    "until 1/2 full": null,
    "talk to april": null,
    "march to the hill": null,
    "over the next month": null,
  });
  assert.deepEqual(spokenRange("in January", WED), { from: "2027-01-01", to: "2027-01-31", name: "in January" });
  assert.deepEqual(spokenRange("december", WED), { from: WED, to: "2026-12-31", name: "in December" });
});
test("days counted from another day", () => {
  on(WED, {
    "next weekend": "2026-12-26",
    "the weekend after next": "2027-01-02",
    "the week after next": "2026-12-28",
    "until the weekend": "2026-12-19",
    "in a fortnight": "2026-12-30",
    "a fortnight from now": "2026-12-30",
    "in two weeks' time": "2026-12-30",
    "in a week’s time": "2026-12-23",
    "in twenty days": "2027-01-05",
    "in thirty days": "2027-01-15",
    "in a year": "2027-12-16",
    "a week from friday": "2026-12-25",
    "two weeks from monday": "2027-01-04",
    "a week from tomorrow": "2026-12-24",
    "a week on friday": "2026-12-25",
    "friday week": "2026-12-25",
    "tomorrow week": "2026-12-24",
    "friday next": "2026-12-25",
    "friday next week": "2026-12-25",
    "late next week": "2026-12-25",
    "the coming friday": "2026-12-18",
    "on sat": "2026-12-19",
  });
  on("2026-12-19", { "next weekend": "2026-12-26", "this weekend": "2026-12-19" });
});
test("holidays, and days of a month", () => {
  on(WED, {
    "on Christmas": "2026-12-25",
    "before Christmas": "2026-12-25",
    "Christmas Day": "2026-12-25",
    "Christmas Eve": "2026-12-24",
    "New Year's Eve": "2026-12-31",
    "New Year’s Day": "2027-01-01",
    "the first monday of january": "2027-01-04",
    "the last friday of january": "2027-01-29",
    "the last friday of the month": "2026-12-25",
    "the first monday of the month": "2027-01-04",
    "the second tuesday of next month": "2027-01-12",
    "the first friday of march 2028": "2028-03-03",
    "the 3rd of next month": "2027-01-03",
    "the 5th of the month": "2027-01-05",
    "the end of january": "2027-01-31",
    "the last day of the month": "2026-12-31",
    "the 32nd of january": null,
    "on the 32nd": null,
    "buy christmas presents": null,
    "after christmas": null,
    "the day before christmas": null,
  });
  on("2026-12-26", { "on Christmas": "2027-12-25" });
});

test("until after a day is the day that follows it", () => {
  for (const [said, expected] of Object.entries({
    "the rent till after Christmas": "the rent until 2026-12-26", "until after Friday": "until 2026-12-19", "it to after the weekend": "it until 2026-12-21", "until after the 5th": "until 2027-01-06", "until after New Year's Day.": "until 2027-01-02",
    // No single day to follow, or none that can be read.
    "until after next week": "until after next week", "until after Easter": "until after Easter", "until after January": "until after January", "until after the holidays": "until after the holidays", "call Bob after Christmas": "call Bob after Christmas",
  }))
    assert.equal(untilAfter(said, WED), expected, said);
});

test("a weekday and a day of the month must agree", () => {
  on(WED, {
    "friday the 18th": "2026-12-18", "friday the 19th": null, "on friday, the 19th": null, "saturday december 19": "2026-12-19", "friday december 19": null, "friday the nineteenth": null, "friday 18 december": "2026-12-18", "friday 19 december": null,
    // Last week's Friday; next year the 11th is a Saturday.
    "friday december 11": null,
  });
});
test("a day that has just gone by is next year's, and known to be", () => {
  const passed = (said: string) => passedThisYear(parseSpokenDate(said, WED)!, WED);
  for (const said of ["on 12/15", "by 1/5", "december 15", "15 december", "december 1st"]) assert.equal(passed(said), true, said);
  for (const said of ["on 12/20", "january 5", "on 12/15/27", "december 15 2027", "tomorrow", "in January", "next year's day in 3 weeks"]) assert.equal(parseSpokenDate(said, WED) ? passed(said) : false, false, said);
});
