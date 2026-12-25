import { useEffect, useRef, useState } from "react";
import { commands } from "../lib/commands";
import { day, type BriefItem } from "../lib/brief";
import { canFinish, finishOne, undoOne, undoEntries, type UndoEntry } from "../lib/finish";
import { confirmAction } from "../lib/confirmAction";
import { capabilities } from "../lib/host";

export function useFinish(vault: string, home: boolean, after: () => Promise<unknown>) {
  const key = JSON.stringify(["cortex.done.v1", vault, capabilities().login]);
  const available = canFinish(capabilities());
  const read = () => {
    try {
      return undoEntries(localStorage.getItem(key));
    } catch {
      return [];
    }
  };
  const [stack, setStack] = useState(read);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const active = useRef(false);
  // The reason the last run returned false, for a caller that cannot wait for a render.
  const failure = useRef("");
  const ready = useRef(home);
  ready.current = home;
  useEffect(() => {
    ready.current = home;
    const update = (e: StorageEvent) => {
      if (e.key === key || !e.key) {
        setStack(read());
        setMessage("");
      }
    };
    window.addEventListener("storage", update);
    return () => {
      ready.current = false;
      window.removeEventListener("storage", update);
    };
  }, [key, home]);
  function remember(entries: UndoEntry[]) {
    setStack(entries);
    try {
      localStorage.setItem(key, JSON.stringify(entries));
    } catch {
      setError("Undo is available only in this window. Device storage is full.");
    }
  }
  // `anywhere`: a spoken command may finish a task while another page is
  // showing. The caller has then checked that the task's note is not open in
  // an editor, which is what Home's readiness stands for.
  // `confirm`: how to ask before saving a version of the note. A spoken command asks aloud instead of with the dialog.
  async function run(
    item?: BriefItem,
    selected?: UndoEntry,
    anywhere = false,
    confirm: (message: string) => Promise<boolean> = confirmAction,
  ): Promise<false | UndoEntry> {
    // Every refusal leaves its own reason: a caller that reads `failure()`
    // (voice) must never report the reason of an earlier attempt.
    if (active.current || !available) {
      failure.current = active.current ? "Another task is still being completed. Try again in a moment." : "Completing tasks is not available here.";
      return false;
    }
    const settled = () => anywhere || ready.current;
    if (!settled()) {
      failure.current = "Close the side editor and let pending edits save first.";
      setError(failure.current);
      return false;
    }
    // Read fresh: a caller holding an older render (a spoken undo) must not
    // write a stale list back over newer entries.
    const previous = selected ?? read()[0];
    if (!item && !previous) {
      failure.current = "";
      return false;
    }
    const date = day(new Date());
    active.current = true;
    setBusy(item?.id ?? "undo");
    failure.current = "";
    setError("");
    setMessage("");
    try {
      const receipt = item
        ? await finishOne(
            vault,
            item,
            date,
            commands.finishCommitment,
            confirm,
            () => settled() && day(new Date()) === date,
          )
        : await undoOne(vault, previous.tip, commands.finishCommitment, confirm, settled);
      if (!receipt) return false;
      const entries = read().filter((e) => e.tip !== receipt.tip && (item || e.tip !== previous.tip));
      const entry = { tip: receipt.tip, at: Date.now() };
      if (item) entries.unshift(entry);
      remember(entries.slice(0, 20));
      setMessage(item ? "Marked done." : "Completion undone.");
      try {
        await after();
      } catch {
        setError("Saved. Refresh Home to see current tasks.");
      }
      return entry;
    } catch (e) {
      if (!item && /Already reversed|Only a task you completed here can be undone/.test(String(e)))
        remember(read().filter((e) => e.tip !== previous.tip));
      failure.current = String(e);
      setError(String(e));
      return false;
    } finally {
      active.current = false;
      setBusy("");
    }
  }
  return {
    available,
    busy,
    error,
    message,
    last: stack[0],
    run,
    failure: () => failure.current,
    forget: () => {
      remember(stack.slice(1));
      setMessage("");
      setError("");
    },
    clear: () => {
      setMessage("");
      setError("");
    },
  };
}
