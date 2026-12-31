import { requestPreparationSettlement } from "../../services/thread-inputs/PreparationSettlement";
import { PersistenceService, type PromptPublication } from "../../services/PersistenceService";
import { DomainError, ValidationError } from "../../domain/errors";
import type { AgentType } from "@legioncode/execution-engine/runtime";
import { HandleChatRequest } from "../../application/chat";
import type { Env } from "../../types/ai";
import { errorResponse, withEngineHeaders } from "../../http/response";
import { mapAgentIdToType } from "../../controllers/chat-request-helpers";
import {
  executeViaRunEngineDurableObject,
  extractPromptFromMessages,
  resolveRuntimeTarget,
} from "../../controllers/chat-runtime-helpers";
import { RunAdmissionService } from "../../runtime/RunAdmissionService";
import { resolveAdmissionChatModelMetadata } from "../../services/chat/ChatModelMetadataResolution";
import type { ChatModelMetadata } from "../../services/chat/ChatModelMetadataResolver";
import { validateChatReasoningEffort } from "../../services/chat/ChatReasoningEffortPolicy";
import {
  applySubmittedClientMessageId,
  summarizeCoreMessages,
} from "../../services/chat/SubmittedClientMessagePolicy";
import { formatDiagnosticLogLine } from "../../lib/diagnostic-log";
import type { AuthenticatedChatRequest } from "../../controllers/ChatRequestBoundary";
import type { BackgroundTaskOwner } from "../../services/thread-titles";
import type { HostedChatSubmissionResult } from "@repo/platform-protocol";

export function hostedChatSubmissionResult(
  response: Response,
): HostedChatSubmissionResult {
  return {
    runtimeStatus: response.status,
    runId: response.headers.get("X-Run-Id"),
    threadId: response.headers.get("X-Thread-Id"),
    turnId: response.headers.get("X-Turn-Id"),
    runAttemptId: response.headers.get("X-Run-Attempt-Id"),
  };
}

export function hostedChatSubmissionAckHeaders(
  response: Response,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of ["X-Run-Id", "X-Thread-Id", "X-Turn-Id", "X-Run-Attempt-Id"]) {
    const value = response.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return headers;
}

/** Keep the runtime response's unused body branch owned after App Server ACK dispatch. */
export function scheduleHostedChatResponseDrain(
  response: Response,
  executionContext: ExecutionContext,
): void {
  executionContext.waitUntil(
    response.arrayBuffer().catch((error: unknown) => {
      console.error("[chat/runtime] App Server response drain failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }),
  );
}

/** Runs the existing authorized chat submission through its canonical admission and runtime owners. */
export async function submitHostedChat(
  req: Request,
  chatRequest: AuthenticatedChatRequest,
  env: Env,
  backgroundTaskOwner?: BackgroundTaskOwner,
  executionContext?: ExecutionContext,
): Promise<Response> {
  const {
    body,
    correlationId,
    sessionId,
    runId,
    userId,
    workspaceId,
    identity,
  } = chatRequest;
  const admissionService = new RunAdmissionService(env);
  let nativeOwnershipTransferred = false;
  let publication: PromptPublication | undefined;
  let admissionGrant:
    | Awaited<ReturnType<RunAdmissionService["enforce"]>>
    | undefined;

  const coreMessages = applySubmittedClientMessageId(
    chatRequest.imageInput.messages,
    body.clientMessageId,
    correlationId,
  );
  console.log(
    `[chat/request] ${correlationId} normalizedMessages=${summarizeCoreMessages(coreMessages)}`,
  );

  const prompt = extractPromptFromMessages(coreMessages, correlationId);
  const admissionInput = {
    userId,
    workspaceId,
    threadId: identity.threadId,
    runAttemptId: identity.runAttemptId,
    mode: body.mode,
    workflowIntent: body.workflowIntent,
  };

  const submittedMessage = coreMessages[coreMessages.length - 1];
  let preserveLease = false;
  try {
    if (!submittedMessage || submittedMessage.role !== "user")
      throw new ValidationError("Latest chat message must be the submitted user prompt", "LATEST_MESSAGE_NOT_USER", correlationId);
    await new PersistenceService(env).assertNativeRootAdmissionAllowed({
      sessionId, runId, userId, workspaceId, identity, message: submittedMessage,
    });
    admissionGrant = await admissionService.enforce(
      admissionInput,
      correlationId,
    );

    const executionStartedAt = Date.now();
    const useCase = new HandleChatRequest(env);
    const trustedModelMetadata: ChatModelMetadata =
      await resolveAdmissionChatModelMetadata(env, { userId, workspaceId, runId }, {
        providerId: body.providerId,
        modelId: body.modelId,
      });

    const reasoningEffortError = validateChatReasoningEffort(
      body.reasoningEffort,
      trustedModelMetadata,
    );
    if (reasoningEffortError) {
      return errorResponse(
        req,
        env,
        reasoningEffortError,
        400,
        "UNSUPPORTED_REASONING_EFFORT",
      );
    }

    const useCaseStartedAt = Date.now();
    const useCaseResult = await useCase.execute(
      {
        sessionId,
        runId,
        userId,
        workspaceId,
        correlationId,
        agentType: mapAgentIdToType(body.agentId, correlationId),
        mode: body.mode,
        prompt,
        messages: coreMessages,
        providerId: body.providerId,
        modelId: body.modelId,
        harnessId: body.harnessId,
        orchestratorBackend: body.orchestratorBackend,
        executionBackend: body.executionBackend,
        harnessMode: body.harnessMode,
        authMode: body.authMode,
        productMode: body.productMode,
        workflowIntent: body.workflowIntent,
        workflowEntrypoint: body.workflowEntrypoint,
        repositoryOwner: body.repositoryOwner,
        repositoryName: body.repositoryName,
        repositoryBranch: body.repositoryBranch,
        repositoryBaseUrl: body.repositoryBaseUrl,
        contextWindowTokens: trustedModelMetadata.contextWindow,
        pricing: trustedModelMetadata.pricing,
        providerRuntimeRoute: trustedModelMetadata.runtimeRoute,
        modelCapabilities: trustedModelMetadata.capabilities,
        modelInputModalities: trustedModelMetadata.inputModalities,
        reasoningEffort: body.reasoningEffort,
        proactiveDelegation: body.proactiveDelegation,
        shareParentHistory: body.shareParentHistory,
        tools: body.tools,
        identity,
        backgroundTaskOwner,
        onPromptCommitted: (kind) => { publication = kind; },
      },
      req.headers.get("Origin") || undefined,
    );
    const useCaseElapsedMs = Date.now() - useCaseStartedAt;

    const runEngineStartedAt = Date.now();
    console.log(
      formatDiagnosticLogLine("chat/runtime", "dispatching-run-engine", {
        correlationId,
        runId,
        sessionId,
        providerId: body.providerId ?? null,
        modelId: body.modelId ?? null,
        mode: body.mode,
        clientMessageId: body.clientMessageId ?? null,
      }),
    );
    // The runtime fences the SQL claim. No separate limiter read can strand
    // a committed ordinary prompt between publication and dispatch.
    // Transfer before transport: a lost ACK can still leave a claimed attempt.
    nativeOwnershipTransferred = true;
    const doResponse = await executeViaRunEngineDurableObject(
      env,
      runId,
      { ...useCaseResult.executionPayload, admissionLease: admissionGrant.lease },
    );
    try {
      await admissionService.releaseFreshRejectedAttempt(admissionGrant, doResponse, {
        userId, workspaceId, sessionId, runId, threadId: identity.threadId,
        turnId: identity.turnId, runAttemptId: identity.runAttemptId,
      }, correlationId);
    } catch {
      console.warn("[run/admission] Rejected attempt lease release remains unresolved");
    }
    const runtimeTarget = resolveRuntimeTarget(
      env,
      useCaseResult.executionPayload.input.orchestratorBackend,
    );
    const runEngineElapsedMs = Date.now() - runEngineStartedAt;
    console.log(
      formatDiagnosticLogLine("chat/runtime", "run-engine-returned", {
        correlationId,
        runId,
        sessionId,
        responseStatus: doResponse.status,
        runtimeTarget,
        elapsedMs: runEngineElapsedMs,
      }),
    );
    console.log(
      formatDiagnosticLogLine("chat/runtime", "timing", {
        correlationId,
        runId,
        sessionId,
        useCaseMs: useCaseElapsedMs,
        runEngineMs: runEngineElapsedMs,
        handleMs: Date.now() - executionStartedAt,
      }),
    );

    return withEngineHeaders(req, env, doResponse, runId, runtimeTarget);
  } catch (error) {
    if (publication && admissionGrant && !nativeOwnershipTransferred) {
      const worker = publication === "worker";
      preserveLease = true;
      if (submittedMessage && "id" in submittedMessage && typeof submittedMessage.id === "string") {
        preserveLease = !(await requestPreparationSettlement(env, {
          userId, sessionId, runId, identity, publication,
          clientMessageId: submittedMessage.id, admissionLease: admissionGrant.lease,
        }));
      }
      if (!worker) {
        throw new DomainError("RUN_STARTUP_UNCONFIRMED", "Check the saved status of this attempt.", 503, true, correlationId);
      }
      throw new ValidationError("Cloud worker startup could not be confirmed.", "CLOUD_STARTUP_UNCONFIRMED", correlationId);
    }
    console.error(
      formatDiagnosticLogLine("chat/runtime", "run-engine-failed", {
        correlationId,
        runId,
        sessionId,
      }),
    );
    throw error;
  } finally {
    if (admissionGrant && !nativeOwnershipTransferred && !preserveLease) {
      await admissionService.release(admissionGrant, correlationId);
    }
  }
}
