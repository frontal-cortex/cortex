export type TrustKind = "done" | "snooze" | "focus" | "task" | "open";
export type Policy = "always-ask" | "earned" | "act";
type Count = { ok: number; streak: number; undone: number };
export interface Ledger {
  v: 1;
  kinds: Partial<Record<TrustKind, Count>>;
}

export const emptyLedger: Ledger = { v: 1, kinds: {} };
export const TRUST_AFTER = 3;
/** A near-exact name. */
export const SURE = 0.9;
/** The parser's bar for one task clearly being the one meant (its WINNER). */
export const CLEAR = 0.75;
const KINDS: TrustKind[] = ["done", "snooze", "focus", "task", "open"];
const LIMIT = 9999;

// A damaged entry is dropped on its own: that kind simply starts asking again.
export function parseLedger(raw: string | null): Ledger {
  try {
    const saved = JSON.parse(raw ?? "null");
    if (saved?.v !== 1 || !saved.kinds || typeof saved.kinds !== "object") return emptyLedger;
    const kinds: Ledger["kinds"] = {};
    const valid = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
    for (const kind of KINDS) {
      const c = saved.kinds[kind];
      if (!c || ![c.ok, c.streak, c.undone].every(valid)) continue;
      const ok = Math.min(LIMIT, c.ok);
      // A streak longer than its own history was not earned.
      kinds[kind] = { ok, streak: Math.min(ok, c.streak), undone: Math.min(LIMIT, c.undone) };
    }
    return { v: 1, kinds };
  } catch {
    return emptyLedger;
  }
}

export function trusted(ledger: Ledger, kind: TrustKind): boolean {
  return (ledger.kinds[kind]?.streak ?? 0) >= TRUST_AFTER;
}

export function needsConfirm(
  ledger: Ledger,
  kind: TrustKind,
  confidence: number,
  policy: Policy,
): boolean {
  // Written so that NaN asks. Below CLEAR the match is a guess, whatever the setting.
  if (policy === "always-ask" || !(confidence >= CLEAR)) return true;
  // A new task has Undo; nothing existing is touched.
  if (kind === "task") return false;
  // Opening changes nothing, but the wrong note is a nuisance: only a near-exact name opens unasked.
  if (kind === "open") return !(confidence >= SURE);
  // A clear winner among the open tasks: act if told to, or once this kind has earned it.
  return policy !== "act" && !trusted(ledger, kind);
}

export function record(
  ledger: Ledger,
  kind: TrustKind,
  outcome: "confirmed" | "acted" | "undone" | "rejected",
): Ledger {
  const { ok, streak, undone } = ledger.kinds[kind] ?? { ok: 0, streak: 0, undone: 0 };
  const up = (n: number) => Math.min(LIMIT, n + 1);
  const next =
    outcome === "confirmed" || outcome === "acted"
      ? { ok: up(ok), streak: up(streak), undone }
      : { ok, streak: 0, undone: up(undone) };
  return { v: 1, kinds: { ...ledger.kinds, [kind]: next } };
}
