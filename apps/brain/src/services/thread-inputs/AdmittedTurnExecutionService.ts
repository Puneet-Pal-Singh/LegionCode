import type { RunRecord } from "@repo/persistence";
import type {
  ResumeWorkspaceSnapshotRef,
  TurnScopeBootstrap,
} from "@repo/platform-protocol";
import {
  EnqueueThreadInputCommandSchema, workspaceIdFromExternalId,
  type ProtocolError,
} from "@repo/platform-protocol";
import { HandleChatRequest } from "../../application/chat/HandleChatRequest";
import type { Env } from "../../types/ai";
import { RunAdmissionService } from "../../runtime/RunAdmissionService";
import type { RunAdmissionLease } from "../../runtime/RunAdmissionLimiterClient";
import {
  executeViaRunEngineDurableObject,
  fetchRunRuntimeRoute,
} from "../../controllers/chat-runtime-helpers";
import { mapAgentIdToType } from "../../controllers/chat-request-helpers";
import { resolveAdmissionChatModelMetadata } from "../chat/ChatModelMetadataResolution";
import { validateChatReasoningEffort } from "../chat/ChatReasoningEffortPolicy";
import type { ChatModelMetadata } from "../chat/ChatModelMetadataResolver";
import { withTurnAdmissionRepository } from "../turn-admissions/TurnAdmissionPersistenceFactory";
import { BrainLifecycleEventStore } from "../lifecycle/BrainLifecycleEventStore";
import { settleOwnedStartupFailure } from "../../runtime/RuntimeLifecycleSettlement";
import type { PromptPublication } from "../PersistenceService";
import { ExecuteRunPayloadSchema } from "../../runtime/parsing/ExecuteRunPayloadSchema";
import { toRuntimeRunMode } from "../chat/RuntimeRunMode";
import type { AuthorizedWorkspaceRepositoryContext } from "../workspaces/AuthorizedWorkspaceRepositoryContext";

export interface AdmittedTurnExecution {
  readonly request: Request;
  readonly env: Env;
  readonly executionContext?: ExecutionContext;
  readonly sessionId: string;
  readonly run: RunRecord;
  readonly userId: string;
  readonly workspaceId: string;
  readonly correlationId: string;
  readonly identity: TurnScopeBootstrap;
  readonly admissionLease: RunAdmissionLease;
  readonly prompt: string;
  readonly promptMessageId: string;
  readonly sourceCommandId: string;
  readonly configuration: {
    readonly mode?: string;
    readonly providerId?: string | null;
    readonly modelId?: string | null;
    readonly proactiveDelegation?: boolean;
    readonly shareParentHistory?: boolean;
    readonly reasoningEffort?: import("@repo/shared-types").ReasoningEffort;
    readonly productMode?: import("@repo/shared-types").ProductMode;
    readonly harnessId?: "cloudflare-sandbox" | "local-sandbox";
  };
  readonly modelMetadata?: ChatModelMetadata;
  readonly resumeSnapshotRef?: ResumeWorkspaceSnapshotRef;
  readonly repository: AuthorizedWorkspaceRepositoryContext | null;
  readonly onStartupFailure: (error: unknown) => Promise<boolean>;
  readonly onDispatchSettled: () => Promise<void>;
}

export async function prepareAdmittedTurnModel(input: {
  readonly env: Env;
  readonly run: Pick<RunRecord, "id" | "providerId" | "modelId">;
  readonly userId: string;
  readonly workspaceId: string;
  readonly configuration: AdmittedTurnExecution["configuration"];
}): Promise<ChatModelMetadata> {
  const modelMetadata = await resolveAdmissionChatModelMetadata(input.env, {
    userId: input.userId, workspaceId: input.workspaceId, runId: input.run.id,
  }, {
    providerId:
      input.configuration.providerId ?? input.run.providerId ?? undefined,
    modelId: input.configuration.modelId ?? input.run.modelId ?? undefined,
  });
  const reasoningEffort = input.configuration.reasoningEffort;
  if (reasoningEffort) {
    const error = validateChatReasoningEffort(reasoningEffort, modelMetadata);
    if (error) throw new Error(error);
  }
  return modelMetadata;
}

/** Dispatches a transactionally admitted prompt through the same Brain use case as normal chat. */
export async function dispatchAdmittedTurn(
  input: AdmittedTurnExecution,
): Promise<void> {
  const dispatch = async () => {
    let executionPayload: Awaited<
      ReturnType<HandleChatRequest["execute"]>
    >["executionPayload"];
    try {
      const modelMetadata =
        input.modelMetadata ?? (await prepareAdmittedTurnModel(input));
      const userCommand = EnqueueThreadInputCommandSchema.shape.clientInputId.safeParse(input.sourceCommandId).success;
      const promptMessage = {
        id: input.promptMessageId,
        role: "user" as const,
        content: input.prompt,
      };
      const result = await new HandleChatRequest(input.env).execute(
        {
          sessionId: input.sessionId,
          runId: input.run.id,
          userId: input.userId,
          workspaceId: input.workspaceId,
          correlationId: input.correlationId,
          agentType: mapAgentIdToType("coding", input.correlationId),
          mode: toRuntimeRunMode(input.configuration.mode ?? input.run.mode),
          prompt: input.prompt,
          messages: [promptMessage],
          providerId:
            input.configuration.providerId ?? input.run.providerId ?? undefined,
          modelId:
            input.configuration.modelId ?? input.run.modelId ?? undefined,
          harnessId: input.configuration.harnessId,
          productMode: input.configuration.productMode,
          reasoningEffort: input.configuration.reasoningEffort,
          // Queue and resume admissions can replace the original client ID.
          proactiveDelegation: userCommand && input.configuration.proactiveDelegation === true,
          shareParentHistory: userCommand && input.configuration.shareParentHistory === true,
          contextWindowTokens: modelMetadata.contextWindow,
          pricing: modelMetadata.pricing,
          providerRuntimeRoute: modelMetadata.runtimeRoute,
          modelCapabilities: modelMetadata.capabilities,
          modelInputModalities: modelMetadata.inputModalities,
          repositoryBranch:
            input.run.branch ?? input.repository?.repositoryBranch,
          repositoryOwner: input.repository?.repositoryOwner,
          repositoryName: input.repository?.repositoryName,
          repositoryBaseUrl: input.repository?.repositoryBaseUrl,
          identity: input.identity,
          preAdmitted: {
            run: input.run,
            promptMessageId: input.promptMessageId,
            ...(input.resumeSnapshotRef
              ? { resumeSnapshotRef: input.resumeSnapshotRef }
              : {}),
          },
        },
        input.request.headers.get("Origin") ?? undefined,
      );
      ExecuteRunPayloadSchema.parse(result.executionPayload);
      executionPayload = result.executionPayload;
    } catch (error) {
      try {
        const settled = await input.onStartupFailure(error);
        if (settled) await input.onDispatchSettled();
      } catch {
        console.error(
          "[thread-input/startup] failed to settle pre-dispatch failure",
          {
            correlationId: input.correlationId,
            turnId: input.identity.turnId,
          },
        );
      }
      throw error;
    }
    const response = await executeViaRunEngineDurableObject(
      input.env,
      input.run.id,
      { ...executionPayload, admissionLease: input.admissionLease },
    );
    try {
      await new RunAdmissionService(input.env).releaseFreshRejectedAttempt({ lease: input.admissionLease }, response, {
        userId: input.userId, workspaceId: input.workspaceId, sessionId: input.sessionId, runId: input.run.id,
        threadId: input.identity.threadId, turnId: input.identity.turnId, runAttemptId: input.identity.runAttemptId,
      }, input.correlationId);
    } catch {
      console.warn("[run/admission] Rejected admitted-turn lease release remains unresolved");
    }
    await response.arrayBuffer();
    // The DO owns physical completion, capacity release and queue advancement.
    // Neither this ACK body nor a terminal projection proves original cleanup.
    if (!response.ok) {
      const error = new Error(
        `RunEngine rejected admitted turn with HTTP ${response.status}`,
      );
      throw error;
    }
  };

  const task = dispatch().catch((error: unknown) => {
    console.error("[thread-input/dispatch] admitted turn execution failed", {
      correlationId: input.correlationId,
      runId: input.run.id,
    });
    throw error;
  });
  if (input.executionContext) input.executionContext.waitUntil(task);
  // The started/resumed receipt must follow the DO's durable ownership ACK.
  // Actual execution continues under the DO's independent retained attempt.
  await task;
}

export async function settleUnclaimedStartupFailure(input: {
  readonly env: Env;
  readonly userId: string;
  readonly sessionId: string;
  readonly run: Pick<RunRecord, "id">;
  readonly workspaceId: string;
  readonly identity: TurnScopeBootstrap;
  readonly correlationId: string;
} & (
  | { readonly admissionLease: RunAdmissionLease; readonly replay?: never; readonly publication: PromptPublication | "thread" }
  | { readonly admissionLease: RunAdmissionLease; readonly replay?: never; readonly error: unknown }
  | { readonly admissionLease?: never; readonly replay: "timeout" | "confirm" }
)): Promise<boolean> {
  const { turnId, runAttemptId, threadId } = input.identity;
  const claimId = `settlement:${runAttemptId}`;
  const scope = {
    turnId, runAttemptId, threadId, claimId,
    runId: input.run.id, sessionId: input.sessionId,
    userId: input.userId, workspaceId: input.workspaceId,
  };
  const confirm = () => withTurnAdmissionRepository(input.env, repository =>
    repository.claimExecution({ ...scope, purpose: "confirm_no_exposure_settlement" }, async () => {
      throw new Error("Settlement confirmation cannot acquire an attempt.");
    }),
  );
  if (input.replay !== "confirm") {
    try {
      const claim = await withTurnAdmissionRepository(input.env, repository =>
        repository.claimExecution({ ...scope, purpose: "no_exposure_settlement" }, () =>
          new RunAdmissionService(input.env).confirmStartupSettlement(
            runAttemptId, input.admissionLease, input.correlationId,
          )),
      );
      if (claim.status !== "claimed") return false;
    } catch {
      // The transaction may have committed. Never retry the write or infer
      // ownership from the admission state alone.
      console.warn("[thread-input/startup] checking unconfirmed settlement claim", { turnId });
    }
  }

  // A fresh locked read also covers process loss between claim and append.
  const receipt = await confirm().catch(() => {
    console.warn("[thread-input/startup] settlement confirmation unavailable", { turnId });
    return null;
  });
  if (receipt?.status === "settled") return true;
  if (receipt?.status !== "committed") return false;
  const failure: ProtocolError = {
    code: "workspace_prepare_failed",
    message: input.replay === "timeout"
      ? "The Cloud task timed out before an agent started. Start a new task to try again."
      : "publication" in input && input.publication !== "thread"
        ? input.publication === "worker" ? "The admitted Cloud worker could not start." : "The admitted chat could not start."
        : "Runtime setup failed before execution began.",
    retryable: true,
    correlationId: input.correlationId || null,
    details: null,
  };
  let result;
  try {
    result = await settleOwnedStartupFailure({
      // This caller is reached only before the original runtime dispatch.
      disposition: { kind: "no_exposure" },
      store: new BrainLifecycleEventStore(input.env),
      claim: { turnId: input.identity.turnId, claimId },
      identity: {
        turnId: input.identity.turnId,
        runAttemptId: input.identity.runAttemptId,
        threadId: input.identity.threadId,
        workspaceId: workspaceIdFromExternalId(input.workspaceId),
        admittedWorkspaceId: input.workspaceId,
        userId: input.userId,
        sessionId: input.sessionId,
        runId: input.run.id,
        correlationId: input.correlationId,
        ...(input.identity.revisionOfTurnId
          ? { revisionOfTurnId: input.identity.revisionOfTurnId }
          : {}),
        ...(input.identity.continuationOfTurnId
          ? { continuationOfTurnId: input.identity.continuationOfTurnId }
          : {}),
        ...(input.identity.originalPromptId
          ? { originalPromptId: input.identity.originalPromptId }
          : {}),
      },
      // The claim transaction already installed the fence.
      markRecoveryRequired: (executionClaim) =>
        withTurnAdmissionRepository(input.env, (repository) =>
          repository.hasRecoveryClaim({ ...executionClaim, runAttemptId }),
        ),
      readAdmission: () =>
        withTurnAdmissionRepository(input.env, (repository) =>
          repository.getByTurnId(input.identity.turnId),
        ),
      interruptReason: null,
      failure,
    });
  } catch {
    console.warn("[thread-input/startup] checking unconfirmed terminal append", { turnId });
  }
  if (result?.status === "settled" || result?.status === "terminal_exists") {
    const terminal = result.terminalEvent;
    return terminal.turnId === turnId && terminal.runAttemptId === runAttemptId && terminal.threadId === threadId;
  }
  // Stop or a lost append ACK may have settled this exact fence. Never
  // re-append on an uncertain result or release quota for a different owner.
  return (await confirm().catch(() => null))?.status === "settled";
}

export async function readRunTerminal(
  env: Env,
  runId: string,
  turnId: string,
  expected?: { readonly threadId: string; readonly runAttemptId: string },
): Promise<"turn.completed" | "turn.failed" | "turn.interrupted" | null> {
  let afterSequence: number | null = null;
  while (true) {
    const query = new URLSearchParams({ turnId, limit: "1000" });
    if (afterSequence !== null)
      query.set("afterSequence", String(afterSequence));
    const response = await fetchRunRuntimeRoute(
      env,
      runId,
      "execution-engine-v1",
      {
        method: "GET",
        path: `/lifecycle-events?${query.toString()}`,
        headers: { Accept: "application/json" },
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as {
      events?: unknown;
      nextSequence?: unknown;
    };
    if (!Array.isArray(body.events)) return null;
    for (const event of body.events) {
      if (typeof event !== "object" || event === null || !("type" in event))
        continue;
      if (expected && (!("turnId" in event) || event.turnId !== turnId ||
          !("threadId" in event) || event.threadId !== expected.threadId ||
          !("runAttemptId" in event) || event.runAttemptId !== expected.runAttemptId)) continue;
      const type = (event as { type?: unknown }).type;
      if (
        type === "turn.completed" ||
        type === "turn.failed" ||
        type === "turn.interrupted"
      )
        return type;
    }
    if (body.events.length < 1_000 || typeof body.nextSequence !== "number")
      return null;
    if (body.nextSequence === afterSequence)
      throw new Error(`Lifecycle cursor did not advance for turn ${turnId}`);
    afterSequence = body.nextSequence;
  }
}
