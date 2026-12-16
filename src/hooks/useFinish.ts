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
  async function run(item?: BriefItem, selected?: UndoEntry) {
    if (active.current || !available) return false;
    if (!ready.current) {
      setError("Close the side editor and let pending edits save first.");
      return false;
    }
    const previous = selected ?? stack[0];
    if (!item && !previous) return false;
    const date = day(new Date());
    active.current = true;
    setBusy(item?.id ?? "undo");
    setError("");
    setMessage("");
    try {
      const receipt = item
        ? await finishOne(
            vault,
            item,
            date,
            commands.finishCommitment,
            confirmAction,
            () => ready.current && day(new Date()) === date,
          )
        : await undoOne(vault, previous.tip, commands.finishCommitment, confirmAction, () => ready.current);
      if (!receipt) return false;
      const entries = stack.filter((e) => e.tip !== receipt.tip && (item || e.tip !== previous.tip));
      if (item) entries.unshift({ tip: receipt.tip, at: Date.now() });
      remember(entries.slice(0, 20));
      setMessage(item ? "Marked done." : "Completion undone.");
      try {
        await after();
      } catch {
        setError("Saved. Refresh Home to see current tasks.");
      }
      return true;
    } catch (e) {
      if (!item && /Already reversed|Only a task you completed here can be undone/.test(String(e)))
        remember(stack.filter((e) => e.tip !== previous.tip));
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
