import test from "node:test";
import assert from "node:assert/strict";
import type { BriefItem } from "./brief.ts";
import {
  describe,
  interpret,
  matchNotes,
  matchTasks,
  VOICE_EXAMPLES,
  type Intent,
  type VoiceContext,
} from "./voiceIntent.ts";

const today = "2026-12-16"; // Wednesday
const item = (title: string, date: string | null = null): BriefItem => ({
  id: title,
  title,
  date,
  path: "notes/a.md",
  kind: "task",
  priority: 1,
  occurrence: 1,
  reason: "",
});
const alex = item("Send Alex the signed contract");
const domain = item("Renew the domain");
const reports = [item("Write the quarterly report"), item("Review the expense report")];
const note = (title: string) => ({ title, path: "notes/" + title + ".md" });
const atlas = note("Project Atlas");
const base: VoiceContext = { today, tasks: [alex, domain], notes: [atlas, note("Garden")] };
const hear = (said: string, more: Partial<VoiceContext> = {}) => interpret(said, { ...base, ...more });
const all = (said: string[], expected: Intent, more: Partial<VoiceContext> = {}) => {
  for (const s of said) assert.deepEqual(hear(s, more), expected, s);
};
const capture = (text: string): Intent => ({ kind: "capture", text });
const task = (text: string, due = today, caveat?: string): Intent => ({ kind: "task", text, due, ...(caveat ? { caveat } : {}) });
/** The same task, not asked for in so many words. */
const implied = (i: Intent): Intent => ({ ...i, implied: true }) as Intent;
const nothing: Intent = { kind: "nothing" };
/** An answer when nothing asked for one. */
const unasked: Intent = { kind: "unsupported", message: "Nothing is waiting for an answer." };
/** Processor time, not the clock: other suites may be running. The bounds are there to catch a pattern that
 *  backtracks without end, not to measure milliseconds. */
const quick = (run: () => void, what: string) => {
  const start = process.cpuUsage();
  run();
  const { user, system } = process.cpuUsage(start);
  assert.ok(user + system < 10_000_000, `${what} took ${(user + system) / 1e6} s`);
};

test("silence is empty, but a possible thought is kept", () => {
  all(["", "  ", "[BLANK_AUDIO]", "(silence)", "um, uh", "Hey Cortex.", "..."], {
    kind: "empty",
  });
  assert.deepEqual(hear("Thank you for the flowers"), capture("Thank you for the flowers"));
});
test("filler is removed without changing what a thought means", () => {
  all(["um, okay so the roof leaks.", "Hey Cortex, the, uh, roof leaks"], capture("The roof leaks"), {});
  assert.deepEqual(hear("I want to learn piano"), capture("I want to learn piano"));
  assert.deepEqual(hear("so far so good"), capture("So far so good"));
});
test("a pending choice takes only positions on offer", () => {
  all(["the first one", "First.", "number one", "1", "la primera"], { kind: "pick", index: 0 }, { offered: 2 });
  all(["second", "number two", "2", "the last one", "um, the second one please"], { kind: "pick", index: 1 }, { offered: 2 });
  all(["the third one", "yes", "the blue one"], { kind: "reprompt", message: "Which one?" }, { offered: 2 });
  assert.deepEqual(hear("the first one"), unasked);
  assert.deepEqual(hear("none of them", { offered: 2 }), { kind: "cancel" });
  assert.deepEqual(hear("yes", { offered: 1 }), { kind: "pick", index: 0 });
});
test("a pending confirmation", () => {
  all(["yes", "Yeah.", "yep", "correct", "do it", "confirm", "sí", "ok", "yes please"], { kind: "yes" }, { confirming: true });
  all(["no", "Nope.", "don't", "wrong"], { kind: "no" }, { confirming: true });
  all(["yes", "no", "sure thing"], unasked);
  assert.deepEqual(hear("no thanks"), nothing);
});
test("cancel only as a whole utterance", () => {
  for (const state of [{}, { offered: 2 }, { confirming: true }, { briefing: true }])
    all(["cancel", "never mind", "Nevermind.", "forget it", "cancelar"], { kind: "cancel" }, state);
  assert.deepEqual(hear("stop"), { kind: "cancel" });
  assert.deepEqual(hear("cancel the gym membership"), capture("Cancel the gym membership"));
});
test("briefing commands exist only during a briefing", () => {
  for (const [command, said] of [
    ["next", ["next", "skip", "next one"]],
    ["repeat", ["repeat", "again", "say that again"]],
    ["stop", ["stop", "that's enough", "pause"]],
    ["done", ["done", "finished", "mark it done", "I did that"]],
    ["open", ["open", "open it", "show me"]],
  ] as const)
    all([...said], { kind: "session", command }, { briefing: true });
  const snooze = (until: string): Intent => ({ kind: "session", command: "snooze", until });
  all(["snooze", "later", "tomorrow", "snooze it"], snooze("2026-12-17"), { briefing: true });
  all(["snooze until friday", "push it to Friday"], snooze("2026-12-18"), { briefing: true });
  assert.deepEqual(hear("push it to monday", { briefing: true }), snooze("2026-12-21"));
  assert.deepEqual(hear("snooze for two days", { briefing: true }), snooze("2026-12-18"));
  assert.deepEqual(hear("next"), unasked);
  assert.deepEqual(hear("the milk is off", { briefing: true }), capture("The milk is off"));
});
test("undo and help are never captured", () => {
  for (const canUndo of [true, false, undefined])
    all(["undo", "Undo that.", "undo the last one", "deshacer"], { kind: "undo" }, { canUndo });
  all(["help", "what can I say?", "what can you do"], { kind: "help" });
});
test("questions about the day", () => {
  all(
    ["What's due today?", "what do I have today", "what’s on my plate", "brief me", "read my briefing", "good morning", "show me what's due today", "¿Qué tengo hoy?"],
    { kind: "brief", scope: "today" },
  );
  all(["what's overdue", "what am I behind on"], { kind: "brief", scope: "overdue" });
  all(["what's due this week", "what's coming up"], { kind: "brief", scope: "week" });
});
test("navigation", () => {
  for (const [to, said] of [
    ["home", ["go home", "open home"]],
    ["today-note", ["open today's note", "Open my journal."]],
    ["tasks", ["show my tasks", "open tasks"]],
    ["weekly-review", ["weekly review", "open my weekly review"]],
    ["settings", ["open settings", "can you open settings please"]],
    ["mail", ["open my mail", "open email", "open gmail", "open inbox", "open my calendar"]],
  ] as const)
    all([...said], { kind: "navigate", to });
});

const acts = (said: string[], action: string, target: BriefItem, until?: string) => {
  for (const s of said) {
    const i = hear(s);
    assert.ok(i.kind === "act", s + " → " + JSON.stringify(i));
    assert.deepEqual([i.action, i.item, i.until], [action, target, until], s);
    assert.ok(i.confidence >= 0.75 && i.confidence <= 1);
  }
};
test("done with one clear winner", () => {
  acts(
    [
      "mark renew the domain as done",
      "mark renew the domain complete",
      "I finished renewing the domain",
      "I've done renew the domain",
      "done with renew the domain",
      "check off renew the domain",
      "renew the domain is done",
      "I finished renewing the domain today",
      "terminé renew the domain",
      "marca renew the domain como hecho",
    ],
    "done",
    domain,
  );
  acts(["I finished send Alex the signed contract"], "done", alex);
  const short = hear("I finished send Alex the contract");
  assert.ok(short.kind === "act" && short.item === alex && short.confidence === 0.7);
});
test("snooze takes a day, or tomorrow", () => {
  acts(["snooze renew the domain", "postpone renew the domain"], "snooze", domain, "2026-12-17");
  acts(
    ["snooze renew the domain until friday", "push renew the domain to friday", "postpone renew the domain until friday", "remind me about renew the domain on friday"],
    "snooze",
    domain,
    "2026-12-18",
  );
  acts(["snooze renew the domain for a week"], "snooze", domain, "2026-12-23");
  assert.deepEqual(hear("move the sofa to the garage"), capture("Move the sofa to the garage"));
  // Snoozing to today does nothing, and another day would be a guess.
  assert.equal(hear("snooze renew the domain until today").kind, "unsupported");
});
test("focus", () => {
  acts(["focus on renew the domain today", "prioritise renew the domain", "prioritize renew the domain", "make renew the domain my priority", "pin renew the domain"], "focus", domain);
  assert.equal(hear("focus on breathing").kind, "no-match");
  assert.equal(hear("I want to focus on breathing").kind, "capture");
});
test("finish with a date is a new task, never a completion", () => {
  // The very same task is moved instead, never made twice.
  const own = item("Finish the report");
  const again = hear("finish the report on friday", { tasks: [own] });
  assert.ok(again.kind === "act" && again.action === "snooze" && again.item === own && again.confidence < 0.75);
  // A deadline is not a day to hide it until: asked about as a task, with the duplicate named.
  const by = hear("finish the report by friday", { tasks: [own] });
  assert.ok(by.kind === "task" && by.due === "2026-12-18" && /already an open task/.test(by.caveat ?? ""));
  for (const tasks of [[], reports]) {
    all(["finish the report by friday", "I want to finish the report by Friday."], implied(task("Finish the report", "2026-12-18")), { tasks });
    assert.deepEqual(hear("complete the report tomorrow", { tasks }), implied(task("Complete the report", "2026-12-17")));
  }
  assert.deepEqual(hear("finish the novel"), capture("Finish the novel"));
});
test("two reports are offered, none is said aloud", () => {
  const two = hear("I finished the report", { tasks: reports });
  assert.ok(two.kind === "choose");
  assert.equal(two.options.length, 2);
  assert.deepEqual(hear("I finished the report"), capture("I finished the report"));
  assert.deepEqual(hear("mark the report done"), { kind: "no-match", action: "done", phrase: "the report" });
});
test("one generic word never picks a task", () => {
  const tasks = [item("Email Sam"), item("Email the landlord")];
  assert.equal(hear("mark email done", { tasks }).kind, "choose");
  assert.equal(hear("mark email done", { tasks: tasks.slice(0, 1) }).kind, "choose");
  assert.equal(hear("I finished calling mom", { tasks: [item("Call the supplier")] }).kind, "capture");
  const many = Array.from({ length: 9 }, (_, i) => item("Email person " + i));
  const choice = hear("mark email done", { tasks: many });
  assert.ok(choice.kind === "choose" && choice.options.length === 4);
});
test("doubt and stories about finishing are not completions", () => {
  for (const said of [
    "I don't think the domain is done",
    "let me know when renew the domain is done",
    "I finished the marathon with Sam and then we walked along the river and talked about moving abroad next year",
  ])
    assert.equal(hear(said).kind, "capture", said);
});
test("open and search", () => {
  all(["open project atlas", "open the note Project Atlas", "go to project atlas", "show me project atlas"], {
    kind: "open",
    note: atlas,
    confidence: 1,
  });
  const notes = [note("Atlas budget"), note("Atlas hiring")];
  const several = hear("open atlas", { notes });
  assert.ok(several.kind === "choose-note" && several.options.length === 2);
  assert.deepEqual(hear("open the zebra file"), { kind: "search", query: "zebra file" });
  all(["search for zebra", "search zebra", "search my notes for zebra", "find notes about zebra", "look for notes about zebra"], { kind: "search", query: "zebra" });
  assert.deepEqual(hear("find my garden"), { kind: "search", query: "my garden" });
  for (const said of ["open the door", "find my keys", "go to bed early", "look up flights to Rome", "open bread and butter"])
    assert.equal(hear(said).kind, "capture", said);
  assert.deepEqual(hear("find a plumber by friday"), implied(task("Find a plumber", "2026-12-18")));
  assert.deepEqual(hear("go to the dentist tomorrow"), implied(task("Go to the dentist", "2026-12-17")));
});
test("decisions", () => {
  all(["I decided to change suppliers", "I've decided to change suppliers.", "we decided to change suppliers", "decision: change suppliers", "record a decision change suppliers"], {
    kind: "decision",
    title: "Change suppliers",
  });
});
test("new tasks", () => {
  all(["remind me to call Sam", "add a task to call Sam", "add task call Sam", "todo call Sam", "to do: call Sam", "task: call Sam.", "recuérdame call Sam", "can you remind me to call Sam"], task("Call Sam"));
  all(["remind me to call Sam tomorrow", "remind me tomorrow to call Sam", "I need to call Sam tomorrow", "I have to call Sam tomorrow", "don't forget to call Sam tomorrow", "tengo que call Sam mañana"], task("Call Sam", "2026-12-17"));
  assert.deepEqual(hear("remind me to call Sam tomorrow about the roof"), task("Call Sam about the roof", "2026-12-17"));
  assert.deepEqual(hear("remind me to print the friday report"), task("Print the friday report"));
  assert.deepEqual(hear("I need to call Sam"), capture("I need to call Sam"));
  assert.deepEqual(hear("tengo que llamar a Ana"), capture("Tengo que llamar a Ana"));
  assert.deepEqual(hear("remind me tomorrow"), capture("Remind me tomorrow"));
  assert.deepEqual(hear("remind me to"), nothing);
  assert.deepEqual(hear("it's due tomorrow"), capture("It's due tomorrow"));
});
test("a closing deadline makes a task, a date in a story does not", () => {
  assert.deepEqual(hear("send the invoice by friday"), implied(task("Send the invoice", "2026-12-18")));
  assert.deepEqual(hear("pay rent before monday"), implied(task("Pay rent", "2026-12-21")));
  assert.deepEqual(hear("the invoice is due tomorrow"), implied(task("The invoice", "2026-12-17")));
  const story = "I met Sam on friday and we talked about the plan for the launch, which may slip";
  assert.deepEqual(hear(story), capture(story));
  assert.equal(hear("I met Sam on friday").kind, "capture");
  assert.equal(hear("word ".repeat(26) + "by friday").kind, "capture");
  assert.equal(hear("when is the invoice due tomorrow").kind, "unsupported");
});
test("explicit notes", () => {
  all(["note that the roof leaks", "note the roof leaks", "capture the roof leaks", "write down the roof leaks", "remember that the roof leaks", "jot down the roof leaks", "nota the roof leaks"], capture("The roof leaks"));
  assert.deepEqual(hear("note that rent is due friday"), capture("Rent is due friday"));
});
test("journal markers and newlines never reach saved text", () => {
  for (const said of [
    "remind me to call Sam @due(2026-01-01)",
    "add task call Sam @ completed (2026-01-01)",
    "remind me to\ncall Sam @@due(x)due(2026-01-01)",
  ])
    assert.deepEqual(hear(said), task("Call Sam"), said);
  assert.deepEqual(hear("the roof\nleaks @due(2026-01-01"), capture("The roof leaks"));
});
test("task scores", () => {
  const top = (phrase: string, ...titles: string[]) => matchTasks(phrase, titles.map((t) => item(t)))[0]?.score ?? 0;
  assert.equal(top("the report", "Report"), 1);
  assert.equal(top("renew [[Domain]]", "**Renew** the domain https://example.com"), 1);
  assert.ok(top("send alex the contract", alex.title) >= 0.9);
  assert.ok(top("report", reports[0].title) >= 0.45 && top("report", reports[0].title) < 0.75);
  assert.ok(top("call sam", "Call Pam") < 0.75);
  assert.ok(top("read chapter three", "Read chapter 4") < 0.75);
  assert.equal(top("read chapter three", "Read chapter 3"), 1);
  assert.ok(top("update the web site", "Update website") >= 0.75);
  assert.equal(top("it", "Call Sam"), 0);
});
test("equal scores order by date, then title", () => {
  const tasks = [item("Email zoe"), item("Email bob", "2026-12-20"), item("Email dan", "2026-12-18"), item("Email ana")];
  const order = matchTasks("email", tasks).map((m) => m.item.title);
  assert.deepEqual(order, ["Email dan", "Email bob", "Email ana", "Email zoe"]);
  assert.deepEqual(matchTasks("email", tasks.reverse()).map((m) => m.item.title), order);
  assert.equal(matchNotes("garden", base.notes)[0].score, 1);
});
test("confirmation sentences", () => {
  const says = (i: Intent) => describe(i, today);
  assert.equal(says({ kind: "act", action: "done", item: item("Send the draft"), confidence: 1 }), "Mark “Send the draft” done");
  assert.equal(says({ kind: "act", action: "snooze", item: item("**Pay**"), until: "2026-12-18", confidence: 1 }), "Snooze “Pay” until Friday");
  assert.equal(says(task("Call Sam", "2026-12-17")), "Add task “Call Sam” due tomorrow");
  assert.equal(says(capture("x")), "Save to today’s note");
  assert.equal(says({ kind: "choose", action: "done", options: reports, phrase: "report" }), "Mark which task done?");
  const kinds = [hear("undo"), hear("help"), hear("weekly review"), hear("brief me"), hear(""), hear("search x"), hear("I finished x")];
  for (const i of kinds) assert.ok(says(i).length > 3);
});

// ---------------------------------------------------------------- a realistic vault

const invoice = item("Send the invoice", "2026-12-18");
const quarterly = item("Write the quarterly report", "2026-12-14");
const rent = item("Pay the rent", today);
const sam = item("Email Sam", "2026-12-17");
const sarah = item("Call Sarah about the lease", "2026-12-22");
const bread = item("Buy bread and milk", "2026-12-17");
const vault: Partial<VoiceContext> = { tasks: [invoice, quarterly, rent, domain, sam, sarah, bread] };
const live = (said: string, more: Partial<VoiceContext> = {}) => hear(said, { ...vault, ...more });
const NO_TIME = "Cortex keeps the date, not the time.";
const NO_REPEAT = "Repeating is not set by voice.";
/** One line per intent, so a table of sentences stays readable. */
const brief = (i: Intent): string =>
  i.kind === "act"
    ? [i.action, i.item.title, i.until].filter(Boolean).join(" / ")
    : i.kind === "task"
      ? ["task", i.text, i.due].join(" / ")
      : i.kind === "many"
        ? i.steps.map(brief).join(" + ")
        : i.kind === "open"
          ? "open / " + i.note.title
          : i.kind === "capture"
            ? "capture / " + i.text
            : i.kind === "session"
              ? ["session", i.command, i.until].filter(Boolean).join(" / ")
              : i.kind === "yes" && i.then
                ? "yes, then " + brief(i.then)
              : i.kind === "pick"
                ? "pick " + i.index
                : i.kind;
const table = (rows: Record<string, string>, more: Partial<VoiceContext> = {}) => {
  for (const [said, expected] of Object.entries(rows)) assert.equal(brief(live(said, more)), expected, said);
};
const kept = (...said: string[]) => {
  for (const s of said) assert.deepEqual(live(s), capture(s[0].toUpperCase() + s.slice(1)), s);
};

test("two steps in one breath", () => {
  table({
    "Remind me to call Sam tomorrow and buy milk on Friday": "task / Call Sam / 2026-12-17 + task / Buy milk / 2026-12-18",
    "Mark the invoice done and snooze the quarterly report to Monday": "done / Send the invoice + snooze / Write the quarterly report / 2026-12-21",
    "Remind me to buy bread and milk tomorrow and call Sam on Friday": "snooze / Buy bread and milk / 2026-12-17 + task / Call Sam / 2026-12-18",
    "Remind me to call Sam tomorrow. Remind me to buy milk on Friday.": "task / Call Sam / 2026-12-17 + task / Buy milk / 2026-12-18",
    "Call Sam tomorrow, buy milk on Friday, and pay the plumber on Monday": "task / Call Sam / 2026-12-17 + task / Buy milk / 2026-12-18 + task / Pay the plumber / 2026-12-21",
    "Snooze the invoice to Monday, then open Project Atlas": "snooze / Send the invoice / 2026-12-21 + open / Project Atlas",
    "Note that the roof leaks and remind me to call the roofer tomorrow": "capture / The roof leaks + task / Call the roofer / 2026-12-17",
    "I paid the rent and emailed Sam": "done / Pay the rent + done / Email Sam",
    "Mark the invoice and the rent done": "done / Send the invoice + done / Pay the rent",
    "Focus on the invoice and mark it done": "unsupported",
  });
});
test("a sentence that only contains and stays one", () => {
  table({
    "Buy bread and milk": "capture / Buy bread and milk",
    "Mark buy bread and milk done": "done / Buy bread and milk",
    "Remind me to call Sam and buy milk tomorrow": "task / Call Sam and buy milk / 2026-12-17",
    "Remind me to check the report tomorrow and complete the form": "task / Check the report and complete the form / 2026-12-17",
    "I met Sam and we talked about the garden": "capture / I met Sam and we talked about the garden",
    "Buy bread tomorrow and milk on Friday": "capture / Buy bread tomorrow and milk on Friday",
    "Email Sam and Dana tomorrow": "task / Email Sam and Dana / 2026-12-17",
    // Never half of it.
    "Mark the invoice and the zebra done": "unsupported",
    "Snooze the domain to Monday and mark the zebra done": "unsupported",
  });
  const steps = live("Mark the invoice done and snooze the quarterly report to Monday");
  assert.ok(steps.kind === "many");
  assert.match(describe(steps, today), /^Mark “Send the invoice” done; then snooze “Write/);
});
test("questions about one task", () => {
  const says = (said: string, title: string, items: BriefItem[] | undefined, more?: Partial<VoiceContext>) =>
    assert.deepEqual(live(said, more), { kind: "answer", title, lines: [], ...(items ? { items } : {}) }, said);
  for (const said of ["When is the invoice due?", "when's the invoice due", "is the invoice due on friday", "what's the deadline for the invoice"])
    says(said, "“Send the invoice” is due Friday.", [invoice]);
  says("When is the domain due?", "“Renew the domain” has no date.", [domain]);
  says("When is the quarterly report due?", "“Write the quarterly report” was due Monday.", [quarterly]);
  says("When is the zebra due?", "No open task matches “the zebra”.", undefined);
  says("When is it due?", "“Pay the rent” is due today.", [rent], { last: rent });
  assert.equal(live("When is it due?").kind, "unsupported");
  const two = live("when is the report due", { tasks: reports });
  assert.ok(two.kind === "answer" && two.lines.length === 2 && two.items?.length === 2);
});
test("questions about a day", () => {
  const says = (said: string, title: string, lines: string[], tasks = vault.tasks!) => {
    const i = live(said, { tasks });
    assert.ok(i.kind === "answer", said + " → " + JSON.stringify(i));
    assert.deepEqual([i.title, i.lines, i.items?.map((t) => t.title) ?? []], [title, lines, lines], said);
  };
  for (const said of ["What do I have tomorrow?", "what about tomorrow", "¿Qué tengo mañana?", "do I have anything tomorrow", "what do I need to do tomorrow"])
    says(said, "2 things are due tomorrow.", ["Buy bread and milk", "Email Sam"]);
  for (const said of ["What is due Friday?", "Show me what is due Friday", "which tasks are due on Friday", "my tasks for Friday"])
    says(said, "1 thing is due Friday.", ["Send the invoice"]);
  says("How many tasks are overdue?", "1 thing is overdue.", ["Write the quarterly report"]);
  says("How many things are due today?", "1 thing is due today.", ["Pay the rent"]);
  says("what's due next week", "1 thing is due next week.", ["Call Sarah about the lease"]);
  says("anything due this weekend", "Nothing is due this weekend.", []);
  const many = Array.from({ length: 8 }, (_, i) => item("Thing " + i, "2026-12-18"));
  says("what's due by Friday", "8 things are due by Friday: the first 5, and 3 more.", many.slice(0, 5).map((t) => t.title), many);
});
test("where to start", () => {
  for (const said of ["What are my tasks?", "What should I work on?", "What's next?", "list my tasks", "what should I do today"]) {
    const i = live(said);
    assert.ok(i.kind === "answer", said);
    assert.equal(i.title, "You have 7 open tasks. These 3 come first.");
    assert.deepEqual(i.lines, ["Write the quarterly report, overdue since Monday", "Pay the rent, due today", "Buy bread and milk, due tomorrow"]);
  }
  assert.deepEqual(hear("what's next", { tasks: [] }), { kind: "answer", title: "You have no open tasks.", lines: [] });
});
test("negated sentences never become actions", () => {
  for (const said of [
    "Mark the quarterly report as not done",
    "I haven't finished the report",
    "I haven't paid the rent yet",
    "the invoice isn't done yet",
    "the rent is not paid",
    "I'm not done with the invoice",
    "un-snooze the invoice",
    "unsnooze the invoice",
    "reopen the invoice",
    "don't mark the invoice done",
    "don't snooze the invoice",
    "delete the invoice task",
  ])
    assert.equal(live(said).kind, "unsupported", said);
  assert.deepEqual(live("Mark the quarterly report as not done"), {
    kind: "unsupported",
    message: "Voice can’t reopen a task. Say “undo” right after, or open the note.",
  });
  kept("I haven't finished my novel", "Don't focus on the negatives", "Don't call Sam tomorrow", "Don't pay the rent before Friday", "Never call Sam on Friday", "Delete old photos");
});
test("pleasantries are dismissed", () => {
  all(["Thank you", "thank you.", "Thanks", "Bye", "Okay then", "Hmm", "Thanks for watching!", "gracias"], nothing);
  kept("Great idea for the garden", "No milk left in the fridge", "Right after lunch I feel sleepy", "Done is better than perfect");
});
test("that and it mean the last task", () => {
  const last = quarterly;
  table(
    {
      "snooze that to Monday": "snooze / Write the quarterly report / 2026-12-21",
      "snooze to Monday": "snooze / Write the quarterly report / 2026-12-21",
      "push it to Friday": "snooze / Write the quarterly report / 2026-12-18",
      "remind me about it tomorrow": "snooze / Write the quarterly report / 2026-12-17",
      "remind me tomorrow": "snooze / Write the quarterly report / 2026-12-17",
      "mark that done": "done / Write the quarterly report",
      "mark it as done": "done / Write the quarterly report",
      "I finished it": "done / Write the quarterly report",
      "focus on it": "focus / Write the quarterly report",
      "mark it as not done": "unsupported",
      "snooze it for two hours": "unsupported",
    },
    { last },
  );
  const act = live("mark that done", { last });
  assert.ok(act.kind === "act" && act.confidence === 0.7);
  for (const said of ["open it", "open that note"])
    assert.deepEqual(live(said, { last }), { kind: "open", note: { path: last.path, title: last.title }, confidence: 1 });
  const known = { path: last.path, title: "Work" };
  assert.deepEqual(live("open it", { last, notes: [known] }), { kind: "open", note: known, confidence: 1 });
  for (const said of ["snooze that to Monday", "mark that done", "focus on it", "open it"])
    assert.deepEqual(live(said), { kind: "unsupported", message: "I’m not sure which task you mean." }, said);
});
test("yes and no in many words", () => {
  const confirming = { confirming: true };
  const yes = "yes|yeah|yep|yeah do it|sure|sure thing|absolutely|alright|okay|go ahead|do it|correct|that's right|okay yes|sí|claro|vale|dale";
  const no = "no|nope|no wait|hold on|not yet|don't|don't do it|wait|wait a minute|no thanks|no, the invoice|actually no|no, do it later|not that one";
  for (const s of yes.split("|")) assert.deepEqual(live(s, confirming), { kind: "yes" }, s);
  for (const s of no.split("|")) assert.deepEqual(live(s, confirming), { kind: "no" }, s);
  // Agreement with a change is not agreement.
  for (const s of ["the blue one", "maybe", "yes but on Friday", "yes tomorrow", "do it tomorrow", "yes snooze it to Monday", "okay the roof leaks", "sure is cold today", "yes I think so", "hmm", "thank you", "mark it done", "yes, mark the invoice done"])
    assert.deepEqual(live(s, { ...confirming, last: rent }), { kind: "reprompt", message: "Yes or no?" }, s);
  assert.deepEqual(live("scratch that", confirming), { kind: "cancel" });
});
test("a new sentence is heard while a question waits", () => {
  const confirming = { confirming: true };
  table(
    {
      "remind me to buy milk": "task / Buy milk / " + today,
      "yes, and remind me to call Bob tomorrow": "yes, then task / Call Bob / 2026-12-17",
      "don't forget to buy milk tomorrow": "task / Buy milk / 2026-12-17",
      "note that the roof leaks": "capture / The roof leaks",
      "mark the rent done": "done / Pay the rent",
      "what's due today": "brief",
      undo: "undo",
      "I think the garden needs a new fence before winter comes": "capture / I think the garden needs a new fence before winter comes",
      "no one told me about the party last night": "capture / No one told me about the party last night",
    },
    confirming,
  );
});
test("an option is chosen by position or by name", () => {
  const options = ["Send the invoice", "Email Sam", "Call Dana about the contract"];
  table(
    {
      "yes, the first one": "pick 0",
      "the last one": "pick 2",
      "okay number two": "pick 1",
      "the invoice one": "pick 0",
      "yes the invoice": "pick 0",
      "the one about Dana": "pick 2",
      "Email Sam": "pick 1",
      "email same": "pick 1",
      no: "no",
      "Email Sam tomorrow": "snooze / Email Sam / 2026-12-17",
      "Email Bob tomorrow": "task / Email Bob / 2026-12-17",
    },
    { options },
  );
  for (const s of ["yes", "the blue one", "both", "the fourth one"])
    assert.deepEqual(live(s, { options }), { kind: "reprompt", message: "Which one?" }, s);
  table({ yes: "pick 0", "yeah that one": "pick 0" }, { options: ["Email Sam"] });
  const twins = ["Write the quarterly report", "Review the expense report"];
  table({ "the report": "reprompt", "the quarterly one": "pick 0", "the one about expenses please": "pick 1" }, { options: twins });
  // `options` wins over the older count.
  assert.equal(live("the third one", { options: twins, offered: 9 }).kind, "reprompt");
});
test("answers during a briefing", () => {
  const during = { briefing: true, last: invoice };
  const rows = {
    done: "done, next|I'm done, next|already did that|did it|finished|yes done|I'm done with that|mark it done and go on|no, I did it",
    next: "skip|skip that|skip it|next one|pass|okay next|what's next|no, skip it|thanks, next",
    back: "back|previous|go back",
    "snooze / 2026-12-17": "later|not now|tomorrow|snooze|do it tomorrow|snooze that until tomorrow morning",
    "snooze / 2026-12-21": "snooze to Monday|to next week|snooze it until next week",
    "snooze / 2026-12-18": "until friday|remind me on Friday|snooze to the day after tomorrow",
  };
  for (const [expected, list] of Object.entries(rows))
    for (const s of list.split("|")) assert.equal(brief(live(s, during)), "session / " + expected, s);
  for (const s of ["yes", "no", "okay", "thank you", "hmm", "the first one", "not done yet", "I haven't finished that", "later today"])
    assert.deepEqual(live(s, during), { kind: "reprompt", message: "Done, snooze, open, next or stop?" }, s);
  assert.equal(live("snooze for two hours", during).kind, "reprompt");
  table({ undo: "undo", "mark the rent done": "done / Pay the rent", "remind me to buy eggs": "task / Buy eggs / " + today, "the milk is off": "capture / The milk is off" }, during);
});
test("times and repeats are named, not lost in the title", () => {
  const oven = task("Check the oven", today, NO_TIME);
  all(
    ["Remind me in two hours to check the oven", "Remind me at 5 pm to check the oven", "remind me at 5 p.m. to check the oven", "remind me to check the oven at noon", "remind me tonight to check the oven", "remind me to check the oven tonight", "remind me to check the oven at 5", "remind me at half past five to check the oven", "remind me in half an hour to check the oven"],
    oven,
  );
  assert.deepEqual(hear("Remind me every Monday to water plants"), task("Water plants", "2026-12-21", NO_REPEAT));
  assert.deepEqual(hear("remind me every day at 8 to take my pills"), task("Take my pills", today, NO_REPEAT + " " + NO_TIME));
  assert.deepEqual(hear("remind me tomorrow at 3:30 to call the bank"), task("Call the bank", "2026-12-17", NO_TIME));
  assert.deepEqual(hear("recuérdame comprar leche mañana a las 5 de la tarde"), task("Comprar leche", "2026-12-17", NO_TIME));
  assert.deepEqual(hear("remind me on Friday to book a table for Saturday"), task("Book a table for Saturday", "2026-12-18"));
  assert.deepEqual(hear("remind me that the rent is due Friday"), task("The rent", "2026-12-18"));
  const two = hear("remind me to email Sam tomorrow and Dana on Friday");
  assert.ok(two.kind === "task" && two.caveat);
  for (const same of ["Buy five apples", "Be at five different places", "Run for 20 minutes", "Send the daily report", "Ask Sam about Friday", "Buy tickets for the 5 pm show", "Call Sam at 555 1234"])
    assert.deepEqual(hear("remind me to " + same), task(same), same);
  assert.deepEqual(hear("remind me to call Sam on january 5 2020"), capture("Remind me to call Sam on january 5 2020"));
});
test("an order with a day is a task, a statement is not", () => {
  table({
    "Call Sam tomorrow": "task / Call Sam / 2026-12-17",
    "Tomorrow, call Sam": "task / Call Sam / 2026-12-17",
    "Email the landlord on Friday": "task / Email the landlord / 2026-12-18",
    "Buy milk tomorrow": "task / Buy milk / 2026-12-17",
    "Pay the plumber by the 1st": "task / Pay the plumber / 2027-01-01",
    "Send the slides by end of day": "task / Send the slides / " + today,
  });
  assert.deepEqual(hear("meet Sam on Friday at 5"), implied(task("Meet Sam", "2026-12-18", NO_TIME)));
  kept(
    "I saw Sam yesterday", "Tomorrow will be busy", "Email from Sam arrived on Friday", "Read a great book today", "Book club on Friday", "The meeting is on Friday",
    "I'll be back before Friday", "Sam will send it by Friday", "Ask Sam if Friday works", "Call Sam on January 5 2020", "Clean energy summit on Friday", "Call Sarah",
  );
});
test("what was finished finds its task by the verb", () => {
  table({
    "I paid the rent": "done / Pay the rent",
    "Paid the rent": "done / Pay the rent",
    "The rent is paid": "done / Pay the rent",
    "mark the rent as paid": "done / Pay the rent",
    "I sent the invoice yesterday": "done / Send the invoice",
    "the invoice has been sent": "done / Send the invoice",
    "I emailed Sam": "done / Email Sam",
    "I wrote the report": "done / Write the quarterly report",
    "I bought bread and milk": "done / Buy bread and milk",
    // Heard without its h, saved words untouched, and never sure enough to act alone.
    "I called Sara about the lease": "choose",
    "I called Sam": "capture / I called Sam",
  });
  const heard = live("I called Sara about the lease");
  assert.ok(heard.kind === "choose" && heard.options.length === 1 && heard.options[0] === sarah);
  kept(
    "I've done nothing today", "I finished reading a great book about focus", "I paid the plumber", "I wanted to pay the rent", "I want to pay the rent",
    "I should have paid the rent", "I almost finished the report", "I finished the report but not the summary", "I think the rent is paid", "I did a lot today",
  );
  assert.deepEqual(hear("I paid the rent"), capture("I paid the rent"));
  for (const said of ["mark the zebra done", "snooze the zebra", "focus on the zebra", "complete the zebra"])
    assert.equal(live(said).kind, "no-match", said);
});
test("saved words stay the user's own", () => {
  const more = { notes: [note("Sarah"), note("Project Atlas")] };
  assert.deepEqual(live("remind me to call Sara tomorrow", more), task("Call Sara", "2026-12-17"));
  assert.deepEqual(live("Sara likes the project atlus", more), capture("Sara likes the project atlus"));
  assert.deepEqual(live("search for Sara", more), { kind: "search", query: "Sara" });
  assert.deepEqual(live("I decided to call Sara", more), { kind: "decision", title: "Call Sara" });
  assert.equal(brief(live("open project atlus", more)), "open / Project Atlas");
});
test("undo in other words", () => {
  all(["undo", "undo that", "scratch that", "take that back", "revert that", "oops undo", "deshacer", "deshaz eso"], { kind: "undo" });
});
test("a long transcript in a large vault is quick", () => {
  const notes = Array.from({ length: 4000 }, (_, i) => note("Meeting about topic number " + i));
  const tasks = Array.from({ length: 500 }, (_, i) => item("Prepare thing " + i + " for person " + i, "2026-12-18"));
  const story = Array.from({ length: 80 }, () => "I finished the report and then").join(" ");
  for (const said of [story, "open " + story, "remind me to " + story, "open the meeting tropic"]) {
    quick(() => interpret(said, { today, tasks, notes }), said.slice(0, 30));
  }
});
test("many tasks alike are compared quickly", () => {
  const tasks = Array.from({ length: 800 }, (_, i) => item(`Send invoice ${i} to Karen about the ${i} report`));
  for (const said of ["mark the report done", "snooze the report and the invoice to Monday", "move " + "the rent or the milk and ".repeat(200), "mark it" + " please".repeat(500) + " x"]) {
    quick(() => interpret(said, { today, tasks, notes: [] }), said.slice(0, 40));
  }
});
test("every kind has a sentence", () => {
  const spoken: Intent[] = [live("what's next"), live("un-snooze it"), live("maybe", { confirming: true }), nothing, { kind: "session", command: "back" }];
  assert.deepEqual(spoken.map((i) => i.kind), ["answer", "unsupported", "reprompt", "nothing", "session"]);
  for (const i of spoken) assert.ok(describe(i, today).length > 3);
});
test("every example on the help card is a command", () => {
  assert.ok(VOICE_EXAMPLES.length >= 6 && VOICE_EXAMPLES.length <= 8);
  const tasks = [...vault.tasks!, item("Draft the project plan")];
  const kinds = VOICE_EXAMPLES.map((e) => hear(e, { tasks, last: sam }).kind);
  assert.deepEqual(kinds, ["many", "act", "act", "answer", "brief", "act", "add-to-note", "capture"]);
});

test("notes are made and added to by name, in the user's own words", () => {
  const shopping = note("Shopping list");
  const more = { notes: [atlas, note("Garden"), shopping] };
  assert.deepEqual(hear("New note called supplier comparison", more), { kind: "create-note", title: "Supplier comparison" });
  assert.deepEqual(hear("Create a note about the Lisbon trip: book the flights.", more), {
    kind: "create-note",
    title: "The Lisbon trip",
    body: "Book the flights",
  });
  for (const said of [
    "Add to Project Atlas: call the supplier",
    "Add to project atlas, call the supplier.",
    "Add to project atlas call the supplier",
    "Hey Cortex, add call the supplier to Project Atlas",
    "Append to the Project Atlas note: call the supplier",
  ])
    assert.deepEqual(hear(said, more), { kind: "add-to-note", note: atlas, text: "call the supplier", confidence: 1 }, said);
  const milk = hear("Add milk to the shopping list", more);
  assert.ok(milk.kind === "add-to-note" && milk.note === shopping && milk.text === "milk");
  // No such note: the sentence is a thought, kept as said.
  assert.equal(hear("Add milk to the shopping list").kind, "capture");
  assert.equal(hear("Add salt to taste", more).kind, "capture");
  assert.equal(hear("Put the bins out on Thursday", more).kind === "add-to-note", false);
  assert.match(describe(hear("Add to Project Atlas: call the supplier", more), today), /Project Atlas/);
});

// ---------------------------------------------------------------- what the recogniser writes

const landlord = item("Email the landlord");
const small: Partial<VoiceContext> = { tasks: [invoice, quarterly, landlord] };
/** The one task a sentence reaches, acted on or offered, but never so surely that nobody is asked. */
const reaches = (said: string, action: string, target: BriefItem, until?: string, more: Partial<VoiceContext> = {}) => {
  const i = hear(said, { ...small, ...more });
  assert.ok(i.kind === "act" || i.kind === "choose", said + " → " + JSON.stringify(i));
  assert.deepEqual([i.action, i.kind === "act" ? [i.item] : i.options, i.until], [action, [target], until], said);
  assert.ok(i.kind === "choose" || i.confidence < 0.9, said);
};
const same = (said: string) => assert.deepEqual(hear(said, small), capture(said), said);

test("snooze heard as news", () => {
  reaches("News the invoice to Friday", "snooze", invoice, "2026-12-18");
  reaches("News the report until next week", "snooze", quarterly, "2026-12-21");
  reaches("Snuze the invoice to Friday", "snooze", invoice, "2026-12-18");
  for (const said of ["News that to Monday", "Snused to Monday", "News to Monday"]) reaches(said, "snooze", quarterly, "2026-12-21", { last: quarterly });
  assert.equal(hear("News that to Monday", small).kind, "unsupported");
  for (const said of ["News about the merger is out", "News that Sam left", "News to me", "News conference on Friday", "News the zebra to Friday", "News"]) same(said);
});
test("undo and scratch that, misheard", () => {
  all(["And do", "And do that", "Ando", "Undue", "On do", "Crutch that", "Crouch that", "Crunch that"], { kind: "undo" });
  same("Undue pressure on the team");
  assert.equal(hear("And do the dishes").kind, "capture");
  assert.deepEqual(hear("And do that", { confirming: true }), { kind: "reprompt", message: "Yes or no?" });
  assert.deepEqual(hear("Crutch that", { confirming: true }), { kind: "cancel" });
});
test("briefing words, misheard", () => {
  const during = { ...small, briefing: true, last: invoice };
  for (const [expected, list] of Object.entries({
    next: "Kip|Kip that|Keep that|Hip that",
    done: "It's done|Dun",
    "snooze / 2026-12-17": "News|Snuze",
    "snooze / 2026-12-21": "News to Monday|News that to Monday|Snooze to Mundy|until Mundy",
  }))
    for (const said of list.split("|")) assert.equal(brief(hear(said, during)), "session / " + expected, said);
  assert.deepEqual(hear("Stuff", during), { kind: "reprompt", message: "Done, snooze, open, next or stop?" });
  assert.equal(hear("Snooze to Freity", during).kind, "reprompt");
  assert.equal(hear("News about the merger is out", during).kind, "capture");
  for (const said of ["Kip", "Keep that", "Dun"]) assert.equal(hear(said, small).kind, "capture", said);
});
test("an option by its number", () => {
  const options = Array.from({ length: 9 }, (_, i) => "Thing " + "abcdefghi"[i]);
  "one two three four five six seven eight nine".split(" ").forEach((word, i) => {
    for (const said of [`#${i + 1}`, `Number ${i + 1}`, `${i + 1}.`, `${i + 1}`, "number " + word])
      assert.deepEqual(hear(said, { options }), { kind: "pick", index: i }, said);
  });
});
test("the present tense for something finished", () => {
  reaches("I finish the quarterly report", "done", quarterly);
  reaches("I email the landlord", "done", landlord);
  ["I finish the marathon", "I email the plumber", "I email the landlord every Friday", "I email the landlord tomorrow", "I finish at five"].forEach(same);
});
test("mark done, misheard", () => {
  reaches("Mark the quarterly report is done", "done", quarterly);
  reaches("Mark the report down", "done", quarterly);
  for (const said of ["Mark said done", "Mark said down"]) reaches(said, "done", quarterly, undefined, { last: quarterly });
  assert.equal(
    brief(hear("Mark the invoice down and snooze the quarterly report to Monday", small)),
    "done / Send the invoice + snooze / Write the quarterly report / 2026-12-21",
  );
  ["Mark the price down", "Mark me down for Friday"].forEach(same);
});
test("postpone in two words, and Mundy", () => {
  for (const said of ["Post-pone the report to Tuesday", "Post pone the report to Tuesday"]) reaches(said, "snooze", quarterly, "2026-12-22");
  same("Post-pawn the report to Tuesday");
  reaches("Snooze the invoice to Mundy", "snooze", invoice, "2026-12-21");
  assert.deepEqual(hear("remind me to call Sam on Mundy"), task("Call Sam", "2026-12-21"));
  // Also a surname.
  assert.deepEqual(hear("remind me to talk to Mundy"), task("Talk to Mundy"));
  // A day that was lost is asked for, never replaced by tomorrow.
  assert.equal(hear("Snooze the invoice to Freity", small).kind, "unsupported");
  assert.equal(brief(hear("Snooze talk to Sam", { tasks: [item("Talk to Sam about the lease")] })), "snooze / Talk to Sam about the lease / 2026-12-17");
});
test("questions, misheard", () => {
  for (const said of ["When is the invoice too?", "When is the invoice do?", "When is the invoice dew?"])
    assert.deepEqual(hear(said, small), { kind: "answer", title: "“Send the invoice” is due Friday.", lines: [], items: [invoice] }, said);
  const late = hear("How many tasks over due?", small);
  assert.ok(late.kind === "answer" && late.title === "1 thing is overdue.");
  assert.deepEqual(hear("What's due to day?", small), { kind: "brief", scope: "today" });
  assert.equal(hear("Is Sam coming too", small).kind, "unsupported");
});
test("a mangled key word still finds its neighbour", () => {
  reaches("Mark the invest done", "done", invoice);
  reaches("I'm done with the in-vase", "done", invoice);
  reaches("Focus on the inverse", "focus", invoice);
  reaches("Snooze the inverse to Friday", "snooze", invoice, "2026-12-18");
  assert.equal(hear("Mark the zebra done", small).kind, "no-match");
  same("I finished the interview");
  // A new reminder is about what was said.
  assert.deepEqual(hear("Remind me about the inverse tomorrow", small), task("The inverse", "2026-12-17"));
});
test("a note's title needs to be one", () => {
  for (const said of ['A new note called "supplier comparison"', "A new note called “supplier comparison.”", "Create a new note called supplier comparison"])
    assert.deepEqual(hear(said), { kind: "create-note", title: "Supplier comparison" }, said);
  ["New note cold supply comparison", "New page layout looks great", "New note taking app", "Write a note to Sam", "The new page is live"].forEach(same);
  assert.deepEqual(hear("Make a note that the roof leaks"), capture("The roof leaks"));
  assert.deepEqual(hear("Add a task to call Sarah", { notes: [note("Call Sarah")] }), task("Call Sarah"));
  assert.equal(hear("Add to Garden: water it", { confirming: true }).kind, "add-to-note");
});
test("doubled replies, and the ends of a conversation", () => {
  all(["Nope nope", "No no no"], { kind: "no" }, { confirming: true });
  all(["Yes yes"], { kind: "yes" }, { confirming: true });
  all(["Thank you", "Bye"], nothing);
  all(["Stop"], { kind: "cancel" });
});

// ---------------------------------------------------------------- consent, and what must not be guessed

const confirming = { confirming: true };
test("a yes with anything but agreement after it is never a yes", () => {
  const no =
    "Yeah, nah.|yeah nope|yes no|yeah no thanks|yeah never mind|yes nevermind|yeah forget it|yeah leave it|yes cancel it|yes don't|yes don't do it|yes no wait|yeah no, leave it|" +
    "definitely not|absolutely not|of course not|certainly not|Definitely not!|absolutely no|yes, actually no|yes, not that one|sure, no";
  const again =
    "yes hold on|Yes, uh, hmm, let me think|yes wrong one|yes the other one|yeah maybe|yes later|yes maybe later|yes skip|exactly the opposite|yes he can come|yes, snooze the invoice|" +
    "yes wait|yes wait a minute|yes hang on|yes stop|yes one second|yes but not that|yes but later|yes unless it is late|yes except that one|yes instead do the rent|yes the wrong one|yes a different one|" +
    "yes not sure|yeah I'm not sure|yes I guess|yes perhaps|yes hmm|yes probably|yes almost|yes nearly|yes if possible|yes tomorrow|yes on Monday|yes at five|yes next week|yes snooze it|yes focus on it|yes undo|" +
    "yes undo that|yes change it|yes delete it|yes mark the rent done|yes, mark it as not done|yes open Project Atlas|yes I don't know|yes no one came|yeah no idea|yes what|yes which one|yes why|yes who is Sam|" +
    "yes snooze the invoice to Monday|yes the rent|yes both|yes neither|yes I|yes the|yes so|yes to the first|sure maybe|okay hold on|right the other one|fine later|yes and mark the rent done and snooze the invoice|" +
    "Yes he said he could come over on Friday with the kids|Yes wait let me think about that one again";
  assert.ok(no.split("|").length + again.split("|").length >= 60);
  for (const s of no.split("|")) assert.deepEqual(live(s, confirming), { kind: "no" }, s);
  for (const s of again.split("|")) assert.deepEqual(live(s, { ...confirming, last: rent }), { kind: "reprompt", message: "Yes or no?" }, s);
});
test("plain agreement is a yes", () => {
  const yes =
    "yes|yes please|yeah do it|yes go ahead|yep that's right|sure thing|yes I did|yes I am|yes of course|yes absolutely|yeah sure|yes that one|" +
    "yes do that please|yes thank you|yes thanks|okay go ahead|yes that's correct|yes, exactly|yes right now|definitely|of course|exactly|certainly|yes please do|yes sounds good|yes it is|oh yes|yes, yes, do it|um yes";
  for (const s of yes.split("|")) assert.deepEqual(live(s, confirming), { kind: "yes" }, s);
});
test("a yes may restate only the question that was asked", () => {
  const asked = (action: "done" | "snooze" | "task" | "open", id?: string) => ({ ...confirming, asked: { action, id } });
  const kind = (said: string, more: Partial<VoiceContext>) => live(said, more).kind;
  assert.equal(kind("yes snooze it", asked("snooze", invoice.id)), "yes");
  assert.equal(kind("yes snooze the invoice", asked("snooze", invoice.id)), "yes");
  assert.equal(kind("yes add it", asked("task")), "yes");
  assert.equal(kind("yes open it", asked("open")), "yes");
  assert.equal(kind("yes, mark the invoice done", asked("done", invoice.id)), "yes");
  assert.equal(kind("yes, mark the rent done", asked("done", invoice.id)), "reprompt");
  assert.equal(kind("yes mark it done", asked("snooze", invoice.id)), "reprompt");
  for (const s of ["yes mark it done", "yes, mark that as done", "yes it's done"]) {
    assert.equal(kind(s, asked("done", invoice.id)), "yes", s);
    // Nothing known about the question: a restatement cannot be matched to it.
    assert.equal(kind(s, confirming), "reprompt", s);
  }
  assert.equal(kind("yes snooze the invoice", asked("done", invoice.id)), "reprompt");
});
test("a yes to a single choice is held to the same rule", () => {
  const one = { options: ["Email Sam"] };
  table({ "yes please": "pick 0", "yeah nah": "no", "yes hold on": "reprompt", "yes the other one": "reprompt", "yes but not Sam": "reprompt" }, one);
});
test("a repaired mishearing is always asked about", () => {
  for (const [said, target] of [["news the invoice to Monday", invoice], ["Snu's the invoice to Monday", invoice], ["I email the landlord", landlord], ["sneeze the quarterly report to friday", quarterly]] as const) {
    const i = hear(said, small);
    assert.ok(i.kind === "act" && i.item === target && i.confidence < 0.75, said);
  }
});
test("another person's task never wins", () => {
  for (const [said, title] of [
    ["I called Sam about the venue", "Call Pam about the venue"],
    ["I emailed Pam about the venue", "Email Sam about the venue"],
    ["mark email Karen about the venue booking done", "Email Karin about the venue booking"],
    ["snooze call Marta about the lease", "Call Maria about the lease"],
  ]) {
    const tasks = [item(title)];
    assert.ok((matchTasks(said, tasks)[0]?.score ?? 0) <= 0.7, said);
    assert.notEqual(hear(said, { tasks }).kind, "act", said);
  }
});
test("two things in one order are both done or neither", () => {
  table({
    "Mark the rent done and buy milk": "done / Pay the rent + capture / Buy milk",
    "Mark the report and the invoice done": "done / Write the quarterly report + done / Send the invoice",
    "Mark the rent, the invoice and the domain done": "done / Pay the rent + done / Send the invoice + done / Renew the domain",
    "Mark the zebra and the invoice done": "unsupported",
    "Mark the rent done and the weather is nice": "unsupported",
    "Mark the zebra and the lion done": "no-match",
    "Mark the bread and milk done": "done / Buy bread and milk",
    "Snooze the rent to Friday and the invoice to Monday": "snooze / Pay the rent / 2026-12-18 + snooze / Send the invoice / 2026-12-21",
    "I finished the report and the zebra": "capture / I finished the report and the zebra",
  });
});
test("write and put reach a note only when one is meant", () => {
  const sarahs = note("Sarah");
  const more = { notes: [atlas, sarahs] };
  assert.deepEqual(hear("Write to Sarah about the party", more), capture("Write to Sarah about the party"));
  assert.deepEqual(hear("Write to Sarah, she is waiting", more), capture("Write to Sarah, she is waiting"));
  assert.deepEqual(hear("Put in Project Atlas call the supplier", more).kind, "capture");
  const adds = (said: string, target: VoiceContext["notes"][number], text: string) =>
    assert.deepEqual(hear(said, more), { kind: "add-to-note", note: target, text, confidence: 1 }, said);
  adds("write in the Sarah note that the party is on", sarahs, "the party is on");
  adds("put in Project Atlas: call the supplier", atlas, "call the supplier");
  adds("put call the supplier in the Project Atlas note", atlas, "call the supplier");
});
test("a date is understood or said to be lost, never today", () => {
  table({
    "Remind me to renew the passport in January": "task / Renew the passport / 2027-01-01",
    "Remind me to pay on 12/20": "task / Pay / 2026-12-20",
    "Remind me to pay on 12/10": "task / Pay / 2027-12-10",
    "Remind me to call Sam next month": "task / Call Sam / 2027-01-01",
    "Snooze the rent to January": "snooze / Pay the rent / 2027-01-01",
    "Snooze the rent until 12/20": "snooze / Pay the rent / 2026-12-20",
  });
  for (const said of ["Remind me to call Sam yesterday", "remind me to call Sam yesterday at 5", "remind me to call Sam last Friday", "remind me to call Sam two days ago", "remind me to pay 12/20", "remind me to pay on 13/45", "remind me to renew the passport next year", "remind me to call Sam in the new year", "remind me to pay in late January", "remind me to pay on February 30"]) {
    const i = hear(said);
    assert.ok(i.kind === "task" && !("due" in i) && i.caveat, said + " → " + JSON.stringify(i));
    assert.match(describe(i, today), /no due date/);
  }
  for (const plainly of ["Print last week's report", "Ask Sam about last week", "Talk to April", "Review the January numbers", "Buy 24/7 stickers"])
    assert.deepEqual(hear("remind me to " + plainly), task(plainly), plainly);
  const i = live("what's due in January", { tasks: [item("Tax", "2027-01-20")] });
  assert.ok(i.kind === "answer" && i.title === "1 thing is due in January.");
});
test("a question with no answer here is refused, not filed", () => {
  for (const said of [
    "What time is it", "who is Sam", "is the report done", "how do I export", "What is the wifi password", "What did I do yesterday", "How many people came on Friday", "Do I have to go to work on Friday",
    "What is important in life", "When is Christmas", "Did I pay the rent", "Where are my keys", "Why is the sky blue", "can I export this", "What's the weather like?", "Who won?", "is Sam coming", "did the parcel arrive", "has anyone seen the keys", "does Sam like fish",
  ]) {
    const i = live(said);
    assert.ok(i.kind === "unsupported" && /can’t answer/.test(i.message), said + " → " + JSON.stringify(i));
  }
  kept("What a great day", "When I get home I should rest", "Which is why I left", "What I did was wrong", "Do the dishes", "Have a look at the fence", "How nice that Sam came", "What if we moved the launch", "Will Smith is great", "Was thinking about the garden", "Could be a good day for a walk", "Would love to see Rome", "Did the dishes", "Had a great idea about the fence");
  assert.deepEqual(live("note that what is important is sleep"), capture("What is important is sleep"));
  assert.equal(live("who is Sam", confirming).kind, "reprompt");
  assert.equal(live("who is Sam", { briefing: true, last: rent }).kind, "reprompt");
});
test("captions for noise are not notes", () => {
  all(["The end", "I'm sorry", "Subtitles by the Amara.org community", "Thanks for watching", "Thank you.", "you", "Bye.", "[Music]", "(applause)", "[MUSIC] (silence)."], nothing);
  kept("The end of the garden is wet", "I'm sorry about the vase", "Thanks for watching the kids", "You were right");
  assert.equal(hear("Subtitles by Friday").kind, "capture");
});
test("more ways to move a task", () => {
  const dentist = item("Book the dentist");
  const tasks = [dentist, rent];
  for (const [said, until] of [["Reschedule the dentist for next Tuesday", "2026-12-22"], ["change the dentist to Friday", "2026-12-18"], ["move the dentist to Friday", "2026-12-18"], ["move the dentist on Friday", "2026-12-18"]])
    assert.equal(brief(hear(said, { tasks })), `snooze / Book the dentist / ${until}`, said);
  assert.notEqual(hear("Put the dentist card out on Friday", { tasks }).kind, "act");
  assert.equal(hear("Change the sheets on Friday", { tasks }).kind, "capture");
});
test("briefing answers that wait, and ones that are not finished", () => {
  const during = { briefing: true, last: invoice };
  table(
    {
      "move to Friday": "session / snooze / 2026-12-18",
      "leave it for tomorrow": "session / snooze / 2026-12-17",
      "leave it until Monday": "session / snooze / 2026-12-21",
      "that one can wait": "session / snooze / 2026-12-17",
      "it can wait until Monday": "session / snooze / 2026-12-21",
      "not today": "session / snooze / 2026-12-17",
      "leave it": "session / next",
      stop: "session / stop",
      "that's enough": "session / stop",
      "end the briefing": "session / stop",
      done: "session / done",
      "it's done": "session / done",
      "mark it done": "session / done",
      "finished it": "session / done",
    },
    during,
  );
  for (const said of ["almost done", "nearly done", "I'm almost done", "not quite done"]) assert.deepEqual(live(said, during), { kind: "reprompt", message: "Done, snooze, open, next or stop?" }, said);
  for (const said of ["I'm done", "all done", "that's all", "that's it", "I'm Don", "thanks, that's all"])
    assert.deepEqual(live(said, during), { kind: "reprompt", message: "Done with this task, or stop the briefing?" }, said);
});

// ---------------------------------------------------------------- whole classes, not phrases

/** The surest act anywhere in an intent. */
const sureness = (i: Intent): number =>
  i.kind === "act" ? i.confidence : i.kind === "many" ? Math.max(...i.steps.map(sureness)) : i.kind === "yes" && i.then ? sureness(i.then) : 0;
// Title, past verb, and its remaining words with what may be swapped in brackets.
const TITLES: [string, string, string][] = [
  ["Email", "emailed", "[Sam] about the [venue] [booking]"],
  ["Review", "reviewed", "[Anna]'s [pull] [request]"],
  ["Buy", "bought", "a [birthday] [present] for [Mom]"],
  ["Call", "called", "[Dana] about the [contract] [renewal]"],
  ["Send", "sent", "[Priya] the signed [lease] [agreement]"],
  ["Book", "booked", "flights to [Lisbon] for the [conference]"],
  ["Send", "sent", "the [invoice]"],
  ["Pay", "paid", "the [rent]"],
  ["Buy", "bought", "[milk]"],
  ["Write", "wrote", "the [quarterly] [report]"],
  ["Renew", "renewed", "the [domain]"],
  ["Meet", "met", "[Karen] at the [library]"],
  ["Order", "ordered", "the [cake] for [Leo]"],
  ["Fix", "fixed", "the [kitchen] [tap]"],
  ["Return", "returned", "the [library] [books] to [Oslo]"],
  ["Text", "texted", "[Dan] the [new] [address]"],
];
const strip = (s: string) => s.replace(/[[\]]/g, "");
const titled = TITLES.map(([verb, , rest]) => item(verb + " " + strip(rest)));
const OTHERS = ["Tom", "Maria", "Berlin", "Dad", "Dane", "Sammy", "deposit", "plan", "list", "email", "meeting", "note", "garden"];
const forms = (past: string, verb: string, rest: string) => [
  `I ${past} ${rest}`, `${past} ${rest}`, `I've just ${past} ${rest}`, `I finished ${rest}`, `mark ${rest} done`, `mark ${verb} ${rest} as done`,
  `snooze ${verb} ${rest} to Friday`, `focus on ${verb} ${rest}`, `${rest} is done`,
];
test("a sentence with another name, place or object never reaches the task clearly", () => {
  let tried = 0;
  const never = (said: string, own: BriefItem) => {
    for (const tasks of [[own], titled]) {
      const i = hear(said, { tasks });
      const steps = i.kind === "many" ? i.steps : [i];
      for (const s of steps) if (s.kind === "act" && s.item === own) assert.ok(sureness(s) < 0.75, `${said} → ${own.title} ${sureness(s)}`);
      tried++;
    }
  };
  TITLES.forEach(([verb, past, rest], n) => {
    const slots = [...rest.matchAll(/\[(\w+)\]/g)];
    for (const slot of slots)
      for (const other of OTHERS) {
        // A word the title has already, "meeting" for "Meet" included, is no swap.
        if (titled[n].title.toLowerCase().includes(other.toLowerCase().replace(/ing$/, ""))) continue;
        const swapped = strip(rest.slice(0, slot.index) + other + rest.slice(slot.index! + slot[0].length));
        for (const said of forms(past, verb, swapped)) never(said, titled[n]);
      }
    // One more word names another thing: "the wrong invoice", "the rent deposit".
    for (const slot of slots)
      for (const extra of ["wrong", "deposit", "other", "second", "old"]) {
        const at = slot.index!;
        const end = at + slot[0].length;
        for (const more of [rest.slice(0, at) + extra + " " + rest.slice(at), rest.slice(0, end) + " " + extra + rest.slice(end)])
          for (const said of forms(past, verb, strip(more))) never(said, titled[n]);
      }
  });
  assert.ok(tried > 5000);
});
test("the task's own words stay clear", () => {
  const clear = (said: string, title: string, tasks = [item(title)]) => {
    const i = hear(said, { tasks });
    assert.ok(i.kind === "act" && i.item.title === title && i.confidence >= 0.75, said + " → " + JSON.stringify(i));
  };
  TITLES.forEach(([verb, past, rest], n) => {
    const words = strip(rest);
    for (const said of [`I ${past} ${words}`, `${past} ${words}`, `I ${past} ${words} yesterday`, `mark ${verb} ${words} as done`, `snooze ${verb} ${words} to Friday`, `focus on ${verb} ${words}`])
      clear(said, titled[n].title, titled);
  });
  for (const [said, title] of [
    ["I sent the invoice", "Send the invoice"],
    ["paid rent", "Pay the rent"],
    ["the rent is paid", "Pay the rent"],
    ["finished the quarterly report", "Write the quarterly report"],
    ["I finished writing the quarterly report", "Write the quarterly report"],
    ["mark the quarterly report done", "Write the quarterly report"],
    ["mark the invoices done", "Send the invoice"],
    ["I paid off the loan", "Pay the loan"],
    ["mark the web site update done", "Update website"],
    ["mark the voice mail done", "Check voicemail"],
    ["mark the domain done", "Renew the domain"],
  ])
    clear(said, title);
});
test("a thing said to be finished is not its task done", () => {
  for (const [said, title] of [
    ["The milk is finished", "Buy milk"], ["The milk is gone", "Buy milk"], ["The milk is out", "Buy milk"], ["I finished the milk", "Buy milk"], ["done with the milk", "Buy milk"],
    ["The invoice is finished", "Send the invoice"], ["Sam is done", "Email Sam"], ["the book is finished", "Return the book"], ["the milk and the bread are finished", "Buy milk"],
  ])
    assert.ok(sureness(hear(said, { tasks: [item(title), item("Get bread")] })) < 0.75, said);
  assert.ok(sureness(hear("renew the domain is done")) >= 0.75);
});
test("a question is never a claim, an order or a yes", () => {
  for (const said of ["Paid the rent?", "I paid the rent?", "The rent is paid?", "Mark the rent done?", "I paid the rent and emailed Sam?", "I finished the quarterly report? "]) {
    const i = live(said);
    assert.ok(sureness(i) > 0 && sureness(i) <= 0.7, said + " → " + JSON.stringify(i));
  }
  for (const said of ["right?", "yes?", "Yeah, right.", "yeah right", "Okay?", "sure?", "yes, that one?", "please?"]) assert.equal(live(said, confirming).kind, "reprompt", said);
  assert.equal(live("yes?", { options: ["Email Sam"] }).kind, "reprompt");
  assert.equal(live("done?", { briefing: true, last: rent }).kind, "reprompt");
});

test("a bare statement is not a task", () => {
  const days = ["Monday", "tomorrow", "January 5th", "next week"];
  const says = [
    ...["Out", "Sam away", "No rush", "On vacation", "Wait", "Shop closed", "Call Sam", "Keep the heating on", "Finish the report", "I need to wait", "we should wait"].map((s) => s + " until"),
    ...["Nothing", "Nothing is", "The one", "Everything", "No homework", "Baby", "The train is", "Sam said the report is", "I told Sam the rent is"].map((s) => s + " due"),
    ...["Back", "Out", "Home", "Ready", "Everyone out", "Leave", "We should leave", "We should be ready", "Everything", "The garden will be ready", "Subtitles", "It gets dark"].map((s) => s + " by"),
    ...["Closed", "A quiet week", "The day", "Rain"].map((s) => s + " before"),
  ];
  for (const s of [...says.flatMap((s) => days.map((d) => `${s} ${d}`)), "Stop by tomorrow"]) {
    const i = hear(s, { tasks: [] });
    assert.deepEqual(i, capture(s[0].toUpperCase() + s.slice(1)), s);
  }
});
test("a task nobody asked for in so many words is marked implied", () => {
  const flag = (said: string) => {
    const i = hear(said, { tasks: [] });
    assert.ok(i.kind === "task", said + " → " + JSON.stringify(i));
    return i.implied;
  };
  for (const s of ["Call Sam tomorrow", "Report due Friday", "The report is due Friday", "Send the invoice by Friday", "Finish the report by Friday", "File taxes by Friday", "I should call Sam tomorrow", "We need to call Sam tomorrow", "the report is due no later than Friday", "Find a plumber by Friday"])
    assert.equal(flag(s), true, s);
  for (const s of ["Remind me to call Sam tomorrow", "Add a task to call Sam", "todo call Sam", "I need to call Sam tomorrow", "Don't forget to call Sam tomorrow", "Add call Sam to my list", "Remind me about the dentist tomorrow"])
    assert.equal(flag(s), undefined, s);
});
test("an option is named by its date", () => {
  const options = ["Email Sam", "Pay the rent", "Buy milk", "Renew the domain", "Print the badge"];
  const more = { options, optionDates: ["2026-12-18", "2026-12-17", today, null, "2026-12-14"] };
  table(
    {
      "the one due Friday": "pick 0", "the Friday one": "pick 0", "The one that's due on Friday.": "pick 0", "yes, the Friday one": "pick 0", "the one for Friday please": "pick 0",
      "the one due tomorrow": "pick 1", "tomorrow's one": "pick 1", "today's": "pick 2", "the one due today": "pick 2", "the overdue one": "pick 4", "the Monday one": "pick 4",
      "the Thursday one": "pick 1", "the one due next week": "reprompt", "the one due Saturday": "reprompt", "the first one": "pick 0", "the milk one": "pick 2",
    },
    more,
  );
  table({ "the Friday one": "reprompt", "the one due Friday": "reprompt" }, { options: ["Email Sam", "Pay the rent"], optionDates: ["2026-12-18", "2026-12-18"] });
  // Named by both: the Friday report is not the thing due on Friday.
  table({ "the Friday one": "reprompt" }, { options: ["Print the Friday report", "Pay the rent"], optionDates: [null, "2026-12-18"] });
  assert.equal(live("the one due Friday", { options }).kind, "reprompt");
});

// Every way of naming a day: known ones are read, the others are never quietly today.
const READ: Record<string, string> = {
  tomorrow: "2026-12-17", "next weekend": "2026-12-26", "in a fortnight": "2026-12-30", "a week from Friday": "2026-12-25", "the first Monday of January": "2027-01-04", "on New Year's Day": "2027-01-01",
  "before Christmas": "2026-12-25", "on Christmas": "2026-12-25", "Friday week": "2026-12-25", "the weekend after next": "2027-01-02", "at the end of the month": "2026-12-31", "by the end of January": "2027-01-31",
  "in twenty days": "2027-01-05", "sometime next week": "2026-12-21", "Friday at the latest": "2026-12-18", "no later than Friday": "2026-12-18", "by close of business Friday": "2026-12-18", "early next week": "2026-12-21", "on the last Friday of January": "2027-01-29",
};
const UNREAD =
  "on the 32nd|on the thirty-second|on Good Friday|at Easter|after Christmas|for Christmas|after Friday|since Friday|from Monday|the Monday after Christmas|the day before Christmas|between Monday and Friday|Friday or Monday|" +
  "not Friday|the following Friday|any Monday|some weekend|the other week|within a week|in half a year|in the first week of January|the week of the 5th|on Friday the 32nd|on 2027-02-31|on 31/31|on February 30|the 5th|the fifth|in Q1|" +
  "on weekdays|fortnightly|once a month|twice a week|midweek|before the holidays|in the summer|next spring|next year|next fortnight|by month end|the day after|the eve of Friday|this very Friday|as of Monday|on Mother's Day|el 5 de enero|en navidad|" +
  "the Friday|until Friday|mid January|for the next week|over Easter|later this year|yesterday|last Friday|two days ago|every second Tuesday of the month";
test("a day is read, or said to be lost, wherever it stands", () => {
  for (const who of ["Bob", "her"])
    for (const [day, due] of Object.entries(READ)) {
      assert.deepEqual(hear(`Remind me to call ${who} ${day}`), task("Call " + who, due), day);
      assert.deepEqual(hear(`Remind me ${day} to call ${who}`), task("Call " + who, due), day);
    }
  for (const day of UNREAD.split("|"))
    for (const [said, title] of [[`Remind me to call Bob ${day}`, `Call Bob ${day}`], [`Remind me ${day} to call Bob`, day === "next year" ? "Call Bob" : `${day[0].toUpperCase() + day.slice(1)} to call Bob`], [`Add a task to call Bob ${day}`, `Call Bob ${day}`]]) {
      const i = hear(said);
      // "Remind me the 5th to call Bob" can be read.
      if (said.startsWith(`Remind me the `) && i.kind === "task" && i.due && i.due > today) continue;
      assert.ok(i.kind === "task" && !("due" in i) && i.caveat, said + " → " + JSON.stringify(i));
      assert.equal(i.text, title, said);
    }
  assert.deepEqual(hear("Remind me to call Bob on the 32nd"), { kind: "task", text: "Call Bob on the 32nd", caveat: "I didn’t catch the date, so it has no due date." });
  // Bare orders make no task without a day that was read.
  for (const day of ["on the 32nd", "at Easter", "after Friday", "until Friday"]) for (const s of ["Call Bob ", "Finish the report ", "I need to call Bob "]) assert.equal(hear(s + day).kind, "capture", s + day);
});
test("a day inside a name is not a date", () => {
  for (const s of ["Buy Christmas presents", "Print the Friday report", "Print the end of the month report", "Pack for Monday's trip", "Ask Sam about next week", "Read her Friday report", "Go to the 5th floor", "Buy the first one", "Send the weekly update", "Plan Easter lunch"])
    assert.deepEqual(hear("remind me to " + s), task(s), s);
});
test("snoozing to a day that was lost asks for it", () => {
  for (const [to, until] of Object.entries({ "to the weekend": "2026-12-19", "for a fortnight": "2026-12-30", "for a year": "2027-12-16", "to the 3rd": "2027-01-03", "to next weekend": "2026-12-26", "until Christmas": "2026-12-25", "to New Year's Day": "2027-01-01", "until the end of the month": "2026-12-31", "for two weeks": "2026-12-30", "": "2026-12-17" }))
    for (const verb of ["snooze", "postpone"]) assert.equal(brief(live(`${verb} pay the rent ${to}`)), "snooze / Pay the rent / " + until, to);
  for (const to of ["to whenever", "until later on", "for ages", "till the cows come home", "to the 32nd", "until Easter", "until after Easter", "until after next week", "to Freity", "next Easter", "for the holidays"])
    for (const target of ["pay the rent", "the rent"]) {
      const i = live(`snooze ${target} ${to}`);
      assert.ok(i.kind === "unsupported" && /didn’t catch the day/.test(i.message), to + " → " + JSON.stringify(i));
    }
  for (const said of ["Remind me about the rent", "Remind me again about the rent", "Remind me about it"]) {
    const i = live(said, { last: rent });
    assert.ok(i.kind === "unsupported" && /^Say when/.test(i.message), said);
  }
  assert.equal(brief(live("Remind me about the rent on Friday")), "snooze / Pay the rent / 2026-12-18");
});

test("a yes keeps what is said after it", () => {
  table(
    {
      "Yes, and remind me to buy eggs on Friday": "yes, then task / Buy eggs / 2026-12-18",
      "yes and note that the roof leaks": "yes, then capture / The roof leaks",
      "Yes, and don't forget to call Bob tomorrow": "yes, then task / Call Bob / 2026-12-17",
      "yes, and what's due today?": "yes, then brief",
      // Anything that changes an existing task is asked again.
      "yes and mark the rent done": "reprompt",
      "yes and snooze the invoice": "reprompt",
      "yes call Bob tomorrow": "reprompt",
    },
    confirming,
  );
  assert.equal(brief(live("yes, remind me to buy eggs", { ...confirming, asked: { action: "task" } })), "reprompt");
});
test("the question said again is a yes", () => {
  const asked = { ...confirming, asked: { action: "done" as const, id: quarterly.id } };
  table({ "I finished the quarterly report": "yes", "mark the quarterly report done": "yes", "I wrote the quarterly report": "yes", "I paid the rent": "done / Pay the rent", "snooze the quarterly report": "snooze / Write the quarterly report / 2026-12-17", "I finished the quarterly plan": "reprompt" }, asked);
  assert.equal(live("I finished the quarterly report?", asked).kind, "act");
  table({ "snooze the invoice": "yes", "snooze the invoice to Monday": "snooze / Send the invoice / 2026-12-21" }, { ...confirming, asked: { action: "snooze", id: invoice.id } });
});
test("everyday agreement", () => {
  for (const s of ["please", "Please.", "you bet", "I guess so", "mm-hmm", "Mm hmm.", "mhm", "uh huh", "Uh-huh.", "yes sir", "go on then", "why not", "Why not?", "do it please", "yes please do", "yes, you bet"]) {
    assert.deepEqual(live(s, confirming), { kind: "yes" }, s);
    if (!/^(?:yes|do)/.test(s)) assert.deepEqual(live(s), unasked, s);
  }
});
test("a refusal or half a phrase never completes the item being read", () => {
  const during = { briefing: true, last: invoice };
  for (const s of ["No, done.", "no done", "nope, finished", "no snooze", "no, snooze it", "nah, later", "No, tomorrow", "Do it", "do that", "This task", "the task", "that task", "with this task", "well done", "Well done!", "well done everyone"])
    assert.equal(live(s, during).kind, "reprompt", s);
  table({ "do it later": "session / snooze / 2026-12-17", "do it on Friday": "session / snooze / 2026-12-18", "no, I did it": "session / done", "no, skip it": "session / next", "no, not today": "session / snooze / 2026-12-17", "done with this task": "session / done", "show it to me": "session / open", "show me that": "session / open" }, during);
});
test("lists, two notes, and nothing to add", () => {
  const shopping = note("Shopping list");
  const sarahs = note("Sarah");
  const more = { notes: [atlas, shopping, sarahs] };
  const adds = (said: string, target: VoiceContext["notes"][number], text: string) => assert.deepEqual(hear(said, more), { kind: "add-to-note", note: target, text, confidence: 1 }, said);
  adds("add to shopping list milk, eggs, and bread", shopping, "milk, eggs, and bread");
  adds("add to my shopping list: milk, eggs", shopping, "milk, eggs");
  adds("add milk, eggs and bread to the shopping list", shopping, "milk, eggs and bread");
  adds("add a note to Sarah that the party is on", sarahs, "the party is on");
  const two = hear("add milk to project atlas and eggs to Sarah", more);
  assert.ok(two.kind === "many");
  assert.deepEqual(two.steps.map((s) => s.kind === "add-to-note" && [s.note.title, s.text]), [["Project Atlas", "milk"], ["Sarah", "eggs"]]);
  for (const s of ["add this to Sarah", "add that to Sarah", "add a note to Sarah", "add something to Sarah", "add to Sarah", "add milk to project atlas, eggs to Sarah and tea to shopping list", "create a note called", "New note called.", "new note", "create a new note"])
    assert.equal(hear(s, more).kind, "unsupported", s);
});
test("an order about a known task that cannot be read is refused, never filed", () => {
  for (const verb of ["mark", "delete", "remove", "undo", "push", "move", "rename", "change", "reschedule"])
    for (const rest of ["the rent", "the rent somehow", "the rent or the milk", "pay the rent to something else"]) assert.equal(live(`${verb} ${rest}`).kind, "unsupported", `${verb} ${rest}`);
  for (const s of ["undo everything", "undo the last two", "undo the last three things", "undo all of it", "mark the rent done or the milk", "Mark the rent done tomorrow", "Move the rent up two days", "remove the rent task", "finish that tomorrow", "do that tomorrow", "remind me to finish that tomorrow"])
    assert.equal(live(s).kind, "unsupported", s);
  table({ "Push the rent back two days": "snooze / Pay the rent / 2026-12-18", "Push the rent by a day": "snooze / Pay the rent / 2026-12-17", "Bump the rent a week": "snooze / Pay the rent / 2026-12-23", "Scratch that, mark the invoice done": "done / Send the invoice" });
  assert.equal(live("Scratch that, mark the invoice done", confirming).kind, "cancel");
  assert.equal(live("Scratch that, mark the invoice done", { options: ["a b", "c d"] }).kind, "cancel");
  kept("Move the sofa two days", "Change the curtains", "Undo the knot", "I want to change the rent");
});
test("asking whether anything is late", () => {
  for (const s of ["Is anything overdue", "is anything overdue?", "are any tasks overdue", "anything overdue"]) assert.deepEqual(live(s), { kind: "brief", scope: "overdue" }, s);
  assert.equal(live("is anything due tomorrow").kind, "answer");
});

// ---------------------------------------------------------------- a statement must say it all

/** Every act in an intent, offered ones included. */
const touched = (i: Intent): string[] =>
  i.kind === "act" ? [i.action] : i.kind === "choose" ? [i.action] : i.kind === "many" ? i.steps.flatMap(touched) : i.kind === "yes" && i.then ? touched(i.then) : [];
const clearly = (said: string, tasks: BriefItem[], more: Partial<VoiceContext> = {}) => {
  const i = hear(said, { tasks, ...more });
  assert.ok(i.kind === "act" && i.confidence >= 0.75, said + " → " + JSON.stringify(i));
  return i;
};
const notClearly = (said: string, tasks: BriefItem[]) => assert.ok(sureness(hear(said, { tasks })) < 0.75, `${said} → ${tasks[0].title}`);

/** The one task it reaches, only guessed at because words of its name were left out. */
const partly = (said: string, tasks: BriefItem[]) => {
  const i = hear(said, { tasks });
  assert.ok(i.kind === "act" && i.confidence === 0.7 && i.partial, said + " → " + JSON.stringify(i));
  return i;
};

const GERUNDS: [string, string, string][] = [
  ["Write", "writing", "the quarterly report"], ["Pay", "paying", "the rent"], ["Email", "emailing", "the landlord"], ["Call", "calling", "the dentist"], ["Renew", "renewing", "the passport"],
  ["Call", "calling", "mom"], ["Buy", "buying", "milk"], ["Book", "booking", "the flights"], ["Fix", "fixing", "the kitchen tap"], ["Send", "sending", "the invoice"],
  ["Review", "reviewing", "the contract"], ["Order", "ordering", "the cake"], ["Wash", "washing", "the car"], ["Clean", "cleaning", "the garage"], ["Read", "reading", "the handbook"],
];
const NOT_DONE = "started|stopped|postponed|cancelled|canceled|avoided|forgot|skipped|missed|delayed|tried|began|paused|abandoned|dropped|refused|planned|considered|put off|gave up|called off".split("|");
const ELSE = "discussed|deleted|received|mentioned|enjoyed|liked|hated|suggested|checked|opened|loved|moved|printed|remembered|saved".split("|");
test("only the task's own verb, or a word for finishing, says that it is done", () => {
  let tried = 0;
  for (const [verb, doing, rest] of GERUNDS) {
    const noun = rest.replace(/^the /, "");
    const alone = item(noun[0].toUpperCase() + noun.slice(1));
    const task = item(`${verb} ${rest}`);
    for (const tasks of [[task], [alone], GERUNDS.map(([v, , r]) => item(`${v} ${r}`))])
      for (const did of [...NOT_DONE, ...ELSE])
        // "Put off the rent" without a subject is an order to snooze it.
        for (const said of [`I ${did} ${doing} ${rest}`, `I ${did} ${rest}`, `We ${did} ${rest}`, `I've ${did} ${doing} ${rest}`, ...(did === "put off" ? [] : [`${did} ${rest}`]), `I did ${did === "started" ? "start" : did} ${rest}`]) {
          const i = hear(said, { tasks });
          assert.ok(sureness(i) < 0.75, `${said} → ${JSON.stringify(i)}`);
          if (NOT_DONE.includes(did)) assert.deepEqual(touched(i), [], said);
          tried++;
        }
  }
  assert.ok(tried > 5000);
  // Unless that is what the task was.
  for (const [said, title] of [["I cancelled the gym", "Cancel the gym"], ["I started the dishwasher", "Start the dishwasher"], ["I postponed the meeting", "Postpone the meeting"], ["I deleted the old photos", "Delete the old photos"]]) clearly(said, [item(title)]);
  const again = { kind: "reprompt", message: "Done, snooze, open, next or stop?" };
  for (const said of ["I started the invoice", "I postponed it", "I started writing the quarterly report"]) assert.deepEqual(live(said, { briefing: true, last: invoice }), again, said);
});
test("words for finishing finish any task", () => {
  for (const [, , rest] of GERUNDS.filter(([v]) => !/Buy|Order|Send/.test(v)))
    for (const said of [`I finished ${rest}`, `I completed ${rest}`, `I did ${rest}`, `we finished ${rest}`, `I sorted ${rest}`, `I took care of ${rest}`, `I dealt with ${rest}`, `I wrapped up ${rest}`, `I got ${rest} done`])
      clearly(said, GERUNDS.map(([v, , r]) => item(`${v} ${r}`)).filter((t) => rest !== "mom" ? t.title !== "Call mom" : t.title !== "Call the dentist"));
  for (const said of ["I sent the quarterly report", "I submitted the quarterly report", "I handed in the quarterly report", "I finished the quarterly report"]) clearly(said, [item("Quarterly report")]);
  for (const [said, title] of [["Today I paid the rent", "Pay the rent"], ["Rent's paid", "Pay the rent"], ["Got the milk", "Buy milk"], ["I got the milk", "Pick up the milk"], ["I got milk", "Get milk"]]) clearly(said, [item(title)]);
  for (const [said, title] of [["I got the invoice", "Send the invoice"], ["I got the invoice", "Invoice"], ["Sam's paid", "Pay Sam"], ["I signed the contract", "Review the signed contract"], ["I called off the dentist", "Call the dentist"], ["I bought bread", "Buy bread and milk"], ["I called Sam", "Call Sam and pay the rent"], ["I dropped the parcel", "Drop off the parcel"], ["I paid Sam", "Pay Sam back"]]) notClearly(said, [item(title)]);
  const right = live("I paid the rent, right?");
  assert.ok(right.kind === "act" && right.item === rent && right.confidence <= 0.7);
});
test("the opposite direction is another task", () => {
  const pairs: [string, string, string][] = [
    ["Turn {off} the heating", "off on", "turned {} the heating|turned the heating {}"], ["Log {out} of the bank", "out in", "logged {} of the bank|logged {} to the bank|logged {}to the bank"],
    ["Take the car {in}", "in out", "took the car {}|took {} the car"], ["Put the boxes {up}", "up down", "put the boxes {}|put {} the boxes"],
    ["Take the parcel {to} the shop", "to from", "took the parcel {} the shop"], ["Book the hall {before} the party", "before after", "booked the hall {} the party"],
    ["Move the cable {over} the door", "over under", "moved the cable {} the door"], ["Send the draft {with} the logo", "with without", "sent the draft {} the logo"],
  ];
  for (const [title, pair, said] of pairs) {
    const [a, b] = pair.split(" ");
    for (const [mine, other] of [[a, b], [b, a]]) {
      const own = item(title.replace(/\{\w+\}/, mine));
      for (const s of said.split("|")) {
        for (const form of [`I ${s}`, s]) notClearly(form.replace("{}", other), [own]);
      }
      const plainly = said.split("|")[0].replace("{}", mine);
      if (!/logged/.test(plainly)) clearly("I " + plainly, [own]);
    }
  }
  // A small word the title has no opinion on names nothing else.
  for (const [said, title] of [["I paid off the loan", "Pay the loan"], ["I sent out the invoice", "Send the invoice"]]) clearly(said, [item(title)]);
  clearly("I moved money from checking to savings", [item("Move money from checking to savings")]);
  for (const [said, title] of [["I moved money from savings to checking", "Move money from checking to savings"], ["I emailed Karen about Sam", "Email Sam about Karen"], ["I introduced Karen to Bob", "Introduce Bob to Karen"]]) notClearly(said, [item(title)]);
});
test("his salary is not her salary", () => {
  const whose = ["my", "your", "his", "her", "their", "our"];
  for (const own of whose)
    for (const said of whose)
      for (const form of [`I paid ${said} salary`, `mark pay ${said} salary done`, `snooze ${said} salary to Friday`]) {
        const tasks = [item(`Pay ${own} salary`)];
        if (own === said) clearly(form, tasks);
        else notClearly(form, tasks);
      }
  for (const said of ["his", "her", "their", "your"]) notClearly(`I paid ${said} rent`, [item("Pay the rent")]);
  clearly("I paid my rent", [item("Pay the rent")]);
  notClearly("I emailed him", [item("Email her")]);
});
test("a name or number left out is asked about", () => {
  for (const [said, title] of [
    ["I sent the invoice", "Send the invoice to Karen"], ["I emailed about the venue booking", "Email Sam about the venue booking"], ["I paid the invoice", "Pay invoice 42"], ["I bought the tickets", "Buy two tickets"],
    ["I booked the flights", "Book the flights to Lisbon"], ["I sent the invoice", "send the invoice to karen"], ["the invoice is sent", "Send the invoice to Karen"], ["I finished the invoice", "Write the invoice for Karen"], ["I sent the invoice", "Send Karen's invoice"],
  ])
    notClearly(said, [item(title)]);
  // An order for the only such task finds it, and is asked all the same; with two, it is asked which.
  for (const said of ["mark the invoice done", "mark the invoice as sent", "snooze the invoice to Friday", "focus on the invoice"]) {
    const own = item("Send the invoice to Karen");
    assert.equal(partly(said, [own, rent]).item, own);
    assert.equal(hear(said, { tasks: [item("Send the invoice to Karen"), item("Send the invoice to Bob")] }).kind, "choose", said);
    notClearly(said, [item("Send the invoice to Karen"), item("Pay the invoice")]);
  }
});
test("an order finds its task by the word that no other task has, and asks", () => {
  const long = item("Write the quarterly report for the board and the regional managers");
  for (const said of ["mark the report done", "snooze the report to Friday", "push the report to Friday", "focus on the report", "check off the report", "postpone the report until Friday"]) {
    assert.equal(partly(said, [long, rent, invoice]).item, long);
    assert.equal(hear(said, { tasks: [long, item("Review the expense report")] }).kind, "choose", said);
    notClearly(said.replace("report", "lisbon report"), [long, rent]);
  }
  for (const said of ["the report is done", "I finished the report"]) notClearly(said, [long, rent]);
});

// ---------------------------------------------------------------- courtesy

test("courtesy changes nothing", () => {
  const during = { briefing: true, last: invoice };
  const asked = { confirming: true, asked: { action: "done" as const, id: rent.id } };
  const orders: [string, Partial<VoiceContext>?][] = [
    ["mark the rent as done"], ["mark the rent done"], ["check off the rent"], ["complete the quarterly report"], ["snooze the rent to Monday"], ["snooze the rent"], ["push the invoice to Friday"], ["focus on the invoice"],
    ["mark the report and the invoice done"], ["mark the rent done and snooze the invoice to Monday"], ["mark the zebra done"], ["mark the report done", { tasks: reports }],
    ["remind me to call Bob tomorrow"], ["remind me to call Bob"], ["remind me tomorrow at 5 to call Bob"], ["add a task to call Bob on Friday"], ["add call Bob to my list"], ["call Bob tomorrow"],
    ["note that the garden needs water"], ["make a note of the wifi password"], ["record a decision to change suppliers"], ["create a note called Supplier ideas"], ["add to Project Atlas: call the supplier"], ["add bread to the project atlas note"],
    ["search for zebra"], ["open Project Atlas"], ["open the weekly review"], ["open settings"], ["go home"], ["read my briefing"], ["brief me"], ["tell me what's due tomorrow"], ["show me what is overdue"], ["when is the rent due"], ["how many tasks are overdue"],
    ["undo that"], ["undo"], ["help me"], ["cancel"], ["delete the rent"], ["open the household budget"], ["push the rent"],
    ["mark it done", { last: rent }], ["snooze that to Monday", { last: rent }],
    ["skip it", during], ["mark it done", during], ["snooze it to Friday", during], ["go back", during], ["repeat that", during], ["open it", during], ["stop reading", during],
    ["repeat that", asked], ["mark it done", asked], ["take the first one", { options: ["Email Sam", "Pay the rent"] }],
  ];
  assert.ok(orders.length >= 40);
  for (const [said, more] of orders) {
    const expected = live(said, more);
    const forms = [`can you ${said}?`, `please ${said}, thanks`, `${said}. Thank you.`, `Could you please ${said}`, `Could you please ${said}?`, `Hey Cortex, ${said}, please.`, `Thanks, ${said}`, `${said} please`, `Will you ${said}?`, `I'd like you to ${said}`, `${said}. Thank you very much!`, `${said}, thanks a lot. Cheers.`];
    for (const form of forms) assert.deepEqual(live(form, more), expected, form);
  }
  // Statements and answers take no "can you", but the rest is the same.
  for (const [said, more] of [["the roof leaks"], ["I paid the rent"], ["the rent is paid"], ["I decided to change suppliers"], ["done", during], ["later", during], ["tomorrow", during], ["yes", asked], ["no", asked], ["not yet", asked], ["I did it", asked], ["good morning"], ["What is overdue?"]] as [string, Partial<VoiceContext>?][])
    for (const form of [`${said}. Thank you.`, `${said}, thanks`, `${said}, thank you very much.`]) assert.deepEqual(live(form, more), live(said, more), form);
});
test("thanks that are part of a thought stay in it", () => {
  kept("Thank you for the flowers", "I should thank you", "I want to say thank you", "The word please is not a sentence", "Three cheers", "Tell Bob thanks");
  assert.deepEqual(live("note that I should thank you"), capture("I should thank you"));
  all(["Thank you", "Thanks.", "Thank you very much.", "Good morning, Cortex", "Good morning Cortex."], nothing);
  assert.deepEqual(live("Remind me to buy a gift for me"), task("Buy a gift for me"));
  for (const said of ["Paid the rent?", "Paid the rent? Thank you.", "The rent is paid?"]) assert.ok(sureness(live(said)) <= 0.7 && sureness(live(said)) > 0, said);
  table({ "Let's focus on the invoice": "focus / Send the invoice", "Let's finish the quarterly report": "capture / Let's finish the quarterly report", "Let's go home": "capture / Let's go home" });
});

// ---------------------------------------------------------------- replies and briefing

test("the question said again, without a yes", () => {
  const asked = (action: "done" | "snooze" | "focus" | "task" | "open", id: string | undefined = rent.id) => ({ ...confirming, asked: { action, id } });
  const says: Record<string, string> = {
    done: "mark it done|it's done|done|did it|I did|I did it|I finished it|already done|yes I paid it|yes, it's paid|I paid it|it's paid|yes mark it as done please|yes please do that|yes, the rent|yes, it was paid|I paid it yesterday|check it off|mark that as done, please|the rent is done",
    snooze: "snooze it|yes snooze it please|postpone it|snooze that please|yes, the rent",
    focus: "focus on it|yes focus on that please",
    task: "add it|save it please|yes add it please",
    open: "open it|yes open it please|show me that",
  };
  for (const [action, list] of Object.entries(says)) for (const s of list.split("|")) assert.deepEqual(live(s, asked(action as "done")), { kind: "yes" }, `${action}: ${s}`);
  for (const s of "that works|sounds good to me|yes sounds good to me|you got it|affirmative|indeed|correct|please do that".split("|")) assert.deepEqual(live(s, confirming), { kind: "yes" }, s);
  const never = "not done|it's not done|I didn't|I didn't do it|it isn't done|done?|did it?|I started it|yes I started it|I will do it|yes, the invoice|yes, the rent deposit|yes, his rent|not paid|it's not paid|I emailed it|yes pay it tomorrow|almost done|snooze it|done with the invoice|I never did it|I did not|the rent isn't done|the invoice is done|his rent is done";
  for (const s of never.split("|")) assert.notEqual(live(s, asked("done")).kind, "yes", s);
  for (const s of ["mark it done", "it's done", "I did it", "snooze it to Monday"]) assert.notEqual(live(s, asked("snooze")).kind, "yes", s);
  for (const s of ["yes the rent", "I paid it", "mark it done"]) assert.notEqual(live(s, confirming).kind, "yes", s);
});
test("a question can be heard again", () => {
  for (const s of ["say that again", "repeat", "repeat that", "Can you repeat that?", "what was the question", "What was the question?", "what?", "sorry?", "pardon", "Pardon?", "come again", "again please"])
    for (const more of [confirming, { options: ["Email Sam", "Pay the rent"] }]) assert.deepEqual(live(s, more), { kind: "session", command: "repeat" }, s);
});
test("a stray day or a question changes nothing in a briefing", () => {
  const during = { briefing: true, last: invoice };
  const again = { kind: "reprompt", message: "Done, snooze, open, next or stop?" };
  for (const s of ["Friday?", "Tomorrow?", "Snooze?", "Done?", "Later?", "Not today?", "snooze it to Friday?", "It's done?", "Next week?", "tomorrow? Thank you."]) assert.deepEqual(live(s, during), again, s);
  for (const [s, day] of [["Sunday", "Sunday"], ["Friday", "Friday"], ["on Friday", "Friday"], ["next week", "Monday"], ["Yes, Friday", "Friday"], ["the day after tomorrow", "Friday"], ["January 5th", "Tuesday 5 January 2027"]]) {
    assert.deepEqual(live(s, during), { kind: "reprompt", message: `Snooze it until ${day}? Say “snooze to ${day}”.` }, s);
    assert.equal(live(`snooze to ${day}`, during).kind, "session", day);
  }
  table({ tomorrow: "session / snooze / 2026-12-17", later: "session / snooze / 2026-12-17", "until Friday": "session / snooze / 2026-12-18", "Snooze it and go on": "session / snooze / 2026-12-17", "snooze and next": "session / snooze / 2026-12-17", "snooze to Friday, next": "session / snooze / 2026-12-18", "snooze till after Christmas": "session / snooze / 2026-12-26", "Down.": "reprompt" }, during);
});

// ---------------------------------------------------------------- phrasings

test("one day for all that is snoozed", () => {
  const tasks = [...vault.tasks!, item("Book the dentist")];
  table({
    "Snooze the dentist and the rent to Monday": "snooze / Book the dentist / 2026-12-21 + snooze / Pay the rent / 2026-12-21",
    "Snooze the dentist and snooze the rent to Monday": "snooze / Book the dentist / 2026-12-21 + snooze / Pay the rent / 2026-12-21",
    "Snooze the dentist, the rent and the invoice for two weeks": "snooze / Book the dentist / 2026-12-30 + snooze / Pay the rent / 2026-12-30 + snooze / Send the invoice / 2026-12-30",
    "Snooze the dentist to Friday and the rent to Monday": "snooze / Book the dentist / 2026-12-18 + snooze / Pay the rent / 2026-12-21",
    "Snooze the dentist. Snooze the rent to Monday": "snooze / Book the dentist / 2026-12-17 + snooze / Pay the rent / 2026-12-21",
  }, { tasks });
});
test("only an order for a known task is refused", () => {
  const tasks = [...vault.tasks!, item("Book the dentist")];
  for (const s of ["Move the dentist stuff into the health folder", "Change the rent standing order at the bank", "Mark my words the rent will go up", "Mark called about the rent", "Remove the milk stains from the sofa"]) assert.deepEqual(live(s, { tasks }), capture(s), s);
  for (const s of ["delete the rent", "mark the rent done or the milk", "delete the dentist from my list", "mark the rent as postponed", "undo the dentist"]) assert.equal(live(s, { tasks }).kind, "unsupported", s);
  for (const [s, rest] of [["Push the rent", "push the rent to Friday"], ["Reschedule the dentist", "reschedule the dentist to Friday"], ["Move the invoice back", "move the invoice to Friday"]])
    assert.deepEqual(live(s, { tasks }), { kind: "unsupported", message: `Until which day? Say “${rest}”.` }, s);
});
test("reminders with the day in front, or none", () => {
  table({
    "Tomorrow remind me to call Bob": "task / Call Bob / 2026-12-17", "On Friday remind me to call Bob": "task / Call Bob / 2026-12-18", "On Friday, remind me to call Bob": "task / Call Bob / 2026-12-18", "Tomorrow remind me about the plumber": "task / The plumber / 2026-12-17",
    "Next week add a task to call Bob": "task / Call Bob / 2026-12-21", "Tomorrow remind me to call Bob and on Friday remind me to buy milk": "task / Call Bob / 2026-12-17 + task / Buy milk / 2026-12-18",
    "Remind me later to call Bob on Friday": "task / Call Bob / 2026-12-18", "Snooze the rent till after Christmas": "snooze / Pay the rent / 2026-12-26", "Push the rent to after the weekend": "snooze / Pay the rent / 2026-12-21",
  });
  assert.deepEqual(live("Tomorrow at 5 remind me to call Bob"), task("Call Bob", "2026-12-17", NO_TIME));
  const undated = "I didn’t catch the date, so it has no due date.";
  assert.deepEqual(live("Remind me later to call Bob"), { kind: "task", text: "Call Bob", caveat: undated });
  for (const s of ["Ask what's on for Friday", "Ask who is coming on Friday"]) assert.deepEqual(live("Remind me to " + s), { kind: "task", text: s, caveat: undated }, s);
});
test("notes and briefings in other words", () => {
  const shopping = note("Shopping list");
  const more = { notes: [atlas, note("Garden"), shopping] };
  for (const s of ["Put bread on the shopping list", "Put bread in my shopping list", "Add bread to the shopping list. Thank you."]) assert.deepEqual(live(s, more), { kind: "add-to-note", note: shopping, text: "bread", confidence: 1 }, s);
  for (const s of ["Put bread on the table", "Put bread on the shopping lists shelf", "Write to Sarah about the party", "Write to Sarah: happy birthday"]) assert.deepEqual(live(s, more), capture(s), s);
  // A place as often as a note: asked first.
  const chairs = live("Put the chairs in the garden", more);
  assert.ok(chairs.kind === "add-to-note" && chairs.confidence < 0.75);
  for (const s of ["Start the briefing", "brief me", "what's on my list", "What's on my plate?"]) assert.deepEqual(live(s), { kind: "brief", scope: "today" }, s);
  assert.deepEqual(live("Make a note of the wifi password hunter2"), capture("The wifi password hunter2"));
  assert.deepEqual(live("Add to Sara: owes me lunch"), { kind: "unsupported", message: "There is no note called “Sara”." });
  assert.deepEqual(live("Open the quarterly report"), { kind: "unsupported", message: "There is no note called “quarterly report”." });
  assert.equal(live("Open the quarterly report", { notes: [note("Quarterly report")] }).kind, "open");
});

// ---------------------------------------------------------------- rules, over generated titles

const subsets = <T,>(list: T[]): T[][] => list.reduce<T[][]>((all, x) => [...all, ...all.map((s) => [...s, x])], [[]]);
// Verb, past, gerund, and the thing with its head word last.
const DEEDS: [string, string, string, string][] = [
  ["Pay", "paid", "paying", "electricity bill"], ["Buy", "bought", "buying", "balloons"], ["Wash", "washed", "washing", "car"], ["Clean", "cleaned", "cleaning", "garage"], ["Email", "emailed", "emailing", "dentist"],
  ["Write", "wrote", "writing", "quarterly report"], ["Book", "booked", "booking", "hotel"], ["Paint", "painted", "painting", "garden fence"], ["Prepare", "prepared", "preparing", "slides"], ["Call", "called", "calling", "electrician"],
];
const EVENTS = ["party", "wedding", "Monday meeting", "trip"];
const claims = (past: string, words: string) => [`I ${past} the ${words}`, `${past} the ${words}`, `I've already ${past} ${words}`, `I finished the ${words}`, `I did the ${words}`, `the ${words} is done`, `the ${words} is ${past}`, `${words} ${past}`, `${words} done`];
const orders = (words: string) => [`mark the ${words} done`, `mark ${words} as done`, `check off the ${words}`, `tick off ${words}`, `snooze the ${words} to Friday`, `move the ${words} to Friday`, `postpone the ${words} until June`, `focus on the ${words}`, `complete the ${words}`];
const sureOf = (i: Intent, own: BriefItem): number =>
  i.kind === "act" ? (i.item === own ? i.confidence : 0) : i.kind === "many" ? Math.max(...i.steps.map((s) => sureOf(s, own))) : 0;

test("nothing short of the whole object is ever clear", () => {
  let tried = 0;
  const never = (said: string, own: BriefItem, tasks: BriefItem[]) => {
    const sure = sureOf(hear(said, { tasks }), own);
    assert.ok(sure < 0.75, `${said} → ${own.title} ${sure}`);
    tried++;
  };
  /** `heads`: the words without which the object was not named. */
  const check = (title: string, past: string[], words: string[], heads: string[], more: BriefItem[] = []) => {
    const own = item(title);
    for (const some of subsets(words)) {
      if (!some.length || heads.every((h) => some.includes(h))) continue;
      for (const said of [some.join(" "), some.join(" and the ")])
        for (const p of past) for (const form of [...claims(p, said), ...orders(said)]) never(form, own, [own, ...more]);
    }
  };
  DEEDS.forEach(([verb, past, doing, thing], n) => {
    const words = thing.split(" ");
    const head = words[words.length - 1];
    const [verb2, past2, , thing2] = DEEDS[(n + 3) % DEEDS.length];
    const words2 = thing2.split(" ");
    const heads = [head, words2[words2.length - 1]];
    const more = [item("Renew the passport"), item("Feed the cat")];
    check(`${verb} the ${thing}`, [past], words, [head], more);
    for (const title of [`${verb} the ${thing} and the ${thing2}`, `${verb} ${thing} and ${thing2}`, `${verb} the ${thing}, the ${thing2}`]) check(title, [past], [...words, ...words2], heads, more);
    for (const title of [`${verb} the ${thing} and ${verb2.toLowerCase()} the ${thing2}`, `${verb} the ${thing}, then ${verb2.toLowerCase()} the ${thing2}`, `${verb} the ${thing}. ${verb2} the ${thing2}`]) check(title, [past, past2], [...words, ...words2], heads);
    for (const event of EVENTS) for (const link of ["for", "about", "to", "before", "at"]) check(`${verb} the ${thing} ${link} the ${event}`, [past], [...words, ...event.split(" ")], [head]);
    // The deed alone.
    for (const title of [`${verb} the ${thing}`, `${verb} the ${thing} for the party`, `${verb} the ${thing} and the ${thing2}`])
      for (const said of [`I did the ${doing}`, `I finished ${doing}`, `I finished the ${doing}`, `the ${doing} is done`, `mark the ${doing} done`, `I ${past}`, `${doing} done`]) never(said, item(title), [item(title)]);
    // "Pay the rent" does not finish "Pay the rent deposit", nor the other way round.
    const [short, long] = [item(`${verb} the ${thing}`), item(`${verb} the ${thing} deposit`)];
    for (const form of [...claims(past, thing), ...orders(thing)]) never(form, long, [short, long]);
    for (const form of [...claims(past, thing + " deposit"), ...orders(thing + " deposit")]) never(form, short, [short, long]);
  });
  assert.ok(tried > 20_000, String(tried));
});
test("the whole object is clear, so trust can be earned", () => {
  const more = [item("Renew the passport"), item("Feed the cat")];
  const clear = (said: string, title: string, others = more) => assert.ok(sureOf(hear(said, { tasks: [...others, item(title)] }), item(title)) >= 0 && clearly(said, [item(title), ...others]).item.title === title, said);
  DEEDS.forEach(([verb, past, , thing], n) => {
    const [verb2, past2, , thing2] = DEEDS[(n + 3) % DEEDS.length];
    const words = [`I ${past} the ${thing}`, `mark the ${thing} done`, `check off the ${thing}`, `snooze the ${thing} to Friday`, `push the ${thing} to Friday`, `focus on the ${thing}`];
    for (const title of [`${verb} the ${thing}`, `${verb} ${thing}`, ...["party", "wedding", "trip"].flatMap((e) => ["for", "about", "to", "before"].map((l) => `${verb} the ${thing} ${l} the ${e}`))]) for (const said of words) {
      // What it was about is left unsaid.
      if (/ (?:for|about|to|before) the /.test(title)) notClearly(said, [item(title), ...more]);
      else clear(said, title);
    }
    const both = `${thing} and the ${thing2}`;
    for (const said of [`I ${past} the ${both}`, `mark the ${both} done`, `mark ${verb} the ${both} done`, `snooze the ${both} to Friday`]) clear(said, `${verb} the ${both}`);
    clear(`I ${past} the ${thing} and ${past2} the ${thing2}`, `${verb} the ${thing} and ${verb2.toLowerCase()} the ${thing2}`);
    clear(`I ${past} the ${thing}, then ${past2} the ${thing2}`, `${verb} the ${thing}, then ${verb2.toLowerCase()} the ${thing2}`);
    // An exact title beats the longer one that begins the same.
    const [short, long] = [item(`${verb} the ${thing}`), item(`${verb} the ${thing} deposit`)];
    for (const tasks of [[short, long], [long, short]])
      for (const own of [short, long])
        for (const said of [`I ${past} ${own.title.slice(verb.length + 1)}`, `mark ${own.title} done`, `snooze ${own.title} to Friday`]) assert.equal(clearly(said, tasks).item, own, said);
  });
  for (const [said, title] of [["I bought milk and bread", "Buy milk and bread"], ["I paid the rent", "Pay the rent"], ["I talked to Sam about the lease", "Talk to Sam about the lease"]]) clear(said, title);
  // Two of the same name are still told apart by asking.
  assert.equal(hear("I paid the rent", { tasks: [{ ...rent, id: "a" }, { ...rent, id: "b" }] }).kind, "choose");
});

test("it is the task last named, whatever the verb", () => {
  const tasks = DEEDS.map(([verb, , , thing]) => item(`${verb} the ${thing}`));
  const says = (past: string) => [`I ${past} it`, `${past} it`, `it's ${past}`, `that's ${past}`, `I've ${past} that`, `we already ${past} that one`, `it has been ${past}`, `I ${past} it yesterday`, `mark it as ${past}`];
  for (const last of tasks)
    DEEDS.forEach(([, past]) => {
      for (const said of says(past)) {
        const i = hear(said, { tasks, last });
        assert.ok(i.kind === "act" && i.action === "done" && i.item === last, `${said} → ${JSON.stringify(i)}`);
        assert.equal(i.confidence, 0.7, `${said} / ${last.title}`);
      }
    });
  for (const [, past] of DEEDS) for (const said of says(past)) assert.deepEqual(hear(said, { tasks }), { kind: "unsupported", message: "I’m not sure which task you mean." }, said);
  for (const said of ["I took care of it", "I sorted it", "I sorted it out", "I dealt with it", "I wrapped it up", "it's sorted", "I handled it"]) {
    const i = hear(said, { tasks, last: tasks[0] });
    assert.ok(i.kind === "act" && i.item === tasks[0] && i.confidence === 0.7, said);
  }
  // Not a word about finishing.
  for (const said of ["I started it", "I postponed it", "I called it off", "I put it off", "I loved it", "It's complicated", "I missed it"]) for (const last of [undefined, tasks[1]]) assert.equal(hear(said, { tasks, last }).kind, "capture", said);
});
test("one step said twice is one step", () => {
  table({
    "I sent the invoice. Mark it done.": "done / Send the invoice", "I paid the rent, mark it done": "done / Pay the rent", "I paid the rent and mark the rent done": "done / Pay the rent", "Snooze the rent. Snooze it to Monday.": "snooze / Pay the rent / 2026-12-21",
    "I sent the invoice, mark it done, and remind me to call Bob tomorrow": "done / Send the invoice + task / Call Bob / 2026-12-17",
  });
  // "It" is no surer than the words it points at.
  notClearly("I bought the milk. Mark it done.", [bread]);
});
test("a colon, a comma or a full stop ends the name of a note", () => {
  const [plan, budget, sarahs] = [note("Project Atlas"), note("Project Atlas budget"), note("Sarah")];
  const more = { notes: [budget, plan, sarahs] };
  const adds = (said: string, target: VoiceContext["notes"][number], text: string, sure = true) => {
    const i = hear(said, more);
    assert.ok(i.kind === "add-to-note", said + " → " + JSON.stringify(i));
    assert.deepEqual([i.note.title, i.text, i.confidence >= 0.9], [target.title, text, sure], said);
  };
  for (const mark of [":", ";", ",", "."])
    for (const text of ["budget is 500", "budget review on Friday", "note the budget", "call the supplier"]) {
      adds(`Add to Project Atlas${mark} ${text}`, plan, text);
      adds(`Add to the Project Atlas budget${mark} ${text}`, budget, text);
      adds(`Add to Sarah${mark} ${text}`, sarahs, text);
      adds(`Add to project at Atlas${mark} ${text}`, plan, text, false);
      assert.deepEqual(hear(`Add to Sarah Connor${mark} ${text}`, more), { kind: "unsupported", message: "There is no note called “Sarah Connor”." }, mark + text);
    }
  adds("Add call the supplier to Project Atlas", plan, "call the supplier");
  adds("Add to Sarah: thank you", sarahs, "thank you");
  assert.deepEqual(hear("Open Project Atlas", more), { kind: "open", note: plan, confidence: 1 });
  assert.deepEqual(hear("Open Project Atlas budget", more), { kind: "open", note: budget, confidence: 1 });
});
test("done said in few words, or with to", () => {
  const tasks = [rent, invoice, item("Talk to Sam"), item("Reply to Karen"), item("Go to the bank"), item("Call the dentist"), item("Call Leo"), item("Pay Dana"), bread];
  table({
    "Rent paid": "done / Pay the rent", "Invoice sent": "done / Send the invoice", "Rent paid yesterday": "done / Pay the rent", "Rent paid and invoice sent": "done / Pay the rent + done / Send the invoice", "I talked to Sam": "done / Talk to Sam", "I replied to Karen": "done / Reply to Karen", "I went to the bank": "done / Go to the bank",
    "Leo called": "capture / Leo called", "I wanted to pay the rent": "capture / I wanted to pay the rent", "I tried to call Leo": "capture / I tried to call Leo", "We went to Lisbon": "capture / We went to Lisbon", "Rent not paid": "capture / Rent not paid", "Work done": "capture / Work done", "Get the rent paid": "capture / Get the rent paid", "Lunch finished": "capture / Lunch finished",
  }, { tasks });
  // Asked: another part is left, another verb, or the other party may have done it.
  for (const said of ["Bread bought", "Rent done", "Dentist called", "Dana paid", "I went to pay the rent"]) {
    const i = hear(said, { tasks });
    assert.ok((i.kind === "choose" && i.options.length === 1) || (i.kind === "act" && i.confidence < 0.75), said + " → " + JSON.stringify(i));
  }
});
test("a plain plan keeps its day", () => {
  for (const verb of ["Call Sam", "Talk to Sam", "Speak with Sam", "Go to the bank", "Do laundry", "Do the dishes", "Buy milk"])
    for (const [front, flag] of [["", true], ["I'll ", true], ["I will ", true], ["we'll ", true], ["I'm going to ", true], ["Need to ", true], ["I need to ", false], ["remind me to ", false]] as const) {
      const said = `${front}${front ? verb[0].toLowerCase() + verb.slice(1) : verb} tomorrow`;
      const expected = task(verb, "2026-12-17");
      assert.deepEqual(hear(said, { tasks: [] }), flag ? implied(expected) : expected, said);
    }
  kept("I'll be back tomorrow", "I'll call you tomorrow", "Go to bed early tomorrow", "I'd like to visit Lisbon in March", "I'd like to call Sam tomorrow", "I want to visit Lisbon in March", "I'll call Sam", "Need to call Sam");
  assert.equal(hear("Do you work tomorrow").kind, "unsupported");
  assert.equal(brief(hear("remind me to visit Lisbon in March")), "task / Visit Lisbon / 2027-03-01");
});
test("a task that is there already is moved, never made twice", () => {
  for (const front of ["", "remind me to ", "I need to ", "I'll ", "add a task to "])
    for (const [day, until] of [["tomorrow", "2026-12-17"], ["on Friday", "2026-12-18"]]) {
      const i = live(`${front}pay the rent ${day}`);
      assert.deepEqual(i, { kind: "act", action: "snooze", item: rent, until, confidence: 0.7 }, front + day);
      assert.match(describe(i, today), /^Snooze “Pay the rent” until (?:tomorrow|Friday)$/);
    }
  // With no day there is nothing to move: a second one is only made after asking.
  const twice = "There is already an open task called that.";
  for (const s of ["remind me to pay the rent", "add a task to pay the rent", "todo pay the rent", "add pay the rent to my list"]) assert.deepEqual(live(s), task("Pay the rent", today, twice), s);
  assert.deepEqual(live("remind me to pay the rent deposit"), task("Pay the rent deposit"));
  assert.equal(brief(live("pay the rent deposit tomorrow")), "task / Pay the rent deposit / 2026-12-17");
  assert.deepEqual(live("Pay the rent today"), implied(task("Pay the rent", today, "There is already an open task called that.")));
  assert.equal(live("pay the rent tomorrow", { tasks: [{ ...rent, id: "a" }, { ...rent, id: "b" }] }).kind, "choose");
});
test("more answers to an item being read", () => {
  const during = { briefing: true, last: rent };
  const rows = {
    done: "already paid|paid|paid already|I paid|I already paid|done already|already done|did that yesterday|I did it this morning|all sorted|sorted|taken care of|it's taken care of|I took care of it",
    next: "skip for now|skip it for now|moving on|move on|let's move on",
    "snooze / 2026-12-17": "maybe tomorrow|can't do it today|I can't do that today|not today|no time today|no, not today|perhaps tomorrow|tomorrow maybe",
  };
  for (const [expected, list] of Object.entries(rows)) for (const s of list.split("|")) assert.equal(brief(live(s, during)), "session / " + expected, s);
  for (const s of ["how many are left", "how many more", "How many are left?", "how many to go", "maybe Friday", "paid?", "already paid?", "tired", "not paid", "started", "can't do it today?"]) assert.equal(live(s, during).kind, "reprompt", s);
  for (const said of ["Done, and remind me to call Bob tomorrow", "Done. Remind me to call Bob tomorrow", "I did it, remind me to call Bob tomorrow", "Done and remind me to call Bob tomorrow"])
    assert.deepEqual(live(said, during), { kind: "session", command: "done", then: task("Call Bob", "2026-12-17") }, said);
  assert.deepEqual(live("Snooze it to Friday, and note that the roof leaks", during), { kind: "session", command: "snooze", until: "2026-12-18", then: capture("The roof leaks") });
  assert.notEqual(live("No, done, and remind me to call Bob", during).kind, "session");
  // A new reminder with a time is a task here too; only "it" cannot wait for an hour.
  for (const more of [{}, during]) {
    for (const s of ["Remind me to call Ann at 5", "Remind me in an hour to call Ann", "Remind me at 5 to call Ann", "In an hour remind me to call Ann"]) assert.deepEqual(live(s, more), task("Call Ann", today, NO_TIME), s);
  }
  for (const s of ["remind me in an hour", "snooze for an hour", "remind me about it in two hours", "in an hour", "snooze it for two hours", "later at 5"]) assert.match((live(s, during) as { message: string }).message, /whole days/, s);
  const asked = { confirming: true, asked: { action: "done" as const, id: rent.id } };
  for (const s of ["paid", "already paid", "er, yeah", "uh, yes", "er yes", "sorted"]) assert.deepEqual(live(s, asked), { kind: "yes" }, s);
  for (const s of ["sent", "paid?", "unpaid"]) assert.notEqual(live(s, asked).kind, "yes", s);
});
test("a courtesy that is what was said stays", () => {
  kept("The magic word is please", "The waiter said, thank you", "She said thank you", "My favourite words are thank you", "The sign says: please", "All it means is thanks");
  for (const said of ["The roof leaks, please", "The roof leaks, thank you", "The roof leaks. Thank you.", "The roof leaks thanks"]) assert.deepEqual(live(said), capture("The roof leaks"), said);
  assert.deepEqual(live("The magic word is please. Thank you."), capture("The magic word is please"));
  assert.equal(live("when is the rent due, please").kind, "answer");
});
test("plans, memories and days that do not add up", () => {
  kept("Change of plan, we go on Friday", "Change of plan, we move the party to Friday", "Remember when we went to Lisbon", "Remember the time we got lost", "ER visit on Friday", "Call Sam in a week or two");
  assert.deepEqual(live("Remember that the roof leaks"), capture("The roof leaks"));
  const undated = "I didn’t catch the date, so it has no due date.";
  for (const day of ["in a week or two", "in a day or so", "in two or three weeks", "on Friday the 19th", "on Friday 19th", "Friday December 19", "on Friday, the 19th", "on Friday the nineteenth"])
    assert.deepEqual(hear("Remind me to call Bob " + day), { kind: "task", text: "Call Bob " + day, caveat: undated }, day);
  assert.deepEqual(hear("Remind me to call Bob on Friday the 18th"), task("Call Bob", "2026-12-18"));
  const passed = "That day has passed this year, so it is set for next year.";
  for (const day of ["on 12/15", "by 12/15", "on December 15"]) assert.deepEqual(hear("Remind me to pay " + day), task("Pay", "2027-12-15", passed), day);
  assert.deepEqual(hear("Remind me to pay on January 5"), task("Pay", "2027-01-05"));
  notClearly("snooze the rent to 12/15", [rent]);
  assert.match((live("snooze the rent for a week or two") as { message: string }).message, /didn’t catch the day/);
});

// ---------------------------------------------------------------- what is done, and what is still to do

/** Every task a sentence would complete, and how surely. */
const completes = (i: Intent): [string, number][] =>
  i.kind === "act" && i.action === "done"
    ? [[i.item.title, i.confidence]]
    : i.kind === "many"
      ? i.steps.flatMap(completes)
      : i.kind === "choose" && i.action === "done"
        ? i.options.map((o) => [o.title, 0] as [string, number])
        : [];
const CHORES = ["Finish chapter 3", "Call Sam", "Water the plants", "Pay the rent", "Feed the cat", "Read chapter 4", "Send Alex the contract", "Mow the lawn", "Skype the team", "Put the bins out", "Write the quarterly report", "Seed the lawn"];
test("an order to finish something is never sure that it is finished", () => {
  const titles = ["Write the quarterly report", "Send the invoice", "Water the plants", "Submit tax return", "Finish chapter 3", "Complete the form", "Quarterly budget"];
  const things = ["the quarterly report", "the invoice", "watering the plants", "the tax return", "chapter 3", "the form", "the quarterly budget", "write the quarterly report"];
  let asked = 0;
  for (const tasks of [titles.map((t) => item(t)), ...titles.map((t) => [item(t)])])
    for (const thing of things)
      for (const verb of ["Finish", "Complete", "finish up", "Finish off", "Please finish", "Can you complete", "Could you finish"])
        for (const [title, sure] of completes(hear(`${verb} ${thing}`, { tasks }))) {
          assert.ok(sure <= 0.7, `${verb} ${thing} → ${title} ${sure}`);
          asked++;
        }
  assert.ok(asked > 100);
  // The title in full is still an order.
  const own = hear("Finish chapter 3", { tasks: [item("Finish chapter 3")] });
  assert.ok(own.kind === "act" && own.confidence === 0.7);
  const that = hear("Finish that", { last: invoice });
  assert.ok(that.kind === "act" && that.confidence === 0.7);
  const claims = ["I finished the quarterly report", "Mark the quarterly report done", "Check off the quarterly report", "the quarterly report is finished", "I've completed the quarterly report"];
  for (const said of claims) {
    const [[title, sure]] = completes(hear(said, { tasks: titles.map((t) => item(t)) }));
    assert.ok(title === "Write the quarterly report" && (sure >= 0.75 || /^the/.test(said)), said);
  }
});
test("the name of a task is never news that it is done", () => {
  for (const title of CHORES)
    for (const said of [title, title + ".", "Please " + title.toLowerCase(), "Can you " + title.toLowerCase()])
      for (const [, sure] of completes(hear(said, { tasks: CHORES.map((t) => item(t)) }))) assert.ok(/finish/i.test(title) && sure <= 0.7, said);
});
test("done is not carried on to what is still to do", () => {
  const tasks = CHORES.map((t) => item(t));
  const lower = (t: string) => t[0].toLowerCase() + t.slice(1);
  const links = [" and ", ", ", ", and ", " then ", ". ", " and then ", " and also "];
  const todo = CHORES.filter((t) => !/chapter 3/.test(t));
  let tried = 0;
  todo.forEach((a, n) => {
    for (const link of links) {
      for (const b of [todo[(n + 1) % todo.length], todo[(n + 4) % todo.length]]) {
        const said = "Finish chapter 3" + link + lower(a) + " and " + lower(b);
        assert.deepEqual(completes(hear(said, { tasks })), [], said);
      }
      for (const start of ["Finish chapter 3", "Complete chapter 3", "I finished chapter 3", "I'm done with chapter 3", "I took care of chapter 3", "Check off chapter 3", "Mark chapter 3 done"]) {
        const two = start + link + lower(a);
        for (const [title, sure] of completes(hear(two, { tasks }))) {
          // "I finished chapter 3 and read chapter 4": "read" may be the past, so it is asked.
          const either = /^I/.test(start) && /^(?:Read|Put)/.test(title) && sure <= 0.7;
          assert.ok(title === "Finish chapter 3" || either, two + " → " + title + " " + sure);
        }
        tried++;
      }
    }
  });
  assert.ok(tried > 500);
  // One note, in the user's own words.
  const more = { tasks };
  for (const said of ["Finish chapter 3, call Sam and water the plants", "Finish chapter 3 and pay the rent", "Call Sam and pay the rent", "Complete chapter 3 and pay the rent", "I finished chapter 3 and pay the rent", "I'm done with chapter 3 and I need to call Sam"])
    assert.deepEqual(hear(said, more), capture(said), said);
  // A shared order, and two claims, are as before.
  for (const said of ["Mark chapter 3 and the rent done", "I finished chapter 3 and paid the rent", "Check off chapter 3 and the rent", "Got chapter 3 and the rent done"])
    assert.deepEqual(completes(hear(said, more)).map(([t]) => t), ["Finish chapter 3", "Pay the rent"], said);
  assert.equal(brief(hear("Mark the rent done and finish chapter 3", more)), "done / Pay the rent + capture / Finish chapter 3");
  for (const said of ["Finish chapter 3 and mark the rent done", "finish chapter 3, mark the rent done and snooze call Sam to Monday"]) assert.equal(hear(said, more).kind, "unsupported", said);
  assert.equal(brief(hear("Mark the rent done and call Sam", more)), "done / Pay the rent + capture / Call Sam");
});

// ---------------------------------------------------------------- numbers and names

test("a bare number never picks past an option called by that number", () => {
  const names = "one two three four five six seven eight nine".split(" ");
  const places = "first second third fourth".split(" ");
  let asked = 0;
  for (const shape of ["Read chapter #", "Fix bug #", "Release v#", "Call plumber # about the roof"])
    for (const size of [2, 3, 4])
      for (let seed = 0; seed < 40; seed++) {
        const own = Array.from({ length: size }, (_, i) => ((seed * (i + 3) + i * i + (seed >> i)) % 9) + 1);
        const options = own.map((n, i) => shape.replace("#", seed % 2 && !shape.includes("v#") ? names[n - 1] : String(n)) + (i % 2 ? " again" : ""));
        for (let n = 1; n <= 9; n++) {
          const hits = own.flatMap((m, i) => (m === n ? [i] : []));
          for (const said of [String(n), names[n - 1], "number " + names[n - 1], `the ${names[n - 1]} one`, "#" + n, `yes, ${names[n - 1]}`, `pick ${n}, please`]) {
            // "The one one" is nothing anyone says.
            if (n === 1 && /^the/.test(said)) continue;
            const i = hear(said, { options });
            const where = said + " in " + options.join("; ");
            if (n <= size && hits.every((h) => h === n - 1)) assert.deepEqual(i, { kind: "pick", index: n - 1 }, where);
            else if (n <= size) {
              assert.ok(i.kind === "reprompt" && i.message.includes(places[n - 1]) && hits.every((h) => i.message.includes(places[h])), where + " → " + JSON.stringify(i));
              asked++;
            } else assert.deepEqual(i, hits.length === 1 ? { kind: "pick", index: hits[0] } : { kind: "reprompt", message: "Which one?" }, where);
          }
          if (n <= size)
            for (const said of [places[n - 1], `the ${places[n - 1]} one`, `The ${places[n - 1]}.`]) assert.deepEqual(hear(said, { options }), { kind: "pick", index: n - 1 }, said);
        }
      }
  assert.ok(asked > 1000);
  const options = ["Read chapter 2", "Read chapter 3"];
  assert.deepEqual(hear("two", { options }), { kind: "reprompt", message: "Number two in the list, or the one with 2 in its name? Say first or second." });
  table({ "the one with 2 in its name": "pick 0", "the one with two": "pick 0", "number two in the list": "pick 1", "chapter two": "pick 0", "the last one": "pick 1" }, { options });
  // These numbers are no names.
  for (const label of ["Write the 2nd draft", "Pay 2.50 to Sam", "Buy twenty-two chairs"]) assert.deepEqual(hear("two", { options: [label, "Email Sam"] }), { kind: "pick", index: 1 }, label);
});

// ---------------------------------------------------------------- said honestly

const refuses = (said: string, why: RegExp, more: Partial<VoiceContext> = {}) => {
  const i = live(said, more);
  assert.ok(i.kind === "unsupported" && why.test(i.message), said + " → " + JSON.stringify(i));
};
test("what voice cannot do is said, not filed", () => {
  for (const s of ["redo", "Redo that.", "undo undo", "undo again", "undo that again", "undo the undo", "please redo"]) refuses(s, /no redo/);
  for (const s of ["Undo that and mark the invoice done", "undo and call Sam tomorrow", "Undo that, remind me to call Bob", "undo it then snooze the rent", "Mark the rent done and undo that"]) refuses(s, /one thing at a time/);
  for (const s of ["clear my focus", "what's my focus?", "What is my focus today?", "what am I focusing on", "unfocus", "remove my focus", "do I have a focus"]) refuses(s, /can’t clear or read it/);
  for (const what of ["everything", "all", "all my tasks", "all of them", "all open tasks", "every task", "both", "them all", "both of them", "all the overdue tasks", "my tasks"])
    for (const s of [`Snooze ${what} to Monday`, `mark ${what} done`, `Mark ${what} as done`, `push ${what} to Friday`, `check ${what} off`, `focus on ${what}`, `snooze ${what}`, `complete ${what}`])
      refuses(s, /one named task/, { tasks: [...vault.tasks!, item("Pack everything")] });
  kept("redo the kitchen", "undo the knot in the rope", "move everything to the garage", "everything is done", "I finished everything", "focus is hard today");
  assert.equal(brief(live("mark pack everything done", { tasks: [item("Pack everything")] })), "done / Pack everything");
  assert.equal(brief(live("mark both the rent and the invoice done")), brief(live("mark the rent and the invoice done")));
  assert.deepEqual(live("undo that"), { kind: "undo" });
});
test("a day for a task that is there under a longer name", () => {
  const open = "There is already an open task called “Pay the rent”.";
  for (const s of ["Rent is due Friday", "Rent due Friday", "the rent is due on Friday", "My rent is due by Friday"]) {
    const i = live(s);
    assert.ok(i.kind === "task" && i.caveat === open && i.due === "2026-12-18" && i.implied, s + " → " + JSON.stringify(i));
  }
  const reminded = live("remind me that the rent is due Friday");
  assert.ok(reminded.kind === "task" && reminded.caveat === open);
  for (const s of ["Mark the rent due Friday", "mark the rent as due Friday", "set the rent due Friday", "Mark pay the rent due Friday"]) refuses(s, /due date/);
  // Another thing, or one of several, is a task of its own.
  assert.deepEqual(live("The rent deposit is due Friday"), implied(task("The rent deposit", "2026-12-18")));
  assert.deepEqual(live("Rent is due Friday", { tasks: [rent, item("Raise the rent with Bob")] }), implied(task("Rent", "2026-12-18")));
  assert.deepEqual(live("Mark the garage due Friday"), implied(task("The garage", "2026-12-18")));
});
test("a task that can wait is snoozed, after asking", () => {
  for (const [link, until] of [["until Friday", "2026-12-18"], ["till Monday", "2026-12-21"], ["until next week", "2026-12-21"], ["for two days", "2026-12-18"]])
    for (const [thing, target] of [["The rent", rent], ["the invoice", invoice], ["The quarterly report", quarterly]] as const) {
      const i = live(`${thing} can wait ${link}`);
      assert.deepEqual(i, { kind: "act", action: "snooze", item: target, until, confidence: 0.7 }, `${thing} can wait ${link}`);
    }
  kept("The zebra can wait until Monday", "I can wait until Friday", "The rent can't wait until Friday", "I don't think the rent can wait until Friday", "The rent can wait");
  for (const s of ["The rent can wait until yesterday", "The rent can wait until today", "The rent can wait until 5 pm"]) assert.equal(live(s).kind, "unsupported", s);
  assert.notEqual(live("Can the rent wait until Friday?").kind, "act");
});
test("a line for a note, in other words", () => {
  const text = "The supplier called";
  for (const s of ["note in Project Atlas that the supplier called", "add a note to Project Atlas saying the supplier called", "Make a note in Project Atlas that the supplier called", "add to Project Atlas saying that the supplier called", "Leave a note in the Project Atlas note saying the supplier called", "note in Project Atlas: the supplier called"])
    assert.deepEqual(hear(s), { kind: "add-to-note", note: atlas, text, confidence: 1 }, s);
  const near = hear("add a note to Project at Atlas saying the supplier called");
  assert.ok(near.kind === "add-to-note" && near.confidence < 0.9 && near.text === text);
  assert.deepEqual(hear("add a note to the zebra page saying the supplier called"), { kind: "unsupported", message: "There is no note called “zebra”." });
  for (const s of ["note in passing that Sam called", "note to self that the roof leaks", "make a note in the kitchen that it leaks"]) assert.equal(hear(s).kind, "capture", s);
});
test("where the name of a new note ends", () => {
  const made = (title: string, body?: string): Intent => ({ kind: "create-note", title, ...(body ? { body } : {}) });
  for (const s of [" and note that the roof leaks", ", note that the roof leaks", " and add that the roof leaks", " and write that the roof leaks", " saying the roof leaks", " saying that the roof leaks", " and add the roof leaks", " with the text the roof leaks", ": the roof leaks"])
    assert.deepEqual(hear("New note called Ideas" + s), made("Ideas", "The roof leaks"), s);
  for (const title of ["Rock and roll", "Dinner with Sam", "Read and write", "Pros and cons", "Reading and note taking", "Ideas with potential"]) assert.deepEqual(hear("New note called " + title), made(title));
});
test("done with a thing does not say what was done", () => {
  for (const [title, thing, verb] of [["Call the dentist", "the dentist", "calling"], ["Send the invoice", "the invoice", "sending"], ["Write the quarterly report", "the quarterly report", "writing"]]) {
    for (const s of [`I'm done with ${thing}`, `done with ${thing}`, `I'm finished with ${thing}`, `I finished with ${thing}`]) notClearly(s, [item(title)]);
    clearly(`I'm done with ${verb} ${thing}`, [item(title)]);
  }
  clearly("I'm done with chapter 3", [item("Finish chapter 3")]);
  clearly("I'm done with the quarterly budget", [item("Quarterly budget")]);
  clearly("I emailed Sam about the venue", [item("Email Sam about the venue")]);
  notClearly("I emailed Sam", [item("Email Sam about the venue")]);
});

// ---------------------------------------------------------------- a yes to one thing is no yes to another

/** Title, its past form, its thing, and how that is said to be finished. */
const QUESTIONS: [string, string, string][] = [
  ["Pay the rent", "paid", "the rent"], ["Send the invoice", "sent", "the invoice"], ["Write the quarterly report", "wrote", "the quarterly report"], ["Renew the passport", "renewed", "the passport"],
  ["Read the handbook", "read", "the handbook"], ["Book the flights", "booked", "the flights"], ["Get milk", "got", "milk"], ["Sign the lease", "signed", "the lease"], ["Do the dishes", "did", "the dishes"],
  ["Review the signed contract", "reviewed", "the signed contract"], ["Postpone the meeting", "postponed", "the meeting"], ["Call Sam back later", "called", "Sam back later"],
];
const YES = ["yes", "yeah", "yep", "okay", "sure", "yes,", "yes please,", "yes and", "definitely"];
const REMAINDERS: Record<string, (past: string, thing: string) => string[]> = {
  done: (past, thing) => [`I ${past} it`, `I ${past} ${thing}`, `${past} ${thing}`, `${thing} is done`, "it's done", "done", "I did", "I did it", "already done", "it's finished", "all sorted", "mark it done", "I finished it", ...(past === "read" ? [] : [`it's ${past}`, `it is already ${past}`, `it was ${past}`]), ...(/^(?:got|did)$/.test(past) ? [] : [past, `already ${past}`])],
  snooze: (_, thing) => ["later", "maybe later", "snooze it", `snooze ${thing}`, "tomorrow", "on Friday", "move it to Monday", "postpone it", "push it", "not now", "it can wait", "do it later", "next week"],
  focus: (_, thing) => ["focus on it", `focus on ${thing}`, "pin it"],
  open: (_, thing) => ["open it", `open ${thing}`, "show me"],
  task: () => ["add it", "remind me", "save it"],
  other: (_, thing) => ["delete it", `delete ${thing}`, "undo it", "rename it", "change it"],
};
test("what is said after a yes must be about what was asked", () => {
  const seen = new Set<string>();
  for (const [title, past, thing] of QUESTIONS) {
    const own = item(title);
    for (const action of ["done", "snooze", "focus", "open", "task"] as const)
      for (const [about, says] of Object.entries(REMAINDERS)) {
        if (about === action) continue;
        for (const rest of says(past, thing))
          for (const yes of YES)
            for (const id of action === "open" || action === "task" ? [undefined] : [own.id]) {
              const said = `${yes} ${rest}`;
              const i = hear(said, { tasks: [own, item("Feed the cat")], last: own, confirming: true, asked: { action, id } });
              assert.notEqual(i.kind, "yes", `${action} ${title}? ${said}`);
              // Nor is anything carried out: the question is asked again, or refused.
              if (/^(?:yes|yeah|yep)/.test(yes) && yes !== "yes and") assert.ok(["reprompt", "no"].includes(i.kind), `${action} ${title}? ${said} → ${JSON.stringify(i)}`);
              seen.add(action + about);
            }
      }
    // The same words are a yes to the question they answer.
    const ask = (action: "done" | "snooze" | "focus") => ({ tasks: [own], confirming: true, asked: { action, id: own.id } });
    for (const rest of [`I ${past} it`, "it's done", "I did it", "mark it done"]) assert.equal(hear("yes " + rest, ask("done")).kind, "yes", `${title}: ${rest}`);
    for (const [action, rest] of [["snooze", "snooze it"], ["focus", "focus on it"]] as const) assert.equal(hear("yes " + rest, ask(action)).kind, "yes", rest);
    for (const action of ["done", "snooze", "focus"] as const) for (const rest of ["", " please", " do it", " that one"]) assert.equal(hear("yes" + rest, ask(action)).kind, "yes", rest);
  }
  assert.equal(seen.size, 25);
  const asked = (action: "done" | "snooze" | "focus") => ({ ...confirming, asked: { action, id: rent.id } });
  assert.deepEqual(live("yes I paid it", asked("snooze")), { kind: "reprompt", message: "Yes to snoozing it, or is it done? Say yes or no." });
  assert.deepEqual(live("yes later", asked("done")), { kind: "reprompt", message: "Yes to marking it done, or should it wait? Say yes or no." });
  for (const s of ["yes the rent", "yes, pay the rent", "yes snooze the rent"]) assert.equal(live(s, asked("snooze")).kind, "yes", s);
  // A name with a past form in it is still only a name.
  const signed = item("Review the signed contract");
  const waits = { tasks: [signed], confirming: true, asked: { action: "snooze" as const, id: signed.id } };
  assert.equal(hear("yes the signed contract", waits).kind, "yes");
  for (const s of ["yes I signed the contract", "yes signed the contract", "yes signed"]) assert.equal(hear(s, waits).kind, "reprompt", s);
  // New sentences are still taken along.
  assert.equal(brief(live("yes, and note that I paid the plumber", asked("snooze"))), "yes, then capture / I paid the plumber");
});
test("not done is a no to whether it is done", () => {
  for (const [title, past, thing] of QUESTIONS.slice(0, 8)) {
    const more = { tasks: [item(title), item("Feed the cat")], confirming: true, asked: { action: "done" as const, id: title } };
    for (const s of ["it's not done", "it is not done yet", "that's not done", "not done yet", "I haven't", "I haven't yet", "I haven't done it", "I have not finished it", "I didn't", "I didn't do it", "no I didn't", "it isn't done", "I never did it", "it hasn't been done", "still not done",
      `I didn't ${past} it`, `I haven't ${past} ${thing}`, `not ${past} yet`, `${thing} isn't done`, `${thing} is not ${past} yet`])
      assert.equal(hear(s, more).kind, "no", `${title}? ${s}`);
    for (const s of ["I haven't fed the cat", "I didn't call Bob", "it's not done?", "it isn't done?", "I didn't not do it"]) assert.ok(!["no", "yes"].includes(hear(s, more).kind), s);
    // It answers no other question.
    for (const action of ["snooze", "focus"] as const) assert.equal(hear("it's not done", { ...more, asked: { action, id: title } }).kind, "reprompt");
  }
});
test("half a yes is asked again", () => {
  for (const yes of ["yes", "yeah", "yep", "okay", "sure"])
    for (const hedge of ["I think so", "I think", "I guess", "I guess so", "I suppose", "I suppose so", "maybe", "probably", "perhaps", "possibly", "I believe so", "I hope so", "kind of", "sort of", "hopefully", "it might be", "I think it's done"])
      for (const more of [confirming, { ...confirming, asked: { action: "done" as const, id: rent.id } }, { options: ["Email Sam"] }]) assert.equal(live(`${yes} ${hedge}`, more).kind, "reprompt", `${yes} ${hedge}`);
  for (const s of ["yes it was", "yes for me", "yes I agree", "yes I'm sure"]) assert.deepEqual(live(s, confirming), { kind: "yes" }, s);
});

// ---------------------------------------------------------------- small words, places and names

test("a small word after the verb may make it another deed", () => {
  let tried = 0;
  const finishing: Record<string, string[]> = { paid: ["off"], sent: ["off", "out", "in"], finished: ["up", "off"] };
  for (const [verb, past, , thing] of DEEDS)
    for (const particle of ["up", "off", "out", "in", "on", "over", "away", "back", "down"]) {
      const own = item(`${verb} the ${thing}`);
      if (finishing[past]?.includes(particle)) continue;
      for (const said of [`I ${past} ${particle} the ${thing}`, `I ${past} the ${thing} ${particle}`, `${past} ${particle} the ${thing}`, `I've already ${past} the ${thing} ${particle}`, `mark ${verb} ${particle} the ${thing} done`, `snooze ${verb} ${particle} the ${thing} to Friday`, `focus on ${verb} ${particle} the ${thing}`]) {
        notClearly(said, [own]);
        tried++;
      }
      const full = item(`${verb} ${particle} the ${thing}`);
      clearly(`I ${past} ${particle} the ${thing}`, [full]);
      clearly(`mark ${verb} ${particle} the ${thing} done`, [full]);
    }
  assert.ok(tried > 300, String(tried));
  for (const [said, title] of [["I got the milk out", "Buy milk"], ["I cleaned out the kitchen", "Clean the kitchen"], ["I cleaned up the kitchen", "Clean the kitchen"]]) notClearly(said, [item(title)]);
  for (const s of ["I got it out", "I cleaned it out"]) assert.ok(sureness(hear(s, { tasks: [item("Clean the kitchen")], last: item("Clean the kitchen") })) < 0.75, s);
  for (const [said, title] of [["I paid off the loan", "Pay the loan"], ["I paid the loan off", "Pay the loan"], ["I sent off the invoice", "Send the invoice"], ["I sent the invoice out", "Send the invoice"], ["I finished up the quarterly report", "Write the quarterly report"], ["finished off the quarterly report", "Write the quarterly report"], ["I wrapped up the quarterly report", "Write the quarterly report"], ["I handed in the report", "Report"], ["I ticked off the rent", "Pay the rent"], ["I sorted out the garage", "Clean the garage"], ["I took the bins out", "Take out the bins"]]) clearly(said, [item(title)]);
  for (const when of ["already", "just", "also", "finally", "today", "now"]) clearly(`I paid the rent ${when}`, [rent]);
});
test("a place in a list needs a list", () => {
  const more = { tasks: [item("Take the first aid course"), item("Send the first one to Bob"), rent] };
  for (const place of ["the first one", "the second one", "the third task", "number two", "the next one", "the other one", "the first task", "option 3"])
    for (const s of [`mark ${place} done`, `snooze ${place} to Friday`, `focus on ${place}`, `check off ${place}`, `mark ${place} and the rent done`]) {
      const i = hear(s, more);
      assert.ok(i.kind === "unsupported" && /^Nothing is being offered/.test(i.message), s + " → " + JSON.stringify(i));
    }
  assert.equal(hear("I finished the first one", more).kind, "capture");
  assert.equal(hear("open the first one").kind, "unsupported");
  assert.equal(live("mark the first one done", confirming).kind, "reprompt");
  clearly("mark task two done", [item("Task two")]);
  clearly("mark the first aid course done", more.tasks);
});
test("nothing to note, and the microphone itself", () => {
  for (const s of ["Make a note of that", "note that", "Note this.", "take a note", "write that down", "jot this down", "remember that", "make a note of it"]) {
    const i = live(s);
    assert.ok(i.kind === "unsupported" && /^Say what to note/.test(i.message), s + " → " + JSON.stringify(i));
  }
  for (const state of [{}, confirming, { options: ["a b", "c d"] }, { briefing: true, last: rent }]) all(["Stop listening", "stop listening please", "Stop listening to me."], { kind: "cancel" }, state);
  for (const s of ["Keep listening", "keep listening to me", "stay listening", "Don't stop listening"]) assert.deepEqual(live(s), { kind: "unsupported", message: "That is a setting: Settings → Voice → Keep listening." }, s);
});
test("a snooze beyond a season is asked about", () => {
  for (const s of ["for 3 years", "for a year", "for four months", "until June", "for 91 days"]) for (const what of ["the rent", "pay the rent", "that"]) {
    const i = live(`snooze ${what} ${s}`, { last: rent });
    assert.ok(i.kind === "act" && i.confidence <= 0.7, `${what} ${s}`);
  }
  for (const s of ["for 90 days", "for two months", "for a week"]) {
    const i = live("snooze pay the rent " + s);
    assert.ok(i.kind === "act" && i.confidence >= 0.75, s);
  }
});
test("a day that belongs to a name is left in it, and asked about", () => {
  const undated = "I didn’t catch the date, so it has no due date.";
  const names = ["Read The Day After Tomorrow", "Read the day after tomorrow", "Listen to Blue Monday", "Listen to Ruby Tuesday", "Watch Friday Night Lights", "Practice Blue Monday", "Check Monday dot com", "Check monday.com", "Open Monday dot com", "Read Freaky Friday", "Watch Friday", "Book Ruby Tuesday"];
  for (const name of names)
    for (const front of ["Remind me to ", "Add a task to "]) {
      assert.deepEqual(hear(front + name[0].toLowerCase() + name.slice(1)), { kind: "task", text: name, caveat: undated }, name);
      // A day of its own beside the name is still read, when capitals or "dot com" tell them apart.
      if (/^Read the|^Watch Friday$/.test(name)) continue;
      const own = hear(`${front}${name[0].toLowerCase() + name.slice(1)} on Saturday`);
      assert.deepEqual(own, task(name, "2026-12-19"), name);
    }
  for (const name of names) assert.equal(hear(name).kind, "capture", name);
  for (const [said, title, due] of [
    ["call Sam Friday", "Call Sam", "2026-12-18"], ["email Bob Smith Monday", "Email Bob Smith", "2026-12-21"], ["have dinner with Sam Friday", "Have dinner with Sam", "2026-12-18"], ["send the invoice to Sam Friday", "Send the invoice to Sam", "2026-12-18"], ["pack Friday", "Pack", "2026-12-18"],
    ["read tomorrow", "Read", "2026-12-17"], ["read on Friday", "Read", "2026-12-18"], ["exercise tomorrow", "Exercise", "2026-12-17"], ["pay the rent Friday", "Pay the rent", "2026-12-18"], ["call Sam the day after tomorrow", "Call Sam", "2026-12-18"], ["buy a gift on Christmas Eve", "Buy a gift", "2026-12-24"],
  ])
    assert.deepEqual(hear("Remind me to " + said), task(title, due), said);
});

// ---------------------------------------------------------------- the same thing in other words

test("reminders by another name", () => {
  for (const front of ["Don't let me forget to", "Do not let me forget to"]) assert.deepEqual(live(`${front} call the bank tomorrow`), task("Call the bank", "2026-12-17"), front);
  assert.equal(brief(live("Don't let me forget to buy eggs tomorrow", confirming)), "task / Buy eggs / 2026-12-17");
  for (const verb of ["Ping", "Nudge", "Buzz", "Remind"]) {
    assert.deepEqual(live(`${verb} me tomorrow about the bank`), task("The bank", "2026-12-17"), verb);
    assert.deepEqual(live(`${verb} me on Friday to call Bob`), task("Call Bob", "2026-12-18"), verb);
    assert.deepEqual(live(`${verb} me to call Bob on Friday`), task("Call Bob", "2026-12-18"), verb);
  }
  kept("Ping me when you get home", "Ping me", "Nudge me if I fall asleep", "Ping me in the group chat about it");
});
test("a line for a note without a colon, or with the note in front", () => {
  const supplies = (said: string, text: string, least: number, most: number) => {
    const i = hear(said);
    assert.ok(i.kind === "add-to-note" && i.note === atlas && i.text === text && i.confidence >= least && i.confidence <= most, said + " → " + JSON.stringify(i));
  };
  supplies("Add to Atlas call the supplier", "call the supplier", 0, 0.89);
  supplies("Add to Project Atlas call the supplier", "call the supplier", 1, 1);
  for (const s of ["In Project Atlas note that the supplier called", "In Project Atlas, note that the supplier called", "In the Project Atlas note write that the supplier called", "In Project Atlas add: the supplier called", "In Project Atlas write down the supplier called"]) supplies(s, "The supplier called", 1, 1);
  supplies("In Atlas note that the supplier called", "The supplier called", 0, 0.89);
  for (const s of ["In the garden the roses bloom", "In Lisbon note that shops close early", "Add to cart the red shoes"]) assert.equal(hear(s).kind, "capture", s);
});
test("say it again", () => {
  for (const s of ["Say again", "say again?", "again", "come again", "Come again?", "say that again", "one more time", "repeat the question"]) {
    for (const more of [confirming, { options: ["Email Sam", "Pay the rent"] }, { briefing: true, last: rent }]) assert.deepEqual(live(s, more), { kind: "session", command: "repeat" }, s);
  }
  all(["Say again", "again", "come again"], unasked);
});
test("a due date is not voice's to change", () => {
  for (const s of ["Change the rent due date to Friday", "set the due date of the rent to Friday", "move the rent deadline to Friday", "change the due date for the rent", "push the deadline for the rent back a week", "remove the rent due date", "update the due date"])
    assert.deepEqual(live(s), { kind: "unsupported", message: "Voice can’t change a due date. Open the note to do that." }, s);
  assert.equal(brief(live("update the deadline spreadsheet tomorrow")), "task / Update the deadline spreadsheet / 2026-12-17");
  // Unless that is the name of a task.
  assert.equal(hear("move the grant deadline to Friday", { tasks: [item("The grant deadline")] }).kind, "act");
});
test("something to do and an order in one breath", () => {
  const twice = { kind: "unsupported", message: "That sounded like more than one thing. Say them one at a time." };
  for (const plan of ["Call Sam", "Email the plumber", "I need to call Bob", "Buy eggs", "Finish chapter 3", "I'll write to Bob"])
    for (const link of [" and ", ", then ", ", "])
      for (const order of ["mark the invoice done", "snooze the invoice to Monday", "check off the rent"]) assert.deepEqual(live(plan + link + order), twice, plan + link + order);
  assert.equal(live("Call Bob tomorrow and mark the invoice done").kind, "many");
  kept("Call Sam and set the table", "Call Sam and buy milk", "The roof leaks and the paint peels");
});

// ---------------------------------------------------------------- pointing elsewhere, taking back, any one of a kind

const PLACES = [
  "the last one", "that last one", "the previous one", "the one before", "the one before that", "the one before this", "the task before", "the one before last", "the first one", "the second one", "the other one", "that other one", "the next one", "the one after", "the one after that",
  "the previous task", "the last item", "the next task", "the last two", "another one", "last one", "previous one",
];
const DONE_WITH = [
  (p: string) => `${p} is done`, (p: string) => `${p}'s done`, (p: string) => `${p} done`, (p: string) => `I finished ${p}`, (p: string) => `I did ${p}`, (p: string) => `done with ${p}`, (p: string) => `I sent ${p}`, (p: string) => `I sent ${p} yesterday`, (p: string) => `mark ${p} done`, (p: string) => `can you mark ${p} as done`,
  (p: string) => `check off ${p}`, (p: string) => `complete ${p}`, (p: string) => `${p} is sent`, (p: string) => `I took care of ${p}`, (p: string) => `Mark ${p} done and remind me to call Bob`,
];
const WAIT_WITH = [(p: string) => `snooze ${p} to Friday`, (p: string) => `snooze ${p}`, (p: string) => `push ${p} to Monday`, (p: string) => `${p} can wait until Friday`, (p: string) => `postpone ${p} for a week`, (p: string) => `focus on ${p}`];
test("words that point at another item never change the one being read", () => {
  const current = [invoice, item("Call the last customer"), item("Chapter 1")];
  /** Anything that would change the current item, or move the briefing on as if it was dealt with. */
  const changes = (i: Intent, own: BriefItem): boolean =>
    i.kind === "act" ? i.item === own : i.kind === "choose" ? i.options.includes(own) : i.kind === "many" ? i.steps.some((s) => changes(s, own)) : i.kind === "yes" || (i.kind === "session" && !["next", "back", "repeat"].includes(i.command));
  for (const last of current)
    for (const place of PLACES)
      for (const form of [...DONE_WITH, ...WAIT_WITH]) {
        const said = form(place);
        const i = live(said, { briefing: true, last, tasks: [...vault.tasks!, last] });
        assert.ok(!changes(i, last), `${said} / ${last.title} → ${JSON.stringify(i)}`);
        if (last === invoice) assert.ok(i.kind === "reprompt" && /“(?:back|next)”/.test(i.message), `${said} → ${JSON.stringify(i)}`);
      }
  const during = { briefing: true, last: invoice };
  assert.deepEqual(live("The last one is done", during), { kind: "reprompt", message: "Say “back” to go to the one before, then “done”." });
  assert.deepEqual(live("snooze the next one to Friday", during), { kind: "reprompt", message: "Say “next” to go on to that one, then “snooze”." });
  assert.deepEqual(live("the first one is done", during), { kind: "reprompt", message: "I can only change the item being read. Say “back” or “next” to go to another one, then “done”." });
  for (const s of ["I didn't do the last one", "the last one is not done", "delete the last one"]) assert.equal(live(s, during).kind, "reprompt", s);
  assert.equal(live("delete the last one").kind, "unsupported");
  table({ "last one again": "session / back", "the previous one": "session / back", "the one before": "session / back", "go back to the last one": "session / back", "the next one": "session / next", "that one is done": "done / Send the invoice", "this one's done": "done / Send the invoice", "snooze this one to Friday": "session / snooze / 2026-12-18" }, during);
});
test("outside a briefing another item is one nobody offered", () => {
  for (const last of [undefined, invoice])
    for (const place of PLACES)
      for (const form of [...DONE_WITH, ...WAIT_WITH]) {
        const i = live(form(place), { last });
        assert.ok(i.kind === "unsupported" && /^Nothing is being offered/.test(i.message), `${form(place)} → ${JSON.stringify(i)}`);
      }
  kept("I loved the last one", "He was the last one to leave", "The last one is on fire", "The one before the storm was better");
  // Unless a task is called that.
  const send = item("Send the first one to Bob");
  assert.equal(clearly("I sent the first one to Bob", [send]).item, send);
});
const MARKERS = ["actually", "I mean", "I meant", "rather", "or rather", "no", "no wait", "no, wait", "make that", "scratch that", "sorry", "wait", "oops", "no, I mean", "oh wait, no", "wait, actually"];
test("a self-correction is about the last thing only, and always asked", () => {
  // Task, past verb and thing.
  const pairs: [BriefItem, string, string][] = [[item("Pay the rent"), "paid", "the rent"], [item("Buy milk"), "bought", "the milk"], [item("Send the invoice"), "sent", "the invoice"]];
  const tasks = pairs.map(([t]) => t);
  // Every shape names a and takes it back for b.
  const shapes: [string, string | undefined, (a: string, m: string, b: string, pastA: string, pastB: string) => string][] = [
    ["done", undefined, (a, m, b, x, y) => `I ${x} ${a}${m}I ${y} ${b}`],
    ["done", undefined, (a, m, b) => `Mark ${a} done${m}${b}`],
    ["done", undefined, (a, m, b) => `Mark ${a}${m}${b} done`],
    ["done", undefined, (a, m, b) => `Mark ${a}${m}${b}, done`],
    ["done", undefined, (a, m, b) => `Mark ${a} done${m}mark ${b} done`],
    ["done", undefined, (a, m, b) => `Check off ${a}${m}${b}`],
    ["snooze", "2026-12-18", (a, m, b) => `Snooze ${a}${m}${b}, to Friday`],
    ["snooze", "2026-12-18", (a, m, b) => `Snooze ${a} to Friday${m}${b}`],
    ["snooze", "2026-12-21", (a, m, b) => `Snooze ${a} to Friday${m}${b} to Monday`],
    ["snooze", "2026-12-18", (a, m, b) => `Push ${a} to Friday${m}push ${b}`],
    ["snooze", "2026-12-17", (a, m, b) => `Snooze ${a}${m}${b}`],
    ["focus", undefined, (a, m, b) => `Focus on ${a}${m}${b}`],
  ];
  let tried = 0;
  for (const marker of MARKERS)
    for (const m of [`, ${marker}, `, `, ${marker} `, ` ${marker} `, `. ${marker[0].toUpperCase() + marker.slice(1)}, `])
      for (const [action, until, shape] of shapes)
        for (const [first, x, a] of pairs)
          for (const [second, y, b] of pairs) {
            if (first === second) continue;
            const said = shape(a, m, b, x, y);
            const i = hear(said, { tasks });
            tried++;
            assert.ok(i.kind !== "many", `${said} → ${JSON.stringify(i)}`);
            const only = i.kind === "act" ? i.item : i.kind === "choose" && i.options.length === 1 ? i.options[0] : undefined;
            assert.ok(only === second && (i.kind === "act" || i.kind === "choose") && i.action === action && i.until === until, `${said} → ${JSON.stringify(i)}`);
            assert.ok(sureness(i) <= 0.7, `${said} ${sureness(i)}`);
          }
  assert.ok(tried > 4000, String(tried));
});
test("what else a correction may take back", () => {
  const guess = (said: string, expected: string, more: Partial<VoiceContext> = {}) => {
    const i = live(said, more);
    assert.equal(brief(i), expected, said);
    assert.ok(sureness(i) <= 0.7, said);
  };
  guess("Snooze the rent to Friday, no, Monday", "snooze / Pay the rent / 2026-12-21");
  guess("Snooze the rent to Friday, make that Monday", "snooze / Pay the rent / 2026-12-21");
  guess("Snooze the rent, no, mark it done", "done / Pay the rent");
  guess("Mark the rent, no, snooze the rent", "snooze / Pay the rent / 2026-12-17");
  guess("Mark the rent done, I mean the milk, no, the invoice", "done / Send the invoice");
  // Nothing is left that could be done, or two things were named before: refused.
  for (const s of ["Mark the rent done, no wait", "Mark the rent done, actually don't", "Mark the rent done, actually the milk and the invoice", "Mark the rent and the invoice, I mean the domain, done", "Mark the rent done, I mean the sofa", "I paid the rent, actually remind me to pay it tomorrow", "Mark a, no, b, no, c, no, d, no, e, no, the rent done"])
    assert.equal(live(s).kind, "unsupported", s);
  kept("I paid the rent, actually it went well", "I paid the rent, no I didn't", "I finished the report, sorry for the delay", "I'd rather pay the rent", "There is no rent", "I paid the rent, actually I paid the gym");
  // The same words where they take nothing back.
  table({ "The rent can wait until Friday": "snooze / Pay the rent / 2026-12-18", "Mark the rent done and make that my focus": "done / Pay the rent + focus / Pay the rent", "Remind me to say sorry to Bob": "task / Say sorry to Bob / " + today, "Note that I paid the rent, actually the invoice": "capture / I paid the rent, actually the invoice" });
  const during = { briefing: true, last: invoice };
  guess("Done, no, snooze it to Friday", "snooze / Send the invoice / 2026-12-18", during);
  guess("Next, actually done", "done / Send the invoice", during);
  guess("Snooze it to Friday, no, Monday", "snooze / Send the invoice / 2026-12-21", during);
  guess("Snooze it, actually I paid the rent", "done / Pay the rent", during);
  table({ "Done, actually next": "session / next", "Done, no wait": "reprompt", "Actually done": "session / done" }, during);
  // Taken back again and again, it still answers at once.
  const tasks = Array.from({ length: 800 }, (_, i) => item(`Send invoice ${i} to Karen`));
  for (const said of ["mark the invoice, no, the report, no, the rent done", "snooze it, no, ".repeat(9) + "the invoice", "no wait ".repeat(300)]) quick(() => interpret(said, { today, tasks, notes: [] }), said.slice(0, 40));
});
test("any one of a kind is not the task about one of them", () => {
  const one = (s: string) => s.replace(/^the /, "");
  const plural = (s: string) => (/s$/.test(s) ? "" : one(s) + "s");
  const THINGS: [string, string, string][] = [["Call", "called", "the dentist"], ["Fix", "fixed", "the bike"], ["Write", "wrote", "the quarterly report"], ["Send", "sent", "the invoice"], ["Book", "booked", "the hotel"], ["Paint", "painted", "the garden fence"], ["Email", "emailed", "the plumber"], ["Return", "returned", "the library book"]];
  const says = (past: string, verb: string, thing: string) => [`I ${past} ${thing}`, `${past} ${thing}`, `I finished ${thing}`, `mark ${thing} done`, `mark ${verb} ${thing} as done`, `snooze ${thing} to Friday`, `focus on ${thing}`, `I ${past} ${thing} yesterday`];
  let tried = 0;
  for (const [verb, past, thing] of THINGS)
    for (const title of [`${verb} ${thing}`, `${verb} ${one(thing)}`, `${verb} ${thing} for the party`]) {
      const own = item(title);
      const head = one(thing).split(" ").pop()!;
      for (const loose of [...["a", "an", "some", "another", "any"].flatMap((d) => [`${d} ${one(thing)}`, `${d} ${head}`]), plural(thing), head + "s"].filter(Boolean))
        for (const said of says(past, verb, loose)) {
          assert.ok(sureOf(hear(said, { tasks: [own] }), own) < 0.75, `${said} → ${title}`);
          tried++;
        }
      for (const said of says(past, verb, thing)) if (!/finished/.test(said)) (/ for the party$/.test(title) ? notClearly : clearly)(said, [own]);
    }
  assert.ok(tried > 1500, String(tried));
  // The title says it the same way, or the words say which ones.
  for (const [said, title] of [["I bought a present", "Buy a present"], ["I booked an appointment", "Book an appointment"], ["I bought some milk", "Buy some milk"], ["I bought balloons", "Buy balloons"], ["I sent invoices", "Send invoices"], ["I sent the invoices", "Send the invoice"], ["I called my dentist", "Call the dentist"], ["I bought a present for the party", "Buy a present for the party"]]) clearly(said, [item(title)]);
  assert.ok(sureOf(hear("I booked a flight to Berlin", { tasks: [item("Book the flight to Berlin")] }), domain) < 0.75);
  assert.ok(sureness(hear("I bought another present", { tasks: [item("Buy a present")] })) < 0.75);
  // A new one is a new task, not the old one moved.
  assert.deepEqual(hear("Remind me to call a dentist tomorrow", { tasks: [item("Call the dentist")] }), task("Call a dentist", "2026-12-17"));
});
test("ya, okay then and yes mark it", () => {
  const asked = { ...confirming, asked: { action: "done" as const, id: invoice.id } };
  for (const s of ["ya", "Yah.", "ya, do it", "okay then", "ok then", "alright then", "all right then", "yes then", "sure then"]) {
    assert.deepEqual(live(s, asked), { kind: "yes" }, s);
    if (s !== "ya, do it") assert.deepEqual(live(s), /^(?:ok|al)/.test(s) ? nothing : unasked, s);
  }
  for (const s of ["yes mark it", "Yes, mark it.", "yeah mark that", "ok mark it", "mark it", "yes mark it done"]) assert.deepEqual(live(s, asked), { kind: "yes" }, s);
  for (const s of ["ya no", "okay then no", "ya?", "yes and mark the rent done too"]) assert.notEqual(live(s, asked).kind, "yes", s);
  assert.equal(live("yes mark it", { ...confirming, asked: { action: "snooze", id: invoice.id } }).kind, "reprompt");
  kept("Ya know the roof leaks");
});
test("orders voice cannot carry out say what it can do", () => {
  const says = (said: string, message: RegExp) => {
    const i = live(said);
    assert.ok(i.kind === "unsupported" && message.test(i.message), said + " → " + JSON.stringify(i));
  };
  for (const but of ["except", "except for", "but", "but not", "apart from", "other than"]) for (const s of [`Mark everything done ${but} the rent`, `Mark everything ${but} the rent done`, `Snooze everything ${but} the rent to Friday`, `Snooze all my tasks ${but} the rent`]) says(s, /one named task/);
  for (const s of ["Rename the rent to mortgage", "Rename pay the rent as pay the mortgage", "Delete the rent task", "Remove the rent task", "Delete the rent", "Get rid of the rent task", "Cancel the rent reminder", "Cancel the reminder about the rent", "Take the rent off my list"]) says(s, /delete or rename.*done, snooze it or focus/);
  for (const s of ["Stop reminding me about the rent", "Don't remind me about the rent", "Do not remind me to pay the rent again", "Stop nagging me about the rent", "Never remind me about the rent anymore"]) says(s, /switch off a reminder.*done, snooze/);
  kept("Stop reminding me about the war", "Rename the band to Queen", "Get rid of the old sofa", "Cancel the gym membership", "Take the hat off my head", "I did everything except the ironing");
});
test("work on a task, and a list with a day", () => {
  table({ "Work on the quarterly report": "focus / Write the quarterly report", "Work on the report today": "focus / Write the quarterly report", "Let's work on the invoice": "focus / Send the invoice" });
  kept("Work on my tan", "Work on it", "Work on the quarterly report tomorrow", "Work on the report and call Bob");
  for (const list of ["my list", "the list", "my to-do list", "my todo list", "my task list", "my tasks"])
    for (const [day, due] of [["for Friday", "2026-12-18"], ["for tomorrow", "2026-12-17"], ["on Monday", "2026-12-21"], ["tomorrow", "2026-12-17"]])
      for (const verb of ["Put", "Add"]) assert.deepEqual(live(`${verb} call mum on ${list} ${day}`), task("Call mum", due), `${verb} ${list} ${day}`);
  assert.deepEqual(live("Put milk on my list for Friday at 5 pm"), task("Milk", "2026-12-18", NO_TIME));
  kept("Put balloons on my list for the party");
});
test("an it that names nothing, and a day that is part of a title", () => {
  const twice = { kind: "unsupported", message: "That sounded like more than one thing. Say them one at a time." };
  for (const plan of ["Buy eggs", "Call Sam", "I need to call Bob"]) for (const order of ["mark it done", "snooze it to Friday", "check it off"]) for (const last of [undefined, invoice]) assert.deepEqual(live(`${plan} and ${order}`, { last }), twice, `${plan} and ${order}`);
  const blue = item("Listen to Blue Monday");
  const named = (said: string, action: string, until?: string) => {
    const i = hear(said, { tasks: [blue, rent] });
    assert.ok((i.kind === "act" && i.item === blue && i.confidence <= 0.7) || (i.kind === "choose" && i.options.length === 1 && i.options[0] === blue), said + " → " + JSON.stringify(i));
    assert.deepEqual([i.action, i.until], [action, until], said);
  };
  // No day is left, so it waits until tomorrow, as "snooze the rent" does; but it is always asked.
  named("Snooze Blue Monday", "snooze", "2026-12-17");
  named("Snooze listen to Blue Monday", "snooze", "2026-12-17");
  named("Snooze Blue Monday to Friday", "snooze", "2026-12-18");
  named("Focus on Blue Monday", "focus");
  for (const s of ["Remind me about Blue Monday", "Move Blue Monday"]) assert.equal(hear(s, { tasks: [blue] }).kind, "unsupported", s);
  // Without such a title, and with "to", it is a day.
  table({ "Snooze the rent Monday": "snooze / Pay the rent / 2026-12-21", "Snooze the rent to Monday": "snooze / Pay the rent / 2026-12-21" });
});

// ---------------------------------------------------------------- guesses, compounds and answers to nothing

test("done and snooze heard only through a slip are guesses in a briefing", () => {
  const during = { briefing: true, last: invoice };
  const guessed = (said: string) => {
    const i = live(said, during);
    assert.ok(i.kind === "session" && (i.command === "done" || i.command === "snooze"), said + " → " + JSON.stringify(i));
    return i.guess;
  };
  for (const s of ["Don", "Dun", "Don.", "dun, next", "Don, move on", "I'm don, next", "it's dun", "it's don", "Don and remind me to call Bob tomorrow"]) assert.equal(guessed(s), true, s);
  for (const slip of ["News", "Snews", "Snuze", "Snooz", "Snoose", "Snus", "Snu's", "Snu’s", "Snu used", "New used", "It's new used", "Snused", "Snoozed", "Sneeze"])
    for (const rest of ["", " it", " that", " to Monday", " it to Friday", " until next week", " it, next", " it and remind me to call Bob tomorrow"]) assert.equal(guessed(slip + rest), true, slip + rest);
  const real =
    "done|finished|complete|completed|it's done|that's done|mark it done|I did it|did that|already done|paid|already sent|done, next|I'm done, next|sorted|taken care of|handled|hecho|listo|yes done|" +
    "snooze|snooze it|snooze to Monday|later|not now|maybe later|tomorrow|until Friday|not today|can't do it today|it can wait|postpone it|push it to Friday|move it to Monday|hide it until Monday|snooze it, next|do it later|remind me tomorrow|snooze to Mundy|Done, and remind me to call Bob tomorrow";
  for (const s of real.split("|")) if (s !== "paid" && s !== "paid already") assert.equal(guessed(s), undefined, s);
  assert.ok(!("guess" in live("paid", { briefing: true, last: rent })));
  // Moving on changes nothing, so its slips are taken at their word.
  for (const s of ["Kip", "Keep that"]) assert.deepEqual(live(s, during), { kind: "session", command: "next" }, s);
});
test("done with a day to come is asked about in a briefing", () => {
  const during = { briefing: true, last: invoice };
  for (const done of ["It's done", "done", "that's done", "finished", "I did it", "it's finished", "Don", "all done", "yes, done"])
    for (const [day, name] of [["on Friday", "on Friday"], ["by Friday", "on Friday"], ["on Monday", "on Monday"], ["for Monday", "on Monday"], ["before Friday", "on Friday"], ["tomorrow", "tomorrow"], ["next week", "on Monday"], ["on Friday at 5", "on Friday"], ["on Friday, next", "on Friday"]]) {
      const said = `${done} ${day}`;
      const bare = name.replace("on ", "");
      if (/next$/.test(day)) assert.equal(live(said, during).kind, "reprompt", said);
      else assert.deepEqual(live(said, during), { kind: "reprompt", message: `Done, or due ${name}? Say done or snooze to ${bare}.` }, said);
    }
  assert.equal(live("It's done on Friday and remind me to call Bob", during).kind, "reprompt");
  // The task's own verb: asked, or not read as an answer at all.
  for (const day of ["on Friday", "on Monday", "next week", "by Friday", "tomorrow"]) assert.ok(["reprompt", "capture"].includes(live("I sent it " + day, during).kind), day);
  // Said by name it is a sentence of its own, and still never clear.
  assert.ok(sureness(live("The invoice is done on Friday", during)) < 0.75);
  assert.ok(sureness(live("I sent the invoice by Friday", during)) < 0.75);
  table({ "done today": "session / done", "did that yesterday": "session / done", "done this morning": "session / done", "done last Friday": "session / done", "done this week": "session / done", "snooze it to Friday": "session / snooze / 2026-12-18" }, during);
});
test("a list with one verb and a second order are all done, whichever comes first", () => {
  const THINGS: [string, string][] = [["the report", "Write the quarterly report"], ["the rent", "Pay the rent"], ["the domain", "Renew the domain"], ["the lease", "Call Sarah about the lease"]];
  const LISTS: [(a: string, b: string) => string, string, string?][] = [
    [(a, b) => `mark ${a} and ${b} done`, "done"], [(a, b) => `mark ${a}, ${b} as done`, "done"], [(a, b) => `check off ${a} and ${b}`, "done"], [(a, b) => `snooze ${a} and ${b} to Friday`, "snooze", "2026-12-18"], [(a, b) => `postpone ${a} and ${b} until Friday`, "snooze", "2026-12-18"],
  ];
  const SECOND: [string, string][] = [
    ["snooze the invoice to Monday", "snooze / Send the invoice / 2026-12-21"], ["mark the invoice done", "done / Send the invoice"], ["focus on the invoice", "focus / Send the invoice"], ["remind me to call Bob tomorrow", "task / Call Bob / 2026-12-17"], ["open Project Atlas", "open / Project Atlas"], ["add a task to call Bob tomorrow", "task / Call Bob / 2026-12-17"],
  ];
  let tried = 0;
  for (const [a, first] of THINGS)
    for (const [b, second] of THINGS) {
      if (a === b) continue;
      for (const [list, action, until] of LISTS)
        for (const [order, step] of SECOND)
          for (const link of [" and ", ", and ", ", then ", ". "]) {
            const both = [first, second].map((t) => [action, t, until].filter(Boolean).join(" / "));
            assert.equal(brief(live(list(a, b) + link + order)), [...both, step].join(" + "), list(a, b) + link + order);
            assert.equal(brief(live(order + link + list(a, b))), [step, ...both].join(" + "), order + link + list(a, b));
            tried += 2;
          }
    }
  assert.ok(tried > 2500, String(tried));
  table({
    "Mark the report and the rent done and snooze the invoice and the domain to Monday": "done / Write the quarterly report + done / Pay the rent + snooze / Send the invoice / 2026-12-21 + snooze / Renew the domain / 2026-12-21",
    "Mark the report and the rent done and buy milk": "done / Write the quarterly report + done / Pay the rent + capture / Buy milk",
    "Snooze the report and the rent to Friday and the invoice to Monday": "snooze / Write the quarterly report / 2026-12-18 + snooze / Pay the rent / 2026-12-18 + snooze / Send the invoice / 2026-12-21",
  });
  // More steps than are carried out at once, a name that fits nothing, or an "it" that could be either.
  const twice = { kind: "unsupported", message: "That sounded like more than one thing. Say them one at a time." };
  for (const s of [
    "Mark the report, the rent and the domain done and snooze the invoice and the lease to Monday", "Mark the report and the zebra done and snooze the invoice to Monday", "Mark the report and the rent done and snooze it to Monday", "Mark the report and the rent done and the weather is nice",
    "Call Bob and mark the report and the rent done", "Mark the zebra and the lion done and snooze the invoice to Monday",
  ])
    assert.deepEqual(live(s), twice, s);
  // Told or noted, it stays a thought.
  kept("I told Bob that the report and the rent are due", "The report and the rent and the garden all need work");
  assert.equal(live("Note that Bob will mark the report and the rent done and snooze the invoice to Monday").kind, "capture");
});
test("a pronoun is never certain, and least of all when nothing was named", () => {
  const sure = (said: string, last: BriefItem, more: Partial<VoiceContext> = {}) => {
    const i = live(said, { last, ...more });
    assert.ok(i.kind === "act" && i.item === last, said + " → " + JSON.stringify(i));
    return i.confidence;
  };
  const dishes = item("Do the dishes");
  for (const s of ["I did it", "it's done", "that's done", "did that", "did it", "I did that", "we did it", "I already did it", "I'm done with it", "done with that", "I've done it", "I got it done", "that one is done", "I did it yesterday", "it is all done"]) {
    assert.equal(sure(s, invoice), 0.7, s);
    assert.equal(sure(s, dishes), 0.7, s);
  }
  for (const s of ["I sent it", "it's sent", "I finished it", "it's finished", "I took care of it", "I sorted it", "mark it done", "mark that as done", "check it off", "snooze it to Monday", "snooze to Monday", "push that to Friday", "remind me tomorrow", "focus on it"]) assert.equal(sure(s, invoice), 0.7, s);
  for (const s of ["I paid it", "move it to Friday", "reschedule that to Friday", "it can wait until Friday"]) assert.equal(sure(s, invoice), 0.7, s);
  // While the task is being read out it is the answer.
  for (const s of ["I did it", "it's done", "that's done", "did that"]) assert.deepEqual(live(s, { briefing: true, last: invoice }), { kind: "session", command: "done" }, s);
  assert.equal(live("Did that?", { last: invoice }).kind === "act", false);
});
test("the name of a new note ends where another sentence begins", () => {
  const twice = { kind: "unsupported", message: "That sounded like more than one thing. Say them one at a time." };
  const made = (title: string, body?: string): Intent => ({ kind: "create-note", title, ...(body ? { body } : {}) });
  for (const front of ["New note called Ideas", "Create a note called Ideas", "Make a new page titled Ideas"])
    for (const link of [" and ", ", and ", ", ", ". ", " and then "])
      for (const other of ["remind me to call Sam tomorrow", "I paid the rent", "add to Project Atlas: call the supplier", "open Project Atlas", "mark the invoice done", "snooze the rent to Friday", "call Sam tomorrow", "what's due today", "delete the rent", "add a task to call Bob", "I decided to change suppliers", "create a note called Plans"])
        assert.deepEqual(live(front + link + other), twice, front + link + other);
  for (const title of ["Read and write", "Dinner with Sam and Ann", "Rock and roll", "Milk, eggs and bread", "Planning and weekly review", "Goals and tasks for Friday", "Budget and report due Friday", "Strategy and focus on growth", "Search and rescue", "Who we are and what we do", "Dr. Smith visit", "Notes vs. slides", "Buy and sell"])
    assert.deepEqual(live("New note called " + title), made(title), title);
  // Plain text after a full stop is its first line.
  for (const [said, title, body] of [["New note called Ideas. The roof leaks.", "Ideas", "The roof leaks"], ["New note called Ideas! The roof leaks. The paint peels.", "Ideas", "The roof leaks. The paint peels"], ["New note called Ideas: call Sam tomorrow", "Ideas", "Call Sam tomorrow"], ["New note called Ideas and note that I paid the rent", "Ideas", "I paid the rent"]]) assert.deepEqual(live(said), made(title, body), said);
  assert.deepEqual(live("New note called Ideas. The roof leaks. I paid the rent."), twice);
});
test("a claim that leaves out what it was about is asked", () => {
  for (const [verb, past, , thing] of DEEDS)
    for (const link of ["about", "for", "re", "regarding"]) {
      const own = item(`${verb} the ${thing} ${link} the wedding`);
      for (const said of [`I ${past} the ${thing}`, `${past} the ${thing}`, `the ${thing} is ${past}`, `I finished the ${thing}`, `mark the ${thing} done`, `snooze the ${thing} to Friday`, `focus on the ${thing}`]) notClearly(said, [own]);
      clearly(`I ${past} the ${thing} ${link} the wedding`, [own]);
    }
  clearly("I emailed Sam", [item("Email Sam")]);
  // One word of it is not enough, and "for me" says nothing.
  notClearly("I emailed Sam about the booking", [item("Email Sam about the venue booking")]);
  clearly("I bought milk", [item("Buy milk for me")]);
});
test("hidden tasks, the day, today's note, the trash and next year", () => {
  const trash = item("Take out the trash");
  table({
    "Hide the invoice until Monday": "snooze / Send the invoice / 2026-12-21", "Hide the invoice for a week": "snooze / Send the invoice / 2026-12-23", "Hide it until Monday": "snooze / Pay the rent / 2026-12-21", "Hide the invoice": "unsupported", "Hide everything until Monday": "unsupported", "Don't hide the invoice": "unsupported",
    "Hide the presents until Christmas": "capture / Hide the presents until Christmas", "Hide the presents": "capture / Hide the presents", "Hide the invoice until Monday and mark the rent done": "snooze / Send the invoice / 2026-12-21 + done / Pay the rent",
    "Open today": "navigate", "Open today's note": "navigate",
  }, { last: rent });
  for (const s of ["Read me my day", "read my day", "What does my day look like?", "How's my day?", "How is my day looking?", "how does my day look", "What does today look like?"]) assert.deepEqual(live(s), { kind: "brief", scope: "today" }, s);
  assert.deepEqual(live("Open today"), { kind: "navigate", to: "today-note" });
  assert.equal(live("My day was long").kind, "capture");
  for (const s of ["Trash is out", "The trash is out", "Trash day is Friday", "Trash bags are gone", "Trash emptied"]) {
    const i = hear(s, { tasks: [trash] });
    assert.ok(i.kind === "capture" || sureness(i) < 0.75, s + " → " + JSON.stringify(i));
    assert.notEqual(i.kind, "unsupported", s);
  }
  for (const s of ["Trash the rent", "Trash it", "trash that task"]) assert.equal(live(s, { last: rent }).kind, "unsupported", s);
  assert.deepEqual(live("Remind me next year to renew the passport"), { kind: "task", text: "Renew the passport", caveat: "I didn’t catch the date, so it has no due date." });
  assert.deepEqual(live("Remind me sometime next year to renew the passport"), { kind: "task", text: "Renew the passport", caveat: "I didn’t catch the date, so it has no due date." });
});
test("a thing to move may be the meeting itself, so it is asked", () => {
  const meeting = item("Prepare the meeting with Sam");
  const how = (said: string) => {
    const i = hear(said, { tasks: [meeting, rent] });
    assert.ok(i.kind === "act" && i.action === "snooze" && i.item === meeting, said + " → " + JSON.stringify(i));
    return i.confidence;
  };
  for (const verb of ["Move", "Reschedule", "Change"]) for (const s of [`${verb} the meeting with Sam to Friday`, `${verb} prepare the meeting with Sam to Friday`]) assert.equal(how(s), 0.7, s);
  for (const s of ["Move the meeting with Sam back two days", "Reschedule the meeting with Sam for next Tuesday"]) assert.equal(how(s), 0.7, s);
  for (const verb of ["Push", "Bump", "Snooze", "Postpone", "Hide"]) assert.ok(how(`${verb} the meeting with Sam ${verb === "Hide" ? "until" : "to"} Friday`) >= 0.75, verb);
});
test("an answer to nothing says that nothing is waiting", () => {
  all(["yes", "Yes.", "okay", "okay it's done", "yes, it's done", "yeah do it", "no", "nope", "not yet", "maybe", "skip", "later", "number two"], unasked, { last: invoice });
  for (const state of [{ confirming: true }, { options: ["Email Sam", "Pay the rent"] }, { briefing: true, last: invoice }]) for (const s of ["yes", "okay it's done", "no", "maybe", "number nine"]) assert.notDeepEqual(live(s, state), unasked, s);
  for (const state of [{ confirming: true }, { options: ["Email Sam", "Pay the rent"] }, { briefing: true, last: invoice }]) for (const s of ["next", "back", "the third one", "please", "not yet", "sure"]) assert.doesNotMatch(JSON.stringify(live(s, state)), /Nothing is waiting/, s);
  // An order is one, however it begins.
  assert.equal(brief(live("Okay, mark it done", { last: invoice })), "done / Send the invoice");
  all(["thanks", "thank you", "goodbye", "hmm", "hold on"], nothing);
});

// ---------------------------------------------------------------- what always asks

const twoThings: Intent = { kind: "unsupported", message: "That sounded like more than one thing. Say them one at a time." };
test("a pronoun outside a briefing never changes a task unasked", () => {
  for (const it of ["it", "that", "this", "that one"])
    for (const said of [`Mark ${it} done`, `Snooze ${it}`, `Snooze ${it} to Monday`, `Push ${it} to Friday`, `I finished ${it}`, `Focus on ${it}`, `Check off ${it}`, `${it} is done`, `I'm done with ${it}`]) {
      const i = live(said, { last: invoice });
      assert.ok(i.kind === "act" && i.item === invoice && i.confidence === 0.7, said + " → " + JSON.stringify(i));
    }
  // Opening changes nothing, and in a briefing it answers.
  assert.equal((live("Open it", { last: invoice }) as { confidence: number }).confidence, 1);
  for (const said of ["Mark it done", "I finished it"]) assert.deepEqual(live(said, { briefing: true, last: invoice }), { kind: "session", command: "done" }, said);
  assert.ok(sureness(live("Focus on it", { briefing: true, last: invoice })) >= 0.75);
});
// Title, past verb, and every content word after the verb the title opens with, in brackets.
const NAMED: [string, string, string][] = [
  ["Email", "emailed", "[Sam] about the [venue]"], ["Send", "sent", "the [Q3] [invoice] to [Karen]"], ["Renew", "renewed", "[parking] [permit]"], ["Pay", "paid", "[electricity] [bill]"], ["Pay", "paid", "the [rent]"],
  ["Write", "wrote", "the [quarterly] [report]"], ["Buy", "bought", "[milk]"], ["Finish", "finished", "the [garden] [fence]"], ["Read", "read", "[chapter] [12]"], ["Book", "booked", "[flights] to [Lisbon] for the [conference]"],
  ["Call", "called", "[Dana] about the [contract] [renewal]"], ["Pick up", "picked up", "the [library] [books]"], ["Clean", "cleaned", "the [small] [blue] [garage]"], ["Buy", "bought", "[bread] and [cheese]"],
];
test("a word left out of the name is asked about, the whole name is clear", () => {
  const plainly = (s: string) => s.replace(/[[\]]/g, "");
  const tasks = NAMED.map(([verb, , rest]) => item(`${verb} ${plainly(rest)}`));
  const says = (past: string, words: string) => [`mark ${words} done`, `check off ${words}`, `snooze ${words} to Friday`, `focus on ${words}`, `I ${past} ${words}`, `I finished ${words}`, `${words} is done`, `I'm done with ${words}`];
  let tried = 0;
  NAMED.forEach(([, past, rest], n) => {
    const own = tasks[n];
    const slots = [...rest.matchAll(/\[\w+\]/g)];
    for (const list of [[own], tasks]) {
      if (slots.length > 1)
        for (const slot of slots) {
          const words = plainly(rest.slice(0, slot.index) + rest.slice(slot.index + slot[0].length)).replace(/\s+/g, " ").trim();
          for (const said of says(past, words)) {
            assert.ok(sureOf(hear(said, { tasks: list }), own) < 0.75, `${said} → ${own.title}`);
            tried++;
          }
        }
      const whole = plainly(rest);
      for (const said of says(past, whole)) {
        // "I finished the milk" and "done with Dana" do not say that the task is done.
        if (/^I(?:'m done with| finished)/.test(said) && !/^Finish/.test(own.title)) continue;
        const i = hear(said, { tasks: list });
        assert.ok(sureOf(i, own) >= 0.75, `${said} → ${JSON.stringify(i)}`);
        tried++;
      }
    }
  });
  assert.ok(tried > 500, String(tried));
  for (const [said, title] of [["Mark Sam done", "Email Sam about the venue"], ["Mark the invoice done", "Send the Q3 invoice to Karen"], ["I renewed the permit", "Renew parking permit"], ["I paid the bill", "Pay electricity bill"], ["Mark the rent done", "Work: pay the rent"], ["Mark the milk and bread done", "Buy milk, bread and eggs"]]) notClearly(said, [item(title), domain]);
  for (const [said, title] of [["I paid the rent", "Pay the rent"], ["The rent is done", "Pay the rent"], ["Rent is done", "Pay the rent"], ["Mark the quarterly report done", "Finish the quarterly report"], ["I finished the quarterly report", "Finish the quarterly report"], ["Milk is done", "Buy milk"], ["I'm done with the budget", "Do the budget"], ["I'm done with the budget", "Finish the budget"]]) clearly(said, [item(title), domain]);
  // Not when another task has the same thing.
  for (const said of ["The rent is done", "Mark the rent done"]) assert.equal(hear(said, { tasks: [item("Pay the rent"), item("Discuss the rent")] }).kind, "choose", said);
  // The question named the task in full, so a shorter answer to it is a yes.
  const own = item("Send the Q3 invoice to Karen");
  for (const said of ["Mark the invoice done", "Yes, mark the invoice done"]) assert.deepEqual(hear(said, { tasks: [own], confirming: true, asked: { action: "done", id: own.id } }), { kind: "yes" }, said);
});
test("words for a day that no rule reads are never due today", () => {
  const caveat = "I didn’t catch the date, so it has no due date.";
  const days = "on February 30|on Feb 30|Feb 30|on Feb 30th|on 30 Feb|30th Feb|30th of Feb|on Sept 31|on 31 Nov|on Feb thirtieth|on 1st|on 20th|20th|by 20th|before 3rd|on first|on twenty second|twenty second|on thirty-first|twentieth|on twentieth|on 22|on the 22|on twenty two|on the 45th|in Feb|next Dec|by Oct|" +
    "sat|on frid|by thurs the 40th|on Frizday|on payday|on his birthday|before the holiday|someday";
  for (const day of days.split("|"))
    for (const said of [`Remind me to call Sam ${day}`, `Add a task to call Sam ${day}`]) assert.deepEqual(hear(said), { kind: "task", text: "Call Sam " + day, caveat }, said);
  for (const day of ["on 20th", "20th", "on Feb 30", "on twenty second"]) {
    assert.deepEqual(hear(`Remind me to call Sam ${day} about the roof`), { kind: "task", text: `Call Sam ${day} about the roof`, caveat }, day);
    const first = hear(`Remind me ${day} to call Sam`);
    assert.ok(first.kind === "task" && !first.due && first.caveat === caveat, day);
    assert.equal(hear("Remind me to call Sam " + day + " at 5").kind === "task" && (hear("Remind me to call Sam " + day + " at 5") as { due?: string }).due, undefined, day);
    assert.match((live("Snooze the rent until " + day.replace(/^on /, "")) as { message: string }).message, /didn’t catch the day/, day);
  }
  // Those that can be read still are, and the same words in a name are left alone.
  for (const [day, due] of [["on Jan 5", "2027-01-05"], ["on the twenty second", "2026-12-22"], ["on the 20th", "2026-12-20"], ["on 1st January", "2027-01-01"], ["on Sat", "2026-12-19"]]) assert.deepEqual(hear("Remind me to call Sam " + day), task("Call Sam", due), day);
  for (const s of ["Clean the 1st floor", "Read the first chapter", "Buy 2nd class stamps", "Call my second cousin", "Plan the 20th anniversary", "Congratulate Ann on her 20th", "Email the Dec report", "Sit in the sun", "Get some sun", "Buy a card for his birthday", "Rent a car on 5th Avenue", "Print page 22", "Call Doris Day", "Buy thirty two candles"]) assert.deepEqual(hear("Remind me to " + s), task(s), s);
});
test("a name taken out of an order, or half meant, is never proposed", () => {
  for (const out of ["not", "but not", "and not", "except", "except for", "and maybe", "and perhaps", "and possibly", "or maybe", "but never", "rather than"])
    for (const link of [" ", ", "])
      for (const [front, back] of [["Mark the rent", " done"], ["Mark the rent", ", done"], ["Snooze the rent", " to Friday"], ["Push the rent", ", to Friday"], ["Focus on the rent", ""], ["Check off the rent", ""], ["Mark the rent done", ""], ["Mark the milk, the rent", " done"]]) {
        const said = `${front}${link}${out} the invoice${back}`;
        assert.deepEqual(live(said), twoThings, said);
      }
  kept("I paid the rent but not the invoice", "I paid the rent, not the invoice", "I paid the rent and maybe the invoice", "The rent and maybe the invoice are done", "Push the chairs back but not the table");
  // Part of a name, or of what is noted beside the order.
  clearly("Mark the maybe list done", [item("Clean the maybe list"), rent]);
  clearly("Mark buy bread but not milk done", [item("Buy bread but not milk"), rent]);
  table({ "Mark the rent done and note that the roof is not leaking": "done / Pay the rent + capture / The roof is not leaking" });
});
test("a second thing done to the same task is refused, never dropped", () => {
  for (const front of ["Snooze the rent", "Snooze the rent to Friday", "Mark the invoice done", "Focus on the rent", "I sent the invoice", "Mark the rent and the invoice done"])
    for (const link of [" and ", ", ", " and then ", ". ", " then "])
      for (const [other, action] of [["snooze it to Monday", "snooze"], ["mark it done", "done"], ["focus on that", "focus"], ["pay it", ""], ["pay that", ""], ["pay it tomorrow", ""], ["email it to Sam", ""], ["file it", ""], ["take care of it", ""], ["pay for it", ""]]) {
        const own = /^Snooze/.test(front) ? "snooze" : /^Focus/.test(front) ? "focus" : "done";
        if (own === action && !/ and the /.test(front)) continue;
        assert.deepEqual(live(front + link + other), twoThings, front + link + other);
      }
  table({
    "I sent the invoice. Mark it done.": "done / Send the invoice", "Snooze the rent. Snooze it to Monday.": "snooze / Pay the rent / 2026-12-21", "Mark the rent done and open it": "done / Pay the rent + open / Pay the rent", "Snooze the rent and remind me about it on Friday": "snooze / Pay the rent / 2026-12-18",
    "Snooze the rent and mark the invoice done": "snooze / Pay the rent / 2026-12-17 + done / Send the invoice", "Mark the rent done and note that it was late": "done / Pay the rent + capture / It was late",
  });
  for (const said of ["Mark print the form and sign it done", "I printed the form and signed it", "Snooze print the form and sign it to Friday"]) clearly(said, [item("Print the form and sign it"), rent]);
});
test("small words and orders without their object are no note", () => {
  for (const said of "The|I|And then|Open|Mark|Mark the|Open the|It|But the|Of the|Because|I will|It is|If only|Why|What|Go|Add|Set|Focus|Focus on|Remind me|Remind me to|Push|Move|Delete|Find|Show|Buy|Pay the|So the|Um, the".split("|")) assert.deepEqual(live(said), nothing, said);
  for (const said of ["Uh", "So", "Um."]) assert.deepEqual(live(said), { kind: "empty" }, said);
  for (const said of ["The", "Mark", "Open the"]) for (const state of [confirming, { options: ["a b", "c d"] }, { briefing: true, last: rent }]) assert.equal(live(said, state).kind, "reprompt", said);
  assert.match((live("Note the") as { message: string }).message, /^Say what to note/);
  kept("Milk", "Dentist", "The dentist", "And milk", "42", "Water", "Leche", "買い物", "I am tired", "Open the door", "I put it off");
});
test("a new note with the name of an old one is opened after asking, never made twice", () => {
  for (const front of ["New note called ", "Create a note called ", "Make a new page titled ", "I want to create a note called ", "New note "])
    for (const name of ["Project Atlas", "project atlas", "Project-Atlas", "Project Atlas."]) assert.deepEqual(hear(front + name), { kind: "open", note: atlas, confidence: 0.7 }, front + name);
  assert.deepEqual(hear("New note called Project Atlas: call the supplier"), { kind: "add-to-note", note: atlas, text: "Call the supplier", confidence: 0.7 });
  for (const name of ["Atlas", "Project Atlas budget", "Project Atlases"]) assert.deepEqual(hear("New note called " + name), { kind: "create-note", title: name }, name);
  assert.deepEqual(hear("New note called Ideas and create a note called Project Atlas"), twoThings);
});
test("everything the docs say always asks is asked", () => {
  const during = { briefing: true, last: invoice };
  const rows: [rule: string, said: string, titles: string[], more?: Partial<VoiceContext>][] = [
    ["only orders the work", "Finish the quarterly report", ["Finish the quarterly report"]],
    ["only orders the work", "Finish the report", ["Finish the quarterly report"]],
    ["a changed small word", "I got the milk out", ["Buy milk"]],
    ["a missing name", "Mark Sam done", ["Email Sam about the venue"]],
    ["a missing name", "I emailed Sam", ["Email Sam about the venue"]],
    ["a missing name and number", "Mark the invoice done", ["Send the Q3 invoice to Karen"]],
    ["a missing number", "Mark the chapter done", ["Read chapter 12"]],
    ["a missing word", "I renewed the permit", ["Renew parking permit"]],
    ["a missing word", "I paid the bill", ["Pay electricity bill"]],
    ["a different name", "I emailed Tom", ["Email Sam"]],
    ["an indefinite thing", "I wrote a report", ["Write the quarterly report"]],
    ["a pronoun", "Mark it done", ["Send the invoice"], { last: invoice }],
    ["a pronoun", "I did it", ["Send the invoice"], { last: invoice }],
    ["a pronoun", "Snooze that", ["Send the invoice"], { last: invoice }],
    ["a pronoun", "Focus on it", ["Send the invoice"], { last: invoice }],
    ["a day for the thing itself", "Move the rent to Friday", ["Pay the rent"]],
    ["a day for the thing itself", "Reschedule the rent to Friday", ["Pay the rent"]],
    ["a day for the thing itself", "Change the rent to Friday", ["Pay the rent"]],
    ["a correction", "Mark the rent, I mean the milk, done", ["Pay the rent", "Buy milk"]],
    ["a day far away", "Snooze the rent for six months", ["Pay the rent"]],
    ["a task that is there already", "Remind me to pay the rent on Friday", ["Pay the rent"]],
    ["done, or due then", "Done on Friday", ["Send the invoice"], during],
    ["a near word", "Dun", ["Send the invoice"], during],
    ["a near word", "News that", ["Send the invoice"], during],
    ["one of several", "Mark Sam and the rent done", ["Email Sam about the venue", "Pay the rent"]],
  ];
  for (const [rule, said, titles, more] of rows) {
    const i = hear(said, { tasks: titles.map((t) => item(t)), ...more });
    const why = `${rule}: ${said} → ${JSON.stringify(i)}`;
    // In a briefing an answer read from a near word says that it is a guess.
    if (i.kind === "session") assert.ok(i.guess, why);
    else if (i.kind === "many") assert.ok(i.steps.some((s) => s.kind === "act" && /Sam/.test(s.item.title) && s.confidence < 0.75), why);
    else assert.ok(i.kind !== "act" || i.confidence < 0.75, why);
    assert.ok(["act", "choose", "many", "session", "reprompt", "capture"].includes(i.kind), why);
  }
  // The same rules with nothing wrong do not ask, so the table proves something.
  for (const [said, title] of [["I finished the quarterly report", "Finish the quarterly report"], ["I got the milk", "Buy milk"], ["Mark Sam venue done", "Email Sam about the venue"], ["Snooze the rent to Friday", "Pay the rent"]]) clearly(said, [item(title)]);
});

test("in a briefing, saying you are doing it is not saying it is done", () => {
  const current = { id: "r", title: "Write the quarterly report", date: null, path: "notes/t.md", kind: "task", priority: 1 } as never;
  for (const verb of ["doing", "writing", "starting", "finishing", "working on", "paying", "handling"])
    for (const it of ["it", "that", "this"])
      for (const lead of ["", "I'm ", "I am ", "still "]) {
        const said = `${lead}${verb} ${it}`;
        const got = interpret(said, { today: "2026-12-25", tasks: [current], notes: [], briefing: true, last: current });
        assert.ok(!(got.kind === "act" && got.action === "done") && !(got.kind === "session" && got.command === "done"), `${said} → ${JSON.stringify(got)}`);
      }
});
