// The `?` overlay: every shortcut, rendered from the keymap registry so the
// list can never go stale — a shortcut declared in keymap.ts appears here
// under its area, with whatever keys the user has bound to it. The sidebar
// and data-table keys (local to a focused widget) are listed after.

import { useEffect, useRef } from "react";
import {
  shortcutsByArea, keysFor, formatKeys, isOverridden, shortcutFor, SHORTCUTS, SIDEBAR_KEYS, TABLE_KEYS, CALENDAR_KEYS,
} from "../../lib/keymap";
import { GearIcon, KeyboardIcon } from "./icons";
import { Modal, ModalHeader, ModalFooter, modal } from "./Modal";
import { Kbd, Keys } from "./Kbd";
import { keyCaps } from "../../lib/keycaps";
import styles from "./ShortcutOverlay.module.css";

interface Props {
  onClose: () => void;
  /** Opens Settings → Keyboard, where bindings are changed. */
  onOpenSettings: () => void;
}

interface Group {
  title: string;
  /** When the keys apply, for keys local to a widget. */
  hint?: string;
  rows: Array<{ label: string; keys: string; rebound?: string }>;
}

/** "mod+Enter / o" → the platform's modifier spelled out; plain keys as written. */
function showLocal(keys: string): string {
  return keys.split(" / ").map((k) => (k.startsWith("mod+") ? formatKeys(k) : k)).join(" / ");
}

/** The keymap writes local keys' labels mid-sentence; a list reads in sentence case. */
function sentence(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Every group in reading order. The sidebar's keys follow Panes (it is
 *  one), which also lets the three columns end at about the same height. */
function groups(): Group[] {
  const app: Group[] = shortcutsByArea().filter(({ ids }) => ids.length > 0).map(({ area, ids }) => ({
    title: area,
    rows: ids.map((id) => ({
      label: SHORTCUTS[id].label,
      keys: formatKeys(keysFor(id)),
      rebound: isOverridden(id) ? `Rebound in settings (default ${formatKeys(SHORTCUTS[id].keys)})` : undefined,
    })),
  }));
  const local = (title: string, hint: string, keys: typeof SIDEBAR_KEYS): Group =>
    ({ title, hint, rows: keys.map((k) => ({ label: sentence(k.label), keys: showLocal(k.keys) })) });
  const sidebar = local("Sidebar", "while the tree has focus", SIDEBAR_KEYS);
  const table = local("Data table", "while a cell has focus", TABLE_KEYS);
  const calendar = local("Calendar", "while a day or its list has focus", CALENDAR_KEYS);
  const panes = app.findIndex((g) => g.title === "Panes");
  const out = [...app];
  out.splice(panes < 0 ? out.length : panes + 1, 0, sidebar);
  return [...out, table, calendar];
}

export function ShortcutOverlay({ onClose, onOpenSettings }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // Take focus so the page behind stops receiving keys and Escape lands here.
  useEffect(() => { ref.current?.focus(); }, []);
  const all = groups();

  return (
    <Modal
      label="Keyboard shortcuts"
      onClose={onClose}
      width={920}
      panelRef={ref}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
    >
      <ModalHeader
        icon={<KeyboardIcon size={15} />}
        title="Keyboard shortcuts"
        meta={<><Kbd hint={false}>?</Kbd> or <Keys hint={false} combo={shortcutFor("shortcut-help")} /> toggles this</>}
        onClose={onClose}
      />

      <div className={styles.columns}>
        {all.map((g) => (
          <section key={g.title} className={styles.group} aria-label={g.title}>
            <h3 className={styles.groupTitle}>{g.title}{g.hint && <span className={styles.groupHint}>{g.hint}</span>}</h3>
            {g.rows.map((r) => (
              <div key={r.label} className={styles.row}>
                <span className={styles.label}>{r.label}</span>
                {r.rebound && <span className={styles.overridden} title={r.rebound} aria-label="rebound">•</span>}
                {/* Alternatives read "↑ ↓ or j k" on the row's one line; a
                    run too long for it ("↑ ↓ ← → or j k h l") stacks, the
                    second line led by its "or". */}
                <Keys hint={false} combo={r.keys} title={r.rebound} className={styles.keys} or
                  stack={keyCaps(r.keys).length > 1 && keyCaps(r.keys).flat().length > 5} />
              </div>
            ))}
          </section>
        ))}
      </div>

      {/* The dot's key only when there is a dot to explain. */}
      <ModalFooter hint={all.some((g) => g.rows.some((r) => r.rebound)) ? "A dot marks a shortcut you rebound." : undefined}>
        <button className={modal.secondary} onClick={() => { onClose(); onOpenSettings(); }}>
          <GearIcon size={13} /> Change bindings in Settings
        </button>
      </ModalFooter>
    </Modal>
  );
}
