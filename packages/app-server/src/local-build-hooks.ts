import type { TurnAdmission } from "@repo/platform-protocol";
import { createHookObserverExecutor, HookRegistry, RuntimeHookDispatcher, type HookDefinition } from "@repo/runtime-kernel";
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

type CommandPin = Readonly<{ path: string; sha256: string }>;
type LocalObserver = HookDefinition & { command?: CommandPin };

/** Only this metadata can reach a user-approved command, even with Entire connected. */
export interface LocalCommandHookEvent {
  readonly hook_event_name: HookDefinition["eventName"];
  readonly session_id: string;
  readonly turn_id: string;
  readonly cwd: string;
  readonly model: string;
  readonly tool_name?: string;
  readonly tool_use_id?: string;
  readonly status?: string;
  readonly reason?: string;
}

export interface LocalCommandHookTarget {
  deliver(
    definition: HookDefinition, command: CommandPin, event: LocalCommandHookEvent, signal: AbortSignal,
  ): Promise<void>;
  drain(): Promise<void>;
}

export type LocalCommandHookConnection = (binding: LocalWorkspaceExecutionBinding) => LocalCommandHookTarget;

export type LocalBuildObservers = (
  workspace: LocalWorkspaceExecutionBinding["workspace"],
) => Promise<readonly LocalObserver[]>;

export function createLocalBuildHooks(
  admission: TurnAdmission,
  workspaceRoot: string,
  target: LocalBuildHookTarget | null,
  definitions: readonly LocalObserver[] = [],
  commands?: LocalCommandHookTarget,
): RuntimeHookDispatcher {
  const { run, turn, runAttemptId, userMessage } = admission;
  if (run.mode !== "auto_edit" || userMessage.type !== "user_message" ||
      typeof userMessage.content.text !== "string")
    throw new Error("Local integrations require an admitted Build turn.");
  const identity = { threadId: run.threadId, turnId: turn.id, model: run.modelId };
  const observers = createHookObserverExecutor();
  // Host-specific paths and hashes never enter the strict registry or lifecycle.
  const pins = new Map<string, CommandPin>();
  const configured = definitions
    .filter(row => row.source === "user" || row.source === "project")
    .map(({ command, ...definition }) => {
      if (command && definition.enabled) pins.set(definition.handlerId, { ...command });
      return definition;
    });
  const plugins = target ? ["SessionStart", "UserPromptSubmit", "Stop"].map(eventName => ({
    handlerId: target.id + "." + eventName.toLowerCase(), eventName,
    source: "plugin", displayName: target.displayName, enabled: true, order: 0,
    timeoutMs: 10000, configurationKey: null,
  })) : [];
  return new RuntimeHookDispatcher({
    ...identity, runId: run.id, runAttemptId, workspaceId: run.workspaceId, workspaceRoot,
    backendId: "local_desktop", selectedMode: run.mode, prompt: userMessage.content.text,
    includeTurnContent: !!target,
    async loadRegistry() {
      return new HookRegistry([...plugins, ...configured]);
    },
    executor: {
      async execute(input) {
        const { definition, request, signal } = input;
        if (definition.source !== "plugin") {
          // Validate the registered handler first. Command stdout can never
          // replace the passive observer's decision or supply model context.
          const outcome = await observers.execute(input);
          const pin = pins.get(definition.handlerId);
          if (pin) {
            if (!commands) throw new Error("Local hook commands are unavailable.");
            await commands.deliver(definition, pin, {
              hook_event_name: definition.eventName,
              session_id: identity.threadId, turn_id: identity.turnId,
              cwd: workspaceRoot, model: identity.model,
              ...("toolName" in request ? { tool_name: request.toolName } : {}),
              ...("toolCallId" in request ? { tool_use_id: request.toolCallId } : {}),
              ...("status" in request ? { status: request.status } : {}),
              ...("stopReason" in request ? { reason: request.stopReason } : {}),
            }, signal);
          }
          return outcome;
        }
        if (!target) throw new Error("Missing local hook target.");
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
      async cleanup(input) {
        if (input.definition.source === "plugin") return target?.drain();
        if (pins.has(input.definition.handlerId)) await commands?.drain();
        await observers.cleanup(input);
      },
    },
  });
}
