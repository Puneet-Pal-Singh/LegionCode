import { CommitPageSchema } from "@repo/shared-types";
import {
  AppServerOperationError,
  type AppServerComposition,
} from "@legioncode/app-server/server";
import type {
  CompactTurnRequest,
  CompactTurnResponse,
  GetTurnDiffRequest,
  GetTurnDiffResponse,
  LifecycleEvent,
  ReplayLifecycleEventsRequest,
  ReplayLifecycleEventsResponse,
  SubmitLifecycleApprovalRequest,
  SubmitUserInputResponseRequest,
} from "@repo/platform-protocol";
import {
  TurnPermissionsResultSchema,
  CompactTurnResponseSchema,
  GetTurnDiffResponseSchema,
  LifecycleEventSchema,
  ProtocolErrorSchema,
  ReplayLifecycleEventsResponseSchema,
  NativeExecutionRecoveryProjectionSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  runIdFromTurnId,
} from "@repo/platform-protocol";
import { fetchRunRuntimeRoute } from "../../controllers/chat-runtime-helpers";
import { HOSTED_TURN_DIFF_OWNER_HEADER } from "../../services/edit-artifacts/HostedTurnDiffReader";
import { RECEIPT_SELECTION_HEADER } from "../../runtime/NativeReceiptReplay";
import { resolveHostedResourceProof } from "./HostedResourceScope";
import { isDomainError } from "../../domain/errors";
import { getAuthenticatedUserSession, isSessionStoreUnavailableError } from "../../services/AuthService";
import { withTurnAdmissionRepository } from "../../services/turn-admissions/TurnAdmissionPersistenceFactory";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { settleUnclaimedStartupFailure } from "../../services/thread-inputs/AdmittedTurnExecutionService";
import { buildAdmissionPolicy } from "../../runtime/RunAdmissionPolicy";
import { admissionIdentity } from "./HostedTurnScope";
import type { Env } from "../../types/ai";
import { z } from "zod";

type HostedLifecycleService = NonNullable<AppServerComposition["hostedLifecycleOperationsService"]>;

/** Existing lifecycle reads and commands composed with the App Server's verified cookie principal. */
export function composeHostedLifecycleOperations(
  request: Request,
  env: Env,
  userId: string,
): HostedLifecycleService {
  return {
    replayLifecycleEvents: (params) => replay(request, env, userId, params),
    getTurnDiff: (params) => getDiff(request, env, userId, params),
    async getCommitReview(params) {
      const runId = runIdFromTurnId(params.turnId);
      if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
      const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
        method: "POST", path: "/commit-review", body: JSON.stringify(params),
        headers: { "Content-Type": "application/json", "x-legioncode-approval-owner": userId },
        signal: request.signal,
      });
      if (!response.ok) throw notFound("Review expired or no longer pending. Request a new review.");
      return CommitPageSchema.parse(await response.json());
    },
    submitLifecycleApproval: (params) => submitApproval(request, env, userId, params),
    submitUserInputResponse: (params) => submitUserInputResponse(request, env, userId, params),
    async turnPermissions(params) {
      const runId = runIdFromTurnId(params.turnId);
      try {
        if (!params.sessionId || !(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
        const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
          method: "POST",
          path: "/permissions",
          body: JSON.stringify(params),
          headers: { "Content-Type": "application/json" },
          signal: request.signal,
        });
        return await readRuntimeResponse(response, TurnPermissionsResultSchema);
      } catch (error) {
        throw mapLifecycleFailure(error);
      }
    },
    compactTurn: (params) => compact(request, env, userId, params),
  };
}

async function authorizeReceiptReplay(
  request: Request, env: Env, userId: string, turnId: ReplayLifecycleEventsRequest["turnId"],
  selection: NonNullable<ReplayLifecycleEventsRequest["receiptSelection"]>,
) {
  const runId = runIdFromTurnId(turnId);
  const admission = await withTurnAdmissionRepository(env, repository => repository.getByTurnId(turnId));
  if (!admission ||
      admission.userId !== userId || admission.turnId !== turnId || admission.runId !== runId ||
      admission.sessionId !== selection.sessionId || admission.threadId !== selection.threadId ||
      admission.runAttemptId !== selection.runAttemptId) throw notFound("Run not found");

  const binding = admission.nativeProviderBinding?.scope;
  if (binding && (binding.userId !== userId || binding.workspaceId !== admission.workspaceId || binding.runId !== runId ||
      binding.sessionId !== selection.sessionId || binding.threadId !== selection.threadId ||
      binding.turnId !== turnId || binding.runAttemptId !== selection.runAttemptId)) throw notFound("Run not found");

  const { scope, run } = await resolveHostedResourceProof(request, env, userId, crypto.randomUUID(), runId, admission.sessionId)
    .catch(error => {
      if (isDomainError(error) && error.status < 500) throw notFound("Run not found");
      throw error;
    });
  if (!run && admission.state !== "reserved") throw notFound("Run not found");
  if (admission.workspaceId && scope.workspaceId !== admission.workspaceId) throw notFound("Run not found");
  const auth = await getAuthenticatedUserSession(request, env);
  if (!auth?.cloudAccess || auth.userId !== userId) {
    throw new AppServerOperationError(403, "forbidden", "Cloud access required");
  }
  // Selection pins the replay identity even when this attempt has no receipts to read.
  const eligible = Boolean(binding && admission.state === "admitted" && admission.executionState === "settled" &&
    admission.admittedAt && admission.workspaceId && run?.workspaceId);
  return { admission, run, eligible };
}

async function replay(
  request: Request,
  env: Env,
  userId: string,
  params: ReplayLifecycleEventsRequest,
): Promise<ReplayLifecycleEventsResponse> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    const selection = params.receiptSelection;
    if (!selection) {
      const ownsRun = await verifyRunOwnership(env, runId, userId);
      const reservedAdmission = !ownsRun && await withTurnAdmissionRepository(env, async (repository) => {
        const admission = await repository.getByTurnId(params.turnId);
        if (!admission || admission.userId !== userId || admission.runId !== runId) return false;
        if (admission.state === "reserved") return true;
        return verifyRunOwnership(env, runId, userId);
      });
      if (!ownsRun && !reservedAdmission) throw notFound("Run not found");
    }

    const query = new URLSearchParams({ turnId: params.turnId });
    if (params.afterSequence != null) query.set("afterSequence", String(params.afterSequence));
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.includeDiagnostics && env.ENVIRONMENT === "development") query.set("diagnostics", "1");
    if (params.waitForChange) query.set("waitForChange", "1");
    const readPage = async () => {
      const before = selection && await authorizeReceiptReplay(request, env, userId, params.turnId, selection);
      const page = await readRuntimeResponse(
        await fetchRunRuntimeRoute(env, runId, params.backend ?? "execution-engine-v1", {
          method: "GET",
          path: `/lifecycle-events?${query.toString()}`,
          ...(before?.eligible && { headers: { [RECEIPT_SELECTION_HEADER]: JSON.stringify({ turnId: params.turnId, receiptSelection: selection }) } }),
          signal: request.signal,
        }),
        ReplayLifecycleEventsResponseSchema,
      );
      const summary = page.nativeReceipts;
      if (!before?.eligible && (summary || page.nativeReceiptError || page.nativeReceiptsPending)) throw notFound("Run not found");
      const after = selection && await authorizeReceiptReplay(request, env, userId, params.turnId, selection);
      if (selection && after) {
        if (before?.eligible && (!after.eligible || after.admission.workspaceId !== before.admission.workspaceId ||
            after.admission.admittedAt !== before.admission.admittedAt ||
            after.admission.requestFingerprint !== before.admission.requestFingerprint)) throw notFound("Run not found");
        if (page.events.some(event => event.turnId !== params.turnId || event.threadId !== selection.threadId ||
            event.runAttemptId !== selection.runAttemptId)) throw notFound("Run not found");
        if (summary && (summary.turnId !== params.turnId || summary.sessionId !== selection.sessionId ||
            summary.threadId !== selection.threadId || summary.runAttemptId !== selection.runAttemptId)) {
          throw notFound("Run not found");
        }
        // Settlement may have committed with this terminal after the first check.
        // Let the reader publish it before requesting accounting for just that event.
        const last = page.events.at(-1);
        if (!before?.eligible && after.eligible && last &&
            (last.type === "turn.completed" || last.type === "turn.failed" || last.type === "turn.interrupted")) {
          return { page: { ...page, nativeReceiptsPending: true as const }, verified: after };
        }
      }
      return { page, verified: after };
    };
    const { page: replay, verified } = await readPage();
    if (params.backend !== undefined && params.backend !== "execution-engine-v1") return replay;
    // A terminal page is already settled and never receives a recovery projection.
    if (replay.events.some(event => event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted")) return replay;
    // The cookie principal and actual PG run/admission tuple own this projection.
    // No private claim identity or physical-closure assertion crosses this DTO.
    const admission = verified ? verified.admission : await withTurnAdmissionRepository(env, repository => repository.getByTurnId(params.turnId));
    if (admission?.state !== "admitted" ||
        admission.userId !== userId || admission.turnId !== params.turnId || admission.runId !== runId || !admission.workspaceId) return replay;
    if (admission.executionState === "pending") {
      // Age only bounds the dispatch window. Only winning the exact PG
      // pending -> claimed transition proves that no executor started.
      if (replay.events.length || params.afterSequence || !admission.admittedAt) return replay;
      const admittedAt = Date.parse(admission.admittedAt);
      const policy = buildAdmissionPolicy({
        userId, workspaceId: admission.workspaceId, threadId: admission.threadId, runAttemptId: admission.runAttemptId,
      }, env);
      if (!Number.isFinite(admittedAt) || Date.now() < admittedAt + policy.leaseTtlSeconds * 1_000) return replay;
    } else if (admission.executionState !== "recovery_required") return replay;
    const run = verified ? verified.run : await withRunRepository(env, repository => repository.getRun(runId, userId));
    if (!run || run.sessionId !== admission.sessionId || !run.workspaceId ||
        workspaceIdFromExternalId(run.workspaceId) !== workspaceIdFromExternalId(admission.workspaceId) ||
        replay.events.some(event => event.threadId !== admission.threadId || event.turnId !== admission.turnId || event.runAttemptId !== admission.runAttemptId)) return replay;
    if (admission.executionState === "pending") {
      const settled = await settleUnclaimedStartupFailure({
        env, userId, sessionId: admission.sessionId, workspaceId: admission.workspaceId,
        run, identity: admissionIdentity(admission.workspaceId, admission),
        correlationId: crypto.randomUUID(),
        error: new Error("The Cloud task timed out before an agent started. Start a new task to try again."),
      });
      if (!settled) return replay;
      query.delete("waitForChange");
      return (await readPage()).page;
    }
    return { ...replay, recovery: NativeExecutionRecoveryProjectionSchema.parse({
      state: "recovery_required", reason: "execution_owner_lost",
      userId: userIdFromExternalId(admission.userId), workspaceId: workspaceIdFromExternalId(admission.workspaceId),
      sessionId: admission.sessionId, runId: admission.runId, threadId: admission.threadId,
      turnId: admission.turnId, runAttemptId: admission.runAttemptId,
    }) };
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function getDiff(
  request: Request,
  env: Env,
  userId: string,
  params: GetTurnDiffRequest,
): Promise<GetTurnDiffResponse> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    const query = new URLSearchParams({ turnId: params.turnId });
    const response = await fetchRunRuntimeRoute(env, runId, params.backend ?? "execution-engine-v1", {
      method: "GET",
      path: `/turn-diff?${query.toString()}`,
      headers: { [HOSTED_TURN_DIFF_OWNER_HEADER]: userId },
      signal: request.signal,
    });
    return await readRuntimeResponse(response, GetTurnDiffResponseSchema);
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function submitApproval(
  request: Request,
  env: Env,
  userId: string,
  params: SubmitLifecycleApprovalRequest,
): Promise<LifecycleEvent> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    if (params.grantScope && params.decision !== "approved") {
      throw new AppServerOperationError(400, "invalid_request", "Approval grant scope requires an approved decision", "API_ERROR", false);
    }
    const query = new URLSearchParams({ turnId: params.turnId, approvalId: params.approvalId });
    const { backend, ...approvalPayload } = params;
    const response = await fetchRunRuntimeRoute(env, runId, backend ?? "execution-engine-v1", {
      method: "POST",
      path: `/lifecycle-approval?${query.toString()}`,
      body: JSON.stringify(approvalPayload),
      headers: { "Content-Type": "application/json", "x-legioncode-approval-owner": userId },
      signal: request.signal,
    });
    return await readRuntimeResponse(response, LifecycleEventSchema);
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function submitUserInputResponse(
  request: Request,
  env: Env,
  userId: string,
  params: SubmitUserInputResponseRequest,
): Promise<LifecycleEvent> {
  const respondedBy = userIdFromExternalId(userId);
  if (params.respondedBy !== null && params.respondedBy !== respondedBy) {
    throw new AppServerOperationError(403, "forbidden", "Account changed. Refresh the page.", "API_ERROR", false);
  }
  let runId: string;
  try {
    runId = runIdFromTurnId(params.turnId);
  } catch {
    throw notFound("Turn not found");
  }
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
      method: "POST",
      path: "/lifecycle-user-input",
      body: JSON.stringify({ ...params, respondedBy }),
      headers: { "Content-Type": "application/json" },
      signal: request.signal,
    });
    const event = await readRuntimeResponse(response, LifecycleEventSchema);
    if (event.type !== "user_input.responded" || event.turnId !== params.turnId ||
        event.requestId !== params.requestId || event.payload.respondedBy !== respondedBy) {
      throw new AppServerOperationError(502, "server_unavailable", "Question response mismatch", "INVALID_RESPONSE_CONTRACT", false);
    }
    return event;
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function compact(
  request: Request,
  env: Env,
  userId: string,
  params: CompactTurnRequest,
): Promise<CompactTurnResponse> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    const { backend, ...compactRequest } = params;
    const response = await fetchRunRuntimeRoute(env, runId, backend ?? "execution-engine-v1", {
      method: "POST",
      path: "/compact",
      body: JSON.stringify(compactRequest),
      headers: { "Content-Type": "application/json" },
      signal: request.signal,
    });
    return await readRuntimeResponse(response, CompactTurnResponseSchema);
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function verifyRunOwnership(env: Env, runId: string, userId: string): Promise<boolean> {
  return withRunRepository(env, async (repository) => Boolean(await repository.getRun(runId, userId)));
}

async function readRuntimeResponse<Schema extends z.ZodTypeAny>(
  response: Response,
  schema: Schema,
): Promise<z.output<Schema>> {
  const isJson = response.headers.get("content-type")?.toLowerCase().includes("application/json") ?? false;
  if (!isJson) {
    const preview = response.ok ? "" : await readErrorPreview(response);
    throw new AppServerOperationError(
      response.ok ? 502 : response.status,
      response.ok ? "server_unavailable" : statusCategory(response.status),
      response.ok ? "Expected JSON response" : `Unexpected non-JSON error response${preview}`,
      response.ok ? "INVALID_RESPONSE_FORMAT" : "INVALID_ERROR_RESPONSE",
      false,
    );
  }
  const text = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    throw new AppServerOperationError(
      response.ok ? 502 : response.status,
      response.ok ? "server_unavailable" : statusCategory(response.status),
      response.ok ? "Expected JSON response" : `Malformed JSON error response${formatErrorPreview(text)}`,
      response.ok ? "INVALID_RESPONSE_FORMAT" : "INVALID_ERROR_RESPONSE",
      false,
    );
  }

  if (!response.ok) throw runtimeError(response.status, payload);
  try {
    return schema.parse(payload);
  } catch {
    throw new AppServerOperationError(502, "server_unavailable", "Invalid lifecycle response", "INVALID_RESPONSE_CONTRACT", false);
  }
}

async function readErrorPreview(response: Response): Promise<string> {
  try {
    return formatErrorPreview(await response.text());
  } catch {
    return "";
  }
}

function formatErrorPreview(body: string): string {
  const preview = body.trim().slice(0, 120);
  return preview ? `: ${preview}` : "";
}

function runtimeError(status: number, payload: unknown): AppServerOperationError {
  const protocolError = ProtocolErrorSchema.safeParse(payload);
  if (protocolError.success) {
    const error = protocolError.data;
    return new AppServerOperationError(status, statusCategory(status), error.message, error.code, error.retryable, error.correlationId ?? undefined);
  }
  const nested = payload && typeof payload === "object" ? (payload as Record<string, unknown>).error : undefined;
  const nestedProtocolError = ProtocolErrorSchema.safeParse(nested);
  if (nestedProtocolError.success) {
    const error = nestedProtocolError.data;
    return new AppServerOperationError(status, statusCategory(status), error.message, error.code, error.retryable, error.correlationId ?? undefined);
  }

  const fields = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const nestedFields = fields.error && typeof fields.error === "object" ? fields.error as Record<string, unknown> : {};
  const code = typeof fields.code === "string" ? fields.code : typeof nestedFields.code === "string" ? nestedFields.code : "API_ERROR";
  const message = typeof fields.message === "string" ? fields.message : typeof nestedFields.message === "string" ? nestedFields.message : `HTTP ${status}`;
  const correlationId = typeof fields.correlationId === "string" ? fields.correlationId : typeof nestedFields.correlationId === "string" ? nestedFields.correlationId : undefined;
  return new AppServerOperationError(
    status,
    statusCategory(status),
    message,
    code,
    status >= 500 || status === 429,
    correlationId,
  );
}

function mapLifecycleFailure(error: unknown): AppServerOperationError {
  if (error instanceof AppServerOperationError) return error;
  if (isSessionStoreUnavailableError(error)) {
    return new AppServerOperationError(503, "server_unavailable", `HTTP 503`, "API_ERROR", true);
  }
  return new AppServerOperationError(500, "server_unavailable", "HTTP 500", "API_ERROR", true);
}

function statusCategory(status: number): "unauthorized" | "forbidden" | "not_found" | "conflict" | "invalid_request" | "server_unavailable" {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status >= 500 || status === 408 || status === 429) return "server_unavailable";
  return "invalid_request";
}

function notFound(message: string): AppServerOperationError {
  return new AppServerOperationError(404, "not_found", message, "API_ERROR", false);
}
