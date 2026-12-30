import { useSyncExternalStore } from "react";
import type { LifecycleEvent } from "@repo/platform-protocol";

export type Draft = {
  id: string;
  text: string;
  pending?: boolean;
  state: "editing" | "accepted" | "applied" | "error";
};

// Keep drafts across panel navigation without publishing each keystroke to
// the conversation. Only the mounted composer and retained draft labels read it.
export function createWorkerDrafts() {
  const entries = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  const accepted = new Map<string, { id: string; input: string; sequence: number }>();
  function set(turn: string, draft: Draft) {
    entries.set(turn, draft);
    for (const notify of listeners) notify();
  }
  return {
    get: (turn: string) => entries.get(turn),
    set,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    reconcile(turn: string, events: readonly LifecycleEvent[]) {
      const draft = entries.get(turn);
      if (!draft || (draft.state === "editing" && !draft.pending) || draft.state === "applied") return;
      for (const event of events) {
        if (event.type === "turn.input.accepted" && event.payload.clientInputId === draft.id) {
          accepted.set(turn, { id: draft.id, input: event.payload.inputId, sequence: event.sequence });
          set(turn, { ...draft, text: "", state: "accepted" });
        }
        if (event.type !== "turn.input.applied") continue;
        const receipt = accepted.get(turn);
        if (receipt?.id !== draft.id || receipt.input !== event.payload.inputId ||
            receipt.sequence !== event.payload.acceptedSequence) continue;
        accepted.delete(turn);
        set(turn, { ...draft, text: "", state: "applied" });
      }
    },
  };
}

export type WorkerDrafts = ReturnType<typeof createWorkerDrafts>;

export function useWorkerDraft(drafts: WorkerDrafts, turn: string) {
  return useSyncExternalStore(drafts.subscribe, () => drafts.get(turn));
}
