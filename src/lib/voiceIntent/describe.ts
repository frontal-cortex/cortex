// An intent in words, for confirmations. May use types and words.
import { sayDate } from "../voiceDates.ts";
import type { Intent, TaskAction } from "./types.ts";
import { quote } from "./words.ts";

export function describe(intent: Intent, today: string): string {
  const until = (date?: string) => (date ? " until " + sayDate(date, today) : "");
  const action = (a: TaskAction, target: string, date?: string) =>
    a === "done"
      ? `Mark ${target} done`
      : a === "snooze"
        ? `Snooze ${target}${until(date)}`
        : `Focus on ${target}`;
  switch (intent.kind) {
    case "empty":
      return "Nothing was heard";
    case "nothing":
      return "Nothing to do";
    case "many":
      return intent.steps
        .map((s) => describe(s, today))
        .map((s, i) => (i ? s[0].toLowerCase() + s.slice(1) : s))
        .join("; then ");
    case "answer":
      return intent.title;
    case "unsupported":
    case "reprompt":
      return intent.message;
    case "capture":
      return "Save to today’s note";
    case "task":
      return intent.due
        ? `Add task ${quote(intent.text)} due ${sayDate(intent.due, today)}`
        : `Save ${quote(intent.text)} to today’s note, with no due date`;
    case "act":
      return action(intent.action, quote(intent.item.title), intent.until);
    case "choose":
      return action(intent.action, "which task", intent.until) + "?";
    case "no-match":
      return `No open task matches ${quote(intent.phrase)}`;
    case "open":
      return `Open ${quote(intent.note.title)}`;
    case "choose-note":
      return "Open which note?";
    case "add-to-note":
      return `Add ${quote(intent.text)} to ${quote(intent.note.title)}`;
    case "create-note":
      return `Create the note ${quote(intent.title)}`;
    case "search":
      return `Search for ${quote(intent.query)}`;
    case "brief":
      return {
        today: "Read today’s briefing",
        overdue: "Read what is overdue",
        week: "Read what is due this week",
      }[intent.scope];
    case "decision":
      return `Record the decision ${quote(intent.title)}`;
    case "navigate":
      return {
        home: "Go to Home",
        "today-note": "Open today’s note",
        tasks: "Open All tasks",
        "weekly-review": "Open the weekly review",
        settings: "Open Settings",
        mail: "Open Mail",
      }[intent.to];
    case "undo":
      return "Undo the last voice action";
    case "cancel":
      return "Cancel";
    case "yes":
      return "Yes";
    case "no":
      return "No";
    case "pick":
      return `Choose number ${intent.index + 1}`;
    case "session":
      return {
        next: "Next item",
        back: "Previous item",
        repeat: "Read it again",
        stop: "Stop the briefing",
        done: "Mark this item done",
        snooze: "Snooze this item" + until(intent.until),
        open: "Open this item",
      }[intent.command];
    case "help":
      return "Show what you can say";
  }
}
