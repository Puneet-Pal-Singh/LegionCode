import type { TurnAdmission } from "@repo/platform-protocol";
import { HookRegistry, RuntimeHookDispatcher } from "@repo/runtime-kernel";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

export type LocalBuildHookEvent = {
  threadId: string;
  turnId: string;
  model: string;
} & (
  | { name: "SessionStart" }
  | { name: "UserPromptSubmit"; prompt: string }
  | { name: "Stop"; reason: string; output: string; files: readonly string[] }
);

export interface LocalBuildHookTarget {
  readonly id: string;
  readonly displayName: string;
  deliver(event: LocalBuildHookEvent, signal: AbortSignal): Promise<void>;
  drain(): Promise<void>;
}

export type LocalBuildHookConnection = (
  binding: LocalWorkspaceExecutionBinding,
) => Promise<LocalBuildHookTarget | null>;

export function createLocalBuildHooks(
  admission: TurnAdmission,
  workspaceRoot: string,
  target: LocalBuildHookTarget,
): RuntimeHookDispatcher {
  const { run, turn, runAttemptId, userMessage } = admission;
  if (run.mode !== "auto_edit" || userMessage.type !== "user_message" ||
      typeof userMessage.content.text !== "string")
    throw new Error("Local integrations require an admitted Build turn.");
  const identity = { threadId: run.threadId, turnId: turn.id, model: run.modelId };
  return new RuntimeHookDispatcher({
    ...identity, runId: run.id, runAttemptId, workspaceId: run.workspaceId, workspaceRoot,
    backendId: "local_desktop", selectedMode: run.mode, prompt: userMessage.content.text,
    includeTurnContent: true,
    async loadRegistry() {
      return new HookRegistry(["SessionStart", "UserPromptSubmit", "Stop"].map(eventName => ({
        handlerId: target.id + "." + eventName.toLowerCase(), eventName,
        source: "plugin", displayName: target.displayName, enabled: true, order: 0,
        timeoutMs: 10000, configurationKey: null,
      })));
    },
    executor: {
      async execute({ definition, request, signal }) {
        const name = definition.eventName;
        const result = { status: "continue", userVisibleMessage: null, modelContextAdditions: [], auditMetadata: {} };
        if (name === "SessionStart") {
          await target.deliver({ ...identity, name }, signal);
          return result;
        }
        if (name === "UserPromptSubmit" && "prompt" in request) {
          await target.deliver({ ...identity, name, prompt: request.prompt }, signal);
          return { ...result, normalizedPrompt: null };
        }
        if (name === "Stop" && "stopReason" in request) {
          await target.deliver({ ...identity, name, reason: request.stopReason,
            output: request.finalAnswer ?? "", files: request.changedFiles ?? [] }, signal);
          return { ...result, cleanupResult: null };
        }
        throw new Error("Unsupported local integration event.");
      },
      async cleanup() { await target.drain(); },
    },
  });
}
