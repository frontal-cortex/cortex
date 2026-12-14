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
  onCapture: (text: string) => Promise<void>;
  onClose: () => void;
}

export function QuickCapture({ onCapture, onClose }: Props) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { ref.current?.focus(); }, []);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCapture(trimmed);
      setSaved(true);
      // Brief confirmation, then close (the user stays on their current note).
      setTimeout(onClose, 750);
    } catch {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); }
    // Enter submits; Shift+Enter inserts a newline.
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
  };

  const today = new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

  return (
    <Modal label="Quick capture" onClose={onClose} width={520} layer={200}>
      <ModalHeader icon={<SparkleIcon size={15} />} title="Quick capture" meta={`to today's note · ${today}`} onClose={onClose} />
      {saved ? (
        <div className={styles.saved}><CheckIcon size={15} /> Captured — added to today's note</div>
      ) : (
        <>
          <div className={styles.body}>
            <textarea
              ref={ref}
              className={styles.input}
              value={text}
              placeholder="Capture a thought…"
              rows={4}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
            />
          </div>
          <ModalFooter hint={
            <span className={`${styles.keys} kbd-hint`}>
              <span className={styles.keyGroup}><Kbd>↵</Kbd> capture</span>
              <span className={styles.keyGroup}><Kbd>Shift</Kbd><Kbd>↵</Kbd> new line</span>
            </span>
          }>
            <button className={modal.ghost} onClick={onClose}>Cancel</button>
            <button className={modal.primary} disabled={!text.trim() || busy} onClick={submit}>
              Capture
            </button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
