import { TurnDiffPayloadSchema, type LifecycleEvent, type EventId } from "@repo/platform-protocol";
import type {
  RuntimeHookAuditAppender, RuntimeHookOrchestrationPort, RuntimeHookTriggerInput,
  RuntimeHookObservation,
} from "../ports.js";

type HookScope = Omit<RuntimeHookTriggerInput, "triggerEventId" | "auditAppender">;

/** One live attempt only. Drafts, replay, recovery and model retries never attach. */
export class LiveHookSession {
  private started = false;
  private changedFiles: string[] = [];
  private lastEventId: EventId;

  constructor(
    private readonly port: RuntimeHookOrchestrationPort,
    private readonly scope: HookScope,
    private readonly auditAppender: RuntimeHookAuditAppender,
    private readonly start: { sessionStart: LifecycleEvent; userPromptSubmit: LifecycleEvent },
  ) {
    this.lastEventId = start.userPromptSubmit.eventId;
  }

  async begin(): Promise<void> {
    await this.port.runSessionStart(this.input(this.start.sessionStart.eventId));
    // A rejected registry must never be consulted again during failure settlement.
    // Once started, retain Stop even if cancellation interrupts prompt dispatch.
    this.started = true;
    this.scope.signal?.throwIfAborted();
    await this.port.runUserPromptSubmit(this.input(this.start.userPromptSubmit.eventId));
    this.scope.signal?.throwIfAborted();
  }

  async committed(event: LifecycleEvent): Promise<void> {
    if (!this.started || !this.port.observe || event.type.startsWith("hook.")) return;
    this.lastEventId = event.eventId;
    if (event.type === "turn.diff_updated") {
      const diff = TurnDiffPayloadSchema.safeParse(event.payload.diff);
      if (diff.success && diff.data.turnId === this.scope.turn.id) {
        this.changedFiles = diff.data.files.flatMap(file =>
          file.status === "unchanged" ? [] :
          file.status === "renamed" && file.previousPath ? [file.previousPath, file.path] : [file.path]);
      }
      return;
    }
    const observation = describe(event);
    if (observation) {
      await this.port.observe(this.input(event.eventId, observation.eventName), observation);
    }
  }

  async stop(status: "completed" | "failed" | "interrupted", output: string): Promise<void> {
    if (!this.started) return;
    await this.port.observe?.(this.input(this.lastEventId, "Stop"), {
      eventName: "Stop", status, output, changedFiles: this.changedFiles,
    });
  }

  private input(
    triggerEventId: EventId,
    eventName?: RuntimeHookObservation["eventName"],
  ): RuntimeHookTriggerInput {
    // Interruption aborts model execution before the runtime settles open work.
    // Outcome observers still run under their own handler timeouts.
    const settling = eventName === "PostToolUse" || eventName === "PostCompact" || eventName === "Stop";
    return {
      ...this.scope,
      signal: settling ? undefined : this.scope.signal,
      auditAppender: this.auditAppender,
      triggerEventId,
    };
  }
}

function describe(event: LifecycleEvent): RuntimeHookObservation | undefined {
  switch (event.type) {
    case "delegation.observed": {
      const inspection = event.payload.inspection;
      if (!inspection || event.payload.provider !== "native" || !event.payload.cloudTask) return;
      const tool = { toolName: inspection.tool, toolCallId: inspection.id };
      return inspection.state === "running" ? { eventName: "PreToolUse", ...tool }
        : { eventName: "PostToolUse", ...tool,
            status: inspection.state === "denied" ? "declined" : inspection.state };
    }
    case "tool_call.started":
      if (!event.payload.toolName) return;
      return { eventName: "PreToolUse", toolName: event.payload.toolName, toolCallId: event.toolCallId };
    case "tool_call.completed":
    case "tool_call.failed":
    case "tool_call.interrupted":
    case "tool_call.declined":
      if (!event.payload.toolName) return;
      return {
        eventName: "PostToolUse", toolName: event.payload.toolName, toolCallId: event.toolCallId,
        status: event.type === "tool_call.completed" ? "completed" :
          event.type === "tool_call.failed" ? "failed" :
          event.type === "tool_call.declined" ? "declined" : "interrupted",
      };
    case "approval.requested": {
      const metadata = event.payload.metadata;
      const toolName = metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata.toolName : undefined;
      if (typeof toolName !== "string" || !toolName) return;
      return { eventName: "PermissionRequest", permissionRequestId: event.approvalId, toolName };
    }
    case "context_compaction.started":
      return { eventName: "PreCompact", mode: event.payload.mode };
    case "context_compaction.completed":
    case "context_compaction.failed":
      return { eventName: "PostCompact", mode: event.payload.mode,
        status: event.type === "context_compaction.completed" ? "completed" : "failed" };
  }
}
