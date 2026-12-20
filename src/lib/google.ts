export const categories = {
  reply: "Reply",
  action: "Action",
  waiting: "Waiting",
  meeting: "Scheduling",
  information: "Information",
  digest: "Digest",
};
export type Kind = keyof typeof categories;
export interface Mail {
  thread: string;
  id: string;
  sender: string;
  at: number;
  outgoing: boolean;
  subject: string;
  inbox: boolean;
  inbox_ids: string[];
  partial: boolean;
  hint: {
    kind: Kind;
    reason: string;
    evidence: string;
    urgent: boolean;
    draft: string | null;
    due: string | null;
    follow_up: string | null;
  };
  correction: Kind | "";
  project?: string;
  changed?: boolean;
  decision: string;
  draft: string | null;
  older_draft: string | null;
  task: string | null;
}
export interface Appointment {
  id: string;
  title: string;
  start: string;
  end: string;
  free?: boolean;
  link: string;
}
export interface Account {
  id: string;
  email: string;
  calendar: string;
  creating: boolean;
  grant: { mail: boolean; agenda: boolean; modify: boolean; write: boolean };
  events: Appointment[];
  agenda_sync: number;
  agenda_error: string;
  threads: Mail[];
  progress: boolean;
  since: string | null;
  warning: string;
  skipped: number;
  synced: number;
  rules: Record<string, Kind>;
  exclude: string[];
  auto: boolean;
  eligible: boolean;
  auto_note: string;
  history: {
    key: string;
    kind: string;
    at: number;
    revision: string;
    undone: boolean;
    undo_pending: boolean;
    retired: boolean;
    automatic: boolean;
    title: string;
    thread: string;
    start: string;
    end: string;
  }[];
}
export function category(m: Mail, a: Account): Kind {
  return (
    m.correction ||
    (!m.outgoing && Object.prototype.hasOwnProperty.call(a.rules, m.sender) && a.rules[m.sender]) ||
    m.hint.kind
  );
}
export function localDate(d = new Date()) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export function attention(a: Account, today: string) {
  return a.threads
    .filter((m) => {
      if (m.changed) return true;
      if (m.decision) return m.decision <= today;
      const k = category(m, a);
      if (m.correction || (!m.outgoing && Object.prototype.hasOwnProperty.call(a.rules, m.sender))) {
        if (k === "digest" || k === "information") return false;
      }
      if (m.hint.urgent || m.hint.due) return true;
      if (k === "waiting") return !m.hint.follow_up || m.hint.follow_up <= today;
      return k !== "information" && k !== "digest";
    })
    .sort(
      (l, r) =>
        Number(r.hint.urgent) - Number(l.hint.urgent) ||
        (l.hint.due || l.hint.follow_up || "z").localeCompare(r.hint.due || r.hint.follow_up || "z") ||
        r.at - l.at,
    );
}
export function gmailLink(email: string, thread: string) {
  const address = new URLSearchParams({ u: email }).toString().slice(2);
  return "https://mail.google.com/mail/u/" + address + "/#all/" + thread;
}
export function nextSlot(events: Appointment[], now = new Date()) {
  // Primary agenda is advisory. Native code rechecks both calendars before insertion.
  for (let day = 0; day < 8; day++) {
    const start = new Date(now);
    start.setDate(start.getDate() + day);
    if ([0, 6].includes(start.getDay())) continue;
    for (let half = 20; half < 38; half++) {
      start.setHours(Math.floor(half / 2), (half % 2) * 30, 0, 0);
      if (start <= now) continue;
      if (
        events
          .filter((e) => !e.free)
          .every((e) =>
            e.start.length === 10
              ? localDate(start) < e.start || localDate(start) >= e.end
              : Date.parse(e.end) <= +start || Date.parse(e.start) >= +start + 1800000,
          )
      ) {
        return (
          localDate(start) + "T" + String(start.getHours()).padStart(2, "0") + ":" + (half % 2 ? "30" : "00")
        );
      }
    }
  }
  return "";
}
