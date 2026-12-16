export interface BriefItem {
  id: string;
  title: string;
  path: string;
  kind: "task" | "checkbox" | "follow-up" | "capture" | "insight";
  date: string | null;
  reason: string;
  priority: number;
  occurrence: number;
  revision?: string;
  thread?: string;
  actionable?: boolean;
}
export interface Brief {
  date: string;
  monday: string;
  queue: BriefItem[];
  completed: BriefItem[];
  unknown?: BriefItem[];
  upcoming?: BriefItem[];
  remaining: BriefItem[];
  followups: BriefItem[];
  captures: BriefItem[];
  reviews: string[];
  skipped: number;
}

// Personal decisions contain opaque IDs, never excerpts from notes.
export interface Preferences {
  enabled: boolean;
  paused: boolean;
  morning: string;
  weekday: number;
  muted: string[];
  folders: string[];
  hidden: Record<string, string>; // wake date, or "dismissed"
  seen: Record<string, string[]>;
  focus?: string;
  extractDates?: boolean;
  declinedDates?: boolean;
  lastMorning?: string;
  lastWeekly?: string;
  reviewed?: string;
  lastRun?: string;
}
export function defaults(): Preferences {
  return {
    enabled: false,
    paused: false,
    morning: "08:00",
    weekday: 0,
    muted: [],
    folders: [],
    hidden: {},
    seen: {},
  };
}

export function day(now: Date, offset = 0): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

// Only the most recent missed weekly run matters, even after a long sleep.
// On first enable, start today instead of inventing a backlog.
export function schedule(now: Date, p: Preferences) {
  const today = day(now);
  const ready = now.toTimeString().slice(0, 5) >= p.morning;
  const delta = (now.getDay() - p.weekday + 7) % 7;
  const weekly = day(now, -delta - (delta === 0 && !ready ? 7 : 0));
  const active = p.enabled && !p.paused;
  return {
    today,
    morning: active && ready && p.lastMorning !== today,
    weekly: active && (p.lastWeekly ? weekly > p.lastWeekly : weekly === today) ? weekly : null,
    latest: weekly,
  };
}

export function suppressed(i: BriefItem, p: Preferences, today: string) {
  return (
    p.muted.includes(i.kind) ||
    p.folders.some((folder) => i.path.startsWith(folder)) ||
    p.hidden[i.id] === "dismissed" ||
    p.hidden[i.id] > today
  );
}

export function commitments(brief: Brief) {
  const unique = new Map<string, BriefItem>();
  for (const i of [...brief.queue, ...(brief.upcoming ?? []), ...brief.remaining]) {
    if (i.kind !== "insight" && !unique.has(i.id)) unique.set(i.id, i);
  }
  return [...unique.values()];
}

// A daily budget applies only to unsolicited findings. Commitments always refill.
export function exposure(brief: Brief, p: Preferences, arrivals: string[] = []) {
  const tomorrow = day(new Date(brief.date + "T12:00:00"), 1);
  const allow = (i: BriefItem) => !suppressed(i, p, brief.date);
  const insights = brief.queue.filter((i) => i.kind === "insight" && allow(i));
  const seen = p.seen[brief.date] ?? [];
  const fresh = insights.filter((i) => !seen.includes(i.id)).slice(0, Math.max(0, 3 - seen.length));
  const ids = [...seen, ...fresh.map((i) => i.id)];
  const work = commitments(brief).filter(allow);
  const imminent = work
    .filter((i) => i.date && i.date >= brief.date && i.date <= tomorrow)
    .sort((a, b) => a.date!.localeCompare(b.date!) || a.priority - b.priority);
  const overdue = work
    .filter((i) => i.date && i.date < brief.date)
    .sort((a, b) => a.date!.localeCompare(b.date!));
  const upcoming = work
    .filter((i) => i.date && i.date > tomorrow)
    .sort((a, b) => a.date!.localeCompare(b.date!));
  const undated = work.filter((i) => !i.date);
  const cards: BriefItem[] = [];
  function add(i?: BriefItem) {
    if (i && cards.length < 3 && !cards.includes(i)) cards.push(i);
  }
  add(work.find((i) => (i.thread ?? i.id) === p.focus));
  add(imminent[0]);
  add(imminent.find((i) => arrivals.includes(i.id)));
  [...imminent, ...overdue].sort((a, b) => a.priority - b.priority).forEach(add);
  if (!cards.length) add(upcoming[0]);
  return {
    cards,
    ids,
    imminent,
    overdue,
    undated,
    insights,
    work,
    overflow: imminent.filter((i) => !cards.includes(i)),
    visible: [...imminent, ...overdue, ...upcoming, ...undated, ...insights],
  };
}

export interface ReminderSettings {
  enabled: boolean;
  lead: number;
  start: string;
  end: string;
}
export const noReminders: ReminderSettings = { enabled: false, lead: 0, start: "22:00", end: "07:00" };
// Bare IDs are legacy or early alerts. A due alert and each return
// from snooze have separate keys shared with the Linux worker.
export function reminderKey(i: BriefItem, p: Preferences, today: string) {
  const wake = p.hidden[i.id];
  const stage = i.date && i.date > today ? i.id : i.id + ":due";
  return wake && wake <= today ? stage + ":wake:" + wake : stage;
}
export function refreshHidden(hidden: Record<string, string>, today: string) {
  const cutoff = day(new Date(today + "T12:00:00"), -7);
  return Object.fromEntries(
    Object.entries(hidden).filter(([, until]) => until === "dismissed" || until >= cutoff),
  );
}
export function reminderTime(p: Preferences, settings: ReminderSettings, now: Date, today: string) {
  const time = now.toTimeString().slice(0, 5);
  const { start, end } = settings;
  const quiet = start > end ? time >= start || time < end : time >= start && time < end;
  return settings.enabled && p.enabled && !p.paused && !quiet && time >= p.morning && today === day(now);
}
export function remindersDue(
  brief: Brief,
  p: Preferences,
  settings: ReminderSettings,
  now: Date,
  sent: Record<string, string>,
) {
  if (!reminderTime(p, settings, now, brief.date)) return [];
  return commitments(brief).filter(
    (i) =>
      i.date &&
      ((i.date >= day(now, -7) && i.date <= day(now, settings.lead)) ||
        (p.hidden[i.id] >= day(now, -7) && p.hidden[i.id] <= brief.date)) &&
      !sent[reminderKey(i, p, brief.date)] &&
      !suppressed(i, p, brief.date),
  );
}

// Schedule day and review cutoff are distinct. A Monday review covers
// the previous Monday through Sunday, not a single day.
export function reviewEnd(scheduled: string) {
  const d = new Date(scheduled + "T12:00:00");
  return day(d, -d.getDay());
}

export function parsePreferences(raw: string | null): Preferences {
  try {
    const p = { ...defaults(), ...JSON.parse(raw ?? "{}") };
    const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
    if (
      (p.focus !== undefined && typeof p.focus !== "string") ||
      ![p.extractDates, p.declinedDates].every((v) => v === undefined || typeof v === "boolean") ||
      typeof p.enabled !== "boolean" ||
      typeof p.paused !== "boolean" ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.morning) ||
      !Number.isInteger(p.weekday) ||
      p.weekday < 0 ||
      p.weekday > 6 ||
      !strings(p.muted) ||
      !strings(p.folders) ||
      !Object.values(p.seen).every(strings) ||
      !Object.values(p.hidden).every((x) => typeof x === "string") ||
      ![p.reviewed, p.lastMorning, p.lastWeekly, p.lastRun].every(
        (x) => x === undefined || typeof x === "string",
      )
    )
      return defaults();
    return p;
  } catch {
    return defaults();
  }
}

// Stamp only real editor toggles. Loading a checked box is not evidence of
// when it was finished. Keep the date through subsequent text edits.
export function stampBlocks<T extends { id: string; type: string; children: T[]; content: unknown }>(
  blocks: T[],
  changes: Map<string, string>,
): T[] {
  return blocks.map((block) => {
    const children = block.children.length ? stampBlocks(block.children, changes) : block.children;
    if (block.type !== "checkListItem" || !changes.has(block.id) || !Array.isArray(block.content))
      return children === block.children ? block : { ...block, children };
    const content = block.content.slice();
    const last = content[content.length - 1];
    if (last?.type === "text") {
      const text = last.text.replace(/\s+@completed\(\d{4}-\d{2}-\d{2}\)\s*$/, "");
      if (!text) content.pop();
      else content[content.length - 1] = { ...last, text };
    }
    const stamp = changes.get(block.id);
    if (stamp) content.push({ type: "text", text: " @completed(" + stamp + ")", styles: {} });
    return { ...block, children, content };
  });
}

// This device's last Home visit. Keep only the IDs still in the imminent set.
export function deadlineChanges(raw: string | null, ids: string[], acknowledged?: string) {
  const current = new Set(ids);
  try {
    const saved = JSON.parse(raw ?? "null");
    if (Array.isArray(saved?.ids) && Array.isArray(saved?.pending)) {
      const known = new Set(saved.ids);
      const pending = [...new Set([...ids.filter((id) => !known.has(id)), ...saved.pending])].filter(
        (id) => current.has(id) && id !== acknowledged,
      );
      return { ids, pending: pending as string[] };
    }
  } catch {
    /* Start a fresh baseline after damaged storage. */
  }
  return { ids, pending: [] as string[] };
}
