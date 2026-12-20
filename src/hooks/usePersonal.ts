import { useCallback, useEffect, useRef, useState } from "react";
import { capabilities } from "../lib/host";
import { commands } from "../lib/commands";
import { parsePreferences } from "../lib/brief";
import { listen } from "../lib/transport";

// Only decisions travel between clients. Access modes and provider choices
// must never be enabled by a preference change from a second device.
function portable(value: object) {
  const x = { ...value } as Record<string, unknown>;
  for (const key of ["mode", "model", "neural", "provider"]) delete x[key];
  return x;
}

export function usePersonal<T extends object>(
  vault: string,
  section: "organizer" | "brief",
  key: string,
  defaults: () => T,
) {
  const shared = !capabilities().served || !!capabilities().login;
  const decode = useCallback(
    (raw: string | null): T => {
      if (section === "brief") return parsePreferences(raw) as unknown as T;
      try {
        const data = { ...defaults(), ...JSON.parse(raw ?? "{}") };
        if (
          !Array.isArray(data.paused) ||
          !data.paused.every((v: unknown) => typeof v === "string") ||
          !["hidden", "context", "feedback", "filed", "decisions", "learning"].every(
            (k) => data[k] && typeof data[k] === "object" && !Array.isArray(data[k]),
          ) ||
          typeof data.model !== "string" ||
          !["off", "observe", "suggest", "propose", "automatic", "autonomous"].includes(data.mode)
        )
          return defaults();
        if (!Number.isInteger(data.interval) || data.interval < 1 || data.interval > 365) data.interval = 14;
        if (!["codex", "claude", "local", "remote"].includes(data.provider)) delete data.provider;
        return data;
      } catch {
        return defaults();
      }
    },
    [defaults, section],
  );
  const [value, setValue] = useState<T>(() => {
    try {
      return decode(localStorage.getItem(key));
    } catch {
      return defaults();
    }
  });
  const prefix = key + ".mutation/";
  const counter = useRef(0);
  const latest = useRef(value);
  const [confirmed, setConfirmed] = useState(value);
  const [ready, setReady] = useState(!shared);
  const [warning, setWarning] = useState("");
  const refresh = useRef(() => {});
  const write = useCallback(
    (fn: (v: T) => T) => {
      const previous = latest.current;
      const next = fn(previous);
      try {
        if (shared && JSON.stringify(portable(next)) !== JSON.stringify(portable(previous))) {
          const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          const ticket = prefix + Date.now() + "-" + String(counter.current++).padStart(8, "0") + "-" + id;
          localStorage.setItem(
            ticket,
            JSON.stringify({ id, before: portable(previous), after: portable(next) }),
          );
        }
        localStorage.setItem(key, JSON.stringify(next));
        latest.current = next;
        setValue(next);
        if (shared) refresh.current();
        else setConfirmed(next);
      } catch {
        setWarning("Could not save your preferences on this device.");
      }
    },
    [key, shared, prefix],
  );
  useEffect(() => {
    let stopped = false,
      running = false,
      again = false;
    const pull = async () => {
      if (!shared || stopped) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const tickets = Object.keys(localStorage)
          .filter((k) => k.startsWith(prefix))
          .sort();
        let remote: Record<string, unknown> | undefined;
        let invalid = false;
        for (const ticket of tickets) {
          const raw = localStorage.getItem(ticket);
          if (!raw) continue;
          try {
            const entry = JSON.parse(raw);
            if (!entry || !/^[0-9a-f]{32}$/.test(entry.id) || !entry.after || !entry.before)
              throw new SyntaxError();
            remote = await commands.syncPersonal(vault, section, entry.before, entry.after, entry.id);
          } catch (e) {
            if (!(e instanceof SyntaxError) && !String(e).includes("Invalid personal preferences")) throw e;
            localStorage.setItem(key + ".invalid", raw);
            invalid = true;
          }
          localStorage.removeItem(ticket);
          if (stopped) return;
        }
        remote ??= await commands.syncPersonal(vault, section, null, portable(latest.current));
        if (stopped) return;
        const current = latest.current as T & {
          mode?: string;
          model?: string;
          neural?: boolean;
          provider?: string;
        };
        const merged = decode(
          JSON.stringify({
            ...defaults(),
            ...remote,
            ...(section === "organizer"
              ? {
                  mode: current.mode,
                  model: current.model,
                  neural: current.neural,
                  provider: current.provider,
                }
              : {}),
          }),
        );
        setConfirmed(merged);
        if (!Object.keys(localStorage).some((k) => k.startsWith(prefix))) {
          localStorage.setItem(key, JSON.stringify(merged));
          latest.current = merged;
          if (JSON.stringify(current) !== JSON.stringify(merged)) setValue(merged);
        } else again = true;
        setWarning(invalid ? "An invalid preference change was skipped. Check your settings." : "");
      } catch {
        if (!stopped) setWarning("Using local preferences. Sync will retry on reconnect.");
      } finally {
        running = false;
        if (!stopped) {
          setReady(true);
          if (again) {
            again = false;
            void pull();
          }
        }
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return;
      try {
        const local = decode(localStorage.getItem(key));
        latest.current = local;
        setValue(local);
        if (!shared) setConfirmed(local);
      } catch {
        setWarning("Invalid local preferences.");
      }
      if (shared) void pull();
    };
    window.addEventListener("storage", storage);
    refresh.current = pull;
    const off = shared ? listen("personal://changed", pull) : undefined;
    const timer = shared ? window.setInterval(pull, 60000) : undefined;
    window.addEventListener("online", pull);
    window.addEventListener("focus", pull);
    void pull();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      void off?.then((unlisten) => unlisten());
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", pull);
      window.removeEventListener("online", pull);
    };
  }, [key, section, vault, shared, defaults, decode, prefix]);
  return { value, latest, write, ready, warning, confirmed: warning ? value : confirmed };
}
