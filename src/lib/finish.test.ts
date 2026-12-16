import test from "node:test";
import assert from "node:assert/strict";
import { undoOne, canFinish, finishOne, undoEntries, matchLoop, type FinishRequest } from "./finish.ts";
import type { BriefItem } from "./brief.ts";

const item: BriefItem = {
  path: "notes/a.md",
  id: "a",
  revision: "r",
  title: "Book",
  kind: "checkbox",
  actionable: true,
  occurrence: 1,
  priority: 1,
  date: null,
  reason: "",
};
const receipt = { tip: "a".repeat(40), paths: [item.path], title: item.title };
const day = "2026-12-15";

test("only owner or identified signed-in clients see direct completion", () => {
  assert.ok(canFinish({ served: false, authenticated: true, login: null }));
  assert.ok(canFinish({ served: true, authenticated: true, login: "me" }));
  assert.ok(!canFinish({ served: true, authenticated: true, login: null }));
  assert.ok(!canFinish({ served: true, authenticated: false, login: "me" }));
});
test("Open loops requires the same source, revision and one unambiguous title", () => {
  assert.equal(matchLoop([item], item.path, item.title, "r"), item);
  assert.equal(matchLoop([item], item.path, item.title, "old"), undefined);
  assert.equal(matchLoop([item], item.path, "different", "r"), undefined);
  assert.equal(matchLoop([item, item], item.path, item.title, "r"), undefined);
});
test("clean Done sends only the selected evidence once", async () => {
  const jobs: FinishRequest[] = [];
  const result = await finishOne(
    "vault",
    item,
    day,
    async (job) => {
      jobs.push(job);
      return receipt;
    },
    async () => assert.fail(),
    () => true,
  );
  assert.equal(result, receipt);
  assert.deepEqual(jobs, [{ vault: "vault", id: item.id, date: day, revision: "r" }]);
});
test("a dirty note only retries on explicit approval while still on Home", async () => {
  for (const mode of ["cancel", "approve", "left"]) {
    const jobs: FinishRequest[] = [];
    let home = true;
    const call = finishOne(
      "vault",
      item,
      day,
      async (job) => {
        jobs.push(job);
        if (jobs.length === 1) throw Error("Checkpoint required: uncommitted changes.");
        return receipt;
      },
      async (message) => {
        assert.ok(message.includes(item.path));
        if (mode === "left") home = false;
        return mode !== "cancel";
      },
      () => home,
    );
    if (mode === "left") await assert.rejects(call, /view or day/);
    else assert.equal(await call, mode === "approve" ? receipt : undefined);
    assert.equal(jobs.length, mode === "approve" ? 2 : 1);
    if (jobs.length === 2) assert.deepEqual(jobs[1], { ...jobs[0], checkpoint: true });
  }
});
test("no retry on stale evidence or a lost response", async () => {
  for (const error of ["stale", "offline"]) {
    let count = 0;
    await assert.rejects(
      finishOne(
        "vault",
        item,
        day,
        async () => {
          count++;
          throw Error(error);
        },
        async () => assert.fail(),
        () => true,
      ),
      new RegExp(error),
    );
    assert.equal(count, 1);
  }
});
test("undo shortcuts survive restart and ignore invalid entries", () => {
  const valid = { tip: receipt.tip, at: 1 };
  assert.deepEqual(undoEntries(JSON.stringify([valid, null, {}, { tip: "bad", at: 1 }])), [valid]);
  assert.deepEqual(undoEntries("{"), []);
});

test("journal undo binds consent to exactly the revision shown", async () => {
  const hash = "a".repeat(64);
  for (const approve of [false, true]) {
    const sent: FinishRequest[] = [];
    const result = await undoOne(
      "vault",
      receipt.tip,
      async (job) => {
        sent.push(job);
        if (sent.length === 1)
          throw (
            "Checkpoint required: " +
            hash +
            " notes/journal/day.md has uncommitted changes. Save them to history first?"
          );
        return receipt;
      },
      async (msg) => {
        assert.match(msg, /notes\/journal/);
        return approve;
      },
      () => true,
    );
    assert.equal(sent.length, approve ? 2 : 1);
    if (approve) assert.deepEqual(sent[1], { vault: "vault", undo: receipt.tip, checkpointRevision: hash });
    assert.equal(result, approve ? receipt : undefined);
  }
});
