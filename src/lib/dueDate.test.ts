import test from "node:test";
import assert from "node:assert/strict";
import { dueEdit, dueLabel, isDay, isLate, setDue, taskDays, typingDue, typingDueStart } from "./dueDate.ts";

const now = new Date(2026, 11, 21);
const uk = { locale: "en-GB", now };

test("a line's days are read the way the briefing reads them", () => {
  assert.deepEqual(taskDays("Call mum @due(2026-12-22)"), { wordsEnd: 8, markersAt: 8, due: "2026-12-22", completed: null });
  assert.deepEqual(taskDays("Call mum @due(2026-12-22) @completed(2026-12-23)"), { wordsEnd: 8, markersAt: 8, due: "2026-12-22", completed: "2026-12-23" });
  assert.deepEqual(taskDays("Send the draft @completed(2026-12-14)"), { wordsEnd: 14, markersAt: 14, due: null, completed: "2026-12-14" });
  assert.deepEqual(taskDays("Call mum"), { wordsEnd: 8, markersAt: 8, due: null, completed: null });
  // Space after the marker is the line's own; the marker is still last.
  assert.equal(taskDays("Call mum  @due(2026-12-22) ").due, "2026-12-22");
  assert.equal(taskDays("Call mum  @due(2026-12-22) ").wordsEnd, 8);
});

test("a space typed after the words is theirs, not the marker's", () => {
  // "Call mum" then a space, the next word still to come: the marker keeps
  // the one space it needs and the caret stays after the one just typed.
  assert.deepEqual(taskDays("Call mum  @due(2026-12-22)"), { wordsEnd: 8, markersAt: 9, due: "2026-12-22", completed: null });
  assert.deepEqual(taskDays("Call mum   @completed(2026-12-23)"), { wordsEnd: 8, markersAt: 10, due: null, completed: "2026-12-23" });
  assert.deepEqual(taskDays("Call mum  @due(2026-12-22)  @completed(2026-12-23)"), { wordsEnd: 8, markersAt: 9, due: "2026-12-22", completed: "2026-12-23" });
  assert.deepEqual(taskDays(" @due(2026-12-22)"), { wordsEnd: 0, markersAt: 0, due: "2026-12-22", completed: null });
  // Choosing a day tidies it: one space, wherever the words end.
  assert.equal(setDue("Call mum  @due(2026-12-22)", "2026-12-24"), "Call mum @due(2026-12-24)");
});

test("only a marker that ends the line, after a space, is one", () => {
  for (const line of [
    "Call @due(2026-12-22) mum",
    "mail me@due(2026-12-22)",
    "@due(2026-12-22)",
    "write to me@due.example",
    "Call mum @due(2026-12-22).",
    "Call mum @due(tomorrow)",
    "Call mum @due(2026-12-2)",
    "Call mum @due(2026-12-22",
  ]) {
    assert.deepEqual(taskDays(line), { wordsEnd: line.length, markersAt: line.length, due: null, completed: null }, line);
  }
  // A finished day that is not last hides nothing, and the due before it is not last either.
  assert.equal(taskDays("Call mum @completed(2026-12-23) @due(2026-12-22)").completed, null);
  assert.equal(taskDays("Call mum @completed(2026-12-23) @due(2026-12-22)").due, "2026-12-22");
});

test("a day that does not exist is not a day", () => {
  assert.equal(isDay("2026-12-22"), true);
  assert.equal(isDay("2028-02-29"), true);
  for (const bad of ["2026-02-31", "2026-02-29", "2026-13-01", "2026-00-10", "2026-12-00", "2026-1-5", "22-12-2026", "", "2026-12-22T08:00"]) {
    assert.equal(isDay(bad), false, bad);
  }
  assert.equal(taskDays("Call mum @due(2026-02-31)").due, null);
  assert.equal(taskDays("Call mum @due(2026-12-22) @completed(2026-02-31)").completed, null);
  // Asked to set one, the line is left as it was.
  assert.equal(setDue("Call mum", "2026-02-31"), "Call mum");
  assert.equal(setDue("Call mum @due(2026-12-22)", "2026-02-31"), "Call mum @due(2026-12-22)");
  assert.equal(setDue("Call mum", "tomorrow"), "Call mum");
});

test("set on a line without one", () => {
  assert.equal(setDue("Call mum", "2026-12-22"), "Call mum @due(2026-12-22)");
  assert.equal(setDue("Call mum  ", "2026-12-22"), "Call mum @due(2026-12-22)");
  assert.equal(setDue("", "2026-12-22"), " @due(2026-12-22)");
  assert.equal(setDue("Reply [Gmail](https://mail.example/t/1)", "2026-12-22"), "Reply [Gmail](https://mail.example/t/1) @due(2026-12-22)");
});

test("replace", () => {
  assert.equal(setDue("Call mum @due(2026-12-22)", "2026-12-24"), "Call mum @due(2026-12-24)");
  assert.equal(setDue("Call mum @due(2026-12-22) ", "2026-12-24"), "Call mum @due(2026-12-24)");
  assert.equal(setDue("Call mum @due(2026-12-22)", "2026-12-22"), "Call mum @due(2026-12-22)");
  // A marker naming no real day is still a marker, and is replaced.
  assert.equal(setDue("Call mum @due(2026-02-31)", "2026-12-24"), "Call mum @due(2026-12-24)");
});

test("remove", () => {
  assert.equal(setDue("Call mum @due(2026-12-22)", null), "Call mum");
  assert.equal(setDue("Call mum @due(2026-12-22) @completed(2026-12-23)", null), "Call mum @completed(2026-12-23)");
  assert.equal(setDue("Call @due(2026-12-22) mum", null), "Call mum");
  assert.equal(setDue("@due(2026-12-22) Call mum", null), "Call mum");
  assert.equal(setDue("Call mum @due", null), "Call mum");
  // Nothing to remove: not a character moves, trailing space included.
  assert.equal(setDue("Call mum ", null), "Call mum ");
  assert.deepEqual(dueEdit("Call mum ", null), { remove: [], insert: null });
});

test("a marker in the middle is moved to the end", () => {
  assert.equal(setDue("Call @due(2026-12-22) mum", "2026-12-24"), "Call mum @due(2026-12-24)");
  assert.equal(setDue("@due(2026-12-22) Call mum", "2026-12-24"), "Call mum @due(2026-12-24)");
  assert.equal(setDue("Call @due(2026-12-22) mum @due(2026-12-23)", "2026-12-24"), "Call mum @due(2026-12-24)");
  assert.equal(setDue("Call @due(2026-12-22) mum @completed(2026-12-23)", "2026-12-24"), "Call mum @due(2026-12-24) @completed(2026-12-23)");
});

test("half-written forms are completed, not doubled", () => {
  for (const half of ["@due", "@due(", "@due(2026", "@due(2026-12", "@due(2026-12-2", "@due(2026-12-22", "@due()", "@due(2026-12-22)"]) {
    assert.equal(setDue(`Call mum ${half}`, "2026-12-22"), "Call mum @due(2026-12-22)", half);
    assert.equal(setDue(`Call ${half} mum`, "2026-12-22"), "Call mum @due(2026-12-22)", half);
    assert.equal(setDue(half, "2026-12-22"), " @due(2026-12-22)", half);
  }
});

test("@completed stays last", () => {
  assert.equal(setDue("Call mum @completed(2026-12-23)", "2026-12-22"), "Call mum @due(2026-12-22) @completed(2026-12-23)");
  assert.equal(setDue("Call mum @due(2026-12-20) @completed(2026-12-23)", "2026-12-22"), "Call mum @due(2026-12-22) @completed(2026-12-23)");
  assert.equal(setDue("Call mum @due @completed(2026-12-23)", "2026-12-22"), "Call mum @due(2026-12-22) @completed(2026-12-23)");
  const days = taskDays(setDue("Call mum @completed(2026-12-23)", "2026-12-22"));
  assert.deepEqual(days, { wordsEnd: 8, markersAt: 8, due: "2026-12-22", completed: "2026-12-23" });
});

test("what is not a marker is left alone", () => {
  assert.equal(setDue("write to me@due.example", "2026-12-22"), "write to me@due.example @due(2026-12-22)");
  assert.equal(setDue("write to me@due.example", null), "write to me@due.example");
  assert.equal(setDue("mail me@due(2026-12-20) today", "2026-12-22"), "mail me@due(2026-12-20) today @due(2026-12-22)");
  assert.equal(setDue("ask @duet and @dueling", "2026-12-22"), "ask @duet and @dueling @due(2026-12-22)");
  assert.equal(setDue("ask @due.example", null), "ask @due.example");
  assert.equal(setDue("Call mum @due(tomorrow)", "2026-12-22"), "Call mum @due(tomorrow) @due(2026-12-22)");
});

test("an edit is in the line's own offsets", () => {
  assert.deepEqual(dueEdit("Call mum", "2026-12-22"), { remove: [], insert: { at: 8, text: " @due(2026-12-22)" } });
  assert.deepEqual(dueEdit("Call mum @due(2026-12-22)", "2026-12-24"), { remove: [[8, 25]], insert: { at: 25, text: " @due(2026-12-24)" } });
  assert.deepEqual(dueEdit("Call @due mum  @completed(2026-12-23)", "2026-12-24"), { remove: [[4, 9]], insert: { at: 13, text: " @due(2026-12-24)" } });
  assert.deepEqual(dueEdit("Call mum @due(2026-12-22) ", null), { remove: [[8, 26]], insert: null });
});

test("what is being typed at the caret", () => {
  for (const yes of ["@due", "Call mum @due", "Call mum @due(", "Call mum @due(2026-12", "Call mum\u00a0@due"]) assert.equal(typingDue(yes), true, yes);
  for (const no of ["", "@du", "Call mum @duet", "me@due", "Call mum @due ", "Call mum @due(2026-12-22)", "Call mum @due(x"]) assert.equal(typingDue(no), false, no);
  // Where it starts: the `@`, not the space before it.
  assert.equal(typingDueStart("@due"), 0);
  assert.equal(typingDueStart("Call mum @due"), 9);
  assert.equal(typingDueStart("Call mum  @due(2026-12"), 10);
  assert.equal(typingDueStart("me@due"), -1);
  assert.equal(typingDueStart("Call mum"), -1);
});

test("a chip says the day the way a person would", () => {
  assert.equal(dueLabel("2026-12-21", uk), "Today");
  assert.equal(dueLabel("2026-12-22", uk), "Tomorrow");
  assert.equal(dueLabel("2026-12-20", uk), "Yesterday");
  assert.equal(dueLabel("2026-12-24", uk), "24 Dec");
  assert.equal(dueLabel("2026-12-24", { locale: "en-US", now }), "Dec 24");
  assert.equal(dueLabel("2027-01-05", uk), "5 Jan 2027");
  // The year turns between today and tomorrow.
  assert.equal(dueLabel("2027-01-01", { locale: "en-GB", now: new Date(2026, 11, 31) }), "Tomorrow");
});

test("late is before today", () => {
  assert.equal(isLate("2026-12-20", now), true);
  assert.equal(isLate("2026-12-21", now), false);
  assert.equal(isLate("2026-12-22", now), false);
  assert.equal(isLate("2025-12-31", now), true);
});
