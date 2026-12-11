import { HOOK_OBSERVERS } from "@repo/hook-protocol";
import type { HookExecutorPort } from "@repo/runtime-kernel";

/** Hosted definitions only observe. They cannot approve actions or run commands. */
export function createProductionTrustedHookExecutor(): HookExecutorPort {
  return {
    async execute({ definition, signal }) {
      signal.throwIfAborted();
      const name = definition.eventName;
      if (definition.configurationKey !== HOOK_OBSERVERS[name].key)
        throw new Error("Hook handler is not registered for this event.");
      const base = { userVisibleMessage: null, modelContextAdditions: [], auditMetadata: {} };
      switch (name) {
        case "PermissionRequest": return { ...base, status: "ask", decisionReason: null };
        case "UserPromptSubmit": return { ...base, status: "continue", normalizedPrompt: null };
        case "Stop": return { ...base, status: "continue", cleanupResult: null };
        default: return { ...base, status: "continue" };
      }
    },
    async cleanup() {},
  };
}
