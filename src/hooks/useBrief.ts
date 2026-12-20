import { useReminders } from "./useReminders";
import { usePersonal } from "./usePersonal";
import { useEffect, useRef, useState } from "react";
import { commands, type VaultChanged } from "../lib/commands";
import { capabilities } from "../lib/host";
import { listen } from "../lib/transport";
import { day, refreshHidden, defaults, reviewEnd, schedule, type Brief } from "../lib/brief";

// Mounted for the lifetime of the vault, including while editing. Run one
// query at a time and fold edits arriving during a scan into one trailing run.
export function useBrief(vault: string, home: boolean) {
  const key = JSON.stringify(["cortex.brief.v1", vault, capabilities().login]);
  const {
    value: prefs,
    write: update,
    latest,
    ready: hydrated,
    warning,
    confirmed,
  } = usePersonal(vault, "brief", key, defaults);
  const [brief, setBrief] = useState<Brief>();
  const [weekly, setWeekly] = useState<Brief>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const [ready, setReady] = useState(false);
  const trigger = useRef<() => void>(() => {});
  const active = hydrated && prefs.enabled && !prefs.paused;
  useEffect(() => {
    if (!active) {
      setBrief(undefined);
      setWeekly(undefined);
      setBusy(false);
      return;
    }
    let stopped = false,
      running = false,
      again = false;
    let timer: number | undefined,
      current = "";
    async function run() {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      const version = generation.current;
      running = true;
      setBusy(true);
      try {
        const p = latest.current;
        const plan = schedule(new Date(), p);
        const today = await commands.readBrief(vault, plan.today);
        if (stopped || version !== generation.current) return;
        const scheduled = plan.weekly ?? (p.lastWeekly !== p.reviewed ? p.lastWeekly : undefined);
        const reviewDate = scheduled && reviewEnd(scheduled);
        const review =
          reviewDate && reviewDate !== today.date ? await commands.readBrief(vault, reviewDate) : today;
        if (stopped || version !== generation.current) return;
        current = plan.today;
        setReady(home);
        setBrief(today);
        setWeekly(review);
        setError("");
        update((prev) => ({
          ...prev,
          hidden: refreshHidden(prev.hidden, today.date),
          lastRun: new Date().toISOString(),
          lastMorning: plan.morning ? plan.today : prev.lastMorning,
          lastWeekly: plan.weekly ?? prev.lastWeekly ?? plan.latest,
          reviewed: !prev.lastWeekly && !plan.weekly ? plan.latest : prev.reviewed,
        }));
      } catch (e) {
        if (!stopped) {
          setError(String(e));
          setBrief(undefined);
          setWeekly(undefined);
        }
      } finally {
        running = false;
        if (!stopped) {
          setBusy(false);
          if (again) {
            again = false;
            refresh();
          }
        }
      }
    }
    function refresh() {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 450);
    }
    function tick() {
      const plan = schedule(new Date(), latest.current);
      if (plan.today !== current) {
        setBrief(undefined);
        setWeekly(undefined);
      }
      if (plan.today !== current || plan.morning || plan.weekly) refresh();
    }
    trigger.current = () => {
      window.clearTimeout(timer);
      void run();
    };
    const interval = window.setInterval(tick, 30_000);
    const onChange = () => {
      generation.current++;
      setBrief(undefined);
      setWeekly(undefined);
      refresh();
    };
    const external = listen<VaultChanged>("vault://changed", ({ payload }) => {
      if (payload.config || payload.notes.length || payload.removed.length || payload.dirs) {
        if (payload.config) {
          setBrief(undefined);
          setWeekly(undefined);
        }
        onChange();
      }
    });
    const internal = listen("brief://changed", onChange);
    window.addEventListener("focus", tick);
    window.addEventListener("cortex:data-changed", onChange);
    setReady(false);
    if (home) trigger.current();
    else tick();
    return () => {
      stopped = true;
      generation.current++;
      trigger.current = () => {};
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.removeEventListener("focus", tick);
      window.removeEventListener("cortex:data-changed", onChange);
      void external.then((off) => off());
      void internal.then((off) => off());
    };
  }, [vault, key, active, home, prefs.morning, prefs.weekday, prefs.lastWeekly, prefs.reviewed, update]);

  const refresh = () => trigger.current();
  async function save(date: string) {
    return commands.saveWeeklySummary(vault, date);
  }
  async function verify(id: string, date = day(new Date())) {
    const version = generation.current;
    const fresh = await commands.readBrief(vault, date);
    if (version !== generation.current) return undefined;
    if (date === day(new Date())) setBrief(fresh);
    return [
      ...fresh.queue,
      ...(fresh.unknown ?? []),
      ...(fresh.upcoming ?? []),
      ...fresh.remaining,
      ...fresh.followups,
      ...fresh.captures,
      ...fresh.completed,
    ].find((i) => i.id === id);
  }
  const [decisionKey, setDecisionKey] = useState<string>();
  const reminders = useReminders(key, hydrated ? brief : undefined, prefs, refresh, vault, decisionKey);
  return {
    setDecisionKey,
    arrivalKey: key + ".arrivals",
    reminders,
    prefs,
    confirmed,
    update,
    brief: home && ready ? brief : undefined,
    weekly: home && ready ? weekly : undefined,
    refresh,
    save,
    verify,
    error: error || warning,
    busy,
  };
}
