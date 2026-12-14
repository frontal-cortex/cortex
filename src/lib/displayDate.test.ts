import test from "node:test";
import assert from "node:assert/strict";
import { formatDate, formatDateRange, formatDayMonth, formatMonth, friendlyDate, friendlyDateValue, parseIsoDate } from "./displayDate.ts";

const now = new Date(2026, 11, 14);
const uk = { locale: "en-GB", now };
const us = { locale: "en-US", now };

test("one order per locale, in every style", () => {
  const d = new Date(2026, 11, 14);
  assert.equal(formatDate(d, "short", uk), "14 Dec");
  assert.equal(formatDate(d, "short", us), "Dec 14");
  assert.equal(formatDate(d, "long", uk), "Monday 14 December");
  assert.equal(formatDate(d, "long", us), "Monday, December 14");
  assert.equal(formatDate(d, "numeric", uk), "14/12/2026");
  assert.equal(formatDate(d, "numeric", us), "12/14/2026");
});

test("the year shows only when it is another one", () => {
  assert.equal(formatDate(new Date(2025, 11, 31), "short", uk), "31 Dec 2025");
  assert.equal(formatDate(new Date(2027, 2, 1), "short", us), "Mar 1, 2027");
  assert.equal(formatMonth(new Date(2026, 6, 1), "short", uk), "Jul 2026");
});

test("a stored date reads as a day and a month", () => {
  assert.equal(friendlyDate("2026-09-16", uk), "16 Sept");
  assert.equal(friendlyDate("2026-01-05", us), "Jan 5");
  assert.equal(friendlyDate("2026-09-16T08:30:00", uk), "16 Sept, 8:30");
  assert.equal(friendlyDate("next week", uk), "next week");
  assert.equal(friendlyDate("2026-13-01", uk), "2026-13-01");
  assert.equal(friendlyDate("2026-02-31", uk), "2026-02-31");
  assert.equal(parseIsoDate("2026-02-28")?.getDate(), 28);
});

test("ranges and non-dates", () => {
  assert.equal(friendlyDateValue({ start: "2026-09-14", end: "2026-09-21" }, uk), "14 Sept → 21 Sept");
  assert.equal(friendlyDateValue({ start: "2026-09-14" }, uk), "14 Sept");
  assert.equal(friendlyDateValue("2026-09-14", us), "Sep 14");
  assert.equal(friendlyDateValue("Groceries"), null);
  assert.equal(friendlyDateValue(12), null);
});

test("a week reads as one run of days", () => {
  // ICU spaces the dash with thin spaces; compare the words.
  const plain = (s: string) => s.replace(/\s/g, " ");
  assert.equal(plain(formatDateRange(new Date(2026, 11, 7), new Date(2026, 11, 13), uk)), "7 – 13 Dec 2026");
  assert.equal(plain(formatDateRange(new Date(2026, 11, 7), new Date(2026, 11, 13), us)), "Dec 7 – 13, 2026");
  assert.equal(formatDayMonth(new Date(2027, 0, 1), us), "Jan 1");
});
