// ── Settings → Voice ─────────────────────────────────────────────────────────
// Where speech recognition is switched on (by downloading a model), and how
// Cortex behaves when spoken to on this device. Recognition always runs on the
// machine that holds the vault: this desktop, or the one serving a phone.

import { useCallback, useEffect, useState } from "react";
import { isDesktop, listen } from "../../lib/transport";
import { speechSupport, voice, canRecord, type VoiceStatus } from "../../lib/voiceHost";
import { ASSISTANT_MODELS, megabytes, type AssistantModel } from "../../lib/voicePrefs";
import { assistant } from "../../lib/voiceAssistant";
import { useVoicePrefs } from "../../hooks/useVoicePrefs";
import { emptyLedger, parseLedger, trusted, TRUST_AFTER, type Policy, type TrustKind } from "../../lib/voiceTrust";
import { shortcutFor } from "../../lib/keymap";
import { VOICE_EXAMPLES } from "../../lib/voiceIntent";
import { Dropdown } from "./Dropdown";
import styles from "./VoiceSettings.module.css";

export const TRUST_KEY = "cortex.voice.trust.v1";

const LANGUAGES: [string, string][] = [
  ["", "Detect automatically"],
  ["en", "English"],
  ["es", "Spanish"],
  ["fr", "French"],
  ["de", "German"],
  ["pt", "Portuguese"],
  ["it", "Italian"],
  ["nl", "Dutch"],
  ["ja", "Japanese"],
  ["zh", "Chinese"],
];

const KINDS: [TrustKind, string][] = [
  ["done", "Marking tasks done"],
  ["snooze", "Snoozing tasks"],
  ["focus", "Setting today’s focus"],
];

export function VoiceSettings() {
  const desktop = isDesktop();
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [speech, setSpeech] = useState<{ available: boolean; hint: string }>();
  const [trigger, setTrigger] = useState<{ command: string; tiling: boolean }>();
  const [copied, setCopied] = useState(false);
  const [prefs, setPrefs] = useVoicePrefs();
  const [helper, setHelper] = useState<{ available: boolean; hint: string } | null>(null);
  useEffect(() => {
    assistant.status().then(setHelper).catch(() => setHelper({ available: false, hint: "" }));
  }, []);
  const [ledger, setLedger] = useState(() => {
    try {
      return parseLedger(localStorage.getItem(TRUST_KEY));
    } catch {
      return emptyLedger;
    }
  });

  const refresh = useCallback(() => {
    voice
      .status()
      .then(setStatus)
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    refresh();
    void speechSupport().then(setSpeech);
    if (desktop)
      void voice
        .speechStatus()
        .then((s) => s.trigger && setTrigger({ command: s.trigger, tiling: s.tiling }))
        .catch(() => {});
    const off = listen<{ id: string; done: number; total: number } | null>("voice://download", (e) =>
      setStatus((s) => (s ? { ...s, downloading: e.payload } : s)),
    );
    return () => void off.then((f) => f());
  }, [refresh, desktop]);

  const run = async (name: string, job: () => Promise<VoiceStatus>) => {
    setBusy(name);
    setError("");
    try {
      setStatus(await job());
    } catch (e) {
      const message = String(e);
      if (!/cancelled/i.test(message)) setError(message);
      refresh();
    } finally {
      setBusy("");
    }
  };

  if (!status) return <div className={styles.muted}>{error || "Checking…"}</div>;

  if (!status.available)
    return (
      <div className={styles.wrap}>
        <p className={styles.muted}>
          {desktop
            ? "This build of Cortex was made without the speech engine."
            : "The computer serving this vault runs Cortex without the speech engine. Serve it from the desktop app to use voice."}
        </p>
      </div>
    );

  const current = status.models.find((m) => m.id === status.model);
  const command = trigger
    ? trigger.tiling
      ? `bind = SUPER, V, exec, ${trigger.command}`
      : trigger.command
    : "";

  return (
    <div className={styles.wrap}>
      {error && <p className={styles.error} role="alert">{error}</p>}

      <p className={styles.muted}>
        {status.ready
          ? "Speech is recognised on this computer. Recordings are never saved and never leave your devices."
          : desktop
            ? "Download a speech model to talk to Cortex. Speech is then recognised on this computer: recordings are never saved and never leave your devices."
            : "Voice is not set up yet. Download a speech model in Settings → Voice on the computer that serves this vault."}
      </p>

      {desktop && (
        <ul className={styles.models}>
          {status.models.map((m) => {
            const loading = status.downloading?.id === m.id ? status.downloading : null;
            const active = status.model === m.id;
            return (
              <li key={m.id} className={styles.model} data-active={active || undefined}>
                <div className={styles.modelText}>
                  <strong>{m.label}</strong>
                  <span className={styles.muted}>
                    {m.detail} {megabytes(m.size)}
                    {m.installed ? (active ? " · In use" : " · Downloaded") : ""}
                  </span>
                  {loading && (
                    <progress
                      className={styles.progress}
                      value={loading.done}
                      max={loading.total}
                      aria-label={`Downloading ${m.label}`}
                    />
                  )}
                </div>
                <div className={styles.modelActions}>
                  {loading ? (
                    <button className="btn btn-secondary" onClick={() => void voice.cancelInstall()}>
                      Cancel · {Math.floor((loading.done / loading.total) * 100)}%
                    </button>
                  ) : m.installed ? (
                    <>
                      {!active && (
                        <button
                          className="btn btn-secondary"
                          disabled={!!busy}
                          onClick={() => run("use", () => voice.configure(m.id, m.language))}
                        >
                          Use
                        </button>
                      )}
                      <button
                        className="btn btn-ghost"
                        disabled={!!busy || !!status.downloading}
                        onClick={() => run("remove", () => voice.remove(m.id))}
                      >
                        Remove
                      </button>
                    </>
                  ) : (
                    <button
                      className={status.ready ? "btn btn-secondary" : "btn btn-primary"}
                      disabled={!!busy || !!status.downloading}
                      title={`Downloads ${megabytes(m.size)} from huggingface.co once`}
                      onClick={() => run("install", () => voice.install(m.id))}
                    >
                      Download
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {desktop && !status.ready && (
        <p className={styles.muted}>
          The download comes from huggingface.co and github.com and is checked against a known fingerprint before it is
          used. Nothing else is sent.
        </p>
      )}

      {desktop && current && !current.language && (
        <label className={styles.row}>
          <span>Language</span>
          <Dropdown
            value={status.language}
            onChange={(language) => run("language", () => voice.configure(current.id, language))}
            options={LANGUAGES.map(([value, label]) => ({ value, label }))}
          />
        </label>
      )}

      {status.ready && !canRecord() && (
        <p className={styles.warn}>
          This browser only allows the microphone on a secure page. Open Cortex through its HTTPS address.
        </p>
      )}

      {status.ready && (
        <>
          <div className={styles.group}>
            <div className={styles.groupTitle}>Talking to Cortex</div>
            <p className={styles.muted}>
              Press the microphone or {shortcutFor("voice")}, speak, and pause. Escape cancels.
            </p>
            <ul className={styles.examples}>
              {VOICE_EXAMPLES.map((e) => (
                <li key={e}>“{e}”</li>
              ))}
            </ul>
            <label className={styles.switchRow}>
              <input
                type="checkbox"
                checked={prefs.autoStop}
                onChange={(e) => setPrefs({ autoStop: e.target.checked })}
              />
              <span>
                <strong>Stop when I pause</strong>
                <span className={styles.muted}> — otherwise press again when you have finished.</span>
              </span>
            </label>
            <label className={styles.switchRow}>
              <input
                type="checkbox"
                checked={prefs.speak}
                disabled={!speech?.available}
                onChange={(e) => setPrefs({ speak: e.target.checked })}
              />
              <span>
                <strong>Answer out loud</strong>
                <span className={styles.muted}>
                  {" "}
                  — Cortex says what it did and asks its questions aloud, then listens for your answer.
                </span>
              </span>
            </label>
            {speech && !speech.available && <p className={styles.muted}>{speech.hint}</p>}
            <label className={styles.switchRow}>
              <input
                type="checkbox"
                checked={prefs.assistant && !!helper?.available}
                disabled={!helper?.available}
                onChange={(e) => setPrefs({ assistant: e.target.checked })}
              />
              <span>
                <strong>Assistant</strong>
                <span className={styles.muted}>
                  {" "}
                  — anything you say that is not one of Cortex’s own commands goes to Claude, running on the computer
                  that holds this vault. It can research on the web, answer, record things and write notes here; it
                  cannot run programs or reach files outside the vault. What you say, pictures you attach and the notes
                  it reads are sent to Anthropic. “Note that…” still only saves your words. Switch this off to keep
                  everything you say on your own devices.
                </span>
                {helper && !helper.available && <span className={styles.muted}> {helper.hint}</span>}
              </span>
            </label>
            {helper?.available && prefs.assistant && (
              <>
                <label className={styles.row}>
                  <span>Assistant model</span>
                  <Dropdown
                    value={prefs.model}
                    onChange={(model) => setPrefs({ model: model as AssistantModel })}
                    options={ASSISTANT_MODELS.map((m) => ({ value: m.value, label: m.label }))}
                  />
                </label>
                <p className={styles.muted}>
                  Opus is the default: the most careful with research and notes you keep. Sonnet and Haiku answer
                  sooner and use less of your Claude plan. The latest version of the one you pick is used, and each
                  request names the model it is running on as it starts.
                </p>
              </>
            )}
            <label className={styles.switchRow}>
              <input
                type="checkbox"
                checked={prefs.followUp}
                onChange={(e) => setPrefs({ followUp: e.target.checked })}
              />
              <span>
                <strong>Keep listening for a follow-up</strong>
                <span className={styles.muted}>
                  {" "}
                  — after each result the microphone opens once more, so you can go on (“and snooze that to Monday”)
                  without pressing anything. Only commands count then; anything else it hears is dropped. It closes by
                  itself after a few seconds of quiet.
                </span>
              </span>
            </label>
          </div>

          <div className={styles.group}>
            <div className={styles.groupTitle}>Acting on what you say</div>
            <label className={styles.row}>
              <span>Before changing a task</span>
              <Dropdown
                value={prefs.policy}
                onChange={(policy) => setPrefs({ policy: policy as Policy })}
                options={[
                  { value: "always-ask", label: "Always ask me" },
                  { value: "earned", label: "Ask until it has earned it" },
                  { value: "act", label: "Act when it is sure" },
                ]}
              />
            </label>
            <p className={styles.muted}>
              Notes and new tasks are saved straight away and can be undone by saying “undo”. Cortex never sends
              email, changes your calendar or deletes anything by voice.
            </p>
            {prefs.policy === "earned" && (
              <ul className={styles.trust}>
                {KINDS.map(([kind, label]) => {
                  const entry = ledger.kinds[kind];
                  return (
                    <li key={kind}>
                      <span>{label}</span>
                      <span className={styles.muted}>
                        {trusted(ledger, kind)
                          ? "Acts without asking when one task clearly matches"
                          : `Asks first · ${Math.min(entry?.streak ?? 0, TRUST_AFTER)} of ${TRUST_AFTER} confirmed`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {prefs.policy === "earned" && Object.keys(ledger.kinds).length > 0 && (
              <button
                className="btn btn-ghost"
                onClick={() => {
                  try {
                    localStorage.removeItem(TRUST_KEY);
                  } catch {
                    /* Nothing stored, nothing to forget. */
                  }
                  setLedger(emptyLedger);
                  window.dispatchEvent(new Event("cortex:voice-trust"));
                }}
              >
                Start asking again
              </button>
            )}
          </div>

          {command && (
            <div className={styles.group}>
              <div className={styles.groupTitle}>From anywhere on this computer</div>
              <p className={styles.muted}>
                {trigger?.tiling
                  ? "Add this line to your Hyprland bindings to start and stop listening with a key, even when Cortex is in the background:"
                  : "Bind a system-wide key to this command to start and stop listening, even when Cortex is in the background:"}
              </p>
              <div className={styles.commandRow}>
                <code className={styles.command}>{command}</code>
                <button
                  className="btn btn-secondary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(command);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    } catch {
                      /* The command is on screen to select by hand. */
                    }
                  }}
                >
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
