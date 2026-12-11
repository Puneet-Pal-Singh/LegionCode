import type { ComposerPreferences as Preferences } from "../composerPreferences.js";

export type ComposerPreferences = Pick<Preferences, "plainTextComposer" | "sendShortcut" | "followUpBehavior">;
export type ComposerDelivery = ComposerPreferences["followUpBehavior"];
type Shortcuts = Pick<ComposerPreferences, "sendShortcut" | "followUpBehavior">;

export function followUpShortcuts({ sendShortcut, followUpBehavior }: Shortcuts) {
  const modified = sendShortcut === "modifier_enter";
  const modifier = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘" : "Ctrl";
  const primary = modified ? [modifier, "Enter"] : ["Enter"];
  const alternate = modified ? [modifier, "Shift", "Enter"] : [modifier, "Enter"];
  return {
    alternate,
    queue: followUpBehavior === "queue" ? primary : alternate,
    steer: followUpBehavior === "steer" ? primary : alternate,
  };
}

export type ComposerKeyboardAction =
  | { readonly type: "ignore" }
  | { readonly type: "submit"; readonly delivery?: ComposerDelivery };

export function resolveComposerKeyboardAction(input: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey?: boolean;
  readonly isComposing: boolean;
  readonly isActive: boolean;
  readonly preferences: Shortcuts;
}): ComposerKeyboardAction {
  if (input.key !== "Enter" || input.isComposing || input.altKey) return { type: "ignore" };

  const modified = input.metaKey || input.ctrlKey;
  const requiresModifier = input.preferences.sendShortcut === "modifier_enter";
  if (requiresModifier && !modified) return { type: "ignore" };
  if (input.shiftKey && !(input.isActive && requiresModifier)) return { type: "ignore" };
  if (!input.isActive) return { type: "submit" };

  const primary = input.preferences.followUpBehavior;
  const alternate = requiresModifier ? input.shiftKey : modified;
  return { type: "submit", delivery: alternate ? (primary === "steer" ? "queue" : "steer") : primary };
}
