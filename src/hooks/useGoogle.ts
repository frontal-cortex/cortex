import { useCallback, useEffect, useRef, useState } from "react";
import { isDesktop, invoke } from "../lib/transport";
import type { Account } from "../lib/google";
type View = { paused: boolean; accounts: Account[] };
type Job = { kind: string; [key: string]: unknown };
export type Google = ReturnType<typeof useGoogle>;
export function useGoogle(vault: string) {
  const [view, setView] = useState<View>({ accounts: [], paused: false });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const active = useRef(false);
  const background = useRef<Promise<void> | null>(null);
  const epoch = useRef(0);
  const waiting = useRef(false);
  const edits = useRef(new Map<string, { message: string; text: string }>()).current;
  const retry = useRef(false);
  const retried = useRef(false);
  const due = useRef(new Map<string, number>());
  const call = useCallback(
    async (job: Job, account?: string) => {
      if (!isDesktop()) return false;
      const send = (job: Job) => invoke<View>("google_assistant", { vault, account: account ?? null, job });
      if (job.kind === "pause") {
        epoch.current++;
        try {
          await send(job);
          setView((v) => ({ ...v, paused: true }));
          return true;
        } catch (e) {
          setError(String(e));
          return false;
        }
      }
      // One foreground operation can wait behind a sync batch. Pause or a
      // vault switch invalidates it. The backend rechecks message IDs on use.
      if (background.current && !waiting.current && job.kind !== "sync" && job.kind !== "status") {
        const current = epoch.current;
        waiting.current = true;
        setBusy("finishing sync before " + job.kind);
        await background.current;
        waiting.current = false;
        if (current !== epoch.current) return false;
      }
      if (active.current) {
        if (job.kind === "status") return false;
        setError("A Google operation is running. Please retry when it finishes.");
        return false;
      }
      const started = epoch.current;
      active.current = true;
      let done: (() => void) | undefined;
      if (job.kind === "sync")
        background.current = new Promise((resolve) => {
          done = resolve;
        });
      setBusy(job.kind);
      if (job.kind !== "sync") setError("");
      try {
        const next = await send(job);
        if (job.kind === "sync" && account) {
          const a = next.accounts.find((x) => x.id === account);
          due.current.set(account, Date.now() + (a?.progress && a.grant.mail && !a.warning ? 4000 : 300000));
        }
        if (["connect", "consent", "resume", "filter", "rescan"].includes(job.kind)) due.current.clear();
        retry.current = false;
        retried.current = false;
        if (job.kind === "disconnect" || job.kind === "filter" || job.kind === "recover_cache") {
          for (const k of edits.keys()) if (!account || k.startsWith(account + "/")) edits.delete(k);
        }
        // A late response can predate a concurrent successful Pause.
        if (started === epoch.current) setView(next);
        return true;
      } catch (e) {
        if (job.kind === "status") retry.current = true;
        if (account) due.current.set(account, Date.now() + 300000);
        setError((view.accounts.find((a) => a.id === account)?.email || "Google") + " · " + String(e));
        if (job.kind !== "status")
          try {
            const fresh = await send({ kind: "status" });
            for (const k of edits.keys())
              if (!fresh.accounts.some((x) => k.startsWith(x.id + "/"))) edits.delete(k);
            if (started === epoch.current) setView(fresh);
          } catch {}
        return false;
      } finally {
        active.current = false;
        background.current = null;
        done?.();
        setBusy("");
      }
    },
    [vault, view.accounts],
  );
  const latest = useRef(call);
  latest.current = call;
  useEffect(() => {
    void latest.current({ kind: "status" });
    const retryTimer = setInterval(() => {
      if (retry.current && !retried.current && !active.current) {
        retried.current = true;
        void latest.current({ kind: "status" });
      }
    }, 60000);
    return () => {
      epoch.current++;
      clearInterval(retryTimer);
    };
  }, [vault]);
  useEffect(() => {
    if (!isDesktop() || view.paused || !view.accounts.length) return;
    const timer = setInterval(() => {
      if (active.current) return;
      const a = view.accounts.find((a) => (due.current.get(a.id) ?? 0) <= Date.now());
      if (a) void latest.current({ kind: "sync" }, a.id);
    }, 1500);
    return () => clearInterval(timer);
  }, [view]);
  return { ...view, busy, call, error, edits };
}
