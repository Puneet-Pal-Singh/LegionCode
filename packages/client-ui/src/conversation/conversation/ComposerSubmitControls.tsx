import { useState } from "react";
import { motion } from "framer-motion";
import { ArrowUp, Play, Square } from "lucide-react";
import { followUpShortcuts, type ComposerPreferences } from "./composer-keyboard.js";
import type { ComposerDelivery } from "./composer-keyboard.js";

interface ComposerSubmitControlsProps {
  readonly isActive: boolean;
  readonly canResume: boolean;
  readonly onResume?: () => Promise<boolean>;
  readonly canSubmit: boolean;
  readonly sendingFollowUp: boolean;
  readonly canSendMessage: boolean;
  readonly unavailableReason?: string;
  readonly canStop: boolean;
  readonly followUpAvailable: boolean;
  readonly preferences: Pick<
    ComposerPreferences,
    "sendShortcut" | "followUpBehavior"
  >;
  readonly modifierShortcutLabel: string;
  readonly onSend: () => void;
  readonly onFollowUp: (delivery: ComposerDelivery) => void;
  readonly onStop?: () => void;
}

export function ComposerSubmitControls({
  isActive,
  canResume,
  onResume,
  canSubmit,
  sendingFollowUp,
  canSendMessage,
  unavailableReason,
  canStop,
  followUpAvailable,
  preferences,
  modifierShortcutLabel,
  onSend,
  onFollowUp,
  onStop,
}: ComposerSubmitControlsProps) {
  const [resumePending, setResumePending] = useState(false);
  if (isActive) {
    const send = sendingFollowUp || (followUpAvailable && canSubmit);
    const { steer, queue } = followUpShortcuts(preferences);
    const label = preferences.followUpBehavior === "queue" ? "Queue follow-up message" : "Steer active task";
    const buttonClass = "flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--lc-color-text-primary)] text-[var(--lc-color-background)] transition-opacity hover:opacity-90 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-[var(--lc-color-focus)]";
    const stop = canStop && onStop;
    return (
      <>
        {stop && (
          <motion.button
            key="stop"
            type="button"
            onClick={(event) => { if (event.detail < 2) stop(); }}
            aria-label="Stop generation"
            title="Stop generation"
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            className={buttonClass}
          >
            <Square size={13} fill="currentColor" />
          </motion.button>
        )}
        {(send || !stop) && (
          <motion.button
            key="follow-up"
            type="button"
            disabled={!send || sendingFollowUp}
            aria-busy={sendingFollowUp}
            onClick={() => onFollowUp(preferences.followUpBehavior)}
            aria-label={send ? label : "Send message"}
            title={send ? `Steer · ${steer.join("+")}  /  Queue · ${queue.join("+")}` : unavailableReason ?? "Waiting for task status"}
            className={buttonClass}
          >
            <ArrowUp size={16} />
          </motion.button>
        )}
      </>
    );
  }

  const resumeInSendSlot = canResume && onResume !== undefined;
  const enabled = resumeInSendSlot
    ? !resumePending
    : canSendMessage;

  return (
    <motion.button
      type="button"
      onClick={() => {
        if (resumeInSendSlot) {
          if (resumePending) return;
          setResumePending(true);
          void onResume().finally(() => setResumePending(false));
          return;
        }
        onSend();
      }}
      disabled={!enabled}
      aria-label={resumeInSendSlot ? "Resume interrupted turn" : "Send message"}
      title={
        resumeInSendSlot
          ? "Resume interrupted turn"
          : (!enabled && unavailableReason) ||
            `Send message · ${preferences.sendShortcut === "enter" ? "Enter" : modifierShortcutLabel}`
      }
      whileHover={{ scale: enabled ? 1.05 : 1 }}
      whileTap={{ scale: enabled ? 0.95 : 1 }}
      className={`flex size-8 items-center justify-center rounded-full transition-colors ${
        enabled
          ? "bg-[var(--lc-color-text-primary)] text-[var(--lc-color-background)] hover:opacity-90"
          : "bg-zinc-800 text-zinc-600 cursor-not-allowed"
      }`}
    >
      {resumeInSendSlot ? <Play size={16} fill="currentColor" /> : <ArrowUp size={16} />}
    </motion.button>
  );
}
