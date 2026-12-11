import { createContext, useLayoutEffect, useMemo } from "react";

export interface ComposerHandoff {
  text: string;
  append: (proposal: string) => boolean;
}

export const ComposerSnapshot = createContext<() => ComposerHandoff | undefined>(() => undefined);

export function useComposerSnapshot(sessionId: string, text: string, enabled: boolean, change: (value: string) => void) {
  // Each mount and session owns its own slot. A result may arrive after a
  // navigation, a send, or an edit. Never write into a replacement composer.
  const slot = useMemo<{ current?: ComposerHandoff }>(() => ({}), [sessionId]);
  useLayoutEffect(() => {
    if (!enabled) return;
    slot.current = {
      text,
      append(proposal) {
        if (slot.current?.text !== text || !proposal.trim()) return false;
        change(text ? text + "\n\n" + proposal : proposal);
        return true;
      },
    };
    return () => { delete slot.current; };
  }, [slot, enabled, text, change]);
  return useMemo(() => () => slot.current, [slot]);
}
