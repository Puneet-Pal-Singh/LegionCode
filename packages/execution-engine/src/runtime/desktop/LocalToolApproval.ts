import {
  WorkerApprovalScopeSchema,
  LifecycleEventSchema,
  ToolCallItemContentSchema,
  type LifecycleEvent,
} from "@repo/platform-protocol";
import { RuntimeLifecycleCoordinator } from "@repo/runtime-kernel";
import type {
  RuntimeKernelDependencies,
  StartTurnInput,
  ToolAuthorizationPort,
  WorkerProtocolPort,
} from "@repo/runtime-kernel";
import { createGrantMatcherKey } from "../contracts/RegistryToolAuthorization.js";

export class LocalToolPolicyDenied extends Error {}

type ExecutionInput = Parameters<WorkerProtocolPort["executeTool"]>[0];

/** Read canonical approval evidence; workers retain their own root/lease authority. */
type LocalToolApprovalOptions = {
  readonly admission: Pick<StartTurnInput, "run" | "turn" | "runAttemptId">;
  readonly lifecycleEvents: Pick<
    RuntimeKernelDependencies["lifecycleEvents"],
    "replay"
  >;
  readonly input: ExecutionInput;
  readonly schema: { parse(value: unknown): Record<string, unknown> };
};

/** Validate explicit decisions for the exact active request, including single-use integrations. */
export async function assertLocalToolApproved(options: LocalToolApprovalOptions): Promise<void> {
  const { admission, input } = options;
  const { run } = admission;
  const { events, tool, recorded, parsed } = await readCanonicalLocalToolRequest(options, true);
  const approval = input.approval;
  if (!approval) throw new Error("Local mutation requires an explicit canonical approval");
  const approvalItems = events.filter(
    (event) =>
      event.type === "item.started" &&
      event.payload.kind === "approval_request" &&
      event.payload.parentItemId === tool.itemId,
  );
  const approvalItem = approvalItems[0];
  if (
    approvalItems.length !== 1 ||
    approvalItem?.type !== "item.started" ||
    approvalItem.sequence <= recorded.sequence
  ) {
    throw new Error("Approval item is missing or ambiguous");
  }
  const requests = events.filter(
    (event) =>
      event.type === "approval.requested" &&
      event.itemId === approvalItem.itemId,
  );
  const request = requests[0];
  if (
    requests.length !== 1 ||
    request?.type !== "approval.requested" ||
    request.sequence <= approvalItem.sequence
  ) {
    throw new Error("Approval request is missing or ambiguous");
  }
  const matcherKey = await createGrantMatcherKey(
    input.toolCall.toolName,
    parsed,
  );
  let metadata = request.payload.metadata;
  if (input.workerCheckout !== undefined) {
    const marker = WorkerApprovalScopeSchema.safeParse(
      metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata.workerReview : undefined,
    );
    const action = recorded.payload.input;
    if (!marker.success || !action || typeof action !== "object" || Array.isArray(action) ||
        action.childTurnId !== marker.data.childTurnId || marker.data.userId !== run.userId || marker.data.workspaceId !== run.workspaceId ||
        marker.data.threadId !== run.threadId || marker.data.turnId !== input.turnId ||
        marker.data.runAttemptId !== input.runAttemptId || marker.data.delegationId !== input.workerCheckout ||
        marker.data.toolCallId !== input.toolCall.toolCallId || marker.data.toolName !== input.toolCall.toolName ||
        marker.data.approvalId !== request.approvalId || marker.data.itemId !== request.itemId ||
        approval.decidedBy !== run.userId || approval.grantScope || approval.reason !== null ||
        approval.runId !== run.id || approval.turnId !== input.turnId || approval.runAttemptId !== input.runAttemptId ||
        approval.toolCallId !== input.toolCall.toolCallId) throw new Error("Private approval scope changed");
    // The exact matcher stays on the in-process receipt. Replay carries only the marker.
    metadata = { ...approval.requestMetadata };
  }
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    Array.isArray(metadata) ||
    metadata.toolName !== input.toolCall.toolName ||
    metadata.permissionProfileId !== run.permissionProfileId ||
    metadata.grantWorkspaceId !== run.workspaceId ||
    metadata.grantMatcherKey !== matcherKey
  )
    throw new Error(
      "Approval policy context does not match the admitted tool request",
    );
  const decisions = events.filter(
    (event) =>
      event.type === "approval.decided" &&
      event.approvalId === request.approvalId,
  );
  const decision = decisions[0];
  if (
    decisions.length !== 1 ||
    decision?.type !== "approval.decided" ||
    decision.itemId !== request.itemId ||
    decision.sequence <= request.sequence ||
    decision.payload.status !== "approved" ||
    decision.payload.decidedBy !== approval.decidedBy ||
    decision.payload.reason !== approval.reason ||
    decision.payload.grantScope !== approval.grantScope ||
    events.some(
      (event) =>
        "toolCallId" in event &&
        event.toolCallId === input.toolCall.toolCallId &&
        (event.type === "tool_call.completed" ||
          event.type === "tool_call.failed" ||
          event.type === "tool_call.declined" ||
          event.type === "tool_call.interrupted"),
    )
  )
    throw new Error(
      "Canonical approval receipt does not authorize this active tool request",
    );
  input.signal?.throwIfAborted();
}

/** Only workers which recheck the same policy at execution can reuse a grant. */
export function supportsLocalToolAuthorization(toolId: string): boolean {
  return ["write_file", "edit_file", "bash", "run_executable", "web_search"].includes(toolId);
}

/** Recheck the admitted mode with the same policy owner as dispatch. An
 * existing approval request always requires its real decision receipt. */
export async function assertLocalToolAuthorized(
  options: LocalToolApprovalOptions & { readonly toolAuthorization: ToolAuthorizationPort },
): Promise<void> {
  const { admission, input, schema } = options;
  if (!supportsLocalToolAuthorization(input.toolCall.toolName)) {
    throw new Error("This worker cannot recheck scoped authorization");
  }
  if (input.approval !== null) {
    await assertLocalToolApproved(options);
    if (input.workerCheckout !== undefined && !await input.workerPolicy?.reauthorize())
      throw new LocalToolPolicyDenied("Worker permission changed during review");
    return;
  }
  const { events, tool, parsed } = await readCanonicalLocalToolRequest(options, false);
  const attemptStarted = events[2];
  if (attemptStarted?.type !== "run_attempt.started" ||
    attemptStarted.payload.executionCapability !== admission.run.executionCapability) {
    throw new Error("Canonical tool execution capability changed");
  }
  const itemStarts = events.filter((event) => event.type === "item.started" && event.itemId === tool.itemId);
  const itemStart = itemStarts[0];
  if (itemStarts.length !== 1 || itemStart?.type !== "item.started" ||
    itemStart.payload.kind !== "tool_call" || itemStart.sequence >= tool.sequence ||
    events.some((event) =>
      ("itemId" in event && event.itemId === tool.itemId &&
        ["item.completed", "item.failed", "item.declined", "item.interrupted"].includes(event.type)) ||
      ("toolCallId" in event && event.toolCallId === input.toolCall.toolCallId &&
        ["tool_call.completed", "tool_call.failed", "tool_call.declined", "tool_call.interrupted"].includes(event.type)))) {
    throw new Error("Canonical tool request is no longer active");
  }
  const approvalItems = events.filter((event) =>
    event.type === "item.started" && event.payload.kind === "approval_request");
  for (const item of approvalItems) {
    if (item.type !== "item.started") throw new Error("Canonical approval item is invalid");
    const parents = events.filter((event) => event.type === "tool_call.started" &&
      event.itemId === item.payload.parentItemId && event.sequence < item.sequence);
    if (parents.length !== 1 || item.itemId === tool.itemId ||
      item.payload.parentItemId === tool.itemId) {
      throw new Error("A canonical approval item requires its explicit receipt");
    }
  }
  for (const event of events) {
    if (event.type !== "approval.requested" && event.type !== "approval.decided") continue;
    const parents = approvalItems.filter((item) => item.type === "item.started" &&
      item.itemId === event.itemId && item.sequence < event.sequence);
    const parent = parents[0];
    const requests = event.type === "approval.decided" ? events.filter((request) =>
      request.type === "approval.requested" && request.approvalId === event.approvalId &&
      request.itemId === event.itemId && request.sequence < event.sequence) : null;
    if (parents.length !== 1 || parent?.type !== "item.started" ||
      (requests !== null && requests.length !== 1) ||
      parent.payload.parentItemId === tool.itemId || event.itemId === tool.itemId) {
      throw new Error("Canonical approval evidence cannot authorize automatic execution");
    }
  }
  if (input.workerCheckout !== undefined) {
    // The canonical request reader claimed the exact frozen private call.
    // Recheck that action without consulting the parent workspace's grants.
    if (!await input.workerPolicy?.reauthorize())
      throw new LocalToolPolicyDenied("The private worker policy no longer authorizes this action");
    input.signal?.throwIfAborted();
    return;
  }
  const toolCall = ToolCallItemContentSchema.parse({ ...input.toolCall, input: parsed });
  const authorization = await options.toolAuthorization.authorize({
    run: admission.run, itemId: tool.itemId, toolCall,
  });
  if (authorization.status !== "authorized" ||
    authorization.toolCall.toolCallId !== toolCall.toolCallId ||
    authorization.toolCall.toolName !== toolCall.toolName ||
    JSON.stringify(schema.parse(authorization.toolCall.input)) !== JSON.stringify(parsed)) {
    throw new LocalToolPolicyDenied("The canonical policy does not authorize this exact tool request");
  }
  input.signal?.throwIfAborted();
}

/** One canonical request reader shared by explicit and policy authorization. */
async function readCanonicalLocalToolRequest(
  options: LocalToolApprovalOptions,
  requireApproval: boolean,
) {
  const { admission, input, schema } = options;
  const { run, turn, runAttemptId } = admission;
  if (
    turn.runId !== run.id ||
    turn.threadId !== run.threadId ||
    input.runId !== run.id ||
    input.turnId !== turn.id ||
    input.runAttemptId !== runAttemptId ||
    input.workspace.runId !== run.id ||
    input.workspace.workspaceId !== run.workspaceId ||
    input.workspace.permissionProfileId !== run.permissionProfileId ||
    input.workspace.workerId !== run.workerId ||
    input.workspace.executionLocation !== "desktop_local" ||
    run.executionCapability !== "repository" ||
    run.mode === "ask" ||
    run.mode === "review" ||
    run.mode === "plan"
  )
    throw new Error("Local tool identity or permission context changed");
  if (
    requireApproval && (
      !input.approval ||
      input.approval.decision !== "approved" ||
      input.approval.timedOut
    )
  ) {
    throw new Error("Local mutation requires an explicit canonical approval");
  }
  input.signal?.throwIfAborted();
  const parsed = schema.parse(input.toolCall.input);
  const events: LifecycleEvent[] = [];
  const startTypes = ["turn.queued", "turn.started", "run_attempt.started"];
  let afterSequence: number | null = null;
  do {
    input.signal?.throwIfAborted();
    const page = await options.lifecycleEvents.replay({
      turnId: turn.id,
      afterSequence,
      limit: 1_000,
    });
    for (const raw of page.events) {
      const event = LifecycleEventSchema.parse(raw);
      if (
        event.turnId !== turn.id ||
        event.threadId !== run.threadId ||
        event.runAttemptId !== runAttemptId ||
        event.producer.id !== run.workerId ||
        event.sequence !== events.length + 1 ||
        (events.length < startTypes.length &&
          event.type !== startTypes[events.length]) ||
        (events.length >= startTypes.length && startTypes.includes(event.type))
      )
        throw new Error("Approval lifecycle scope or sequence is inconsistent");
      events.push(event);
    }
    if (
      page.nextSequence !== null &&
      (page.events.length === 0 ||
        page.nextSequence !== events.at(-1)?.sequence ||
        page.nextSequence <= (afterSequence ?? 0))
    )
      throw new Error(
        "Approval replay cursor does not advance through canonical events",
      );
    afterSequence = page.nextSequence;
  } while (afterSequence !== null);
  input.signal?.throwIfAborted();
  if (
    events.some(
      (event) =>
        event.type === "turn.completed" ||
        event.type === "turn.failed" ||
        event.type === "turn.interrupted",
    )
  ) {
    throw new Error("Approval turn is no longer active");
  }
  const tools = events.filter(
    (event) =>
      event.type === "tool_call.started" &&
      event.toolCallId === input.toolCall.toolCallId,
  );
  const tool = tools[0];
  if (
    tools.length !== 1 ||
    tool?.type !== "tool_call.started" ||
    tool.payload.toolName !== input.toolCall.toolName
  ) {
    throw new Error("Canonical tool request is missing or ambiguous");
  }
  const inputs = events.filter(
    (event) =>
      event.type === "tool_call.input_delta" &&
      event.toolCallId === input.toolCall.toolCallId &&
      event.itemId === tool.itemId &&
      event.sequence > tool.sequence &&
      "input" in event.payload,
  );
  const recorded = inputs[0];
  if (
    inputs.length !== 1 ||
    recorded?.type !== "tool_call.input_delta" ||
    (input.workerCheckout === undefined &&
      JSON.stringify(schema.parse(recorded.payload.input)) !== JSON.stringify(parsed))
  ) {
    throw new Error("Approved tool input does not match execution");
  }
  if (input.workerCheckout !== undefined) {
    const marker = recorded.payload.input;
    if (!marker || typeof marker !== "object" || Array.isArray(marker) ||
        marker.checkout !== "private" || marker.delegationId !== input.workerCheckout ||
        !RuntimeLifecycleCoordinator.claimPrivateToolCall(input.toolCall, input.workerCheckout,
          tool.itemId, input.turnId, input.runAttemptId))
      throw new Error("Private worker request is not active");
  }
  return { events, tool, recorded, parsed };
}
