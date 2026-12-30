import test from "node:test";
import assert from "node:assert/strict";
import {
  isoDay, parseDay, addDays, addMonths, monthOf, daysInMonth, sameDayIn, weekStart, monthGrid, gridSpan, moveDay,
  byDate, groupKey, groupDay, legend, withoutGroups, monthSummary, summaryText, showingOf,
  CELL, linesThatFit, cellOrder, cellFit, rangeEdges,
  titleDay, cellName, listName, whyText, groupColor, COLLECTION_HUES,
} from "./vaultCalendar.ts";

type Item = Parameters<typeof groupDay>[0][number];

const item = (path: string, extra: Partial<Item> = {}): Item => ({
  path,
  title: extra.title ?? path.split("/").pop()!.replace(/\.md$/, ""),
  group: extra.group ?? "Notes",
  collection: extra.collection ?? null,
  kind: extra.kind ?? "note",
  labels: extra.labels ?? ["Created"],
  start: extra.start ?? null,
  end: extra.end ?? null,
});

const journal = item("notes/journal/2026-12-27.md", { group: "Journal", kind: "journal", labels: ["Journal"] });
const garage = item("collections/apartment/garage-door-stuck.md", {
  title: "Garage door stuck at about 70% height", group: "Apartment Issues", collection: "apartment", kind: "row", labels: ["Logged", "Found on"],
});
const muscle = item("collections/muscle/row-my69sjzj.md", {
  title: "2026-12-27", group: "Muscle Tracker", collection: "muscle", kind: "row", labels: ["Logged", "Date"],
});
const loose = item("notes/ideas.md", { title: "Ideas" });
const task = item("notes/errands.md", { title: "Call the landlord", group: "Tasks", kind: "task", labels: ["Due"] });
const trip = item("collections/trips/lisbon.md", {
  title: "Lisbon", group: "Trips", collection: "trips", kind: "row", labels: ["Dates"], start: "2026-12-26", end: "2027-01-02",
});

const opts = { locale: "en-GB", now: new Date(2026, 11, 27) };

// ── Days and months ──────────────────────────────────────────────────────────

test("a day reads and writes as local YYYY-MM-DD", () => {
  assert.equal(isoDay(new Date(2026, 11, 27)), "2026-12-27");
  assert.equal(isoDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(isoDay(parseDay("2026-12-27")!), "2026-12-27");
});

test("only a real day parses", () => {
  assert.equal(parseDay("2026-02-31"), null);
  assert.equal(parseDay("2026-13-01"), null);
  assert.equal(parseDay("2026-12-27T08:00"), null);
  assert.equal(parseDay("27 Dec"), null);
});

test("days add across months, years and a leap day", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-01-01", -1), "2026-12-31");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2026-12-27", 0), "2026-12-27");
});

test("days add across a clock change without slipping", () => {
  // Late March and late October move the clock in much of the world.
  assert.equal(addDays("2026-03-28", 2), "2026-03-30");
  assert.equal(addDays("2026-10-24", 2), "2026-10-26");
  assert.equal(addDays("2026-11-02", -2), "2026-10-31");
});

test("months add across the year", () => {
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2027-01", -1), "2026-12");
  assert.equal(addMonths("2026-06", 18), "2027-12");
  assert.equal(monthOf("2026-12-27"), "2026-12");
});

test("a month knows its length", () => {
  assert.equal(daysInMonth("2026-02"), 28);
  assert.equal(daysInMonth("2028-02"), 29);
  assert.equal(daysInMonth("2026-12"), 31);
  assert.equal(daysInMonth("nonsense"), 0);
});

test("the same day of a shorter month is its last day", () => {
  assert.equal(sameDayIn("2026-02", "2026-01-31"), "2026-02-28");
  assert.equal(sameDayIn("2027-01", "2026-12-27"), "2027-01-27");
  assert.equal(sameDayIn("2026-04", "2026-03-31"), "2026-04-30");
});

test("a week starts on Monday", () => {
  assert.equal(weekStart("2026-12-27"), "2026-12-21"); // a Sunday
  assert.equal(weekStart("2026-12-21"), "2026-12-21"); // a Monday
  assert.equal(weekStart("2027-01-01"), "2026-12-28"); // a Friday
});

test("a month's grid is every week that touches it, Monday first", () => {
  const dec = monthGrid("2026-12"); // 1 Dec 2026 is a Tuesday, 31 Dec a Thursday
  assert.equal(dec.length, 5);
  assert.ok(dec.every((week) => week.length === 7));
  assert.deepEqual(dec[0][0], { date: "2026-11-30", day: 30, inMonth: false });
  assert.deepEqual(dec[0][1], { date: "2026-12-01", day: 1, inMonth: true });
  assert.deepEqual(dec[4][6], { date: "2027-01-03", day: 3, inMonth: false });
  assert.deepEqual(gridSpan(dec), { from: "2026-11-30", to: "2027-01-03" });
});

test("a grid has four, five or six weeks as the month needs", () => {
  assert.equal(monthGrid("2027-02").length, 4); // 1 Feb 2027 is a Monday, 28 days
  assert.equal(monthGrid("2026-12").length, 5);
  assert.equal(monthGrid("2026-08").length, 6); // 1 Aug 2026 is a Saturday, 31 days
  const feb = monthGrid("2027-02");
  assert.ok(feb.flat().every((d) => d.inMonth));
  assert.equal(monthGrid("nonsense").length, 0);
  assert.equal(gridSpan([]), null);
});

test("every grid's days run on without a gap and stay inside what the host reads at once", () => {
  for (let i = 0; i < 36; i++) {
    const month = addMonths("2026-01", i);
    const days = monthGrid(month).flat();
    for (let d = 1; d < days.length; d++) assert.equal(days[d].date, addDays(days[d - 1].date, 1), month);
    assert.equal(days.filter((d) => d.inMonth).length, daysInMonth(month), month);
    assert.ok(days.length <= 42, month);
  }
});

test("keys move the chosen day", () => {
  assert.equal(moveDay("2026-12-27", "ArrowLeft"), "2026-12-26");
  assert.equal(moveDay("2026-12-27", "ArrowRight"), "2026-12-28");
  assert.equal(moveDay("2026-12-27", "ArrowUp"), "2026-12-20");
  assert.equal(moveDay("2026-12-27", "ArrowDown"), "2027-01-03");
  assert.equal(moveDay("2026-12-27", "h"), "2026-12-26");
  assert.equal(moveDay("2026-12-27", "j"), "2027-01-03");
  assert.equal(moveDay("2026-12-27", "k"), "2026-12-20");
  assert.equal(moveDay("2026-12-27", "l"), "2026-12-28");
  assert.equal(moveDay("2026-12-24", "Home"), "2026-12-21");
  assert.equal(moveDay("2026-12-24", "End"), "2026-12-27");
  assert.equal(moveDay("2027-01-31", "PageDown"), "2027-02-28");
  assert.equal(moveDay("2026-12-27", "PageUp"), "2026-11-27");
  assert.equal(moveDay("2026-12-27", "Enter"), null);
  assert.equal(moveDay("2026-12-27", "a"), null);
});

// ── What is on a day ─────────────────────────────────────────────────────────

test("a day's things are grouped by what they are filed under, in the host's order", () => {
  const second = item("collections/apartment/leak.md", { title: "Leak under the sink", group: "Apartment Issues", collection: "apartment", kind: "row", labels: ["Logged"] });
  const groups = groupDay([journal, garage, second, muscle, loose, task]);
  assert.deepEqual(groups.map((g) => g.group), ["Journal", "Apartment Issues", "Muscle Tracker", "Notes", "Tasks"]);
  assert.deepEqual(groups[1].items, [garage, second]);
  assert.equal(groups[1].collection, "apartment");
  assert.equal(groups[4].kind, "task");
  assert.deepEqual(groupDay([]), []);
});

test("two collections with one title stay two groups, and the journal is one", () => {
  const a = item("collections/a/x.md", { group: "Log", collection: "a", kind: "row" });
  const b = item("collections/b/y.md", { group: "Log", collection: "b", kind: "row" });
  assert.equal(groupDay([a, b]).length, 2);
  assert.notEqual(groupKey(a), groupKey(b));
  // A journal kept inside a collection is still the journal.
  const filed = item("collections/days/journal/2026-12-27.md", { group: "Journal", collection: "days", kind: "journal" });
  assert.equal(groupKey(filed), groupKey(journal));
  // A loose note is not a task, even under a group of the same name.
  assert.notEqual(groupKey(loose), groupKey({ ...loose, kind: "task" }));
});

const days = [
  { date: "2026-11-30", items: [loose] },
  { date: "2026-12-26", items: [trip] },
  { date: "2026-12-27", items: [journal, garage, muscle, trip, task] },
  { date: "2026-12-28", items: [trip] },
  { date: "2027-01-02", items: [trip] },
];

test("days are looked up by date", () => {
  const map = byDate(days);
  assert.equal(map.get("2026-12-27")?.length, 5);
  assert.equal(map.get("2026-12-25"), undefined);
});

test("the legend lists each group once, a thing on several days counted once", () => {
  const groups = legend(days);
  assert.deepEqual(groups.map((g) => [g.group, g.count]), [
    ["Journal", 1], ["Apartment Issues", 1], ["Muscle Tracker", 1], ["Trips", 1], ["Notes", 1], ["Tasks", 1],
  ]);
  assert.equal(groups[3].key, "collection:trips");
  assert.deepEqual(legend([]), []);
});

test("hiding a group takes its things out and drops a day left empty", () => {
  const shown = withoutGroups(days, new Set(["collection:trips"]));
  assert.deepEqual(shown.map((d) => d.date), ["2026-11-30", "2026-12-27"]);
  assert.equal(shown[1].items.length, 4);
  assert.equal(withoutGroups(days, new Set()), days);
});

test("a month's summary counts its own days and each thing once", () => {
  assert.deepEqual(monthSummary(days, "2026-12"), { things: 5, days: 3 });
  assert.deepEqual(monthSummary(days, "2027-01"), { things: 1, days: 1 });
  assert.deepEqual(monthSummary(days, "2026-10"), { things: 0, days: 0 });
  assert.equal(summaryText({ things: 5, days: 3 }), "5 things on 3 days");
  assert.equal(summaryText({ things: 1, days: 1 }), "1 thing on 1 day");
});

test("a long group shows its first five until asked", () => {
  // Up to one over the fold, the whole group: asking for one more takes the room of showing it.
  for (let count = 0; count <= 6; count += 1) assert.equal(showingOf(count, false), count);
  assert.equal(showingOf(7, false), 5);
  assert.equal(showingOf(40, false), 5);
  assert.equal(showingOf(40, true), 40);
});

// ── A cell ───────────────────────────────────────────────────────────────────

test("a cell has room for whole lines only, and never less than its smallest height gives", () => {
  const min = Math.floor((CELL.minHeight - CELL.head - CELL.foot) / CELL.line);
  assert.equal(linesThatFit(0), min);
  assert.equal(linesThatFit(CELL.minHeight), min);
  assert.equal(linesThatFit(CELL.head + CELL.foot + CELL.line * 6), 6);
  assert.equal(linesThatFit(CELL.head + CELL.foot + CELL.line * 6 + CELL.line - 1), 6);
  assert.ok(min >= 2, "the smallest cell still names one thing above +N more");
});

test("a cell shows everything that fits, else leaves its last line for the count", () => {
  const five = [journal, garage, muscle, loose, task];
  assert.deepEqual(cellFit(five, 5), { shown: five, more: 0 });
  assert.deepEqual(cellFit(five, 8), { shown: five, more: 0 });
  assert.deepEqual(cellFit(five, 3), { shown: [journal, garage], more: 3 });
  assert.deepEqual(cellFit(five, 1), { shown: [], more: 5 });
  assert.deepEqual(cellFit(five, 0), { shown: [], more: 5 });
  assert.deepEqual(cellFit([], 3), { shown: [], more: 0 });
});

test("a cell lists ranges first, the earliest then the longest", () => {
  const short = item("collections/trips/porto.md", { title: "Porto", group: "Trips", collection: "trips", kind: "row", start: "2026-12-26", end: "2026-12-28" });
  const later = item("collections/trips/faro.md", { title: "Faro", group: "Trips", collection: "trips", kind: "row", start: "2026-12-27", end: "2027-01-09" });
  assert.deepEqual(cellOrder([journal, garage, later, short, trip, task]).map((i) => i.title), [
    "Lisbon", "Porto", "Faro", journal.title, garage.title, task.title,
  ]);
  const input = [journal, trip];
  cellOrder(input);
  assert.deepEqual(input, [journal, trip], "the host's list is left as it came");
});

test("a range knows whether it runs in from before and on past a day", () => {
  assert.deepEqual(rangeEdges(trip, "2026-12-26"), { before: false, after: true });
  assert.deepEqual(rangeEdges(trip, "2026-12-30"), { before: true, after: true });
  assert.deepEqual(rangeEdges(trip, "2027-01-02"), { before: true, after: false });
  assert.equal(rangeEdges(garage, "2026-12-27"), null);
});

// ── What a thing is called ───────────────────────────────────────────────────

test("only a title that is nothing but a date names a day", () => {
  assert.equal(titleDay("2026-12-27"), "2026-12-27");
  assert.equal(titleDay(" 2026-12-27 "), "2026-12-27");
  assert.equal(titleDay("2026-12-27 measurements"), null);
  assert.equal(titleDay("2026-02-31"), null);
  assert.equal(titleDay("Garage door"), null);
});

test("in a cell, a row titled for its own day goes by what it is filed under", () => {
  assert.equal(cellName(muscle, "2026-12-27", opts), "Muscle Tracker");
  assert.equal(cellName(journal, "2026-12-27", opts), "Journal");
  assert.equal(cellName(garage, "2026-12-27", opts), "Garage door stuck at about 70% height");
  // Logged on the 28th for the day before: the cell says which day it is for.
  assert.equal(cellName(muscle, "2026-12-28", opts), "Muscle Tracker · 27 Dec");
});

test("in the day's list, under its heading, a row titled for a day says so in words", () => {
  assert.equal(listName(muscle, "2026-12-27", opts), "This day's entry");
  assert.equal(listName(journal, "2026-12-27", opts), "This day's note");
  assert.equal(listName(muscle, "2026-12-28", opts), "Entry for 27 Dec");
  assert.equal(listName(journal, "2027-01-03", opts), "Note for 27 Dec");
  assert.equal(listName(garage, "2026-12-27", opts), garage.title);
  assert.equal(listName(task, "2026-12-27", opts), "Call the landlord");
});

test("why a thing is on its day is its labels, and for a range the days it runs", () => {
  assert.equal(whyText(garage, opts), "Logged · Found on");
  assert.equal(whyText(journal, opts), "Journal");
  assert.equal(whyText(trip, opts), "Dates · 26 Dec → 2 Jan 2027");
});

// ── A group's colour ─────────────────────────────────────────────────────────

test("the journal, loose notes and tasks have colours of their own", () => {
  assert.equal(groupColor(journal, []), "var(--accent)");
  assert.equal(groupColor(loose, []), "var(--chart-10)");
  assert.equal(groupColor(task, []), "var(--chart-2)");
});

test("collections take different hues by their place in the vault, and keep them", () => {
  const names = ["apartment", "muscle", "trips"];
  const colors = [garage, muscle, trip].map((i) => groupColor(i, names));
  assert.equal(new Set(colors).size, 3);
  assert.deepEqual(colors, [0, 1, 2].map((n) => `var(--chart-${COLLECTION_HUES[n]})`));
  // Reserved for the journal, tasks, loose notes and "something is wrong".
  for (const reserved of [1, 2, 4, 10]) assert.ok(!(COLLECTION_HUES as readonly number[]).includes(reserved));
  // More collections than hues: they go round again rather than fail.
  const many = Array.from({ length: COLLECTION_HUES.length + 1 }, (_, i) => `c${String(i).padStart(2, "0")}`);
  assert.equal(groupColor({ kind: "row", collection: many[COLLECTION_HUES.length], group: "X" }, many), groupColor({ kind: "row", collection: many[0], group: "X" }, many));
  // A collection the list has not heard of still gets a hue, the same each time.
  const unknown = groupColor({ kind: "row", collection: "new-one", group: "New" }, names);
  assert.match(unknown, /^var\(--chart-\d+\)$/);
  assert.equal(unknown, groupColor({ kind: "row", collection: "new-one", group: "New" }, names));
});
