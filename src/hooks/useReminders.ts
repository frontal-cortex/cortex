import { useEffect, useRef, useState } from "react";
import { invoke } from "../lib/transport";
import { capabilities } from "../lib/host";
import {
  day,
  noReminders,
  remindersDue,
  reminderKey,
  reminderTime,
  type Brief,
  type Preferences,
  type ReminderSettings,
} from "../lib/brief";

async function allowed(ask: boolean) {
  if (capabilities().served) {
    if (!("Notification" in window)) return false;
    return (ask ? await Notification.requestPermission() : Notification.permission) === "granted";
  }
  const native = await import("@tauri-apps/plugin-notification");
  return (await native.isPermissionGranted()) || (ask && (await native.requestPermission()) === "granted");
}

interface Background {
  settings?: Omit<ReminderSettings, "enabled">;
  sent?: Record<string, string>;
  warning?: string;
}

function saved(localKey: string): ReminderSettings {
  try {
    const v = JSON.parse(localStorage.getItem(localKey) ?? "null");
    if (
      v?.enabled === true &&
      [0, 1, 2].includes(v.lead) &&
      [v.start, v.end].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))
    )
      return v;
  } catch {
    /* disabled */
  }
  return noReminders;
}

// The Linux timer takes over all delivery, including while the window is
// open. Hand the sent ledger across on each transition between senders.
export function useReminders(
  key: string,
  brief: Brief | undefined,
  prefs: Preferences,
  refresh: () => void,
  vault: string,
  decisionKey?: string,
) {
  const localKey = key + ".notifications";
  const [settings, set] = useState(() => saved(localKey));
  function localSent(): Record<string, string> {
    try {
      return JSON.parse(localStorage.getItem(localKey + ".sent") ?? "{}") ?? {};
    } catch {
      return {};
    }
  }
  const [ledger, setLedger] = useState(localSent);
  const [warning, warn] = useState("");
  const [background, setBackground] = useState(false);
  const [supported, setSupported] = useState(false);
  const [loaded, setLoaded] = useState("");
  const [saving, setSaving] = useState(false);
  const changing = useRef(false);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const busy = saving || loaded !== localKey;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const status = capabilities().served
        ? null
        : await invoke<Background | null>("background_reminders", { vault, update: null });
      if (cancelled) return;
      setLedger(status?.settings ? (status.sent ?? {}) : localSent());
      setSupported(!!status);
      setBackground(!!status?.settings);
      set(status?.settings ? { ...status.settings, enabled: true } : saved(localKey));
      warn(status?.warning ?? "");
      setLoaded(localKey);
    }
    void load().catch((e) => {
      if (!cancelled) warn("Could not check local reminders. " + String(e));
    });
    return () => {
      cancelled = true;
    };
  }, [localKey, vault]);

  useEffect(() => {
    if (!background || busy) return;
    let cancelled = false;
    const check = async () => {
      try {
        const status = await invoke<Background>("background_reminders", { vault, update: null });
        if (cancelled || changing.current) return;
        setLedger(status.sent ?? {});
        if (!status.settings) {
          setBackground(false);
          set(saved(localKey));
        }
        warn(status.warning ?? "");
      } catch {
        if (!cancelled) warn("Could not verify the background reminder service.");
      }
    };
    const timer = window.setInterval(check, 300000);
    window.addEventListener("focus", check);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [background, busy, vault, localKey]);
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if ((e.key === localKey + ".sent" || e.key === null) && !background) setLedger(localSent());
      if ((e.key === localKey || e.key === null) && !background) set(saved(localKey));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [localKey, background]);
  const change = async (patch: Partial<ReminderSettings>, afterClose = background) => {
    if (busy || changing.current) return;
    changing.current = true;
    setSaving(true);
    try {
      const next = { ...settings, ...patch };
      if (patch.enabled && !(await allowed(true)))
        throw new Error("Allow notifications on this device to receive reminders.");
      let status: Background | undefined;
      if (afterClose || background) {
        const enabled = next.enabled && afterClose;
        const sent =
          enabled && !background ? JSON.parse(localStorage.getItem(localKey + ".sent") ?? "{}") : {};
        status = await invoke<Background>("background_reminders", {
          vault,
          update: { enabled, settings: next, sent },
        });
        setLedger(status.sent ?? {});
        setBackground(!!status.settings);
        if (!enabled && status.sent) localStorage.setItem(localKey + ".sent", JSON.stringify(status.sent));
      }
      localStorage.setItem(localKey, JSON.stringify(next));
      set(next);
      warn(status?.warning ?? "");
      if (patch.enabled) refreshRef.current();
    } catch (e) {
      warn(String(e));
    } finally {
      changing.current = false;
      setSaving(false);
    }
  };
  useEffect(() => {
    if (busy || background || !settings.enabled || !prefs.enabled || prefs.paused) return;
    let cancelled = false;
    const deliver = async () => {
      if (!brief || cancelled) return;
      try {
        const now = new Date();
        const sent = localSent();
        const due = remindersDue(brief, prefs, settings, now, sent);
        const review =
          decisionKey &&
          !sent[decisionKey] &&
          !sent["review-day:" + brief.date] &&
          reminderTime(prefs, settings, now, brief.date);
        if (!due.length && !review) return;
        if (!(await allowed(false)))
          throw new Error("Notifications are unavailable. Check system permission.");
        const native = capabilities().served ? null : await import("@tauri-apps/plugin-notification");
        const registration =
          !native && "serviceWorker" in navigator
            ? await navigator.serviceWorker.getRegistration()
            : undefined;
        const latest = saved(localKey);
        if (
          cancelled ||
          changing.current ||
          !latest.enabled ||
          latest.lead !== settings.lead ||
          latest.start !== settings.start ||
          latest.end !== settings.end
        )
          return;
        const count = due.length + (review ? 1 : 0);
        const title = "Cortex",
          body = count === 1 ? "One item needs review." : count + " items need review.";
        if (native) native.sendNotification({ title, body });
        else if (registration?.active && registration.showNotification)
          await registration.showNotification(title, { body, tag: "cortex-due" });
        else new Notification(title, { body, tag: "cortex-due" });
        if (review && decisionKey) {
          sent[decisionKey] = brief.date;
          sent["review-day:" + brief.date] = brief.date;
        }
        for (const i of due) sent[reminderKey(i, prefs, brief.date)] = brief.date;
        for (const id of Object.keys(sent)) if (sent[id] < day(now, -7)) delete sent[id];
        localStorage.setItem(localKey + ".sent", JSON.stringify(sent));
        setLedger(sent);
        warn("");
      } catch (e) {
        if (!cancelled) warn(String(e));
      }
    };
    const run = () => (navigator.locks?.request ? navigator.locks.request(localKey, deliver) : deliver());
    void run();
    const timer = window.setInterval(() => void run(), 30000);
    window.addEventListener("focus", refreshRef.current);
    const onFocus = refreshRef.current;
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [brief, prefs, settings, localKey, busy, background, decisionKey]);
  return {
    ledger,
    available: !capabilities().served || ("Notification" in window && window.isSecureContext),
    settings,
    change,
    warning,
    background,
    supported,
    busy,
  };
}
