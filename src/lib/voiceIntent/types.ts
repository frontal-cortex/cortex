// The words of the parser: what it is given and what it answers. Depends on nothing here.
import type { BriefItem } from "../brief.ts";
import type { SessionCommand } from "../voiceBrief.ts";

export interface VoiceNote {
  path: string;
  title: string;
}
export interface VoiceContext {
  today: string;
  tasks: BriefItem[];
  notes: VoiceNote[];
  canUndo?: boolean;
  /** How many choices are waiting. Prefer `options`, which also lets a choice be named. */
  offered?: number;
  /** Labels of the choices on screen, in order. */
  options?: string[];
  /** ISO due dates of `options`, in the same order, so "the Friday one" can pick. */
  optionDates?: (string | null)[];
  confirming?: boolean;
  /** What the pending yes-or-no question would do, so a reply may restate it. */
  asked?: { action: TaskAction | "task" | "open"; id?: string };
  briefing?: boolean;
  /** The task last acted on or being read: what "that" and "it" mean. */
  last?: BriefItem;
}
export type TaskAction = "done" | "snooze" | "focus";
export type Intent =
  | { kind: "empty" }
  /** Pleasantries, or an answer when nothing was asked. */
  | { kind: "nothing" }
  | { kind: "capture"; text: string }
  /** `caveat` says which spoken part cannot be kept, so the task is confirmed first.
   *  Without `due` a date was said that cannot be used.
   *  `implied`: read from a bare "Call Sam tomorrow" or "Report due Friday". Absent when
   *  a task was asked for ("remind me…", "add a task…", "todo…", "I need to…", "don't forget to…"). */
  | { kind: "task"; text: string; due?: string; caveat?: string; implied?: true }
  /** `partial`: one task was clearly meant, and the confidence is low only because words of its name were left out. */
  | { kind: "act"; action: TaskAction; item: BriefItem; until?: string; confidence: number; partial?: true }
  | { kind: "choose"; action: TaskAction; options: BriefItem[]; until?: string; phrase: string }
  | { kind: "no-match"; action: TaskAction; phrase: string }
  /** Two to four independent steps, each a task, act, capture or open. */
  | { kind: "many"; steps: Intent[] }
  | { kind: "answer"; title: string; lines: string[]; items?: BriefItem[] }
  | { kind: "unsupported"; message: string }
  /** The question stays; the reply was neither an answer nor a command. */
  | { kind: "reprompt"; message: string }
  | { kind: "open"; note: VoiceNote; confidence: number }
  | { kind: "choose-note"; options: VoiceNote[]; phrase: string }
  /** A line at the end of an existing note. `text` is the user's own words. */
  | { kind: "add-to-note"; note: VoiceNote; text: string; confidence: number }
  | { kind: "create-note"; title: string; body?: string }
  | { kind: "search"; query: string }
  | { kind: "brief"; scope: "today" | "overdue" | "week" }
  | { kind: "decision"; title: string }
  | { kind: "navigate"; to: "home" | "today-note" | "tasks" | "weekly-review" | "settings" | "mail" }
  | { kind: "undo" }
  | { kind: "cancel" }
  /** `then`: a new sentence said in the same breath, to carry out after the yes. */
  | { kind: "yes"; then?: Intent }
  | { kind: "no" }
  | { kind: "pick"; index: number }
  /** `then`: "Done, and remind me to…". A new sentence to carry out after the answer. */
  /** `guess`: "done" or "snooze" was only read from a known mishearing ("Don", "news to Monday"), so it is asked first. */
  | { kind: "session"; command: SessionCommand; until?: string; then?: Intent; guess?: true }
  | { kind: "help" };
