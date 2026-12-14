// The `?` overlay: every shortcut, rendered from the keymap registry so the
// list can never go stale — a shortcut declared in keymap.ts appears here
// under its area, with whatever keys the user has bound to it. The sidebar
// and data-table keys (local to a focused widget) are listed after.

import { useEffect, useRef } from "react";
import {
  shortcutsByArea, keysFor, formatKeys, isOverridden, shortcutFor, SHORTCUTS, SIDEBAR_KEYS, TABLE_KEYS,
} from "../../lib/keymap";
import { GearIcon, KeyboardIcon } from "./icons";
import { Modal, ModalHeader, ModalFooter, Kbd, modal } from "./Modal";
import styles from "./ShortcutOverlay.module.css";

interface Props {
  onClose: () => void;
  /** Opens Settings → Keyboard, where bindings are changed. */
  onOpenSettings: () => void;
}

/** "mod+Enter / o" → the platform's modifier spelled out; plain keys as written. */
function showLocal(keys: string): string {
  return keys.split(" / ").map((k) => (k.startsWith("mod+") ? formatKeys(k) : k)).join(" / ");
}

export function ShortcutOverlay({ onClose, onOpenSettings }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // Take focus so the page behind stops receiving keys and Escape lands here.
  useEffect(() => { ref.current?.focus(); }, []);

  const groups = shortcutsByArea();

  return (
    <Modal
      label="Keyboard shortcuts"
      onClose={onClose}
      width={880}
      panelRef={ref}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
    >
      <ModalHeader
        icon={<KeyboardIcon size={15} />}
        title="Keyboard shortcuts"
        meta={<><Kbd hint={false}>?</Kbd> or <Kbd hint={false}>{shortcutFor("shortcut-help")}</Kbd> toggles this</>}
        onClose={onClose}
      />

      <div className={styles.columns}>
        {groups.map(({ area, ids }) => ids.length > 0 && (
          <section key={area} className={styles.group} aria-label={area}>
            <h3 className={styles.groupTitle}>{area}</h3>
            {ids.map((id) => (
              <div key={id} className={styles.row}>
                <span className={styles.label}>{SHORTCUTS[id].label}</span>
                <kbd className={styles.kbd} title={isOverridden(id) ? `Rebound in settings (default ${formatKeys(SHORTCUTS[id].keys)})` : undefined}>
                  {formatKeys(keysFor(id))}{isOverridden(id) && <span className={styles.overridden} aria-label="rebound">•</span>}
                </kbd>
              </div>
            ))}
          </section>
        ))}
        <section className={styles.group} aria-label="Sidebar">
          <h3 className={styles.groupTitle}>Sidebar <span className={styles.groupHint}>while the tree has focus</span></h3>
          {SIDEBAR_KEYS.map((k) => (
            <div key={k.keys} className={styles.row}>
              <span className={styles.label}>{k.label}</span>
              <kbd className={styles.kbd}>{showLocal(k.keys)}</kbd>
            </div>
          ))}
        </section>
        <section className={styles.group} aria-label="Data table">
          <h3 className={styles.groupTitle}>Data table <span className={styles.groupHint}>while a cell has focus</span></h3>
          {TABLE_KEYS.map((k) => (
            <div key={k.keys} className={styles.row}>
              <span className={styles.label}>{k.label}</span>
              <kbd className={styles.kbd}>{showLocal(k.keys)}</kbd>
            </div>
          ))}
        </section>
      </div>

      <ModalFooter hint="A dot marks a shortcut you rebound.">
        <button className={modal.secondary} onClick={() => { onClose(); onOpenSettings(); }}>
          <GearIcon size={13} /> Change bindings in Settings
        </button>
      </ModalFooter>
    </Modal>
  );
}
