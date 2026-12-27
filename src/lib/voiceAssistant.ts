// The assistant: a request in the user's words, carried out by Claude Code on
// the computer that holds the vault (see crates/cortex-app/src/assistant.rs).
// This is the thin client: start a request, follow its progress, hand back the
// answer. The request, any picture attached and the notes the assistant reads
// are sent to Anthropic. It is on unless the user switches it off in Settings,
// and runs only where that computer has Claude Code installed and signed in.

import { invoke } from "./transport";
import type { AssistantModel } from "./voicePrefs";

export interface AssistantReply {
  /** What to read aloud: a sentence or three. */
  say: string;
  /** Set when the assistant cannot go on without the user. */
  question?: string;
  /** The main note it wrote, to offer opening. */
  note?: string;
  /** Pass back with the next request to continue this conversation. */
  session?: string;
  /** Vault paths it changed. */
  changed: string[];
  /** Stopped by the user before it finished. */
  cancelled?: boolean;
  /** Takes back everything this request changed, when the vault kept it as one commit. */
  undo?: () => Promise<void>;
}

type Event =
  | { kind: "session"; id: string }
  | { kind: "step"; text: string }
  | { kind: "done"; error: boolean; say: string; question?: string | null; note?: string | null; changed?: string[]; undo?: boolean; cancelled?: boolean };

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The request in hand, so it can be stopped from anywhere. */
let current: string | null = null;

export const assistant = {
  status: () => invoke<{ available: boolean; hint: string }>("assistant_status"),

  async ask(text: string, o: { images?: string[]; session?: string; today?: string; model?: AssistantModel; onStep?: (text: string) => void } = {}): Promise<AssistantReply> {
    const { id } = await invoke<{ id: string }>("assistant_start", { text, images: o.images ?? [], session: o.session ?? null, today: o.today ?? null, model: o.model ?? null });
    current = id;
    let after = 0;
    let session = o.session;
    let misses = 0;
    try {
      for (;;) {
        await wait(700);
        let got: { events: Event[]; next: number; done: boolean };
        try {
          got = await invoke("assistant_poll", { id, after });
          misses = 0;
        } catch (e) {
          // A dropped connection is retried; a request the host has forgotten is not.
          if (++misses > 20 || /no longer known/i.test(String(e))) throw e;
          continue;
        }
        after = got.next;
        for (const event of got.events) {
          if (event.kind === "session") session = event.id;
          else if (event.kind === "step") o.onStep?.(event.text);
          else if (event.kind === "done") {
            if (event.error) throw new Error(event.say);
            return {
              say: event.say,
              question: event.question || undefined,
              note: event.note || undefined,
              session,
              changed: event.changed ?? [],
              cancelled: !!event.cancelled,
              undo: event.undo ? async () => void (await invoke("assistant_undo", { id })) : undefined,
            };
          }
        }
      }
    } finally {
      if (current === id) current = null;
    }
  },

  /** Stop the request in hand. What it had already written stays, with its Undo. */
  cancel() {
    if (current) void invoke("assistant_cancel", { id: current }).catch(() => {});
  },
};
