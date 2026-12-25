import { day } from "../../lib/brief";
import { confirmAction } from "../../lib/confirmAction";
// Quick capture — jot a thought straight into today's daily note without
// leaving the current one. Opens on the quick-capture shortcut or the command palette. (A true global
// hotkey that fires while the app is unfocused would additionally need the
// tauri-plugin-global-shortcut plugin; this is the in-app core.)

import { useState, useRef, useEffect, KeyboardEvent } from "react";
import { Modal, ModalHeader, ModalFooter, modal } from "./Modal";
import { Kbd } from "./Kbd";
import { CheckIcon, PlusIcon } from "./icons";
import { MicIcon } from "./MicIcon";
import { shortcutFor } from "../../lib/keymap";
import styles from "./QuickCapture.module.css";

interface Props {
  task?: boolean;
  showTasks?: boolean;
  paused?: boolean;
  onCapture: (text: string, folder: boolean, due?: string) => Promise<boolean>;
  inbox?: string | null;
  draftKey: string;
  /** Speak instead of typing; absent until voice is set up. */
  onDictate?: () => void;
  dictating?: boolean;
  onClose: () => void;
}

export function QuickCapture({ task, showTasks, paused, onCapture, onClose, inbox, draftKey, onDictate, dictating }: Props) {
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
        const prefix = draftKey.replace(/\.(task-)?draft$/, "") + "/";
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
  const today = day(new Date());
  const tomorrow = day(new Date(), 1);
  const [due, setDue] = useState(() => {
    try {
      if (task) return localStorage.getItem(draftKey + ".due") || today;
      return localStorage.getItem(draftKey + ".due") ?? "";
    } catch {
      return task ? today : "";
    }
  });
  function changeDue(value: string) {
    setDue(value);
    setFolder(false);
    try {
      localStorage.setItem(draftKey + ".due", value);
    } catch {
      setError("Could not save your draft date.");
    }
  }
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
    if (!trimmed || busy || (task && !due)) return;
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
    if (e.nativeEvent.isComposing) return;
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

  return (
    <Modal label={task ? "Add a task" : "Quick capture"} onClose={onClose} width={520} layer={200}>
      <ModalHeader
        icon={<PlusIcon size={15} />}
        title={task ? "Add a task" : "Quick capture"}
        meta={task ? undefined : folder ? (inbox ?? undefined) : "Today’s note"}
        onClose={onClose}
      />
      {saved ? (
        <div className={styles.saved}>
          <CheckIcon size={15} /> {task ? "Task added" : due ? "Deadline saved in journal" : "Captured"}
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
            {!task && inbox && !due && (
              <label>
                <input type="checkbox" checked={folder} onChange={(e) => setFolder(e.target.checked)} /> Save
                as a note in {inbox}
              </label>
            )}
            <textarea
              ref={ref}
              className={styles.input}
              value={text}
              aria-label={task ? "Task" : "Quick note"}
              placeholder={task ? "What needs doing?" : "Capture a thought…"}
              rows={task ? 2 : 4}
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
              {onDictate && (
                <button
                  type="button"
                  className={modal.ghost}
                  aria-pressed={!!dictating}
                  disabled={busy}
                  title={`Dictate (${shortcutFor("dictate")})`}
                  // Keep the caret in the text: dictation lands where it is.
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {
                    ref.current?.focus();
                    onDictate();
                  }}
                >
                  <MicIcon size={14} /> {dictating ? "Stop" : "Dictate"}
                </button>
              )}
              {task && (
                <div className={styles.days}>
                  <button aria-pressed={due === today} onClick={() => changeDue(today)}>
                    Today
                  </button>
                  <button aria-pressed={due === tomorrow} onClick={() => changeDue(tomorrow)}>
                    Tomorrow
                  </button>
                </div>
              )}
              <label>
                {task ? "Due" : "Add deadline"}{" "}
                <input type="date" disabled={busy} value={due} onChange={(e) => changeDue(e.target.value)} />
              </label>
              {task ? (
                paused ? (
                  <span>Saved in today’s note while Home is paused.</span>
                ) : (
                  !showTasks && <span>See this and other dated tasks on Home.</span>
                )
              ) : due ? (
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
              !task && (
                <span className={`${styles.keys} kbd-hint`}>
                  <span className={styles.keyGroup}>
                    <Kbd>↵</Kbd> capture
                  </span>
                  <span className={styles.keyGroup}>
                    <Kbd>Shift</Kbd>
                    <Kbd>↵</Kbd> new line
                  </span>
                </span>
              )
            }
          >
            <button className={modal.ghost} onClick={onClose}>
              Cancel
            </button>
            <button
              className={modal.primary}
              disabled={!text.trim() || busy || (task && !due)}
              onClick={submit}
            >
              {task ? "Add task" : "Capture"}
            </button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
