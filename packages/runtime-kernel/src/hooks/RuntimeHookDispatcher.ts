import { HookRuntimeContextSchema, type HookRuntimeContext } from "@repo/hook-protocol";
import type { RuntimeHookObservation, RuntimeHookOrchestrationPort, RuntimeHookTriggerInput } from "../ports.js";
import { HookRunner } from "./HookRunner.js";
import { CanonicalHookAuditSink } from "./CanonicalHookAuditSink.js";
import { SystemHookClock, WebCryptoHookInvocationIdFactory, WebCryptoHookPayloadDigester } from "./HookRuntimeDefaults.js";
import type { HookExecutorPort } from "./HookRuntimePorts.js";
import type { HookRegistry } from "./HookRegistry.js";

interface AttemptHooks {
  runId: string;
  threadId: string;
  turnId: string;
  runAttemptId: string;
  workspaceId: string;
  workspaceRoot: string;
  backendId: string;
  prompt: string;
  selectedMode: "auto_edit" | "plan";
  loadRegistry(): Promise<HookRegistry>;
  executor: HookExecutorPort;
  includeTurnContent?: boolean;
}

/** Bound to one admitted attempt. Only adapters explicitly given content can export it. */
export class RuntimeHookDispatcher implements RuntimeHookOrchestrationPort {
  private registry?: Promise<HookRegistry>;
  constructor(private readonly scope: AttemptHooks) {}

  async runSessionStart(input: RuntimeHookTriggerInput) {
    const { context, runner } = await this.prepare(input);
    await runner.run("SessionStart", {
      context, source: "run_attach", initialWorkspaceManifestRef: null,
      capabilityManifestRef: `runtime-capabilities/${context.capabilityManifestId}`,
    }, input);
  }

  async runUserPromptSubmit(input: RuntimeHookTriggerInput) {
    const { context, runner } = await this.prepare(input);
    await runner.run("UserPromptSubmit", {
      context, prompt: this.scope.prompt, selectedMode: this.scope.selectedMode,
      attachments: [], selectedFiles: [],
    }, input);
  }

  async observe(input: RuntimeHookTriggerInput, event: RuntimeHookObservation) {
    const { context, runner } = await this.prepare(input);
    switch (event.eventName) {
      case "Stop":
        await runner.run("Stop", {
          context, stopReason: event.status === "interrupted" ? "cancelled" : event.status,
          latestRunSummaryRef: null, changedFilesRef: null, pendingApprovalsRef: null, error: null,
          ...(this.scope.includeTurnContent ? { finalAnswer: event.output, changedFiles: [...event.changedFiles] } : {}),
        }, input);
        break;
      case "PermissionRequest":
        await runner.run("PermissionRequest", {
          context, permissionRequestId: event.permissionRequestId, toolName: event.toolName,
          actionKind: "tool", requestedAction: {}, policyDecision: "ask",
          policyReason: "Tool execution requires approval.",
        }, input);
        break;
      default: {
        const { eventName, ...details } = event;
        await runner.run(eventName, { ...details, context }, input);
      }
    }
  }

  private async prepare(input: RuntimeHookTriggerInput) {
    const { run, turn, workspace } = input;
    const scope = this.scope;
    if (run.threadId !== turn.threadId || run.id !== turn.runId ||
        run.id !== scope.runId || run.threadId !== scope.threadId || turn.id !== scope.turnId ||
        input.runAttemptId !== scope.runAttemptId || run.workspaceId !== workspace.workspaceId ||
        run.workspaceId !== scope.workspaceId || workspace.filesystemRoot !== scope.workspaceRoot) {
      throw new Error("Hook runtime scope mismatch.");
    }
    const context = HookRuntimeContextSchema.parse({
      threadId: run.threadId, runId: run.id, turnId: turn.id, workspaceId: run.workspaceId,
      workspaceRoot: workspace.filesystemRoot, executionLocation: workspace.executionLocation,
      backendId: scope.backendId, modelId: run.modelId, providerId: run.providerId,
      permissionMode: "ask", capabilityManifestId: run.id.replace(/^run_/, "wsm_"), transcriptRef: null,
    });
    this.registry ??= scope.loadRegistry();
    const runner = new HookRunner({
      registry: await this.registry, executor: scope.executor,
      auditSink: new CanonicalHookAuditSink({ runId: run.id, threadId: run.threadId }, input.auditAppender),
      digester: new WebCryptoHookPayloadDigester(), invocationIds: new WebCryptoHookInvocationIdFactory(),
      clock: new SystemHookClock(),
      scopeAuthorizer: {
        async assertAuthorized(candidate: HookRuntimeContext) {
          if (JSON.stringify(candidate) !== JSON.stringify(context)) throw new Error("Hook context changed.");
        },
      },
    });
    return { runner, context };
  }
}
