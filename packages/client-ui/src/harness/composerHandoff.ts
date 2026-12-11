import { createContext, useLayoutEffect, useMemo } from "react";

export interface ComposerHandoff {
  text: string;
  append: (proposal: string) => boolean;
}

export const ComposerSnapshot = createContext<() => ComposerHandoff | undefined>(() => undefined);

export function useComposerSnapshot(sessionId: string, text: string, enabled: boolean, change: (value: string) => void) {
  // Each mount and session owns its own slot. A result may arrive after a
  // navigation, a send, or an edit. Never write into a replacement composer.
  const owner = useMemo(() => ({ sessionId, text, enabled }), [sessionId, text, enabled]);
  const slot = useMemo<{ owner: typeof owner; write?: typeof change }>(() => ({ owner }), [owner]);
  useLayoutEffect(() => {
    if (!slot.owner.enabled) return;
    slot.write = change;
    return () => { delete slot.write; };
  }, [slot, change]);
  return useMemo(() => (): ComposerHandoff | undefined => {
    if (!slot.write) return undefined;
    return {
      text: slot.owner.text,
      append(proposal) {
        const write = slot.write;
        if (!write || !proposal.trim()) return false;
        const original = slot.owner.text;
        write(original ? original + "\n\n" + proposal : proposal);
        return true;
      },
    };
  }, [slot]);
}
