import type { PrivateAlphaHookEventName } from "./events.js";

/** Stable, non-executable keys shared by the settings client and hosted adapter. */
export const HOOK_OBSERVERS = {
  SessionStart: { key: "internal:session-observer-v1", label: "Session start", description: "When the runtime attaches to a new turn." },
  UserPromptSubmit: { key: "internal:prompt-observer-v1", label: "Prompt submitted", description: "Once before the first model request." },
  PreToolUse: { key: "internal:pre-tool-observer-v1", label: "Tool requested", description: "Before a tool runs or asks for approval." },
  PermissionRequest: { key: "internal:permission-observer-v1", label: "Approval requested", description: "When a tool needs a decision. You keep control of approval." },
  PostToolUse: { key: "internal:post-tool-observer-v1", label: "Tool finished", description: "When a tool succeeds, fails, is declined or is interrupted." },
  PreCompact: { key: "internal:pre-compact-observer-v1", label: "Compaction started", description: "Before the runtime condenses conversation history." },
  PostCompact: { key: "internal:post-compact-observer-v1", label: "Compaction finished", description: "When compaction finishes or fails." },
  Stop: { key: "internal:stop-observer-v1", label: "Turn ending", description: "As a turn completes, fails or is interrupted." },
} as const satisfies Record<PrivateAlphaHookEventName, { key: string; label: string; description: string }>;

export const observerToolPattern = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,159}$/;
export function matchesTool(event: PrivateAlphaHookEventName) {
  return event === "PermissionRequest" || event === "PreToolUse" || event === "PostToolUse";
}

/** Only exact tool identifiers are recognized, never patterns or executable text. */
export function observerKey(event: PrivateAlphaHookEventName, tool = ""): string {
  if (!tool) return HOOK_OBSERVERS[event].key;
  if (!matchesTool(event) || !observerToolPattern.test(tool)) throw new Error("Invalid tool filter");
  return HOOK_OBSERVERS[event].key + "/" + tool;
}

/** null means an unregistered handler, empty string means all tools. */
export function observerTool(definition: {
  eventName: PrivateAlphaHookEventName; configurationKey: string | null;
}): string | null {
  const { eventName, configurationKey } = definition;
  const key = HOOK_OBSERVERS[eventName].key;
  if (configurationKey === key) return "";
  if (!matchesTool(eventName) || !configurationKey?.startsWith(key + "/")) return null;
  const tool = configurationKey.slice(key.length + 1);
  return observerToolPattern.test(tool) ? tool : null;
}
