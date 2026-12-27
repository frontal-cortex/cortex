import test from "node:test";
import assert from "node:assert/strict";
import type { BriefItem } from "./brief.ts";
import { ANSWER_WARNING, ANSWER_WITHIN, CannotUndo, createTalk, HEARD_WITHIN, OPEN_WITHIN, MIC_LONGEST, MIC_SILENT, STUCK_AFTER, type VoiceActions, type VoiceView } from "./voiceTalk.ts";
import { emptyLedger, trusted, TRUST_AFTER, type Ledger } from "./voiceTrust.ts";
import { defaultVoicePrefs, type VoicePrefs } from "./voicePrefs.ts";
import type { SpokenBrief } from "./voiceBrief.ts";

const today = "2026-12-16"; // Wednesday
const item = (title: string, date: string | null = null): BriefItem => ({
  id: title,
  title,
  date,
  path: "notes/tasks.md",
  kind: "task",
  priority: 1,
  occurrence: 1,
  reason: "",
});
const report = item("Write the quarterly report", today);
const invoice = item("Send the invoice", "2026-12-15");
const emailSam = item("Email Sam about the venue");
const emailLandlord = item("Email the landlord");
const tick = () => new Promise<void>((done) => setImmediate(done));
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

/** A conversation with nothing real behind it: what was done lands in `did`. */
function rig(o: { prefs?: Partial<VoicePrefs>; voice?: boolean; tasks?: BriefItem[] } = {}) {
  const did: string[] = [];
  let slowly: Promise<void> | null = null;
  const spoken: string[] = [];
  const views: VoiceView[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  const closing: (number | null | "paused")[] = [];
  const state = {
    ledger: emptyLedger as Ledger,
    // The assistant is on unless switched off; these tests are about Cortex's
    // own commands, so it is off here except where a test switches it on.
    prefs: { ...defaultVoicePrefs, speak: false, assistant: false, ...o.prefs } as VoicePrefs,
    tasks: o.tasks ?? [report, invoice, emailSam, emailLandlord],
    /** What the next recording will have heard. */
    next: "",
    open: 0,
    fail: "" as string,
    ready: true as boolean | null,
    hold: null as null | Promise<void>,
    /** Reading the task list waits on this. */
    reading: null as null | Promise<void>,
    now: 0,
    gate: null as null | Promise<void>,
    /** An undo whose label contains this can never succeed. */
    gone: "",
    /** Completing a task first needs the note saved as a version. */
    version: false,
    /** Reopening a completed task first needs one too. */
    reopen: false,
    /** The task list cannot be read (the serving computer is out of reach). */
    offline: false,
    /** The microphone cannot be opened, or what it recorded cannot be transcribed. */
    mic: "" as "" | "open" | "transcribe" | "hang" | "prompt",
    /** What the assistant answers next, and what it was asked. */
    reply: { say: "Done." } as { say: string; question?: string; note?: string; fail?: string; changes?: boolean },
    asked: [] as { text: string; images: string[]; session?: string }[],
    pictures: [] as string[],
    cancels: 0,
    /** How often a recorder was told to throw its recording away. */
    dropped: 0,
    /** The assistant's work waits on this. */
    thinking: null as null | Promise<void>,
  };
  const undoable = (label: string) => async () => {
    if (state.fail === "undo") throw new Error("Could not undo");
    if (state.fail === "gone") throw new CannotUndo("The note changed since.");
    if (state.gone && label.includes(state.gone)) throw new CannotUndo("The note changed since.");
    did.push(`undo ${label}`);
  };
  const actions: VoiceActions = {
    today: () => today,
    notes: () => [
      { title: "Project Atlas", path: "notes/atlas.md" },
      { title: "Sarah", path: "notes/sarah.md" },
    ],
    tasks: async () => {
      if (state.reading) await state.reading;
      if (state.offline) throw new Error("Not connected");
      return state.tasks;
    },
    capture: async (text, due) => {
      if (state.hold) await state.hold;
      if (state.fail === "capture") throw new Error("The disk is full.");
      did.push(due ? `task ${text} @${due}` : `note ${text}`);
      return { delivered: true, undo: undoable(text) };
    },
    append: async (note, text) => {
      did.push(`add ${text} -> ${note.title}`);
      return { delivered: true, undo: undoable(text) };
    },
    create: async (title) => {
      did.push(`create ${title}`);
      return { path: "notes/new.md", undo: undoable(title) };
    },
    finish: async (task, approved) => {
      if (state.gate) await state.gate;
      if (state.version && !approved) return { needs: "This first saves a version of that note. Go ahead?" };
      if (state.fail === "finish") throw new Error("That task’s note is open.");
      did.push(`done ${task.title}`);
      const back = undoable(`done ${task.title}`);
      return {
        undo: async (ok?: boolean) => {
          if (state.reopen && !ok) return { needs: "Reopening it first saves a version of that note. Go ahead?" };
          await back();
        },
      };
    },
    snooze: (task, until) => {
      did.push(`snooze ${task.title} @${until}`);
      return { undo: () => void did.push(`undo snooze ${task.title}`) };
    },
    focus: (task) => {
      did.push(`focus ${task.title}`);
      return { undo: () => void did.push(`undo focus ${task.title}`) };
    },
    open: (path) => void did.push(`open ${path}`),
    search: (query) => void did.push(`search ${query}`),
    navigate: () => true,
    decision: () => false,
    brief: async (): Promise<SpokenBrief> => ({
      intro: "Two things today.",
      items: [
        { item: report, line: "Write the quarterly report, due today." },
        { item: invoice, line: "Send the invoice, overdue since yesterday." },
      ],
      outro: "That’s everything.",
    }),
    insert: () => false,
    notify: () => {},
  };
  const talk = createTalk({
    actions: () => actions,
    prefs: () => state.prefs,
    listen: async () => {
      if (state.mic === "open") throw new Error("The microphone could not be opened.");
      // A permission prompt nobody answers.
      if (state.mic === "prompt") await new Promise(() => {});
      state.open++;
      let closed = false;
      return {
        stop: async () => {
          closed = true;
          state.open--;
          const text = state.next;
          state.next = "";
          if (state.mic === "transcribe") throw new Error("Network request failed");
          // The computer serving the vault never answers.
          if (state.mic === "hang") await new Promise(() => {});
          return { text, speech: !!text };
        },
        cancel: () => {
          state.dropped++;
          if (!closed) state.open--;
          closed = true;
        },
      };
    },
    say: async (text) => {
      spoken.push(text);
      if (slowly) await slowly;
      await tick();
      return o.voice ?? false;
    },
    hush: () => {},
    ledger: { read: () => state.ledger, write: (next) => (state.ledger = next) },
    view: (next) => views.push(next),
    closing: (ms, paused) => closing.push(paused ? "paused" : ms),
    status: () => ({ available: true, ready: state.ready, served: false }),
    now: () => state.now,
    assistant: {
      available: () => true,
      ask: async (text, o) => {
        state.asked.push({ text, images: o.images, session: o.session });
        o.onStep("Searching the web: " + text);
        if (state.thinking) await state.thinking;
        const r = state.reply;
        if (r.fail) throw new Error(r.fail);
        if (r.changes !== false) did.push(`assistant ${text}`);
        return {
          say: r.say,
          question: r.question,
          note: r.note,
          session: "s1",
          changed: r.changes === false ? [] : ["notes/x.md"],
          undo: r.changes === false ? undefined : undoable(`assistant ${text}`),
        };
      },
      cancel: () => void state.cancels++,
      attachments: { peek: () => state.pictures.length, take: () => state.pictures.splice(0) },
    },
    timer: {
      set: (run, ms) => {
        const t = { run, ms };
        timers.push(t);
        return t;
      },
      clear: (id) => {
        const at = timers.indexOf(id as (typeof timers)[number]);
        if (at >= 0) timers.splice(at, 1);
      },
    },
  });
  const view = () => talk.view();
  /** Say one sentence: into the open microphone if Cortex is listening, else press and speak. */
  const hear = async (text: string) => {
    if (!state.open) await talk.start();
    state.next = text;
    await talk.stop();
    await settle();
    return view();
  };
  /** Say one sentence and return while it is still being carried out. */
  const begin = async (text: string) => {
    if (!state.open) await talk.start();
    state.next = text;
    void talk.stop();
    for (let i = 0; i < 4; i++) await tick();
  };
  /** Hold every "done" open until the returned function is called. */
  const holdDone = () => {
    let release = () => {};
    state.gate = new Promise<void>((done) => (release = done));
    return async () => {
      release();
      state.gate = null;
      await settle();
    };
  };
  /** Let a waiting timer of this length fire. */
  const elapse = (ms: number) => {
    for (const t of timers.filter((t) => t.ms === ms)) {
      timers.splice(timers.indexOf(t), 1);
      t.run();
    }
  };
  return { talk, did, spoken, views, closing, state, view, hear, begin, holdDone, elapse, settle, actions: () => actions, slow: (until: Promise<void>) => void (slowly = until) };
}
const phase = (v: VoiceView) => v.phase;
const title = (v: VoiceView) => ("title" in v ? v.title : "");

test("a thought is saved as it was said, and one word takes it back", async () => {
  const r = rig();
  const v = await r.hear("Sara called about the venue");
  // The note has a "Sarah"; what the user said is not rewritten towards it.
  assert.deepEqual(r.did, ["note Sara called about the venue"]);
  assert.equal(phase(v), "result");
  assert.ok(v.phase === "result" && v.undo);
  await r.hear("undo");
  assert.deepEqual(r.did.slice(1), ["undo Sara called about the venue"]);
  assert.equal(title(await r.hear("undo")), "Nothing to undo");
});

test("changing a task asks first, and only an answer answers", async () => {
  const r = rig();
  assert.equal(phase(await r.hear("I finished the quarterly report")), "confirm");
  assert.deepEqual(r.did, []);
  // Not an answer: the question stays, nothing is saved as a note.
  const again = await r.hear("maybe");
  assert.equal(phase(again), "confirm");
  assert.ok(again.phase === "confirm" && again.note);
  assert.deepEqual(r.did, []);
  // The way people say yes.
  assert.equal(title(await r.hear("yeah do it")), "Marked done");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
});

test("no in any wording leaves the task alone and resets trust", async () => {
  for (const no of ["no", "not yet", "no wait", "hold on"]) {
    const r = rig();
    await r.hear("I finished the quarterly report");
    assert.equal(title(await r.hear(no)), "Okay, left it", no);
    assert.deepEqual(r.did, [], no);
    assert.equal(r.state.ledger.kinds.done?.streak ?? 0, 0);
  }
});

test("a question nobody answers is withdrawn", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  // Its last seconds are counted down on the panel.
  assert.equal(r.closing.at(-1), null);
  r.elapse(ANSWER_WITHIN - ANSWER_WARNING);
  assert.equal(r.closing.at(-1), ANSWER_WARNING);
  r.elapse(ANSWER_WITHIN);
  assert.equal(title(r.view()), "No answer, so nothing was changed");
  // A late "okay" has nothing to accept.
  await r.hear("okay");
  r.talk.answer(true);
  await r.settle();
  assert.deepEqual(r.did, []);
});

test("the buttons answer too, and closing is not a yes", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  r.talk.cancel();
  await r.settle();
  assert.equal(phase(r.view()), "idle");
  await r.hear("I finished the quarterly report");
  r.talk.answer(false);
  await r.settle();
  assert.deepEqual(r.did, []);
  await r.hear("I finished the quarterly report");
  r.talk.answer(true);
  await r.settle();
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
});

test("trust is earned by right guesses in ordinary words, then used", async () => {
  const r = rig();
  for (let i = 0; i < TRUST_AFTER; i++) {
    assert.equal(phase(await r.hear("I finished the quarterly report")), "confirm");
    await r.hear("yes");
  }
  assert.ok(trusted(r.state.ledger, "done"));
  r.did.length = 0;
  // Now the same sentence acts at once, with Undo.
  const v = await r.hear("I finished the quarterly report");
  assert.equal(title(v), "Marked done");
  assert.ok(v.phase === "result" && v.undo);
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
  // Taking it back says the guess was wrong: trust has to be earned again.
  await r.hear("undo");
  assert.ok(!trusted(r.state.ledger, "done"));
});

test("several candidates are offered and picked by number or by name", async () => {
  const r = rig();
  const v = await r.hear("mark the email done");
  assert.equal(phase(v), "choose");
  assert.ok(v.phase === "choose" && v.options.length === 2);
  await r.hear("the second one");
  assert.deepEqual(r.did, ["done Email the landlord"]);
  // Picking is the user's own choice: it earns no trust.
  assert.equal(r.state.ledger.kinds.done?.streak ?? 0, 0);

  const s = rig();
  await s.hear("mark the email done");
  await s.hear("the landlord one");
  assert.deepEqual(s.did, ["done Email the landlord"]);

  const t = rig();
  await t.hear("mark the email done");
  assert.equal(phase(await t.hear("yes")), "choose");
  assert.deepEqual(t.did, []);
});

test("undo goes back more than one step and survives a failure", async () => {
  const r = rig();
  await r.hear("Note that the garden needs water");
  await r.hear("Note that the car needs oil");
  r.state.fail = "undo";
  const failed = await r.hear("undo");
  assert.ok(failed.phase === "result" && failed.tone === "problem");
  r.state.fail = "";
  await r.hear("undo");
  await r.hear("undo");
  assert.equal(r.did.filter((d) => d.startsWith("undo")).length, 2);
  assert.match(r.did.at(-2)!, /car/);
  assert.match(r.did.at(-1)!, /garden/);
});

test("one thing at a time: the microphone waits while a sentence is worked on", async () => {
  const r = rig();
  let release = () => {};
  r.state.hold = new Promise((done) => (release = done));
  await r.talk.start();
  r.state.next = "Note that the garden needs water";
  const working = r.talk.stop();
  await r.settle();
  assert.equal(phase(r.view()), "thinking");
  await r.talk.start();
  assert.equal(r.state.open, 0, "no second recording while busy");
  // Closing the panel while it works does not hide what was then done:
  // the change is shown with its Undo.
  r.talk.cancel();
  release();
  await working;
  await r.settle();
  const after = r.view();
  assert.ok(after.phase === "result" && after.undo && after.title === "Saved to today’s note");
});

test("a release before the microphone has opened still stops it", async () => {
  const r = rig();
  const starting = r.talk.start();
  r.state.next = "Note that the garden needs water";
  void r.talk.stop();
  await starting;
  await r.settle();
  assert.equal(r.state.open, 0);
  assert.deepEqual(r.did, ["note The garden needs water"]);
});

test("a compound sentence is confirmed once and undone once", async () => {
  const r = rig();
  const v = await r.hear("Mark the quarterly report done and snooze the invoice to Friday");
  assert.equal(phase(v), "confirm");
  assert.ok(v.phase === "confirm" && v.lines?.length === 2);
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report", "snooze Send the invoice @2026-12-18"]);
  await r.hear("undo");
  assert.deepEqual(r.did.slice(2), ["undo snooze Send the invoice", "undo done Write the quarterly report"]);
});

test("a question is answered without changing anything", async () => {
  const r = rig();
  const v = await r.hear("When is the invoice due?");
  assert.ok(v.phase === "result" && v.tone === "info");
  assert.deepEqual(r.did, []);
  // "That" is now the invoice.
  assert.equal(phase(await r.hear("snooze that to Friday")), "confirm");
  await r.hear("yes");
  assert.deepEqual(r.did, ["snooze Send the invoice @2026-12-18"]);
});

test("what cannot be kept is said before the task is saved", async () => {
  const r = rig();
  const v = await r.hear("Remind me in two hours to check the oven");
  assert.ok(v.phase === "confirm" && v.note);
  await r.hear("yes");
  assert.deepEqual(r.did, [`task Check the oven @${today}`]);
});

test("without a voice the briefing is a list worked by hand", async () => {
  const r = rig();
  r.talk.brief("today");
  await r.settle();
  let v = r.view();
  assert.ok(v.phase === "briefing" && v.index === 0 && !v.ended);
  r.talk.session("done", report.id);
  await r.settle();
  v = r.view();
  assert.ok(v.phase === "briefing" && v.index === 1 && v.done.includes(report.id) && v.undo);
  // Undo is offered on the row it would give back.
  assert.deepEqual(v.last, { id: report.id, label: "Done" });
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
  // A button is not a guess: nothing is learned from it.
  assert.equal(r.state.ledger.kinds.done?.streak ?? 0, 0);
  r.talk.undo();
  await r.settle();
  v = r.view();
  assert.ok(v.phase === "briefing" && !v.done.includes(report.id) && !v.last);
  // A click meant for the item that was on screen acts on that item.
  r.talk.session("snooze", report.id);
  await r.settle();
  assert.match(r.did.at(-1)!, /^snooze Write the quarterly report/);
  v = r.view();
  assert.ok(v.phase === "briefing" && v.last?.id === report.id);
  assert.match(v.last.label, /^Snoozed until /);
});

test("a spoken briefing takes answers and survives an item that fails", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  assert.equal(r.state.open, 1, "listening after the first item");
  let v = r.view();
  assert.ok(v.phase === "listening" && v.over?.phase === "briefing", "the item stays on screen");
  // The note is open elsewhere: the briefing stays on the item and says why.
  r.state.fail = "finish";
  v = await r.hear("done");
  const shown = v.phase === "listening" ? v.over : v;
  assert.ok(shown?.phase === "briefing" && shown.index === 0 && /open/.test(shown.note ?? ""));
  r.state.fail = "";
  // Small talk is not a note and does not end it.
  await r.hear("thank you");
  assert.deepEqual(r.did, []);
  await r.hear("already did that");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
  await r.hear("snooze to Friday");
  assert.deepEqual(r.did.slice(1), ["snooze Send the invoice @2026-12-18"]);
  await r.settle();
  v = r.view();
  assert.ok(v.phase === "briefing" && v.ended);
  assert.equal(r.state.open, 0);
});

test("pressing the microphone mid-briefing interrupts the reading, not the briefing", async () => {
  const r = rig({ voice: true, prefs: { speak: false } });
  r.talk.brief("today");
  await tick();
  await tick();
  // Reading straight through; the user cuts in on the first item.
  await r.talk.start();
  const said = r.spoken.length;
  await r.settle();
  assert.equal(r.spoken.length, said, "the reading stopped");
  await r.hear("done");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
});

test("keep listening takes a follow-up command and drops everything else", async () => {
  const r = rig({ prefs: { followUp: true, policy: "act" } });
  await r.hear("Mark the quarterly report done");
  assert.equal(r.state.open, 1, "open again for a follow-up");
  await r.hear("so anyway what did you think of the match");
  assert.deepEqual(r.did, ["done Write the quarterly report"], "talk in the room is not saved");
  assert.equal(r.state.open, 0, "and it does not keep reopening");
  const s = rig({ prefs: { followUp: true, policy: "act" } });
  await s.hear("Mark the quarterly report done");
  await s.hear("undo");
  assert.deepEqual(s.did.slice(1), ["undo done Write the quarterly report"]);
});

test("notes can be made and added to by name", async () => {
  const r = rig();
  await r.hear("Add to Project Atlas: call the supplier");
  assert.deepEqual(r.did, ["add call the supplier -> Project Atlas"]);
  await r.hear("New note called Supplier comparison");
  assert.deepEqual(r.did.slice(1), ["create Supplier comparison"]);
  await r.hear("undo");
  assert.deepEqual(r.did.slice(2), ["undo Supplier comparison"]);
});

test("without a model the first press says how to get one", async () => {
  const r = rig();
  r.state.ready = false;
  await r.talk.start();
  const v = r.view();
  assert.ok(v.phase === "result" && v.actions?.includes("setup"));
  assert.equal(r.state.open, 0);
});

test("one near match is a yes-or-no question that earns no trust", async () => {
  const r = rig();
  const v = await r.hear("I got the report done");
  assert.equal(phase(v), "confirm");
  assert.match(title(v), /Write the quarterly report/);
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
  assert.equal(r.state.ledger.kinds.done?.streak ?? 0, 0);
});

test("choices with the same name are told apart out loud", async () => {
  const twin = { ...item("Send the invoice", "2026-12-17"), id: "twin" };
  const r = rig({ voice: true, prefs: { speak: true }, tasks: [item("Send the invoice", today), twin] });
  await r.hear("mark the invoice done");
  const said = r.spoken.at(-1)!;
  assert.match(said, /1: Send the invoice, Due today\. 2: Send the invoice, Due tomorrow\./);
});

test("a question that cannot be spoken still listens for its answer", async () => {
  const r = rig({ voice: false, prefs: { speak: true } });
  const v = await r.hear("I finished the quarterly report");
  assert.ok(v.phase === "listening" && v.over?.phase === "confirm");
  assert.equal(r.state.open, 1);
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
});

test("a misheard reply is repeated back, never filed as a note", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  await r.hear("I finished the quarterly report");
  assert.equal(r.state.open, 1, "listening for the answer");
  let v = await r.hear("the weather turned again");
  const shown = v.phase === "listening" ? v.over : v;
  assert.ok(shown?.phase === "confirm" && /Yes or no/.test(shown.note ?? ""));
  assert.deepEqual(r.did, []);
  // Said on purpose, a note is still a note.
  await r.hear("note that the garden needs water");
  assert.deepEqual(r.did, ["note The garden needs water"]);

  const b = rig({ voice: true, prefs: { speak: true } });
  b.talk.brief("today");
  await b.settle();
  v = await b.hear("the weather is lovely out there");
  const still = v.phase === "listening" ? v.over : v;
  assert.ok(still?.phase === "briefing" && !still.ended && /I heard/.test(still.note ?? ""));
  assert.deepEqual(b.did, []);
});

test("a yes by button or key is not a right guess and earns nothing", async () => {
  const r = rig();
  for (let i = 0; i < TRUST_AFTER + 1; i++) {
    assert.equal(phase(await r.hear("I finished the quarterly report")), "confirm");
    r.talk.answer(true);
    await r.settle();
  }
  assert.equal(r.did.length, TRUST_AFTER + 1);
  assert.equal(r.state.ledger.kinds.done?.streak ?? 0, 0);
  assert.ok(!trusted(r.state.ledger, "done"));
});

test("one yes to several things counts once per kind, and undoing them costs each kind", async () => {
  const rent = item("Pay the rent", today);
  const milk = item("Buy the milk", today);
  const r = rig({ tasks: [report, invoice, rent, milk] });
  const v = await r.hear("Mark the quarterly report done and mark the rent done and snooze the invoice to Friday");
  assert.equal(phase(v), "confirm");
  await r.hear("yes");
  assert.equal(r.did.length, 3);
  assert.equal(r.state.ledger.kinds.done?.streak, 1, "two completions, one yes");
  assert.equal(r.state.ledger.kinds.snooze?.streak, 1);
  // Earn it properly, then take a compound back: both kinds start asking again.
  r.state.ledger = { v: 1, kinds: { done: { ok: 3, streak: 3, undone: 0 }, snooze: { ok: 3, streak: 3, undone: 0 } } };
  await r.hear("Mark the milk done and snooze the invoice to Friday");
  assert.equal(phase(r.view()), "result", "trusted: no question");
  await r.hear("undo");
  assert.ok(!trusted(r.state.ledger, "done") && !trusted(r.state.ledger, "snooze"));
});

test("closing the panel while a briefing answer is being saved keeps its undo", async () => {
  const r = rig();
  r.talk.brief("today");
  await r.settle();
  let release = () => {};
  r.state.gate = new Promise<void>((done) => (release = done));
  r.talk.session("done");
  await tick();
  r.talk.cancel();
  release();
  await r.settle();
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
  await r.hear("undo");
  assert.deepEqual(r.did.slice(1), ["undo done Write the quarterly report"]);
});

test("fixing the words takes back that sentence's change and no other", async () => {
  const r = rig();
  await r.hear("Note that the garden needs water");
  await r.hear("Note that the car needs oil");
  await r.hear("undo");
  // The "Undone" result made no change of its own: fixing it must not reach the garden.
  r.talk.correct("Note that the car needs oil soon");
  await r.settle();
  assert.deepEqual(r.did, ["note The garden needs water", "note The car needs oil", "undo The car needs oil", "note The car needs oil soon"]);

  // With "keep listening" the result sits under an open microphone and is still the one fixed.
  const f = rig({ prefs: { followUp: true } });
  await f.hear("Note that the garden needs water");
  await f.settle();
  assert.equal(f.view().phase, "listening");
  f.talk.hold();
  assert.equal(f.state.open, 0, "editing closes the follow-up microphone");
  f.talk.correct("Note that the garden needs watering");
  await f.settle();
  assert.deepEqual(f.did, ["note The garden needs water", "undo The garden needs water", "note The garden needs watering"]);
});

test("a step that can never be undone is dropped, so older ones are still reached", async () => {
  const r = rig();
  await r.hear("Note that the garden needs water");
  await r.hear("Note that the car needs oil");
  r.state.fail = "gone";
  const v = await r.hear("undo");
  assert.ok(v.phase === "result" && v.tone === "problem" && /no longer/.test(v.title));
  r.state.fail = "";
  await r.hear("undo");
  assert.deepEqual(r.did.slice(2), ["undo The garden needs water"]);
});

test("always ask is honoured for new notes and inside a briefing", async () => {
  const r = rig({ prefs: { policy: "always-ask" } });
  assert.equal(phase(await r.hear("New note called supplier comparison")), "confirm");
  assert.deepEqual(r.did, []);
  await r.hear("yes");
  assert.equal(r.did.length, 1);

  const b = rig({ voice: true, prefs: { speak: true, policy: "always-ask" } });
  b.talk.brief("today");
  await b.settle();
  let v = await b.hear("done");
  const asked = v.phase === "listening" ? v.over : v;
  assert.ok(asked?.phase === "confirm" && /Write the quarterly report/.test(asked.title));
  assert.deepEqual(b.did, []);
  v = await b.hear("no");
  const back = v.phase === "listening" ? v.over : v;
  assert.equal(back?.phase, "briefing", "declining stays in the briefing");
  await b.hear("done");
  await b.hear("yes");
  assert.deepEqual(b.did, ["done Write the quarterly report"]);
  // A button is already a decision.
  b.talk.session("done");
  await b.settle();
  assert.deepEqual(b.did.slice(1), ["done Send the invoice"]);
});

test("a microphone opened under a question is for its answer", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  // The panel's Answer button: the user opens the microphone themselves.
  const v = await r.hear("well the thing is that I am not completely sure about it yet");
  assert.equal(phase(v), "confirm");
  assert.deepEqual(r.did, [], "not saved as a note, not taken as yes");
});

test("that means the task last named, briefly, and nothing after a list", async () => {
  const r = rig({ prefs: { policy: "act" } });
  await r.hear("What should I work on?");
  const v = await r.hear("mark that done");
  assert.deepEqual(r.did, [], "a list names no one task");
  assert.notEqual(phase(v), "idle");

  const s = rig({ prefs: { policy: "act" } });
  await s.hear("Focus on the quarterly report");
  s.state.now += 60_000;
  // "That" is never certain: it is asked, whatever the setting.
  assert.equal(phase(await s.hear("mark that done")), "confirm");
  await s.hear("yes");
  assert.deepEqual(s.did, ["focus Write the quarterly report", "done Write the quarterly report"]);
  s.state.now += 10 * 60_000;
  await s.hear("snooze that");
  assert.equal(s.did.length, 2, "too long ago to be sure what that is");
});

test("dictating withdraws a waiting question, so later words cannot answer it", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  await r.talk.start({ dictate: true });
  r.state.next = "some words for the page";
  await r.talk.stop();
  await r.settle();
  await r.hear("sure");
  assert.ok(!r.did.some((d) => d.startsWith("done")), JSON.stringify(r.did));

  const b = rig();
  b.talk.brief("today");
  await b.settle();
  await b.talk.start({ dictate: true });
  b.state.next = "words";
  await b.talk.stop();
  await b.settle();
  await b.hear("tomorrow");
  assert.ok(!b.did.some((d) => d.startsWith("snooze")), JSON.stringify(b.did));
});

test("silence under a briefing question keeps the question and the place", async () => {
  const r = rig({ voice: true, prefs: { speak: true, policy: "always-ask" } });
  r.talk.brief("today");
  await r.settle();
  await r.hear("done");
  assert.equal(r.state.open, 1, "listening for yes or no");
  const v = await r.hear("");
  assert.equal(phase(v), "confirm");
  assert.deepEqual(r.did, []);
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
});

test("in a briefing worked by hand, a reply that is no answer is said back, not filed", async () => {
  const r = rig({ voice: false });
  r.talk.brief("today");
  await r.settle();
  for (const said of ["working on it", "I am not sure about that one", "the weather turned again"]) {
    const v = await r.hear(said);
    assert.ok(v.phase === "briefing" && !v.ended, said);
  }
  assert.deepEqual(r.did, []);
  // A question about the list is answered in place.
  const v = await r.hear("what should I work on");
  assert.ok(v.phase === "briefing" && !!v.note);
});

test("a yes to a repaired mishearing changes the task but earns nothing", async () => {
  const r = rig();
  for (let i = 0; i < TRUST_AFTER; i++) {
    assert.equal(phase(await r.hear("news the invoice to Friday")), "confirm");
    await r.hear("yes");
  }
  assert.equal(r.did.length, TRUST_AFTER);
  assert.equal(r.state.ledger.kinds.snooze?.streak ?? 0, 0);
});

test("a compound undo takes back what it can and says what it could not", async () => {
  const r = rig();
  r.state.ledger = { v: 1, kinds: { done: { ok: 3, streak: 3, undone: 0 } } };
  await r.hear("Mark the quarterly report done and remind me to buy milk tomorrow");
  if (r.view().phase === "confirm") await r.hear("yes");
  assert.equal(r.did.length, 2);
  r.state.gone = "milk";
  const v = await r.hear("undo");
  assert.ok(v.phase === "result" && /except/.test(v.title) && /milk/i.test(v.detail ?? ""));
  assert.ok(r.did.includes("undo done Write the quarterly report"));
  assert.ok(!trusted(r.state.ledger, "done"));
  assert.match(title(await r.hear("undo")), /Nothing to undo/);
});

test("undo under a question withdraws the question, not an older change", async () => {
  const r = rig();
  await r.hear("Note that the garden needs water");
  await r.hear("I finished the quarterly report");
  await r.hear("undo that");
  assert.deepEqual(r.did, ["note The garden needs water"]);
  assert.notEqual(phase(r.view()), "confirm");
});

test("saying no to several things at once counts against each kind", async () => {
  const r = rig();
  r.state.ledger = { v: 1, kinds: { done: { ok: 3, streak: 3, undone: 0 }, snooze: { ok: 3, streak: 3, undone: 0 } } };
  await r.hear("Mark the quarterly report done and news the invoice to Friday");
  assert.equal(phase(r.view()), "confirm");
  await r.hear("no");
  assert.ok(!trusted(r.state.ledger, "done") && !trusted(r.state.ledger, "snooze"));
});

test("after keep listening, an overheard claim is asked about even when acting is allowed", async () => {
  const r = rig({ prefs: { followUp: true, policy: "act" } });
  await r.hear("Note that the garden needs water");
  await r.settle();
  assert.equal(r.view().phase, "listening");
  const v = await r.hear("I sent the invoice");
  const shown = v.phase === "listening" ? v.over : v;
  assert.equal(shown?.phase, "confirm");
  assert.equal(r.did.length, 1);
});

test("yes, and something else: the yes is carried out first, then the rest", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  await r.hear("yes and remind me to call Sam tomorrow");
  assert.deepEqual(r.did, ["done Write the quarterly report", "task Call Sam @2026-12-17"]);
});

test("a task nobody asked to add is not made while a question waits", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  const v = await r.hear("call Sam tomorrow");
  assert.equal(phase(v), "confirm");
  assert.deepEqual(r.did, []);
  // Asked for in so many words, it is a new sentence.
  await r.hear("remind me to call Sam tomorrow");
  assert.deepEqual(r.did, ["task Call Sam @2026-12-17"]);
});

test("same-named choices can be picked by their date", async () => {
  const twin = { ...item("Send the invoice", "2026-12-18"), id: "twin" };
  const r = rig({ tasks: [item("Send the invoice", today), twin] });
  await r.hear("mark the invoice done");
  await r.hear("the one due Friday");
  assert.deepEqual(r.did, ["done Send the invoice"]);
  assert.equal(r.view().phase, "result");
});

test("acting because the setting says so does not build trust for later", async () => {
  const r = rig({ prefs: { policy: "act" } });
  for (let i = 0; i < TRUST_AFTER + 1; i++) await r.hear("Mark the quarterly report done");
  assert.equal(r.did.length, TRUST_AFTER + 1, "acted each time");
  assert.ok(!trusted(r.state.ledger, "done"));
});

test("a sentence about the item being read is its answer, and a note said on purpose keeps the briefing", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  let v = await r.hear("note that the printer is out of ink");
  let shown = v.phase === "listening" ? v.over : v;
  assert.ok(shown?.phase === "briefing" && !shown.ended && shown.index === 0);
  assert.deepEqual(r.did, ["note The printer is out of ink"]);
  v = await r.hear("I wrote the quarterly report");
  shown = v.phase === "listening" ? v.over : v;
  assert.ok(shown?.phase === "briefing", "still briefing");
  assert.deepEqual(r.did.slice(1), ["done Write the quarterly report"]);
});

test("noise in the room does not keep a briefing talking", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  for (let i = 0; i < 8 && r.state.open; i++) await r.hear("thank you");
  assert.equal(r.state.open, 0, "the microphone stays closed after three failed replies");
  const v = r.view();
  assert.ok(v.phase === "briefing" && !v.ended);
});

test("say that again repeats the whole question", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  await r.hear("I finished the quarterly report");
  const before = r.spoken.length;
  await r.hear("say that again");
  assert.match(r.spoken.slice(before).join(" "), /Mark “Write the quarterly report” done\?/);
  assert.deepEqual(r.did, []);
});

test("through the follow-up microphone undo means what was just done; anything older is asked about", async () => {
  const r = rig({ prefs: { followUp: true } });
  await r.hear("Note that the garden needs water");
  await r.settle();
  await r.hear("undo");
  await r.settle();
  assert.deepEqual(r.did.slice(1), ["undo The garden needs water"]);
  // New things heard there are asked about too: it may be someone else talking.
  const t = rig({ prefs: { followUp: true } });
  await t.hear("Note that the garden needs water");
  await t.settle();
  const v = await t.hear("remind me to call Sam tomorrow");
  const shown = v.phase === "listening" ? v.over : v;
  assert.equal(shown?.phase, "confirm");
  assert.equal(t.did.length, 1);
});

test("a note that must be saved as a version first is asked about aloud, not with a dialog", async () => {
  const r = rig({ prefs: { policy: "act" } });
  r.state.version = true;
  const v = await r.hear("Mark the quarterly report done");
  assert.ok(v.phase === "confirm" && /version/.test(v.title));
  assert.deepEqual(r.did, []);
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);

  const b = rig({ voice: true, prefs: { speak: true } });
  b.state.version = true;
  b.talk.brief("today");
  await b.settle();
  const q = await b.hear("done");
  const asked = q.phase === "listening" ? q.over : q;
  assert.ok(asked?.phase === "confirm" && /version/.test(asked.title));
  await b.hear("yes");
  assert.deepEqual(b.did, ["done Write the quarterly report"]);
  const after = b.view();
  const shown = after.phase === "listening" ? after.over : after;
  assert.equal(shown?.phase, "briefing", "and the briefing goes on");
});

const over = (v: VoiceView) => (v.phase === "listening" ? v.over : v);

test("yes, and something else survives a question the yes itself raises", async () => {
  const r = rig();
  r.state.version = true;
  await r.hear("I finished the quarterly report");
  const q = await r.hear("yes and remind me to call Sam tomorrow");
  assert.ok(q.phase === "confirm" && /version/.test(q.title));
  assert.deepEqual(r.did, [], "nothing runs ahead of the question");
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report", "task Call Sam @2026-12-17"]);

  // Saying no to the version leaves the task alone and still does the rest.
  const n = rig();
  n.state.version = true;
  await n.hear("I finished the quarterly report");
  await n.hear("yes and remind me to call Sam tomorrow");
  await n.hear("no");
  assert.deepEqual(n.did, ["task Call Sam @2026-12-17"]);
});

test("always ask holds for something new said beside a briefing, and the briefing goes on", async () => {
  const r = rig({ voice: true, prefs: { speak: true, policy: "always-ask" } });
  r.talk.brief("today");
  await r.settle();
  const q = over(await r.hear("remind me to call Sam tomorrow"));
  assert.equal(q?.phase, "confirm");
  assert.deepEqual(r.did, []);
  await r.hear("yes");
  assert.deepEqual(r.did, ["task Call Sam @2026-12-17"]);
  const b = over(r.view());
  assert.ok(b?.phase === "briefing" && !b.ended && b.index === 0, "same place in the briefing");
});

test("a guess about the item being read is asked, not acted on", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  const q = over(await r.hear("the report thing is sorted I think"));
  assert.deepEqual(r.did, []);
  assert.notEqual(q?.phase, "result");
});

test("an undo that must save a version first asks aloud, and yes carries it out", async () => {
  const r = rig({ prefs: { policy: "act" } });
  await r.hear("Mark the quarterly report done");
  r.state.reopen = true;
  const q = await r.hear("undo");
  assert.ok(q.phase === "confirm" && /version/.test(q.title));
  assert.equal(r.did.length, 1);
  await r.hear("yes");
  assert.deepEqual(r.did.slice(1), ["undo done Write the quarterly report"]);

  // No keeps the change, and it can still be undone later.
  const n = rig({ prefs: { policy: "act" } });
  await n.hear("Mark the quarterly report done");
  n.state.reopen = true;
  await n.hear("undo");
  await n.hear("no");
  assert.equal(n.did.length, 1);
  n.state.reopen = false;
  await n.hear("undo");
  assert.deepEqual(n.did.slice(1), ["undo done Write the quarterly report"]);
});

test("answers in a briefing are not counted as noise", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  await r.hear("thank you");
  await r.hear("thank you");
  await r.hear("next");
  await r.hear("thank you");
  await r.hear("thank you");
  assert.equal(r.state.open, 1, "two more strays after a real answer still leave the microphone open");
});

test("several things, one needing a version: the rest is done, that one is asked, one undo covers all", async () => {
  const r = rig({ prefs: { policy: "act" } });
  r.state.version = true;
  const q = await r.hear("Mark the quarterly report done and remind me to call Sam tomorrow");
  assert.ok(q.phase === "confirm" && /version/.test(q.title));
  assert.deepEqual(r.did, ["task Call Sam @2026-12-17"]);
  const v = await r.hear("yes");
  assert.deepEqual(r.did.slice(1), ["done Write the quarterly report"]);
  assert.ok(v.phase === "result" && v.undo && v.title === "Did 2 things");
  await r.hear("undo");
  assert.deepEqual(r.did.slice(2), ["undo done Write the quarterly report", "undo Call Sam"]);

  // No to the version: the reminder stays, is reported, and can be undone.
  const n = rig({ prefs: { policy: "act" } });
  n.state.version = true;
  await n.hear("Mark the quarterly report done and remind me to call Sam tomorrow");
  const left = await n.hear("no");
  assert.ok(left.phase === "result" && left.undo);
  assert.deepEqual(n.did, ["task Call Sam @2026-12-17"]);
});

test("next under a question in a briefing leaves it unanswered and moves on", async () => {
  const r = rig({ voice: true, prefs: { speak: true, policy: "always-ask" } });
  r.talk.brief("today");
  await r.settle();
  const q = over(await r.hear("done"));
  assert.equal(q?.phase, "confirm");
  const v = over(await r.hear("next"));
  assert.ok(v?.phase === "briefing" && v.index === 1, "on the second item");
  assert.deepEqual(r.did, []);
});

const both = "Mark the quarterly report done and snooze the invoice to Friday";

test("however a follow-up question ends, what was already done keeps its undo and is never called nothing", async () => {
  const ends: Record<string, (r: ReturnType<typeof rig>) => Promise<unknown>> = {
    silence: async (r) => {
      r.elapse(ANSWER_WITHIN);
      await r.settle();
    },
    closing: async (r) => r.talk.cancel(),
    "a new sentence": (r) => r.hear("search for supplier quotes"),
    no: (r) => r.hear("no"),
  };
  for (const [how, end] of Object.entries(ends)) {
    const r = rig({ prefs: { policy: "act" } });
    r.state.version = true;
    const q = await r.hear(both);
    assert.ok(q.phase === "confirm" && /version/.test(q.title), how);
    assert.deepEqual(r.did, ["snooze Send the invoice @2026-12-18"], how);
    await end(r);
    await r.settle();
    assert.ok(!r.views.some((v) => v.phase === "result" && /nothing was changed/i.test(v.title)), `${how}: no false report`);
    r.talk.cancel();
    await r.hear("undo");
    assert.deepEqual(r.did.filter((d) => d.startsWith("undo")), ["undo snooze Send the invoice"], how);
  }
});

test("undoing several things asks about the part that needs it, then takes back all of them", async () => {
  for (const said of [both, "Snooze the invoice to Friday and mark the quarterly report done", "Mark the quarterly report done and mark the invoice done"]) {
    const r = rig({ prefs: { policy: "act" } });
    await r.hear(said);
    const made = r.did.length;
    assert.equal(made, 2, said);
    r.state.reopen = true;
    let v = await r.hear("undo");
    for (let i = 0; i < 3 && over(v)?.phase === "confirm"; i++) v = await r.hear("yes");
    assert.equal(r.did.filter((d) => d.startsWith("undo")).length, 2, said);
    assert.equal(title(await r.hear("undo")), "Nothing to undo", said);
  }
});

test("a no to the question an undo asks is not a yes for next time", async () => {
  const r = rig({ prefs: { policy: "act" } });
  await r.hear("Mark the quarterly report done");
  r.state.reopen = true;
  await r.hear("undo");
  const left = await r.hear("no");
  assert.ok(left.phase === "result" && !left.actions?.length, "nothing to save as a note");
  const again = await r.hear("undo");
  assert.ok(again.phase === "confirm" && /version/.test(again.title), "asked again");
  assert.equal(r.did.length, 1);
  // Closing instead of answering approves nothing either.
  r.talk.cancel();
  const third = await r.hear("undo");
  assert.equal(third.phase, "confirm");
  await r.hear("yes");
  assert.deepEqual(r.did.slice(1), ["undo done Write the quarterly report"]);
});

test("what was said after a yes is done or accounted for, however the next question ends", async () => {
  const start = async () => {
    const r = rig();
    r.state.version = true;
    await r.hear("I finished the quarterly report");
    const q = await r.hear("yes and remind me to call Sam tomorrow");
    assert.ok(q.phase === "confirm" && /version/.test(q.title));
    return r;
  };
  // Silence: the reminder did not depend on the answer.
  let r = await start();
  r.elapse(ANSWER_WITHIN);
  await r.settle();
  assert.deepEqual(r.did, ["task Call Sam @2026-12-17"]);
  // A new sentence does not push the question, and the reminder, aside.
  r = await start();
  const v = await r.hear("search for supplier quotes");
  assert.ok(v.phase === "confirm" && /First, yes or no/.test(v.note ?? ""));
  assert.deepEqual(r.did, []);
  await r.hear("no");
  assert.deepEqual(r.did, ["task Call Sam @2026-12-17"]);
  // Closing: said, not swallowed.
  r = await start();
  r.talk.cancel();
  assert.match(title(r.view()), /^Not done: /);
  assert.deepEqual(r.did, []);
});

test("a follow-on that fails after a no is reported, and a failed yes says what else was not done", async () => {
  const r = rig();
  r.state.version = true;
  await r.hear("I finished the quarterly report");
  await r.hear("yes and remind me to call Sam tomorrow");
  r.state.fail = "capture";
  const v = await r.hear("no");
  assert.ok(v.phase === "result" && v.tone === "problem" && /disk is full/.test(v.title));

  const y = rig();
  await y.hear("I finished the quarterly report");
  y.state.fail = "finish";
  const failed = await y.hear("yes and remind me to call Sam tomorrow");
  assert.ok(failed.phase === "result" && failed.tone === "problem");
  assert.match(failed.title, /note is open.*Not done: /);
  assert.deepEqual(y.did, []);
});

test("random conversations: every change made can be taken back", async () => {
  const says = [
    "Mark the quarterly report done",
    "Snooze the invoice to Friday",
    both,
    "Snooze the invoice to Friday and mark the quarterly report done",
    "Mark the quarterly report done and remind me to call Sam tomorrow",
    "remind me to call Sam tomorrow",
    "note that the garden needs water",
    "I finished the quarterly report",
    "yes",
    "yes",
    "no",
    "yes and remind me to call Sam tomorrow",
    "undo",
    "search for supplier quotes",
    "what's due today",
    "done",
    "next",
    "done, and remind me to call Sam tomorrow",
    "yes, and note that the garden needs water",
    "never mind",
  ];
  const label = (d: string) =>
    d.startsWith("done ") ? d : d.startsWith("snooze ") ? d.replace(/ @.*$/, "") : d.startsWith("focus ") ? d : d.replace(/^(?:task|note|add|create) /, "").replace(/ (?:@|->).*$/, "");
  let seed = 20261225;
  const rand = (n: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  /** What must hold whenever the conversation is at rest. */
  const steady = (r: ReturnType<typeof rig>, where: () => string) => {
    const at = r.talk.inspect();
    const v = r.view();
    const seen = v.phase === "listening" ? v.over : v;
    const question = seen?.phase === "confirm" || seen?.phase === "choose";
    assert.ok(!at.busy, `still working ${where()}`);
    assert.ok(!at.queued || at.asking, `work queued with no question in front of it ${where()}`);
    assert.equal(at.asking, question, `a question waits exactly while it is on screen ${where()}`);
    assert.ok(!at.briefing || question || seen?.phase === "briefing", `a briefing is live behind another view ${where()}`);
    assert.notEqual(v.phase, "thinking", `stuck on working ${where()}`);
  };
  for (let round = 0; round < 250; round++) {
    const r = rig({ voice: rand(2) === 0, prefs: { speak: rand(2) === 0, assistant: rand(3) === 0, policy: (["earned", "act", "always-ask"] as const)[rand(3)] } });
    const trail: string[] = [];
    for (let step = 0; step < 10; step++) {
      if (step) steady(r, () => `(round ${round}: ${trail.join(" | ")})`);
      r.state.version = rand(3) === 0;
      r.state.reopen = rand(3) === 0;
      // The host fails now and then: a save, a completion, or the task list.
      r.state.fail = ["", "", "", "finish", "capture"][rand(5)];
      r.state.offline = rand(6) === 0;
      r.state.mic = (["", "", "", "", "", "open", "transcribe"] as const)[rand(7)];
      const op = rand(says.length + 13);
      if (r.state.fail || r.state.offline || r.state.mic) trail.push(`[${r.state.fail}${r.state.offline ? " offline" : ""} ${r.state.mic}]`);
      if (op === says.length) {
        trail.push("(silence)");
        r.elapse(ANSWER_WITHIN);
        await r.settle();
      } else if (op === says.length + 1) {
        trail.push("(close)");
        r.talk.cancel();
      } else if (op === says.length + 2) {
        trail.push("(yes button)");
        r.talk.answer(true);
        await r.settle();
      } else if (op === says.length + 3) {
        trail.push("(brief button)");
        r.talk.brief("today");
        await r.settle();
      } else if (op === says.length + 4) {
        trail.push("(next button)");
        r.talk.session("next");
        await r.settle();
      } else if (op === says.length + 5) {
        trail.push("(pick 1)");
        r.talk.pick(0);
        await r.settle();
      } else if (op === says.length + 6) {
        trail.push("(fix)");
        r.talk.correct("note that the car needs oil");
        await r.settle();
      } else if (op === says.length + 8) {
        trail.push("(undo button)");
        r.talk.undo();
        await r.settle();
      } else if (op === says.length + 12) {
        // The task list never answers; the user closes, carries on, and then it answers.
        trail.push("(task list hangs, let go, answers late)");
        let answer = () => {};
        r.state.reading = new Promise<void>((done) => (answer = done));
        await r.begin(says[rand(says.length)]);
        r.state.now += STUCK_AFTER;
        r.talk.cancel();
        r.state.reading = null;
        await r.hear(says[rand(says.length)]);
        await r.settle();
        answer();
        await r.settle();
      } else if (op === says.length + 9) {
        trail.push("(typing a fix)");
        r.talk.hold();
        await r.settle();
      } else if (op === says.length + 10) {
        trail.push("(fix given up)");
        r.talk.release();
        await r.settle();
      } else if (op === says.length + 11) {
        // The host never answers the transcription.
        trail.push("(transcription hangs)");
        r.state.mic = "";
        if (!r.state.open) await r.talk.start();
        r.state.mic = "hang";
        r.state.next = "I finished the quarterly report";
        void r.talk.stop();
        await r.settle();
        r.elapse(HEARD_WITHIN);
        await r.settle();
        r.state.mic = "";
      } else if (op === says.length + 7) {
        // Close while a "done" is still being carried out.
        trail.push("(done, closed mid-way)");
        const release = r.holdDone();
        await r.begin("Mark the quarterly report done and remind me to call Sam tomorrow");
        r.talk.cancel();
        await release();
      } else {
        trail.push(says[op]);
        await r.hear(says[op]);
        await r.settle();
      }
    }
    steady(r, () => `(round ${round}: ${trail.join(" | ")})`);
    // Take everything back, answering yes to anything an undo asks.
    r.talk.cancel();
    await r.settle();
    r.state.version = false;
    r.state.fail = "";
    r.state.offline = false;
    r.state.mic = "";
    for (let i = 0; i < 60; i++) {
      let v = await r.hear("undo");
      for (let k = 0; k < 4 && over(v)?.phase === "confirm"; k++) v = await r.hear("yes");
      if (title(v) === "Nothing to undo") break;
    }
    const open = new Map<string, number>();
    for (const d of r.did) {
      if (/^(?:open|search) /.test(d)) continue;
      const back = d.startsWith("undo ");
      const key = back ? d.slice(5) : label(d);
      open.set(key, (open.get(key) ?? 0) + (back ? -1 : 1));
    }
    const left = [...open].filter(([, n]) => n !== 0);
    assert.deepEqual(left, [], `round ${round}: ${trail.join(" | ")}\n${r.did.join("\n")}`);
  }
});

test("done uses the task as it is now, not as it was when the list was read", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  // Something saved meanwhile gives the task a new revision.
  r.state.tasks = r.state.tasks.map((t) => ({ ...t, revision: "newer" }));
  let used: string | undefined;
  const actions = r.actions();
  const finish = actions.finish;
  actions.finish = (task, ok) => ((used = task.revision), finish(task, ok));
  await r.hear("done");
  assert.equal(used, "newer");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
});

const notDone = (v: VoiceView | undefined) =>
  (v?.phase === "result" ? [v.title, ...(v.lines ?? [])] : v?.phase === "briefing" ? [v.note ?? ""] : []).find((t) => /Not done: /.test(t)) ?? "";

test("closing while a yes is carried out says what was left undone, and keeps the undo for what was done", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  await r.hear("I finished the quarterly report");
  const release = r.holdDone();
  await r.begin("yes and remind me to call Sam tomorrow");
  r.talk.cancel();
  await release();
  assert.deepEqual(r.did, ["done Write the quarterly report"]);
  assert.match(notDone(r.view()), /call Sam/i);
  await r.hear("undo");
  assert.deepEqual(r.did.slice(1), ["undo done Write the quarterly report"]);

  // The same in a briefing: "done, and remind me to…".
  const b = rig({ voice: true, prefs: { speak: true } });
  b.talk.brief("today");
  await b.settle();
  const free = b.holdDone();
  await b.begin("done, and remind me to call Sam tomorrow");
  b.talk.cancel();
  await free();
  assert.deepEqual(b.did, ["done Write the quarterly report"]);
  assert.match(notDone(b.view()), /call Sam/i);
});

test("a compound closed mid-way reports the step it never asked about, and does not speak after closing", async () => {
  const r = rig({ voice: true, prefs: { speak: true, policy: "act" } });
  r.state.version = true;
  const release = r.holdDone();
  await r.begin("Snooze the invoice to Friday and mark the quarterly report done");
  r.talk.cancel();
  const said = r.spoken.length;
  await release();
  assert.deepEqual(r.did, ["snooze Send the invoice @2026-12-18"]);
  assert.match(notDone(r.view()), /quarterly report/);
  assert.ok(!r.spoken.slice(said).some((t) => /version/i.test(t)), "no question read out to a closed panel");
  assert.equal(r.state.open, 0);
  await r.hear("undo");
  assert.deepEqual(r.did.slice(1), ["undo snooze Send the invoice"]);
});

test("starting a briefing, or never mind, over a question says what waited behind it", async () => {
  const start = async () => {
    const r = rig();
    r.state.version = true;
    await r.hear("I finished the quarterly report");
    await r.hear("yes and remind me to call Sam tomorrow");
    return r;
  };
  let r = await start();
  r.talk.brief("today");
  await r.settle();
  const v = r.view();
  assert.ok(v.phase === "briefing" && /^Not done: .*call Sam/i.test(v.note ?? ""));
  assert.deepEqual(r.did, []);
  r = await start();
  await r.hear("never mind");
  assert.match(notDone(r.view()), /call Sam/i);
  assert.deepEqual(r.did, []);
});

test("fix waits for the question its undo asks, and a no leaves the correction unapplied", async () => {
  const r = rig({ prefs: { policy: "act" } });
  await r.hear("Mark the quarterly report done");
  r.state.reopen = true;
  r.talk.correct("Note that the garden needs water");
  await r.settle();
  assert.equal(over(r.view())?.phase, "confirm");
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report", "undo done Write the quarterly report", "note The garden needs water"]);

  const n = rig({ prefs: { policy: "act" } });
  await n.hear("Mark the quarterly report done");
  n.state.reopen = true;
  n.talk.correct("Note that the garden needs water");
  await n.settle();
  const left = await n.hear("no");
  assert.ok(left.phase === "result" && /correction was not applied/.test(left.detail ?? ""));
  assert.deepEqual(n.did, ["done Write the quarterly report"]);
});

test("a briefing answer that fails is not papered over by what was said after it", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  r.state.fail = "finish";
  const v = over(await r.hear("done, and remind me to call Sam tomorrow"));
  assert.ok(v?.phase === "briefing" && /note is open/.test(v.note ?? "") && /Not done: /.test(v.note ?? ""));
  assert.deepEqual(r.did, []);
});

test("every choice is read out, however long the titles", async () => {
  const long = (who: string) => item(`Send the invoice for the autumn conference catering and equipment hire to ${who}`, today);
  const tasks = ["Alexandra", "Bartholomew", "Christopher", "Dominique"].map(long);
  const r = rig({ voice: true, prefs: { speak: true }, tasks });
  const v = over(await r.hear("mark the invoice done"));
  assert.equal(v?.phase, "choose");
  const said = r.spoken.join(" ");
  for (const who of ["Alexandra", "Bartholomew", "Christopher", "Dominique"]) assert.ok(said.includes(who), who);
});

test("when the task list cannot be read, nothing is guessed from an empty one", async () => {
  const r = rig();
  r.state.offline = true;
  for (const said of ["I finished the quarterly report", "Mark the quarterly report done", "When is the invoice due?"]) {
    const v = await r.hear(said);
    assert.ok(v.phase === "result" && v.tone === "problem" && /couldn’t read your tasks/.test(v.title), said);
  }
  assert.deepEqual(r.did, []);
  // A note said on purpose, and a plain thought, are still kept.
  await r.hear("note that the garden needs water");
  await r.hear("Sara called about the venue");
  assert.deepEqual(r.did, ["note The garden needs water", "note Sara called about the venue"]);
});

test("that means nothing after a sentence about several tasks", async () => {
  const r = rig({ prefs: { policy: "act" } });
  await r.hear("Snooze the quarterly report and the invoice to Friday");
  const made = r.did.length;
  assert.equal(made, 2);
  await r.hear("Mark that done");
  assert.equal(r.did.length, made);
});

test("a snooze months away is asked about in a briefing too", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  const v = over(await r.hear("snooze to June 1"));
  assert.equal(v?.phase, "confirm");
  assert.deepEqual(r.did, []);
});

test("queued work never runs under a later, unrelated yes", async () => {
  // The task list goes unreadable while a question with a reminder behind it waits.
  const r = rig();
  r.state.version = true;
  await r.hear("I finished the quarterly report");
  await r.hear("yes and remind me to call Sam tomorrow");
  r.state.offline = true;
  const v = await r.hear("snooze the invoice to Friday");
  assert.ok(v.phase === "confirm" && /couldn’t read your tasks/.test(v.note ?? ""), "the question stays");
  r.state.offline = false;
  await r.hear("no");
  assert.deepEqual(r.did, ["task Call Sam @2026-12-17"]);
  assert.equal(r.talk.inspect().queued, 0);

  // One follow-on fails: the ones behind it are reported, not kept for later.
  const f = rig({ prefs: { policy: "act" } });
  f.state.version = true;
  await f.hear("Mark the quarterly report done and mark the invoice done");
  await f.hear("yes, and note that the garden needs water");
  f.state.fail = "capture";
  const failed = await f.hear("yes, and add to Project Atlas: call the supplier");
  assert.equal(f.talk.inspect().queued, 0);
  assert.ok(failed.phase === "result" && failed.tone === "problem" && /disk is full/.test(failed.title));
  assert.match(notDone(failed), /Atlas/i);
  f.state.fail = "";
  await f.hear("Snooze the invoice to Friday");
  assert.ok(!f.did.some((d) => d.startsWith("add ")), "the Atlas line never turns up later");
});

test("in a briefing, buttons under a question leave nothing waiting unseen", async () => {
  // Next: the reminder that waited behind the question is reported on the briefing.
  const r = rig({ voice: true, prefs: { speak: true, policy: "always-ask" } });
  r.talk.brief("today");
  await r.settle();
  assert.equal(over(await r.hear("done, and remind me to call Sam tomorrow"))?.phase, "confirm");
  r.talk.session("next");
  await r.settle();
  const v = over(r.view());
  assert.ok(v?.phase === "briefing" && /Not done: .*call Sam/i.test(v.note ?? ""));
  assert.deepEqual(r.did, []);

  // Undo: the question is withdrawn with it, so a later yes answers nothing.
  const u = rig({ voice: true, prefs: { speak: true, policy: "always-ask" } });
  u.talk.brief("today");
  await u.settle();
  await u.hear("done");
  u.talk.undo();
  await u.settle();
  assert.equal(u.talk.inspect().asking, false);
  await u.hear("yes");
  assert.deepEqual(u.did, []);
});

test("a briefing answer that fails after yes, and … keeps the failure on screen", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.state.version = true;
  r.talk.brief("today");
  await r.settle();
  await r.hear("done");
  r.state.fail = "finish";
  const v = over(await r.hear("yes, and remind me to call Sam tomorrow"));
  assert.ok(v?.phase === "briefing" && /note is open/.test(v.note ?? "") && /Not done: /.test(v.note ?? ""));
  assert.deepEqual(r.did, []);
});

test("offline in a briefing pauses in place instead of hiding the briefing behind an error", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  r.state.offline = true;
  const v = over(await r.hear("I sent the invoice"));
  assert.ok(v?.phase === "briefing" && /couldn’t read your tasks/.test(v.note ?? ""));
  assert.equal(r.talk.inspect().briefing, true);
});

test("time to answer starts once the question has been read out", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  let heard = () => {};
  r.slow(new Promise<void>((done) => (heard = done)));
  await r.begin("I finished the quarterly report");
  await r.settle();
  // Still being read out when a timer set at the start would have fired.
  r.elapse(ANSWER_WITHIN);
  await r.settle();
  assert.equal(r.talk.inspect().asking, true, "not withdrawn mid-sentence");
  heard();
  await r.settle();
  assert.equal(r.talk.inspect().asking, true);
});

test("a microphone or transcription failure keeps the question, or the briefing, that was waiting", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  r.state.mic = "transcribe";
  const v = await r.hear("yes");
  assert.ok(v.phase === "confirm" && /Network request failed/.test(v.note ?? ""), "the question is still there");
  r.state.mic = "";
  await r.hear("yes");
  assert.deepEqual(r.did, ["done Write the quarterly report"]);

  const b = rig({ voice: true, prefs: { speak: true } });
  b.talk.brief("today");
  await b.settle();
  b.state.mic = "transcribe";
  const w = over(await b.hear("done"));
  assert.ok(w?.phase === "briefing" && /Network request failed/.test(w.note ?? ""));
  assert.equal(b.talk.inspect().briefing, true);
  assert.deepEqual(b.did, []);

  // No working microphone: the briefing becomes a list worked with the buttons.
  const m = rig({ voice: true, prefs: { speak: true } });
  m.state.mic = "open";
  m.talk.brief("today");
  await m.settle();
  const list = m.view();
  assert.ok(list.phase === "briefing" && /microphone could not be opened/.test(list.note ?? ""));
  m.talk.session("done");
  await m.settle();
  assert.deepEqual(m.did, ["done Write the quarterly report"]);
});

test("a briefing answer is said back before the next item, and a repaired mishearing is asked about", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  const before = r.spoken.length;
  await r.hear("done");
  assert.match(r.spoken.slice(before).join(" | "), /^Done\. /, "what was done comes first");
  const s = r.spoken.length;
  await r.hear("snooze");
  assert.match(r.spoken.slice(s).join(" | "), /^Snoozed until tomorrow/);
});

test("closing during a briefing still shows the change that then completes", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  const release = r.holdDone();
  await r.begin("done");
  r.talk.cancel();
  await release();
  const v = r.view();
  assert.ok(v.phase === "result" && v.undo && v.title === "Marked done");
});

test("an invited microphone that never reports anything is closed, so its question can time out", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  await r.begin("I finished the quarterly report");
  await r.settle();
  assert.equal(r.state.open, 1, "listening for the answer");
  // The host never reports a level or an end.
  r.elapse(MIC_SILENT);
  await r.settle();
  assert.equal(r.state.open, 0);
  assert.equal(r.talk.inspect().asking, true, "the question waits on screen");
  r.elapse(ANSWER_WITHIN);
  await r.settle();
  assert.equal(r.talk.inspect().asking, false, "and is withdrawn in the end");
});

test("a recording that stops by itself is stopped at its longest length even if the host never says so", async () => {
  const r = rig({ prefs: { autoStop: true } });
  await r.talk.start();
  assert.equal(r.state.open, 1);
  r.state.next = "Sara called";
  r.elapse(MIC_LONGEST);
  await r.settle();
  assert.equal(r.state.open, 0);
  assert.deepEqual(r.did, ["note Sara called"]);
  // One the user holds open by hand is theirs to close.
  const m = rig({ prefs: { autoStop: false } });
  await m.talk.start();
  m.elapse(MIC_LONGEST);
  m.elapse(MIC_SILENT);
  await m.settle();
  assert.equal(m.state.open, 1);
});

test("typing a correction: nothing is read, no microphone opens and no answer is counted down", async () => {
  // Fix pressed while the question is still being read out.
  const r = rig({ voice: true, prefs: { speak: true } });
  let said = () => {};
  r.slow(new Promise<void>((done) => (said = done)));
  await r.begin("I finished the quarterly report");
  assert.equal(phase(r.view()), "confirm");
  r.talk.hold();
  said();
  await r.settle();
  assert.equal(r.state.open, 0, "the answer microphone stays shut");
  assert.equal(phase(r.view()), "confirm", "and the question, with its box, stays as it was");
  r.elapse(ANSWER_WITHIN);
  await r.settle();
  assert.equal(r.talk.inspect().asking, true, "the time to answer does not run while typing");
  // Given up: the question waits again, with its time to answer.
  r.talk.release();
  r.elapse(ANSWER_WITHIN);
  await r.settle();
  assert.equal(r.talk.inspect().asking, false);
  assert.deepEqual(r.did, []);

  // Fix pressed with the answer microphone already open: it closes.
  const m = rig({ voice: true, prefs: { speak: true } });
  await m.begin("I finished the quarterly report");
  await m.settle();
  assert.equal(m.state.open, 1);
  m.talk.hold();
  assert.equal(m.state.open, 0);
  assert.equal(phase(m.view()), "confirm");
  // The corrected words are read afresh and the old question is gone.
  m.talk.correct("I sent the invoice");
  await m.settle();
  const v = m.view();
  assert.ok(title(v.phase === "listening" && v.over ? v.over : v).includes("Send the invoice"), JSON.stringify(v));

  // With "keep listening" on, the follow-up microphone closes and the result keeps its Undo.
  const f = rig({ voice: true, prefs: { speak: true, followUp: true } });
  await f.hear("Sara called about the venue");
  await f.settle();
  assert.equal(f.state.open, 1, "follow-up microphone");
  f.talk.hold();
  assert.equal(f.state.open, 0);
  const shown = f.view();
  assert.ok(shown.phase === "result" && shown.undo);
});

test("transcribing that never answers is given up, and voice works again", async () => {
  const r = rig();
  await r.talk.start();
  r.state.mic = "hang";
  void r.talk.stop();
  await r.settle();
  assert.equal(phase(r.view()), "thinking");
  r.elapse(HEARD_WITHIN);
  await r.settle();
  const v = r.view();
  assert.ok(v.phase === "result" && v.tone === "problem" && /did not answer/.test(v.title), JSON.stringify(v));
  assert.equal(r.talk.inspect().busy, false);
  r.state.mic = "";
  await r.hear("Sara called");
  assert.deepEqual(r.did, ["note Sara called"]);

  // With a question waiting, the question stays.
  const q = rig();
  await q.hear("I finished the quarterly report");
  await q.talk.start();
  q.state.mic = "hang";
  void q.talk.stop();
  await q.settle();
  q.elapse(HEARD_WITHIN);
  await q.settle();
  assert.equal(phase(q.view()), "confirm");
  assert.equal(q.talk.inspect().asking, true);
});

test("an answer called off while it is transcribed cannot end a later recording", async () => {
  const q = rig();
  await q.hear("I finished the quarterly report");
  await q.talk.start();
  q.state.mic = "hang";
  void q.talk.stop();
  await q.settle();
  q.talk.quiet();
  await q.settle();
  assert.equal(phase(q.view()), "confirm");
  assert.equal(q.state.dropped, 1, "called off once");
  // Its deadline passes while the recorder may hold the next recording.
  q.elapse(HEARD_WITHIN);
  await q.settle();
  assert.equal(q.state.dropped, 1, "the old deadline cancels nothing");
});

test("work whose host never comes back does not lock the panel: it says so, and closing lets go", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  const release = r.holdDone();
  r.talk.answer(true);
  await r.settle();
  assert.equal(r.talk.inspect().busy, true);
  r.talk.cancel();
  // Too soon to give up on it: asking again is answered, not ignored.
  await r.talk.start();
  const waiting = r.view();
  assert.ok(waiting.phase === "result" && /Still working/.test(waiting.title), JSON.stringify(waiting));
  assert.equal(r.state.open, 0);
  // Long enough: closing lets go of it and voice works.
  r.state.now += STUCK_AFTER;
  r.talk.cancel();
  assert.equal(r.talk.inspect().busy, false);
  await r.hear("Sara called");
  assert.ok(r.did.includes("note Sara called"));
  // If the host answers after all, what it did is not hidden and newer work is not disturbed.
  await release();
  assert.ok(r.did.includes("done Write the quarterly report"));
  assert.equal(r.talk.inspect().busy, false);
  await r.hear("undo");
  assert.ok(r.did.some((d) => d.startsWith("undo")));
});

test("a note that cannot be saved beside a briefing leaves the briefing where it was", async () => {
  const r = rig();
  r.talk.brief();
  await r.settle();
  assert.equal(phase(r.view()), "briefing");
  r.state.fail = "capture";
  const v = await r.hear("note that the garden needs water");
  assert.ok(v.phase === "briefing" && /disk is full/.test(v.note ?? ""), JSON.stringify(v));
  assert.equal(r.talk.inspect().briefing, true);
});

test("closing a question is not a no: trust is left as it was", async () => {
  const r = rig();
  r.state.ledger = { v: 1, kinds: { done: { ok: 2, streak: 2, undone: 0 } } };
  await r.hear("I finished the quarterly report");
  r.talk.cancel();
  assert.equal(r.state.ledger.kinds.done?.streak, 2);
});

test("closing while one sentence's changes are carried out stops there and says what was left", async () => {
  const r = rig({ prefs: { policy: "act" } });
  const release = r.holdDone();
  await r.begin("Mark the quarterly report done and remind me to call Sam tomorrow");
  r.talk.cancel();
  await release();
  assert.deepEqual(r.did, ["done Write the quarterly report"], "the reminder was not started");
  const v = r.view();
  assert.ok(v.phase === "result" && v.undo, JSON.stringify(v));
  assert.ok([v.title, ...(v.lines ?? [])].some((l) => /Not done: .*call Sam/i.test(l)), JSON.stringify(v));
  await r.hear("undo");
  assert.deepEqual(r.did.slice(1), ["undo done Write the quarterly report"]);
});

// Work that was let go of (its host hung, the panel was closed) and whose host
// answers later, after the conversation has moved on.
test("a yes that was let go of is not carried out later, behind the user's back", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  // The yes is spoken, and reading the task list for it never comes back.
  let answer = () => {};
  r.state.reading = new Promise<void>((done) => (answer = done));
  await r.begin("yes");
  r.state.now += STUCK_AFTER;
  r.talk.cancel();
  r.state.reading = null;
  await r.hear("Note that the garden needs water");
  assert.deepEqual(r.did, ["note The garden needs water"]);
  // The old read answers at last.
  answer();
  await r.settle();
  assert.deepEqual(r.did, ["note The garden needs water"], "the cancelled yes changed nothing");
  assert.equal(r.state.ledger.kinds.done?.streak ?? 0, 0);
});

test("a change that lands late never replaces a newer question, and earns no trust", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  const release = r.holdDone();
  r.talk.answer(true);
  await r.settle();
  r.state.now += STUCK_AFTER;
  r.talk.cancel();
  // A newer question is on screen when the old completion lands.
  await r.hear("I sent the invoice");
  const asked = r.view();
  assert.equal(phase(asked), "confirm");
  await release();
  assert.deepEqual(r.view(), asked, "the question is still there, untouched");
  assert.equal(r.talk.inspect().asking, true);
  assert.ok(r.did.includes("done Write the quarterly report"), "the host did finish it");
  assert.equal(r.state.ledger.kinds.done?.streak ?? 0, 0, "which earns nothing");
  // The answer still answers, and the late change is said with what comes next.
  const v = await r.hear("no");
  assert.ok(v.phase === "result" && (v.lines ?? []).some((l) => /Finished late: Done: Write the quarterly report/.test(l)), JSON.stringify(v));
  // ...and can be taken back.
  await r.hear("undo");
  assert.ok(r.did.includes("undo done Write the quarterly report"));
});

test("a sentence let go of while the task list was being read is not acted on afterwards", async () => {
  const r = rig({ prefs: { policy: "act" } });
  let answer = () => {};
  r.state.reading = new Promise<void>((done) => (answer = done));
  await r.begin("Mark the quarterly report done");
  r.state.now += STUCK_AFTER;
  r.talk.cancel();
  r.state.reading = null;
  await r.hear("Sara called");
  answer();
  await r.settle();
  assert.deepEqual(r.did, ["note Sara called"]);
});

test("a note whose save lands late is kept, shown and can be undone", async () => {
  const r = rig();
  let saved = () => {};
  r.state.hold = new Promise<void>((done) => (saved = done));
  await r.begin("Sara called about the venue");
  r.state.now += STUCK_AFTER;
  r.talk.cancel();
  r.state.hold = null;
  saved();
  await r.settle();
  const v = r.view();
  assert.ok(v.phase === "result" && v.undo && /Finished late/.test(v.title), JSON.stringify(v));
  await r.hear("undo");
  assert.deepEqual(r.did, ["note Sara called about the venue", "undo Sara called about the venue"]);
});

test("fixing the words under a question the sentence stopped at takes back what it had already done", async () => {
  const r = rig({ prefs: { policy: "act" } });
  r.state.version = true;
  const v = await r.hear("Remind me to call Bob tomorrow and mark the quarterly report done");
  assert.equal(phase(v), "confirm", "the version question");
  assert.equal(r.did.length, 1, "the reminder is saved");
  r.state.version = false;
  r.talk.correct("Remind me to call Rob tomorrow and mark the quarterly report done");
  await r.settle();
  const made = r.did.filter((d) => d.startsWith("task ")).length - r.did.filter((d) => d.startsWith("undo ") && /Bob/.test(d)).length;
  assert.equal(made, 1, r.did.join(" | "));
  assert.ok(r.did.some((d) => /^task .*Rob/.test(d)) && r.did.some((d) => /^undo .*Bob/.test(d)), r.did.join(" | "));
});

test("Undo answers while the briefing's closing words are being read", async () => {
  const r = rig({ voice: true, prefs: { speak: true } });
  r.talk.brief("today");
  await r.settle();
  await r.hear("next");
  // The last item is (mis)heard as done; the closing words then take a while.
  let said = () => {};
  r.slow(new Promise<void>((done) => (said = done)));
  await r.begin("done");
  await r.settle();
  assert.ok(r.did.includes("done Send the invoice"), r.did.join(" | "));
  assert.equal(r.talk.inspect().busy, false, "not held up by the reading");
  r.talk.undo();
  await r.settle();
  assert.ok(r.did.includes("undo done Send the invoice"), r.did.join(" | "));
  said();
  await r.settle();
});

test("a microphone that never opens is given up, and closing gives it up at once", async () => {
  const r = rig();
  r.state.mic = "prompt";
  void r.talk.start();
  await r.settle();
  r.elapse(OPEN_WITHIN);
  await r.settle();
  const v = r.view();
  assert.ok(v.phase === "result" && v.tone === "problem" && /did not open/.test(v.title), JSON.stringify(v));
  r.state.mic = "";
  await r.hear("Sara called");
  assert.deepEqual(r.did, ["note Sara called"]);
  // Closed while still opening: the next press works straight away.
  const c = rig();
  c.state.mic = "prompt";
  void c.talk.start();
  await c.settle();
  c.talk.cancel();
  c.state.mic = "";
  await c.hear("Sara called");
  assert.deepEqual(c.did, ["note Sara called"]);
});

// ── The assistant ───────────────────────────────────────────────────────────

test("with the assistant on, a request is handed to it, shown as it works, said and undoable", async () => {
  const r = rig({ voice: true, prefs: { assistant: true, speak: true } });
  r.state.reply = { say: "The cheapest is 412 euros with one stop. I wrote up the options.", note: "notes/research/flights.md" };
  let finish = () => {};
  r.state.thinking = new Promise<void>((done) => (finish = done));
  await r.begin("Find me the cheapest flights from Barcelona to Houston");
  const working = r.view();
  assert.ok(working.phase === "assistant" && working.steps.length === 1, JSON.stringify(working));
  finish();
  await r.settle();
  const v = r.view();
  const shown = v.phase === "listening" && v.over ? v.over : v;
  assert.ok(shown.phase === "result" && shown.title === "The cheapest is 412 euros with one stop." && shown.detail === "I wrote up the options.", JSON.stringify(shown));
  assert.ok(shown.phase === "result" && shown.note === "notes/research/flights.md" && shown.undo);
  assert.deepEqual(r.state.asked, [{ text: "Find me the cheapest flights from Barcelona to Houston", images: [], session: undefined }]);
  assert.ok(r.spoken.includes("The cheapest is 412 euros with one stop. I wrote up the options."), r.spoken.join(" | "));
  r.talk.cancel();
  await r.hear("undo");
  assert.ok(r.did.includes("undo assistant Find me the cheapest flights from Barcelona to Houston"), r.did.join(" | "));
});

test("switched off, nothing goes to the assistant, and Cortex's own commands never do", async () => {
  const off = rig();
  await off.hear("Find me the cheapest flights from Barcelona to Houston");
  assert.deepEqual(off.state.asked, []);
  assert.deepEqual(off.did, ["note Find me the cheapest flights from Barcelona to Houston"]);

  const on = rig({ prefs: { assistant: true } });
  assert.equal(phase(await on.hear("I finished the quarterly report")), "confirm");
  await on.hear("yes");
  await on.hear("Note that the garden needs water");
  await on.hear("Remind me to call Sam tomorrow");
  await on.hear("undo");
  assert.deepEqual(on.state.asked, [], "none of these is a request for the assistant");
  assert.ok(on.did.includes("note The garden needs water") && on.did.includes("done Write the quarterly report"));
  // Called by name, it gets the sentence whatever it could have meant.
  await on.hear("Claude, remind me why the sky is blue");
  assert.deepEqual(on.state.asked.map((a) => a.text), ["remind me why the sky is blue"]);
});

test("the assistant can ask, and what is said next is the answer, in the same conversation", async () => {
  const r = rig({ voice: true, prefs: { assistant: true, speak: true } });
  r.state.pictures = ["assets/lunch.jpg"];
  r.state.reply = { say: "That looks like chicken and rice, about 600 calories.", question: "Can you weigh the rice?", changes: false };
  await r.hear("Log this");
  await r.settle();
  assert.deepEqual(r.state.asked[0], { text: "Log this", images: ["assets/lunch.jpg"], session: undefined });
  assert.deepEqual(r.state.pictures, [], "the picture went with the request");
  const asked = r.view();
  const q = asked.phase === "listening" && asked.over ? asked.over : asked;
  assert.ok(q.phase === "result" && q.awaiting && q.title === "Can you weigh the rice?", JSON.stringify(q));
  assert.equal(r.state.open, 1, "the microphone opened for the answer");
  assert.ok(r.spoken.some((line) => /Can you weigh the rice\?/.test(line)));
  // Words that would otherwise be a command or a note are the answer here.
  r.state.reply = { say: "Logged 540 calories and 42 grams of protein.", note: "collections/food-log/lunch.md" };
  await r.hear("180 grams");
  await r.settle();
  assert.deepEqual(r.state.asked[1], { text: "180 grams", images: [], session: "s1" });
  // A later, unrelated request soon after continues the same conversation.
  r.talk.cancel();
  await r.hear("And what about dinner");
  assert.equal(r.state.asked[2].session, "s1");
  r.talk.cancel();
  r.state.now += 11 * 60_000;
  await r.hear("What is the tallest mountain");
  assert.equal(r.state.asked[3].session, undefined, "long after, it is a new conversation");
});

test("never mind calls off the assistant's question, and closing stops its work", async () => {
  const r = rig({ prefs: { assistant: true } });
  r.state.reply = { say: "About 600 calories.", question: "Can you weigh the rice?", changes: false };
  await r.hear("Log my lunch");
  await r.hear("never mind");
  assert.equal(phase(r.view()), "idle");
  assert.equal(r.state.asked.length, 1);
  // "Never mind" ended it: the next sentence is not an answer.
  r.state.reply = { say: "Done." };
  await r.hear("Note that the car needs oil");
  assert.equal(r.state.asked.length, 1);

  const c = rig({ prefs: { assistant: true } });
  let finish = () => {};
  c.state.thinking = new Promise<void>((done) => (finish = done));
  await c.begin("Research standing desks");
  c.talk.cancel();
  assert.equal(c.state.cancels > 0, true, "closing tells the assistant to stop");
  finish();
  await c.settle();
  // What it had already written is not hidden.
  const v = c.view();
  assert.ok(v.phase === "result" && v.undo, JSON.stringify(v));
  assert.equal(c.talk.inspect().busy, false);
});

test("when the assistant fails, the words are not lost", async () => {
  const r = rig({ prefs: { assistant: true } });
  r.state.reply = { say: "", fail: "Claude Code is not signed in." };
  const v = await r.hear("Find me a recipe for paella");
  assert.ok(v.phase === "result" && v.tone === "problem" && v.detail === "Claude Code is not signed in." && v.actions?.includes("save-note"), JSON.stringify(v));
  r.talk.saveHeard();
  await r.settle();
  assert.deepEqual(r.did, ["note Find me a recipe for paella"]);
});

test("closing only the microphone keeps the card it was open over, and uses nothing that was said", async () => {
  // Over a question: the question waits again, with its time to answer.
  const q = rig({ voice: true, prefs: { speak: true } });
  await q.begin("I finished the quarterly report");
  await q.settle();
  assert.equal(q.state.open, 1, "the answer microphone");
  q.talk.quiet();
  assert.equal(q.state.open, 0);
  assert.equal(phase(q.view()), "confirm");
  assert.equal(q.talk.inspect().asking, true);
  assert.deepEqual(q.did, []);
  q.elapse(ANSWER_WITHIN);
  await q.settle();
  assert.equal(q.talk.inspect().asking, false, "unanswered, it still times out");

  // Over a result (the follow-up microphone): the result stays, with its Undo.
  const f = rig({ voice: true, prefs: { speak: true, followUp: true } });
  await f.hear("Sara called about the venue");
  await f.settle();
  assert.equal(f.state.open, 1, "follow-up microphone");
  f.talk.quiet();
  assert.equal(f.state.open, 0);
  const shown = f.view();
  assert.ok(shown.phase === "result" && shown.undo);

  // With nothing under it, closing the microphone closes voice.
  const m = rig();
  await m.talk.start();
  m.talk.quiet();
  assert.equal(phase(m.view()), "idle");
});

test("an answer called off while it is turned into words is not used, and the question waits again", async () => {
  const q = rig({ voice: true, prefs: { speak: true } });
  await q.begin("I finished the quarterly report");
  await q.settle();
  assert.equal(q.state.open, 1, "the answer microphone");
  q.state.next = "yes";
  // The recorder never answers: the question must not wait for it.
  q.state.mic = "hang";
  void q.talk.stop();
  q.talk.quiet();
  await q.settle();
  assert.equal(phase(q.view()), "confirm", "back at once");
  assert.equal(q.talk.inspect().asking, true);
  assert.equal(q.talk.inspect().busy, false, "and its buttons answer");
  assert.deepEqual(q.did, [], "the yes was not used");
  q.state.mic = "";
  q.talk.answer(true);
  await q.settle();
  assert.deepEqual(q.did, ["done Write the quarterly report"]);

  // In a briefing it is not taken for silence, which would move on.
  const b = rig({ voice: true, prefs: { speak: true } });
  b.talk.brief("today");
  await b.settle();
  assert.equal(b.state.open, 1, "listening after the first item");
  b.state.next = "done";
  const ended = b.talk.stop();
  b.talk.quiet();
  await ended;
  await b.settle();
  const v = b.view();
  assert.ok(v.phase === "briefing" && v.index === 0 && !v.done.length);
  assert.deepEqual(b.did, []);
});

test("a question is not withdrawn under the pointer or the keyboard, and gets its time again in full", async () => {
  const r = rig();
  await r.hear("I finished the quarterly report");
  assert.equal(phase(r.view()), "confirm");
  r.talk.stay();
  r.elapse(ANSWER_WITHIN - ANSWER_WARNING);
  r.elapse(ANSWER_WITHIN);
  await r.settle();
  assert.equal(phase(r.view()), "confirm", "someone is at it");
  assert.equal(r.closing.at(-1), null);
  r.talk.leave();
  r.elapse(ANSWER_WITHIN);
  await r.settle();
  assert.equal(title(r.view()), "No answer, so nothing was changed");
});

test("giving a correction up does not start a result closing that was going to stay", async () => {
  const r = rig();
  await r.hear("Mark the zeppelin done");
  const shown = r.view();
  assert.ok(shown.phase === "result" && shown.tone === "problem", "a problem stays until closed");
  assert.notEqual(typeof r.closing.at(-1), "number");
  r.talk.hold();
  r.talk.release();
  assert.notEqual(typeof r.closing.at(-1), "number", "still not counting");
  r.elapse(5000);
  r.elapse(9000);
  await r.settle();
  assert.equal(r.view(), shown);

  // One that was closing by itself gets its time again.
  const s = rig();
  await s.hear("Sara called about the venue");
  assert.equal(s.closing.at(-1), 9000);
  s.talk.hold();
  assert.equal(s.closing.at(-1), null);
  s.talk.release();
  assert.equal(s.closing.at(-1), 9000);
});

test("a result does not close under the pointer or the keyboard, and gets its time again in full", async () => {
  const r = rig();
  await r.hear("Sara called about the venue");
  assert.equal(phase(r.view()), "result");
  // The panel is told when the count to closing starts and stops.
  assert.equal(r.closing.at(-1), 9000);
  r.talk.stay();
  assert.equal(r.closing.at(-1), "paused", "the count waits, and the panel is told");
  r.elapse(9000);
  await r.settle();
  assert.equal(phase(r.view()), "result", "someone is at it");
  r.talk.leave();
  assert.equal(r.closing.at(-1), 9000);
  r.elapse(9000);
  await r.settle();
  assert.equal(phase(r.view()), "idle");
  assert.equal(r.closing.at(-1), null);

  // A result that arrives while someone is already in the panel waits too.
  const s = rig();
  s.talk.stay();
  await s.hear("Sara called about the venue");
  assert.equal(s.closing.at(-1), "paused", "the line is there from the start, waiting");
  s.elapse(9000);
  await s.settle();
  assert.equal(phase(s.view()), "result");
  s.talk.leave();
  assert.equal(s.closing.at(-1), 9000);
  s.elapse(9000);
  await s.settle();
  assert.equal(phase(s.view()), "idle");
});
