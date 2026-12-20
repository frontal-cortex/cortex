import { useGoogle } from "../src/hooks/useGoogle";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { GooglePanel } from "../src/components/Shell/GooglePanel";
import { HomeNav } from "../src/components/Shell/HomeNav";
import { strict as assert } from "node:assert";
const el = document.querySelector("main"),
  root = createRoot(el);
const calls = [];
const mail = {
  thread: "abc",
  sender: "demo@example.org",
  subject: "<img src=tracking>",
  id: "msg",
  inbox: true,
  inbox_ids: ["m", "msg"],
  correction: "",
  hint: { reason: "Request", kind: "action", draft: "text", evidence: "<script>test</script>" },
  decision: "",
  at: 10,
};
const account = {
  id: "123",
  email: "abc@example.org",
  calendar: "cal",
  threads: [mail],
  exclude: [],
  rules: {},
  history: [],
  grant: { mail: true, agenda: true, modify: true, write: true },
  events: [],
};
const model = {
  edits: new Map(),
  busy: "",
  accounts: [account],
  paused: false,
  call: async (...a) => {
    calls.push(a);
    return true;
  },
};
function render(page = "Google") {
  flushSync(() =>
    root.render(
      <HomeNav.Provider value={{ page, go: () => {} }}>
        <GooglePanel model={model} tasks={[]} />
      </HomeNav.Provider>,
    ),
  );
}
function click(name) {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === name);
  assert.ok(b, name);
  flushSync(() => b.click());
}
const tick = () => new Promise((r) => setTimeout(r, 5));
async function test() {
  render("Home");
  assert.ok(el.textContent.includes("1 to review"));
  assert.equal(el.querySelector("img"), null);
  render();
  assert.equal(el.querySelector("script"), null);
  const picker = el.querySelector("input[type=date]");
  function inputDate(value) {
    flushSync(() => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(picker, value);
      picker.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  }
  inputDate("0002-01-01");
  assert.equal(calls.length, 0);
  inputDate(picker.max);
  assert.equal(calls.length, 0);
  click("Set reminder");
  await tick();
  assert.equal(calls.pop()[0].decision, picker.max);
  click("Tomorrow");
  await tick();
  assert.equal(calls.at(-1)[0].kind, "review");
  model.busy = "sync";
  render();
  const box = el.querySelector("textarea");
  assert.equal(box.matches(":disabled"), false);
  flushSync(() => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(
      box,
      "keep these words",
    );
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  model.busy = "";
  account.threads = [{ ...mail, id: "new", changed: true }];
  render();
  assert.ok(el.textContent.includes("keep these words"));
  assert.notEqual(el.querySelector("textarea").value, "keep these words");
  click("Remember for sender");
  await tick();
  click("Cancel");
  await tick();
  assert.equal(calls.length, 1);
  // The native command owns confirmation of remote writes.
  click("Archive");
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.at(-1)[0].inbox, ["m", "msg"]);
  click("Agenda");
  click("Check and add plan");
  await tick();
  assert.equal(calls.at(-1)[0].kind, "plan");
  click("Account");
  click("Pause all");
  await tick();
  assert.equal(calls.at(-1)[0].kind, "pause");
  model.paused = true;
  render();
  assert.ok(el.querySelector("fieldset").disabled);
  click("Resume");
  await tick();
  assert.equal(calls.at(-1)[0].kind, "resume");
  model.accounts = [];
  model.paused = false;
  render();
  assert.match(el.textContent, /Connect a Google account/);
  console.log("Passed DOM interactions");
  // Exercise the real hook with an in-flight native command, including an
  // out-of-order response after Pause. No transport reaches a real account.
  const sent = [];
  let release, controller;
  window.__TAURI_INTERNALS__ = {
    invoke: async (name, { job, vault }) => {
      assert.equal(name, "google_assistant");
      assert.equal(vault, "test-vault");
      sent.push(job.kind);
      if (job.kind === "sync")
        await new Promise((resolve) => {
          release = resolve;
        });
      return { paused: job.kind === "pause", accounts: [account] };
    },
  };
  function Harness() {
    controller = useGoogle("test-vault");
    return null;
  }
  flushSync(() => root.render(<Harness />));
  await tick();
  const run = (kind) => controller.call({ kind }, "123");
  const first = run("sync");
  const review = run("review");
  assert.deepEqual(sent, ["status", "sync"]);
  release();
  assert.ok(await first);
  assert.ok(await review);
  assert.equal(sent.at(-1), "review");
  const late = run("sync");
  const blocked = run("review");
  assert.ok(await run("pause"));
  release();
  await late;
  assert.equal(await blocked, false);
  await tick();
  assert.equal(controller.paused, true);
  assert.deepEqual(sent, ["status", "sync", "review", "sync", "pause"]);
  root.unmount();
  console.log("Passed sync queue, late responses and pause cancellation");
}
test().catch((e) => {
  console.error(e);
  process.exit(1);
});
