import type { BriefItem } from "./brief.ts";

export type FinishRequest = { vault: string } & (
  | { date: string; id: string; revision: string; checkpoint?: boolean }
  | { undo: string; checkpointRevision?: string }
);
export type FinishReceipt = { tip: string; title: string; paths: string[] };
export type UndoEntry = { tip: string; at: number };
export function canFinish(host: { served: boolean; authenticated: boolean; login: string | null }) {
  return !host.served || (host.authenticated && !!host.login);
}

// No task text or paths in the saved undo list. The host checks ownership,
// current scope, revision and overlapping edits even after a restart.
export function undoEntries(raw: string | null): UndoEntry[] {
  try {
    const saved = JSON.parse(raw ?? "[]");
    if (Array.isArray(saved))
      return saved
        .filter(
          (e) =>
            typeof e?.tip === "string" &&
            /^[0-9a-f]{40}$/.test(e.tip) &&
            Number.isSafeInteger(e.at) &&
            e.at > 0,
        )
        .slice(0, 20);
  } catch {
    /* A damaged shortcut must never trigger a write. */
  }
  return [];
}

export async function finishOne(
  vault: string,
  item: BriefItem,
  date: string,
  send: (job: FinishRequest) => Promise<FinishReceipt>,
  confirm: (message: string) => Promise<boolean>,
  ready: () => boolean,
) {
  if (!item.actionable || !item.revision || !ready())
    throw new Error("Wait for pending edits to save and refresh Today.");
  const job = { vault, date, id: item.id, revision: item.revision };
  try {
    return await send(job);
  } catch (e) {
    if (!(e instanceof Error ? e.message : String(e)).startsWith("Checkpoint required:") || !ready()) throw e;
    if (
      !(await confirm(
        "Commit all saved edits in this note under your name, including edits from others, then mark the task done? Undo will reverse the completion only.\n\n" +
          item.path,
      ))
    )
      return;
    if (!ready()) throw new Error("The view or day changed. Return to Today and try again.");
    return send({ ...job, checkpoint: true });
  }
}

// A task row may also contain a checklist. A title alone cannot identify
// which occurrence was shown, even if only one open checkbox remains.
export function matchLoop(items: BriefItem[], path: string, title: string, revision?: string) {
  if (!revision) return;
  const matches = items.filter((i) => i.path === path && i.title === title && i.revision === revision);
  if (matches.length === 1) return matches[0];
}

export async function undoOne(
  vault: string,
  undo: string,
  send: (job: FinishRequest) => Promise<FinishReceipt>,
  confirm: (message: string) => Promise<boolean>,
  ready: () => boolean,
) {
  if (!ready()) throw new Error("Return to Home and let pending edits save.");
  try {
    return await send({ vault, undo });
  } catch (e) {
    const match = /^Checkpoint required: ([a-f0-9]{64}) (.+)$/.exec(
      e instanceof Error ? e.message : String(e),
    );
    if (!match || !ready()) throw e;
    if (
      !(await confirm(
        "Undo needs a clean journal. Commit all saved edits in this note under your name, including edits from others? Only the completion will be reversed.\n\n" +
          match[2],
      ))
    )
      return;
    if (!ready()) throw new Error("Return to Home and try again.");
    return send({ vault, undo, checkpointRevision: match[1] });
  }
}
