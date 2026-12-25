import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyLedger,
  needsConfirm,
  parseLedger,
  record,
  SURE,
  TRUST_AFTER,
  trusted,
  type Ledger,
} from "./voiceTrust.ts";

const earn = (n: number, from: Ledger = emptyLedger) => {
  let l = from;
  for (let i = 0; i < n; i++) l = record(l, "done", "confirmed");
  return l;
};
test("trust is earned per kind and never changes the old ledger", () => {
  const almost = earn(TRUST_AFTER - 1);
  assert.ok(needsConfirm(almost, "done", 1, "earned"));
  const ledger = record(almost, "done", "acted");
  assert.ok(trusted(ledger, "done"));
  assert.ok(!needsConfirm(ledger, "done", SURE, "earned"));
  assert.ok(needsConfirm(ledger, "snooze", 1, "earned"));
  assert.ok(!trusted(almost, "done"));
  assert.deepEqual(emptyLedger, { v: 1, kinds: {} });
});
test("undo and rejection take trust away until it is earned again", () => {
  for (const outcome of ["undone", "rejected"] as const) {
    const lost = record(earn(5), "done", outcome);
    assert.deepEqual(lost.kinds.done, { ok: 5, streak: 0, undone: 1 });
    assert.ok(needsConfirm(lost, "done", 1, "earned"));
    assert.ok(trusted(earn(TRUST_AFTER, lost), "done"));
  }
});
test("the policy never overrides doubt", () => {
  const ledger = earn(9);
  for (const policy of ["always-ask", "earned", "act"] as const) {
    assert.ok(needsConfirm(ledger, "done", 0.74, policy));
    assert.ok(needsConfirm(ledger, "done", NaN, policy));
  }
  assert.ok(needsConfirm(ledger, "done", 1, "always-ask"));
  assert.ok(!needsConfirm(emptyLedger, "done", 1, "act"));
});
test("a clear winner is enough once trust is earned", () => {
  // "I finished the quarterly report" scores about 0.8 against its task: the
  // way people speak has to be able to earn and use trust.
  assert.ok(!needsConfirm(earn(TRUST_AFTER), "done", 0.8, "earned"));
  assert.ok(needsConfirm(emptyLedger, "done", 0.8, "earned"));
  assert.ok(!needsConfirm(emptyLedger, "done", 0.8, "act"));
  // A note that is only probably the one meant still asks before opening.
  assert.ok(needsConfirm(emptyLedger, "open", 0.8, "act"));
});
test("new tasks and opening notes are low stakes", () => {
  for (const kind of ["task", "open"] as const) {
    assert.ok(!needsConfirm(emptyLedger, kind, 0.9, "earned"));
    assert.ok(needsConfirm(emptyLedger, kind, 0.5, "earned"));
    assert.ok(needsConfirm(emptyLedger, kind, 1, "always-ask"));
  }
});
test("damaged storage grants no trust", () => {
  for (const raw of [null, "", "{", "3", "[]", '{"v":2,"kinds":{}}', '{"v":1}', '{"v":1,"kinds":null}'])
    assert.deepEqual(parseLedger(raw), emptyLedger);
  const saved = (done: unknown) => parseLedger(JSON.stringify({ v: 1, kinds: { done, other: 1 } })).kinds;
  assert.deepEqual(saved({ ok: -1, streak: 3, undone: 0 }), {});
  assert.deepEqual(saved({ ok: 1.5, streak: 3, undone: 0 }), {});
  assert.deepEqual(saved({ ok: "9", streak: 3, undone: 0 }), {});
  assert.deepEqual(saved({ ok: 1, streak: 50, undone: 0 }), { done: { ok: 1, streak: 1, undone: 0 } });
  assert.deepEqual(saved({ ok: 1e6, streak: 1e6, undone: 1e6 }), {
    done: { ok: 9999, streak: 9999, undone: 9999 },
  });
});
test("a ledger survives storage and its counters stop", () => {
  const ledger = record(earn(4), "snooze", "undone");
  assert.deepEqual(parseLedger(JSON.stringify(ledger)), ledger);
  const full = parseLedger('{"v":1,"kinds":{"done":{"ok":9999,"streak":9999,"undone":9999}}}');
  assert.equal(record(full, "done", "acted").kinds.done!.ok, 9999);
  assert.equal(record(full, "done", "undone").kinds.done!.undone, 9999);
});
