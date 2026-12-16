import test from "node:test";
import assert from "node:assert/strict";
import {
  attention,
  category,
  gmailLink,
  nextSlot,
  type Account,
  type Appointment,
  type Mail,
} from "./google.ts";
function fixture() {
  const m: Mail = {
    thread: "abc",
    id: "a",
    sender: "a@example.com",
    at: 1,
    subject: "Demo",
    outgoing: true,
    inbox: false,
    inbox_ids: [],
    partial: false,
    hint: {
      kind: "waiting",
      reason: "",
      evidence: "",
      urgent: false,
      follow_up: "2026-12-17",
      due: null,
      draft: null,
    },
    correction: "",
    decision: "",
    draft: null,
    older_draft: null,
    task: null,
  };
  return { m, a: { threads: [m], rules: {} } as Account };
}
test("a quiet thread returns, respects a second snooze and stays reviewed", () => {
  const { m, a } = fixture();
  assert.deepEqual(attention(a, "2026-12-16"), []);
  assert.deepEqual(attention(a, "2026-12-17"), [m]);
  m.decision = "2026-12-20";
  assert.deepEqual(attention(a, "2026-12-19"), []);
  assert.deepEqual(attention(a, "2026-12-20"), [m]);
  m.decision = "done";
  assert.deepEqual(attention(a, "2027-01-01"), []);
});
test("sender rules are account-local and explicit corrections take priority", () => {
  const { m, a } = fixture();
  a.rules[m.sender] = "digest";
  assert.equal(category(m, a), "waiting");
  m.outgoing = false;
  assert.equal(category(m, a), "digest");
  assert.equal(category(m, fixture().a), "waiting");
  m.correction = "action";
  assert.equal(category(m, a), "action");
  m.correction = "";
  m.sender = "constructor";
  assert.equal(category(m, a), "waiting");
});
test("explicit corrections override hints and incoming replies reopen the loop", () => {
  const { a, m } = fixture();
  m.outgoing = false;
  m.hint.due = "2026-12-18";
  m.hint.urgent = true;
  a.rules[m.sender] = "information";
  a.threads.unshift({ ...m, id: "b", hint: { ...m.hint, urgent: false } });
  assert.equal(attention(a, "2026-12-16").length, 0);
  m.changed = true;
  assert.equal(attention(a, "2026-12-16")[0].id, "a");
  m.decision = "2026-12-18";
  assert.equal(attention(a, "2026-12-16")[0].id, "a");
  m.changed = false;
  assert.equal(attention(a, "2026-12-16").length, 0);
  assert.equal(attention(a, "2026-12-18").length, 1);
  assert.equal(
    gmailLink("a+b@example.org", "f03"),
    "https://mail.google.com/mail/u/a%2Bb%40example.org/#all/f03",
  );
});
test("local planning skips weekends, all-day dates, and occupied slots", () => {
  const now = new Date(2026, 11, 11, 19);
  const events = [
    { start: "2026-12-14", end: "2026-12-15" },
    { start: new Date(2026, 11, 15, 9, 30).toISOString(), end: new Date(2026, 11, 15, 10, 20).toISOString() },
  ] as Appointment[];
  assert.equal(nextSlot(events, now), "2026-12-15T10:30");
});
