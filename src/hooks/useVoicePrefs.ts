import { useCallback, useEffect, useState } from "react";
import { parseVoicePrefs, storeVoicePrefs, VOICE_PREFS_KEY, type VoicePrefs } from "../lib/voicePrefs";

const CHANGED = "cortex:voice-prefs";

function read(): VoicePrefs {
  try {
    return parseVoicePrefs(localStorage.getItem(VOICE_PREFS_KEY));
  } catch {
    return parseVoicePrefs(null);
  }
}

/** This device's voice preferences, shared by Settings and the voice panel. */
export function useVoicePrefs(): [VoicePrefs, (patch: Partial<VoicePrefs>) => void] {
  const [prefs, setPrefs] = useState(read);
  useEffect(() => {
    const update = () => setPrefs(read());
    window.addEventListener(CHANGED, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(CHANGED, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  const write = useCallback((patch: Partial<VoicePrefs>) => {
    const next = { ...read(), ...patch };
    try {
      localStorage.setItem(VOICE_PREFS_KEY, storeVoicePrefs(next));
    } catch {
      /* The choice still holds for this window. */
    }
    setPrefs(next);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  return [prefs, write];
}
