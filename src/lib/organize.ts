import { day } from "./brief.ts";
import { activeFocus, contextual } from "./learning.ts";
export interface Source {
  path: string;
  title: string;
  kind: string;
  revision: string;
  status: string;
  tags: string[];
  date: string | null;
  project: string;
}
export interface Candidate {
  id: string;
  kind: string;
  title: string;
  evidence: string;
  due: string | null;
  uncertainty: string;
  people: string[];
  projects: string[];
  tags: string[];
  mentions: string[];
  existing: string[];
  state: string;
}
export interface Capture {
  id: string;
  path: string;
  revision: string;
  quote: string;
  date: string | null;
  occurrence: number;
  candidates: Candidate[];
}
export interface Inbox {
  captures: Capture[];
  sources: Source[];
  skipped: number;
  total: number;
  destination: string;
  inbox: string | null;
}
export interface Finding {
  id: string;
  kind: string;
  title: string;
  reason: string;
  source: string;
  revision: string;
  evidence: string;
  other: string;
  related: Record<string, string>;
  score: number;
  /** Path of the one project this belongs to, added on the client. */
  project?: string;
}
export interface Report {
  trial_completions?: Record<string,string>;
  findings: Finding[];
  weekly: string;
  monthly: string;
  skipped: number;
}
export interface Action {
  kind: string;
  title: string;
  source?: string;
  revision?: string;
  quote?: string;
  body?: string;
  target?: string;
  due?: string | null;
  project?: string;
  person?: string;
  tags?: string[];
  anchor?: string;
  capture_id?: string;
  folder?: string;
  related?: Record<string, string>;
  date?: string;
}
export interface Receipt {
  branch: string;
  base: string;
  tip: string;
  message: string;
  paths: string[];
  time: number;
  inverse_of: string | null;
}
export interface Rule {
  kind: "tag" | "link";
  folder: string;
  from: string;
  to: string;
  limit: number;
}
export interface Preview {
  fingerprint: string;
  samples: [string, string, string][];
}
export interface Grant {
  rules: Rule[];
  mode: "automatic" | "autonomous";
}
export type Mode = "off" | "observe" | "suggest" | "propose" | "automatic" | "autonomous";
export interface Profile {
  defaultFolder?: string;
  mode: Mode;
  vectors: boolean;
  neural?: boolean;
  provider?: string;
  paused: string[];
  context: Record<string, string>;
  interval: number;
  feedback: Record<string, { accepted: number; dismissed: number; edited: number }>;
  hidden: Record<string, string>;
  decisions: Record<string, string>;
  learning: Record<string, string>;
  filed: Record<string, number>;
  model: string;
}
export function blankProfile(): Profile {
  return {
    mode: "off",
    vectors: false,
    paused: [],
    context: {},
    interval: 14,
    feedback: {},
    hidden: {},
    learning: {},
    decisions: {},
    filed: {},
    model: "",
  };
}
export const canPropose = (p: Profile) => ["propose", "automatic", "autonomous"].includes(p.mode);
export const automatic = (p: Profile) => p.mode === "automatic" || p.mode === "autonomous";
export function query(p: Profile, now = new Date()) {
  return {
    at: day(now),
    interval: p.interval,
    paused: p.paused,
    context: [...new Set([...Object.values(p.context), activeFocus(p, now)?.project ?? ""].filter(Boolean))],
    vectors: p.vectors,
  };
}
// Legacy counts remain exportable but do not penalize unrelated projects.
export function rank(item: Finding, p: Profile, now = new Date()) {
  return item.score + contextual(p, item, now);
}
export function eligible(p: Profile, id: string, now = new Date()) {
  return !p.hidden[id] || p.hidden[id] <= day(now);
}
export function feedback(
  p: Profile,
  kind: string,
  outcome: "accepted" | "edited" | "dismissed",
  id?: string,
): Profile {
  const counts = { ...(p.feedback[kind] ?? { accepted: 0, edited: 0, dismissed: 0 }) };
  counts[outcome]++;
  return {
    ...p,
    feedback: { ...p.feedback, [kind]: counts },
    hidden: id ? { ...p.hidden, [id]: "dismissed" } : p.hidden,
  };
}
export function prepare(cap: Capture, item: Candidate): Action {
  return {
    kind: item.kind,
    title: item.title,
    quote: item.evidence,
    due: item.due,
    source: cap.path,
    revision: cap.revision,
    anchor: cap.id,
    capture_id: item.id,
    tags: item.tags,
    folder: "notes/filed",
    date: day(new Date()),
    person: item.people.length === 1 ? item.people[0] : "",
    project: item.projects.length === 1 ? item.projects[0] : "",
  };
}
export function fromFinding(f: Finding): Action {
  const target = Object.keys(f.related)[0] ?? "";
  const map: Record<string, string> = {
    "Near duplicate": "consolidate",
    Archive: "archive",
    Project: "project",
    Person: "person",
    Topic: "overview",
    Template: "template",
  };
  return {
    kind: map[f.kind] ?? "link",
    title: f.title,
    source: f.source,
    revision: f.revision,
    related: f.related,
    target,
    date: day(new Date()),
    body: f.kind === "Template" ? f.other : "",
  };
}
export function age(date: string | null, now = new Date()) {
  return date ? Math.round((Date.parse(day(now)) - Date.parse(date)) / 86400000) : null;
}
