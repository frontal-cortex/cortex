import { confirmAction } from "../../lib/confirmAction";
// Quick capture — jot a thought straight into today's daily note without
// leaving the current one. Opens on the quick-capture shortcut or the command palette. (A true global
// hotkey that fires while the app is unfocused would additionally need the
// tauri-plugin-global-shortcut plugin; this is the in-app core.)

import { useState, useRef, useEffect, KeyboardEvent } from "react";
import { Modal, ModalHeader, ModalFooter, modal } from "./Modal";
import { Kbd } from "./Kbd";
import { CheckIcon, SparkleIcon } from "./icons";
import styles from "./QuickCapture.module.css";

interface Props {
  onCapture: (text: string, folder: boolean, due?: string) => Promise<boolean>;
  inbox?: string | null;
  draftKey: string;
  onClose: () => void;
}

export function QuickCapture({ onCapture, onClose, inbox, draftKey }: Props) {
  const [text, setText] = useState(() => {
    try {
      return localStorage.getItem(draftKey) ?? "";
    } catch {
      return "";
    }
  });
  const [queued, setQueued] = useState<{ key: string; text: string; date: string; destination?: string }[]>(
    [],
  );
  useEffect(() => {
    const refresh = () => {
      try {
        const prefix = draftKey.slice(0, -".draft".length) + "/";
        const entries = Object.keys(localStorage).filter((k) => k.startsWith(prefix));
        setQueued(entries.map((key) => ({ ...JSON.parse(localStorage.getItem(key)!), key })));
      } catch {
        setError("Could not read the capture queue on this device.");
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [draftKey]);
  const [due, setDue] = useState(() => {
    try {
      return localStorage.getItem(draftKey + ".due") ?? "";
    } catch {
      return "";
    }
  });
  const [folder, setFolder] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    if (new TextEncoder().encode(trimmed).length > 65536) {
      setError("Captures can be up to 64 KB. Split this into smaller entries.");
      return;
    }
    if (due && /\r|\n|@(?:due|completed)\(/.test(trimmed)) {
      setError("Use a single line without date markers for a deadline.");
      return;
    }
    setBusy(true);
    try {
      const delivered = await onCapture(trimmed, folder, due || undefined);
      localStorage.removeItem(draftKey + ".due");
      if (localStorage.getItem(draftKey) === text) localStorage.removeItem(draftKey);
      if (!delivered) {
        setError(
          "Queued on this device. Cortex will retry when you leave the journal, reconnect or reopen the vault.",
        );
        setText("");
        setBusy(false);
        return;
      }
      setSaved(true);
      // Brief confirmation, then close (the user stays on their current note).
      setTimeout(onClose, 750);
    } catch {
      setError("Could not save your capture. Copy the text before closing.");
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
    // Enter submits; Shift+Enter inserts a newline.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const today = new Date().toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  return (
    <Modal label="Quick capture" onClose={onClose} width={520} layer={200}>
      <ModalHeader
        icon={<SparkleIcon size={15} />}
        title="Quick capture"
        meta={folder ? (inbox ?? undefined) : `to today's note · ${today}`}
        onClose={onClose}
      />
      {saved ? (
        <div className={styles.saved}>
          <CheckIcon size={15} /> {due ? "Deadline saved in journal" : "Captured"}
        </div>
      ) : (
        <>
          <div className={styles.body}>
            {error && <p role="status">{error}</p>}
            {!!queued.length && (
              <details>
                <summary>{queued.length} queued on this device</summary>
                {queued.map((item) => (
                  <div key={item.key}>
                    <p>
                      {item.date} · {item.destination ?? "Journal"}
                    </p>
                    <textarea readOnly value={item.text} aria-label="Queued text" />
                    <button
                      onClick={async () => {
                        if (!(await confirmAction("Remove this local retry? Copy any unsaved text first.")))
                          return;
                        localStorage.removeItem(item.key);
                        setQueued((rows) => rows.filter((row) => row.key !== item.key));
                      }}
                    >
                      Remove retry
                    </button>
                  </div>
                ))}
              </details>
            )}
            {inbox && !due && (
              <label>
                <input type="checkbox" checked={folder} onChange={(e) => setFolder(e.target.checked)} /> Save
                as a note in {inbox}
              </label>
            )}
            <textarea
              ref={ref}
              className={styles.input}
              value={text}
              placeholder="Capture a thought…"
              rows={4}
              disabled={busy}
              onChange={(e) => {
                setText(e.target.value);
                try {
                  localStorage.setItem(draftKey, e.target.value);
                } catch {
                  setError("Draft storage unavailable.");
                }
              }}
              onKeyDown={onKeyDown}
            />
            <div className={styles.extras}>
              <label>
                Add deadline{" "}
                <input
                  type="date"
                  disabled={busy}
                  value={due}
                  onChange={(e) => {
                    setDue(e.target.value);
                    setFolder(false);
                    try {
                      localStorage.setItem(draftKey + ".due", e.target.value);
                    } catch {
                      setError("Could not save your draft date.");
                    }
                  }}
                />
              </label>
              {due ? (
                <span>Save as a dated checkbox in today’s journal.</span>
              ) : (
                <button
                  type="button"
                  className={modal.ghost}
                  disabled={busy}
                  onClick={() => {
                    const event = new CustomEvent("cortex:decision", {
                      cancelable: true,
                      detail: {
                        title: text.trim(),
                        onSaved: () => {
                          try {
                            if (localStorage.getItem(draftKey) === text) localStorage.removeItem(draftKey);
                          } catch {
                            /* Leave the draft intact if storage is unavailable. */
                          }
                        },
                      },
                    });
                    window.dispatchEvent(event);
                    if (event.defaultPrevented) {
                      onClose();
                    } else
                      setError(
                        "Use Home or a regular note, finish any open decision draft, and keep the text under 2,200 characters.",
                      );
                  }}
                >
                  Record decision
                </button>
              )}
            </div>
          </div>
          <ModalFooter
            hint={
              <span className={`${styles.keys} kbd-hint`}>
                <span className={styles.keyGroup}>
                  <Kbd>↵</Kbd> capture
                </span>
                <span className={styles.keyGroup}>
                  <Kbd>Shift</Kbd>
                  <Kbd>↵</Kbd> new line
                </span>
              </span>
            }
          >
            <button className={modal.ghost} onClick={onClose}>
              Cancel
            </button>
            <button className={modal.primary} disabled={!text.trim() || busy} onClick={submit}>
              Capture
            </button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
