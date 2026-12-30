import { RuntimeKernelError } from "@repo/runtime-kernel";
import type { TurnAdmission } from "@repo/platform-protocol/conversation";
import { codingToolRegistry } from "../tools/CodingToolRegistry.js";
import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";
import type {
  LocalCapturedExecutionPorts,
  LocalQuiescentWorker,
} from "./LocalTurnExecutionCapability.js";

/** Guards supplied real ports; it never creates capture, approval or lease truth. */
export async function prepareLocalCapturedExecution(
  admission: TurnAdmission,
  binding: LocalReadOnlyWorkspaceBinding,
  supplied: LocalCapturedExecutionPorts,
) {
  if (
    !supplied ||
    admission.run.mode !== "auto_edit" ||
    admission.run.executionCapability !== "repository" ||
    !supplied.worker?.awaitQuiescence ||
    !supplied.gitSnapshots?.captureSnapshot ||
    !supplied.gitSnapshots.getSnapshotDiff ||
    !supplied.turnArtifacts?.putSnapshot ||
    !supplied.turnArtifacts.putTurnDiff ||
    !supplied.mutationLease?.attempt ||
    !supplied.mutationLease.assertCurrent ||
    !supplied.mutationLease.assertSettlementCurrent ||
    !supplied.mutationLease.signal
  ) {
    throw new RuntimeKernelError(
      "tool_policy_denied",
      "Captured execution requires real worker, capture, quiescence and mutation-lease ports",
    );
  }
  const lease = supplied.mutationLease;
  const expected = {
    workspaceId: admission.run.workspaceId,
    threadId: admission.run.threadId,
    runId: admission.run.id,
    turnId: admission.turn.id,
    runAttemptId: admission.runAttemptId,
  };
  for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
    if (lease.attempt[key] !== expected[key])
      throw new RuntimeKernelError(
        "invalid_turn_identity",
        "Mutation lease belongs to a different exact attempt",
      );
  }
  const assertCurrent = async () => {
    binding.signal.throwIfAborted();
    lease.signal.throwIfAborted();
    await binding.assertCurrent();
    await lease.assertCurrent();
    binding.signal.throwIfAborted();
    lease.signal.throwIfAborted();
  };
  let toolsInFlight = 0;
  let toolDispatched = false;
  let startCaptureRequested = false;
  let terminalDrainStarted = false;
  let captureInProgress = false;
  let captureClosureUnknown = false;
  // Hold admission closed from capture preflight through the last lease check.
  const withCaptureGate = async <T>(operation: () => Promise<T>): Promise<T> => {
    if (captureInProgress || captureClosureUnknown) {
      throw new RuntimeKernelError(
        "worker_failed",
        "Another capture is in progress or its physical closure is unknown",
      );
    }
    captureInProgress = true;
    try {
      return await operation();
    } finally {
      captureInProgress = false;
    }
  };
  const runCaptureOperation = async <T>(
    operation: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      // Git can reject before its guardian/descendants close. A rejection is
      // never positive closure proof; retain this same attempt's root/fence.
      captureClosureUnknown = true;
      throw error;
    }
  };
  const drainOriginalWorker: LocalQuiescentWorker["awaitQuiescence"] = async (
    input,
  ) => {
    terminalDrainStarted = true;
    const closed = await supplied.worker.awaitQuiescence(input);
    return closed && toolsInFlight === 0;
  };
  const requireSettlementQuiescence = async () => {
    // Revoke aborts tools, but the host retains this exact writer fence/root until capture finishes.
    await lease.assertSettlementCurrent();
    // This drain excludes the capture itself and includes the original worker's
    // terminal stop/seal and any tool still in wrapper preflight.
    while (
      !(await drainOriginalWorker({
        turnId: expected.turnId,
        timeoutMs: 500,
      }))
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      await lease.assertSettlementCurrent();
    }
    await lease.assertSettlementCurrent();
  };
  const assertWorkspace = (workspace: {
    runId: string;
    filesystemRoot: string;
  }) => {
    if (
      workspace.runId !== expected.runId ||
      workspace.filesystemRoot !== binding.filesystemRoot
    ) {
      throw new RuntimeKernelError(
        "invalid_turn_identity",
        "Capture is outside its configured exact attempt",
      );
    }
  };
  await assertCurrent();
  const tools = selectLocalCapturedTools(supplied);
  const assertSnapshotRequest = (
    input: Parameters<typeof supplied.gitSnapshots.captureSnapshot>[0],
  ) => {
    assertWorkspace(input.workspace);
    if (input.snapshotKey !== expected.turnId)
      throw new RuntimeKernelError(
        "invalid_turn_identity",
        "Capture key does not match the admitted turn",
      );
  };
  const assertDispatchOpen = () => {
    if (captureInProgress || captureClosureUnknown || terminalDrainStarted)
      throw new RuntimeKernelError("worker_failed", "Captured tool dispatch is sealed");
  };
  const worker: LocalQuiescentWorker = {
    executionCapability: "guarded_mutation",
    leasedFileReads: supplied.worker.leasedFileReads,
    awaitQuiescence: async (input) => {
      if (
        input.turnId !== expected.turnId ||
        !Number.isFinite(input.timeoutMs) ||
        input.timeoutMs < 0 ||
        captureInProgress ||
        captureClosureUnknown
      )
        return false;
      const closed = await drainOriginalWorker(input);
      return closed && !captureInProgress && !captureClosureUnknown;
    },
    executeTool: async (input) => {
      assertDispatchOpen();
      toolsInFlight += 1;
      try {
        await assertCurrent();
        if (
          input.runId !== expected.runId ||
          input.turnId !== expected.turnId ||
          input.runAttemptId !== expected.runAttemptId ||
          input.workspace.workspaceId !== expected.workspaceId ||
          input.workspace.runId !== expected.runId ||
          input.workspace.filesystemRoot !== binding.filesystemRoot ||
          (!tools[input.toolCall.toolName] && !(supplied.supportsDelegation &&
            (input.toolCall.toolName === "subagent_spawn" || input.toolCall.toolName === "subagent_wait")))
        ) {
          throw new RuntimeKernelError(
            "invalid_turn_identity",
            "Captured tool is outside its configured exact attempt",
          );
        }
        assertDispatchOpen();
        toolDispatched = true;
        return await supplied.worker.executeTool({
          ...input,
          signal: input.signal
            ? AbortSignal.any([input.signal, lease.signal])
            : lease.signal,
        });
      } finally {
        toolsInFlight -= 1;
      }
    },
  };
  return {
    worker,
    signal: lease.signal,
    tools,
    turnArtifacts: supplied.turnArtifacts,
    gitSnapshots: {
      captureStartSnapshot: (
        input: Parameters<typeof supplied.gitSnapshots.captureSnapshot>[0],
      ) => withCaptureGate(async () => {
        assertSnapshotRequest(input);
        if (
          startCaptureRequested ||
          terminalDrainStarted ||
          toolDispatched ||
          toolsInFlight > 0
        ) {
          throw new RuntimeKernelError("worker_failed", "Start capture requires a pristine attempt");
        }
        startCaptureRequested = true;
        await assertCurrent();
        const activeSignal = await supplied.proveStartCapture?.(expected);
        if (!activeSignal) {
          throw new RuntimeKernelError(
            "worker_failed",
            "Original worker did not prove startup capture readiness",
          );
        }
        activeSignal.throwIfAborted();
        binding.signal.throwIfAborted();
        lease.signal.throwIfAborted();
        const result = await runCaptureOperation(() =>
          supplied.gitSnapshots.captureSnapshot(input),
        );
        assertWorkspace(result);
        await lease.assertSettlementCurrent();
        return result;
      }),
      captureSnapshot: (
        input: Parameters<typeof supplied.gitSnapshots.captureSnapshot>[0],
      ) => withCaptureGate(async () => {
        await requireSettlementQuiescence();
        assertSnapshotRequest(input);
        const result = await runCaptureOperation(() =>
          supplied.gitSnapshots.captureSnapshot(input),
        );
        assertWorkspace(result);
        await requireSettlementQuiescence();
        return result;
      }),
      getSnapshotDiff: (
        input: Parameters<typeof supplied.gitSnapshots.getSnapshotDiff>[0],
      ) => withCaptureGate(async () => {
        await requireSettlementQuiescence();
        assertWorkspace(input.workspace);
        assertWorkspace(input.start);
        assertWorkspace(input.terminal);
        const result = await runCaptureOperation(() =>
          supplied.gitSnapshots.getSnapshotDiff(input),
        );
        await requireSettlementQuiescence();
        return result;
      }),
      ...(supplied.gitSnapshots.captureResumeSnapshot
        ? {
            captureResumeSnapshot: (
              input: Parameters<
                NonNullable<typeof supplied.gitSnapshots.captureResumeSnapshot>
              >[0],
            ) => withCaptureGate(async () => {
              await requireSettlementQuiescence();
              assertWorkspace(input.workspace);
              assertWorkspace(input.terminal);
              const result = await runCaptureOperation(() =>
                supplied.gitSnapshots.captureResumeSnapshot!(input),
              );
              await requireSettlementQuiescence();
              return result;
            }),
          }
        : {}),
    },
  };
}

/** Select only actual registry definitions whose advertised backend requirements are met. */
export function selectLocalCapturedTools(
  supplied: Pick<
    LocalCapturedExecutionPorts,
    "availableToolIds" | "backendCapabilities" | "tools"
  >,
) {
  return Object.freeze(
    Object.fromEntries(
      supplied.availableToolIds.map((id) => {
        const definition = codingToolRegistry.getDefinition(id);
        const tool = supplied.tools[id];
        if (
          !definition ||
          !tool ||
          tool.parameters !== definition.inputSchema ||
          tool.execute !== undefined ||
          !definition.requiredBackendCapabilities.every((capability) =>
            supplied.backendCapabilities.includes(capability),
          )
        ) {
          throw new RuntimeKernelError(
            "tool_policy_denied",
            "Captured tool is not available from the canonical registry and backend",
          );
        }
        return [id, Object.freeze({ ...tool })];
      }),
    ),
  );
}
