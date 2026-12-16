import { dailyReview } from "../lib/decisions";
import { useFinish } from "./useFinish";
import { confirmAction } from "../lib/confirmAction";
import { usePersonal } from "./usePersonal";
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { capabilities } from "../lib/host";
import { commands, type VaultChanged } from "../lib/commands";
import { listen } from "../lib/transport";

import {
  automatic,
  blankProfile,
  eligible,
  query,
  rank,
  type Mode,
  type Action,
  type Finding,
  type Inbox,
  type Profile,
  type Receipt,
  type Report,
} from "../lib/organize";
import * as learning from "../lib/learning";
import { day, commitments } from "../lib/brief";
import type { useBrief } from "./useBrief";

export function useOrganizer(
  vault: string,
  home: boolean,
  refresh: () => Promise<void>,
  status: () => Promise<void>,
  daily: ReturnType<typeof useBrief>,
) {
  const key = JSON.stringify(["cortex.organizer.v1", vault, capabilities().login]);
  const {
    value: profile,
    latest,
    write,
    ready: hydrated,
    warning,
  } = usePersonal(vault, "organizer", key, blankProfile);
  const [inbox, setInbox] = useState<Inbox>();
  const [offset, setOffset] = useState(0);
  const [report, setReport] = useState<Report>();
  const [connections, setConnections] = useState<Finding[]>([]);
  const [history, setHistory] = useState<Receipt[]>([]);
  const [proposal, setProposal] = useState<Receipt>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [digest, setDigest] = useState<string>("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);
  const [tab, setTab] = useState("Inbox");
  const [expanded, setExpanded] = useState(false);
  const generation = useRef(0);
  const pending = useRef(false);
  const postApply = useRef(new Map<string, () => void>());
  const settle = (branch: string, accepted: boolean) => {
    const callback = postApply.current.get(branch);
    postApply.current.delete(branch);
    if (accepted) callback?.();
    // Evidence was stored with the proposal, so this also works after a restart.
    write((p) => learning.settle(p, branch, accepted));
  };
  const epoch = useRef(0);

  const work = useMemo(() => (daily.brief ? commitments(daily.brief) : []), [daily.brief]);
  const finish = useFinish(vault, home && !busy, async () => {
    daily.refresh();
    reload();
    await Promise.all([refresh(), status()]);
  });
  const desktop = !capabilities().served;
  const enabled = hydrated && profile.mode !== "off";
  const reviewDay = day(new Date());
  const dueDecision = useMemo(
    () =>
      hydrated
        ? dailyReview(
            profile.decisions,
            enabled ? inbox?.sources : undefined,
            reviewDay,
            daily.prefs.folders,
            daily.reminders.ledger,
          )
        : undefined,
    [hydrated, profile.decisions, enabled, inbox, reviewDay, daily.prefs.folders, daily.reminders.ledger],
  );
  const decisionKey =
    dueDecision?.remind &&
    dueDecision.review! >= day(new Date(), -7) &&
    ![dueDecision.source, dueDecision.project].some(
      (path) => path && daily.prefs.folders.some((folder) => path.startsWith(folder)),
    )
      ? "review:" + dueDecision.id + ":" + dueDecision.review
      : undefined;
  useEffect(() => {
    daily.setDecisionKey(decisionKey);
  }, [daily.setDecisionKey, decisionKey]);
  function change(p: Profile) {
    write(() => p);
  }
  const patch = (p: Partial<Profile>) => write((old) => ({ ...old, ...p }));
  const read = useCallback(
    async <T>(job: object): Promise<T> => {
      const j = job as { kind: string; query?: object };
      if (desktop && profile.neural && (j.kind === "related" || j.kind === "connections")) {
        try {
          return await commands.organizeLocal<T>(vault, {
            kind: "neural",
            query: j.query,
            connections: j.kind === "connections",
          });
        } catch (e) {
          setNotice("Neural retrieval unavailable. Using offline matches. " + String(e));
        }
      }
      return commands.organizeRead<T>(vault, job);
    },
    [vault, desktop, profile.neural],
  );
  const local = useCallback(<T>(job: object) => commands.organizeLocal<T>(vault, job), [vault]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const current = () => latest.current;
  async function setMode(mode: Mode, reset = false) {
    if (pending.current) {
      setError("Finish the current operation before changing mode.");
      return false;
    }
    const seq = ++epoch.current;
    try {
      if (desktop) await local({ kind: "mode", mode });
      if (reset) {
        postApply.current.clear();
        localStorage.removeItem(key + ".auto");
        localStorage.removeItem(key + ".night");
      }
      if (seq !== epoch.current) return false;
      change(
        reset
          ? { ...blankProfile(), decisions: latest.current.decisions }
          : { ...latest.current, mode, neural: mode === "off" ? false : latest.current.neural },
      );
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  }
  function clear() {
    epoch.current++;
    generation.current++;
    setInbox(undefined);
    setReport(undefined);
    setConnections([]);
    setHistory([]);
    setProposal(undefined);
  }
  useEffect(() => {
    if (!enabled) {
      clear();
      return;
    }
    let timer: number | undefined;
    const queue = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, 800);
    };
    const outside = listen<VaultChanged>("vault://changed", ({ payload }) => {
      if (payload.config) {
        clear();
        reload();
      }
      if (payload.config || payload.removed.length || payload.notes.length || payload.dirs) queue();
    });
    const internal = listen("brief://changed", queue);
    return () => {
      epoch.current++;
      generation.current++;
      window.clearTimeout(timer);
      void outside.then((f) => f());
      void internal.then((f) => f());
    };
  }, [enabled, reload]);
  const trials = JSON.stringify(
    learning.learned(profile).trials.flatMap((t) => (t.state === "active" && t.thread ? [t.thread] : [])),
  );
  const activeOptions = JSON.stringify(query(profile));
  useEffect(() => {
    if (!enabled || !home) return;
    const id = ++generation.current;
    const timer = window.setTimeout(async () => {
      try {
        const page = await read<Inbox>({ kind: "inbox", offset });
        if (generation.current !== id) return;
        setInbox(page);
        const options = query(latest.current);
        const [maintenance, audit] = await Promise.all([
          read<Report>({ kind: "maintenance", query: { ...options, trials: JSON.parse(trials) } }),
          read<Receipt[]>({ kind: "history" }).catch(() => [] as Receipt[]),
        ]);
        if (generation.current !== id) return;
        setReport(maintenance);
        setHistory(audit);
        const tidied = learning.tidy(latest.current, audit, page.skipped ? undefined : page.sources);
        if (tidied !== latest.current) write(() => tidied);
        const checkpoint = desktop
          ? await local<{
              paths?: string[];
              summary?: { slot: string; changed: number; connections: number; findings: number };
            } | null>({ kind: "checkpoint" })
          : null;
        if (generation.current !== id) return;
        const summary = checkpoint?.summary;
        setDigest(
          summary
            ? `Last host pass · ${summary.slot} · ${summary.changed} changed sources · ${summary.connections} connections · ${summary.findings} findings`
            : "",
        );
        const links = await read<Finding[]>({
          kind: "connections",
          query: { ...options, changed: checkpoint?.paths ?? [] },
        });
        if (generation.current === id) setConnections(links);
      } catch (e) {
        if (generation.current === id) {
          clear();
          setError(String(e));
        }
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      generation.current++;
    };
  }, [enabled, home, version, offset, read, activeOptions, trials, desktop, local, latest, write]);

  async function perform<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      return await fn();
    } catch (e) {
      setError(String(e));
      return undefined;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const propose = async (actions: Action[], afterApply?: () => void, evidence: learning.Observation[] = []) =>
    perform(async () => {
      const seq = epoch.current;
      const job = { kind: "propose", actions };
      const r = await commands.organizeReview(vault, job).catch(async (error) => {
        if (
          !actions.length ||
          !actions.every((a) => ["complete", "reschedule", "remove-deadline"].includes(a.kind)) ||
          !String(error).includes("dirty, staged") ||
          seq !== epoch.current
        )
          throw error;
        const paths = [...new Set(actions.map((a) => a.source))];
        if (
          !(await confirmAction(
            "Review needs a clean Git copy. Commit all saved edits in these notes first? The task changes will still need approval.\n\n" +
              paths.join("\n"),
          ))
        )
          return undefined;
        if (seq !== epoch.current) return undefined;
        await commands.organizeReview(vault, { kind: "checkpoint", actions });
        await status();
        return commands.organizeReview(vault, job);
      });
      if (!r) return;
      if (evidence.length) write((p) => learning.record(p, r.tip, evidence));
      if (seq !== epoch.current) return;
      if (afterApply) postApply.current.set(r.branch, afterApply);
      setProposal(r);
      await status();
      return r;
    });
  const undo = async (tip: string) =>
    perform(async () => {
      const r = await commands.organizeReview(vault, { kind: "undo", tip });
      setProposal(r);
      await status();
    });
  const run = useCallback(async () => {
    if (!home || !automatic(latest.current)) throw new Error("Return Home and approve rules first.");
    const receipt = await local<Receipt | null>({ kind: "run" });
    if (receipt) {
      setNotice(`Organized ${receipt.paths.length} notes. Review or undo in History.`);
      await Promise.all([refresh(), status()]);
      reload();
    } else setNotice("No matching changes.");
    return true;
  }, [home, local, refresh, status, reload]);

  // The host serializes this with CLI and server checkpoints. Only the
  // desktop may start a pass that writes, and only while editors are closed.
  useEffect(() => {
    if (!enabled || !desktop || !home) return;
    let stopped = false,
      running = false;
    const tick = async () => {
      if (running || document.hidden || pending.current) return;
      running = true;
      try {
        const result = await local<{ ran: boolean; applied: boolean }>({ kind: "nightly", apply: false });
        if (stopped) return;
        if (!document.hidden && !pending.current && automatic(latest.current)) {
          const changes = await local<{ applied: boolean }>({ kind: "nightly", apply: true });
          result.applied = changes.applied;
        }
        if (stopped) return;
        if (result.applied) {
          await Promise.all([refresh(), status()]);
          setNotice("Approved rules ran. Review changes in History.");
        }
        if (result.applied || result.ran) reload();
      } catch (e) {
        if (!stopped) setError(String(e));
      } finally {
        running = false;
      }
    };
    const first = window.setTimeout(tick, 1800);
    const interval = window.setInterval(tick, 60000);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [desktop, enabled, home, local, profile.mode, refresh, status, reload]);

  // Hides this episode everywhere. Changed evidence gets a new id and can return.
  // Only lessLikeThis says anything about similar findings.
  const dismiss = (id: string, _kind?: string) => hide(id);
  const lessLikeThis = (f: Finding) =>
    write((p) => learning.lessLikeThis({ ...p, hidden: { ...p.hidden, [f.id]: "dismissed" } }, f));
  /** Record that a task was put off. Neutral for ranking, ignored unless pattern detection is on. */
  const deferred = (path: string, thread = "", tip = "") =>
    write((p) => learning.defer(p, path, new Date(), thread, tip));
  const snooze = (id: string, path = "") =>
    write((p) => learning.defer({ ...p, hidden: { ...p.hidden, [id]: day(new Date(), 1) } }, path));
  const hide = (id: string) => patch({ hidden: { ...latest.current.hidden, [id]: "dismissed" } });
  const sources = inbox?.sources;
  const projectOf = useMemo(() => learning.projects(sources ?? []), [sources]);
  const scoped = (f: Finding): Finding => ({ ...f, project: projectOf(f.source) });
  const findings = [...(report?.findings ?? []), ...connections]
    .map(scoped)
    .filter((i) => eligible(profile, i.id))
    .sort((a, b) => rank(b, profile) - rank(a, profile));
  return {
    vault,
    digest,
    daily,
    dueDecision,
    work,
    finish,
    settle,
    profile,
    epoch,
    current,
    setMode,
    change,
    patch,
    read,
    local,
    desktop,
    enabled,
    report,
    inbox,
    history,
    findings,
    proposal,
    setProposal,
    setTab,
    tab,
    expanded,
    setExpanded,
    error: error || warning,
    setError,
    busy,
    notice,
    setNotice,
    offset,
    setOffset,
    propose,
    undo,
    perform,
    run,
    reload,
    dismiss,
    lessLikeThis,
    deferred,
    snooze,
    scoped,
    write,
    hide,
    version,
  };
}
export type OrganizerModel = ReturnType<typeof useOrganizer>;
export const OrganizerContext = createContext<OrganizerModel | null>(null);
