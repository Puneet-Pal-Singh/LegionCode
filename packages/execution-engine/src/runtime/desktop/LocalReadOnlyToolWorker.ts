import type { RuntimeExecutionService } from "../types.js";
import type { NativeProviderToolTracker } from "../engine/KernelAgenticProvider.js";
import { JsonRecordSchema, type ThreadId } from "@repo/platform-protocol";
import type {
  WorkerProtocolPort,
  WorkerToolResult,
} from "@repo/runtime-kernel";
import {
  createCloudSandboxRunCapabilityManifest,
  RunCapabilityManifestSchema,
} from "../capabilities/RuntimeCapabilityManifest.js";
import { classifyToolFailure, RuntimeToolGateway } from "../engine/RuntimeToolGateway.js";
import type { RuntimeFolderReadScope } from "@repo/runtime-kernel/ports";
import { RuntimeWorkspaceScope } from "../engine/RuntimeWorkspaceScope.js";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";
import { LOCAL_READ_ONLY_TOOL_IDS } from "./LocalReadOnlyExecutionService.js";

export type LocalDelegationOperation = (
  input: Parameters<WorkerProtocolPort["executeTool"]>[0],
) => Promise<WorkerToolResult>;

/** Translates the existing registry/gateway result; RuntimeKernel alone appends lifecycle. */
export class LocalReadOnlyToolWorker implements WorkerProtocolPort {
  readonly executionCapability = "read_only" as const;
  private readonly operations = new Map<
    string,
    Set<Promise<WorkerToolResult>>
  >();

  constructor(
    private readonly executor: RuntimeExecutionService,
    private readonly threadId: ThreadId,
    private readonly toolTracker?: NativeProviderToolTracker,
    private readonly folder?: { readonly scope: RuntimeFolderReadScope; readonly root: string },
    private readonly delegate?: LocalDelegationOperation,
  ) {}

  executeTool(
    input: Parameters<WorkerProtocolPort["executeTool"]>[0],
  ): Promise<WorkerToolResult> {
    if (this.folder || input.workspace.runId !== input.runId ||
        input.workspace.executionLocation !== "desktop_local") {
      return Promise.resolve(failure("Local worker requires its canonical desktop workspace"));
    }
    if (this.delegate && (input.toolCall.toolName === "subagent_spawn" || input.toolCall.toolName === "subagent_wait")) {
      return this.track(input.turnId, this.delegate(input));
    }
    return this.track(input.turnId, this.executeReadTool(input, input.workspace.workspaceId, input.workspace.filesystemRoot));
  }

  executeFolderTool(input: Parameters<NonNullable<WorkerProtocolPort["executeFolderTool"]>>[0]): Promise<WorkerToolResult> {
    if (!this.folder || input.scope !== this.folder.scope) {
      return Promise.resolve(failure("Local worker requires its original folder admission"));
    }
    return this.track(input.scope.turnId, this.executeReadTool({
      ...input.scope, toolCall: input.toolCall, signal: input.signal,
    }, input.scope.workspaceId, this.folder.root));
  }

  private track(turnId: Parameters<WorkerProtocolPort["executeTool"]>[0]["turnId"], operation: Promise<WorkerToolResult>) {
    let pending = this.operations.get(turnId);
    if (!pending) {
      pending = new Set();
      this.operations.set(turnId, pending);
    }
    pending.add(operation);
    const remove = () => {
      pending.delete(operation);
      if (pending.size === 0) this.operations.delete(turnId);
    };
    void operation.then(remove, remove);
    return operation;
  }

  async awaitQuiescence(input: {
    readonly turnId: Parameters<WorkerProtocolPort["executeTool"]>[0]["turnId"];
    readonly timeoutMs: number;
  }): Promise<boolean> {
    const pending = this.operations.get(input.turnId);
    if (!pending?.size) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.allSettled([...pending]).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), input.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async executeReadTool(
    input: Pick<Parameters<WorkerProtocolPort["executeTool"]>[0], "runId" | "turnId" | "runAttemptId" | "toolCall" | "signal">,
    workspaceId: RuntimeFolderReadScope["workspaceId"],
    root: string,
  ): Promise<WorkerToolResult> {

    // This allowlist is a backend capability, independent of approval or model input.
    if (
      isPrivatePlanPath(input.toolCall.input.path) ||
      !LOCAL_READ_ONLY_TOOL_IDS.some((id) => id === input.toolCall.toolName)
    ) {
      return failure("Local read-only execution does not expose this tool");
    }
    // Reuse the pure registry manifest builder; override location/policies, never a cloud executor.
    const base = createCloudSandboxRunCapabilityManifest({
      runId: input.runId,
      workspaceRoot: root,
      artifactRoot: root,
      availableToolIds: LOCAL_READ_ONLY_TOOL_IDS,
    });
    const manifest = RunCapabilityManifestSchema.parse({
      ...base,
      executionLocation: "desktop_local",
      backendId: "desktop_local_read_only",
      filesystemPolicy: { ...base.filesystemPolicy, writable: false },
      unavailableCapabilities: base.unavailableCapabilities.filter(
        (capability) => capability.id !== "desktop_local",
      ),
    });
    const gateway = new RuntimeToolGateway({
      executor: this.executor,
      manifest,
      scope: new RuntimeWorkspaceScope({
        runId: input.runId,
        threadId: this.threadId,
        turnId: input.turnId,
        runAttemptId: input.runAttemptId,
        workspaceId,
        root,
      }),
    });
    this.toolTracker?.recordToolStarted(input.toolCall);
    const result = await gateway.execute({
      taskId: input.toolCall.toolCallId,
      toolName: input.toolCall.toolName,
      toolInput: {
        ...input.toolCall.input,
        description: input.toolCall.toolName,
      },
      signal: input.signal,
    });
    if (result.kind === "cancelled")
      return { kind: "cancelled", reason: "Local read cancelled" };
    if (result.kind === "failed") {
      const rejected = classifyToolFailure(result);
      this.toolTracker?.recordToolFailed(input.toolCall, rejected.failure.message, rejected.disposition === "terminal");
      return rejected;
    }
    this.toolTracker?.recordToolCompleted(input.toolCall, result.result);
    return {
      kind: "completed",
      output: JsonRecordSchema.parse({
        content: result.result.output?.content ?? "",
        metadata: result.result.output?.metadata ?? {},
      }),
    };
  }
}

function failure(message: string): WorkerToolResult {
  return {
    kind: "failed",
    disposition: "terminal",
    failure: {
      code: "policy_denied",
      message,
      details: null,
      retryable: false,
      correlationId: null,
    },
  };
}
