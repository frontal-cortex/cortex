// What is said when something is refused or unclear. May use words.
import { quote } from "./words.ts";

export const DOING = { snooze: "snoozing it", focus: "focusing on it", open: "opening it", task: "adding it", done: "marking it done" };
export const CANT_COUNT = "I can’t say how many are left.";
/** Said of the task as often as of the whole briefing. */
export const WHICH_THAT = "I’m not sure what to finish. Say “snooze that to tomorrow” or “mark that done”.";
export const NOT_LATER = "Snoozing needs a later day, like tomorrow or Monday.";
export const sayWhen = (task: string) => `Say when: “remind me about ${task} on Friday”.`;
export const whichDay = (verb: string, task: string) => `Until which day? Say “${verb.toLowerCase()} ${task} to Friday”.`;
export const noNote = (name: string) => `There is no note called ${quote(name)}.`;
export const NAME_IT = "Say what to call it, like “new note called Supplier ideas”.";
export const ADD_WHAT = "Say what to add, like “add to Shopping list: milk”.";
export const ONE_UNDO = "Undo takes back one thing at a time. Say just “undo”.";
export const NO_REDO = "There is no redo. Undo takes back the last voice action, one at a time.";
export const NO_FOCUS = "I can set a focus, but I can’t clear or read it by voice yet.";
export const NOT_ALL = "Voice changes one named task at a time.";
export const CANNOT_DUE = "Voice can’t change a due date. Open the note to do that.";
export const NO_SUCH_ORDER = "I didn’t follow that, so nothing was changed. Say “mark … done” or “snooze … to Monday”.";
export const WHICH_END = "Done with this task, or stop the briefing?";

export const ALREADY_OPEN = "There is already an open task called that.";
export const CANNOT_REOPEN = "Voice can’t reopen a task. Say “undo” right after, or open the note.";
export const CANNOT_WAKE = "Voice can’t wake a snoozed task. Say “undo” right after, or open the note.";
export const CANNOT_DELETE = "Voice can’t delete or rename anything. Open the note to do that. By voice you can mark a task done, snooze it or focus on it.";
export const CANNOT_STOP = "Voice can’t switch off a reminder. Say it is done, snooze it to a later day, or open the note.";
export const NOT_OFFERED = "Nothing is being offered to choose from. Say the name of the task or note.";
/** An answer when no question, choice or briefing item waits for one. */
export const NOTHING_WAITING = "Nothing is waiting for an answer.";
/** `day` as it is read back: "Friday", "tomorrow". */
export const doneOrDue = (day: string) => `Done, or due ${day === "tomorrow" ? "" : "on "}${day}? Say done or snooze to ${day}.`;
export const NOTE_WHAT = "Say what to note, like “note that the garden needs water”.";
export const LISTENING = "That is a setting: Settings → Voice → Keep listening.";
export const WHICH_TASK = "I’m not sure which task you mean.";
export const WHOLE_DAYS = "Snoozing works in whole days. Say a day, like tomorrow or Monday.";
export const WHICH_DAY = "I didn’t catch the day. Say it again, like tomorrow or Monday.";
export const CANNOT_ANSWER = "I can’t answer that yet. Say “note …” to save it instead.";
export const ONE_AT_A_TIME = "That sounded like more than one thing. Say them one at a time.";
