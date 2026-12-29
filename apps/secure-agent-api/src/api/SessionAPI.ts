import { borrowedFilesystemRead } from "../schemas/filesystem";
import { z } from "zod";
import { snapshotNativeSandboxPhysicalBinding, type NativeSandboxPhysicalBinding } from "@repo/worker-protocol/private/native-sandbox-binding";
import { NativeArtifactGitLookupResultSchema, NativeArtifactGitReceiptSchema, NativeCheckoutBootstrapIntentSchema,
  NativeCheckoutSnapshotResultSchema, NativeRetainedArtifactLookupResultSchema,
  type NativeArtifactGitReceipt, type NativeCheckoutBootstrapIntent } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { SessionNativeArtifactCommitRequestSchema, SessionNativeBootstrapRequestSchema, SessionNativeCheckoutSnapshotRequestSchema,
  SessionNativeReviewedPackRequestSchema,
  SessionNativeRetainedArtifactPackRequestSchema, SessionNativeRetainedArtifactReceiptRequestSchema } from "../schemas/http-api";
/**
 * Session API Handlers
 * HTTP endpoints for the canonical Brain-to-secure-runtime boundary.
 */

import {
  SessionCreateRequestSchema, SavedPlanRequestSchema,
  OriginalCheckoutRequestSchema, OriginalCheckoutReadySchema, OriginalCheckoutIssuedSchema,
  type OriginalCheckoutScope,
  SessionResumeRequestSchema,
  SessionBorrowRequestSchema,
  ExecuteTaskRequestSchema,
  PreparedEnvironmentSchema, type PreparedEnvironment,
  CancelTaskRequestSchema,
  ExecuteTaskResponseSchema,
  validateRequestBody,
  jsonResponse,
  errorResponse,
  type ExecuteTaskRequest,
  type ExecuteTaskResponse,
  type SessionBorrowRequest,
} from "../schemas/http-api";
import {
  unconfirmedOriginalOperation,
  type SandboxExecutionPort,
  type TaskExecutionInput,
} from "../ports/SandboxExecutionPort";
import type { AgentRuntime } from "../core/AgentRuntime";
import { buildTaskEventIdempotencyKey, publishTaskEvent, type RuntimeEventPublisher } from "../services/runtime-events/InternalRuntimeEventClient";
import { RuntimeEventIdempotencyKeySchema } from "@repo/shared-types";
import {
  snapshotExecutionDomain,
  sameExecutionDomain,
  type ServerExecutionDomainBinding,
} from "@repo/worker-protocol/private/execution-domain";
import {
  validExecutionDomain,
  matchesDomainWorkspace,
  hasExecutionDomain,
} from "../core/ExecutionSessionDomain";
import {
  createSandboxLease,
  sameSandboxExecutionLease,
  type SandboxExecutionLease,
} from "../ports/SandboxExecutionLease";
import {
  sanitizeLogText,
  sanitizeUnknownError,
} from "../core/security/LogSanitizer";

type RuntimeStub = Record<string, unknown> & Partial<Pick<AgentRuntime,
  | "observeBuildReservation"
  | "captureFailedBuild"
  | "restoreWorkspace"
  | "stopWorkspaceRestore"
  | "getNativeCheckoutQualifiedGitIdentity"
  | "getNativeCheckoutReadyEvidence"
  | "bootstrapNativeCheckout"
  | "executeNativeCheckoutSnapshot"
  | "publishNativeCheckoutArtifact"
  | "lookupNativeArtifactGitResult"
  | "readNativeReviewedPack"
  | "lookupNativeRetainedArtifactReceipt"
  | "readNativeRetainedArtifactPack"
>>;
type OriginalRuntime = Pick<AgentRuntime, "issueOriginalCheckout" | "originalCheckout" | "executeOriginalTask">;

const BUILD_RESERVATION = "X-Build-Reservation";
const buildProofPattern = /^[0-9a-f]{64}$/;
// Brain compares these facts to its authorized repository, branch and base.
const commitId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const observedStatus = z.object({
  gitAvailable: z.literal(true), repoIdentity: z.string().trim().min(1),
  branch: z.string().trim().min(1), headSha: commitId, verifiedBaseSha: commitId.nullish(),
  ahead: z.number().int().nonnegative().optional(),
  files: z.array(z.unknown()), hasStaged: z.boolean(), hasUnstaged: z.boolean(),
});
const buildUnavailable = () => errorResponse("Build reservation unavailable", "BUILD_RESERVATION_UNAVAILABLE", 409);

async function buildProof(request: Request, runtime: RuntimeStub, sessionId: string, session: SessionRecord,
  prepared?: PreparedEnvironment) {
  if (request.signal.aborted || typeof runtime.observeBuildReservation !== "function" ||
      session.planAccess || session.originalCheckout || hasExecutionDomain(session) ||
      session.lease.owner !== sessionId || session.lease.mutationMode !== "serialized") return null;
  try {
    const proof = await runtime.observeBuildReservation(sessionId, session.lease, session.token, session.expiresAt, prepared);
    if (!request.signal.aborted && session.expiresAt > Date.now() && session.lease.expiresAt > Date.now() &&
        typeof proof === "string" && buildProofPattern.test(proof)) return proof;
  } catch {
    // A lost observation is not permission to substitute a stored lease.
    return null;
  }
  return null;
}

function currentBuildProof(session: SessionRecord, proof: string | null, expected: string): boolean {
  return proof !== null && session.expiresAt > Date.now() && session.lease.expiresAt > Date.now() &&
    constantTimeEqual(proof, expected);
}

function buildHeaders(proof: string) {
  return { "Cache-Control": "private, no-store", [BUILD_RESERVATION]: proof };
}

const SESSION_TTL_MS = 3600000;
const EXECUTION_NOT_IMPLEMENTED_CODE = "EXECUTION_NOT_IMPLEMENTED";

interface SessionRecord {
  planAccess?: import("../runtime/Sandbox").PlanAccess;
  originalCheckout?: { scope: OriginalCheckoutScope; state: "issued" | "starting" | "ready";
    reservationId?: string; activeTask?: string; objectId: string; sequence: number;
    setup: "fresh" | "cloning" | "cloned" | "branching" | "complete" | "failed" };
  executionDomain?: ServerExecutionDomainBinding;
  nativeCheckoutIntent?: NativeCheckoutBootstrapIntent;
  nativeSandboxBinding?: NativeSandboxPhysicalBinding;
  runId: string;
  taskId: string;
  repoPath: string;
  expiresAt: number;
  token: string;
  createdAt: number;
  workspaceScope: WorkspaceScope;
  lease: SandboxExecutionLease;
  recoveryExhausted?: boolean;
  cleanupInProgress?: boolean;
}

interface PublicSessionRecord {
  runId: string;
  taskId: string;
  repoPath: string;
  expiresAt: number;
  createdAt: number;
  workspaceScope: WorkspaceScope;
  lease: SandboxExecutionLease;
}

interface WorkspaceScope {
  runId: string;
  threadId: string;
  turnId: string;
  runAttemptId: string;
  workspaceId: string;
  root: string;
}

interface SessionLogEntry {
  taskId?: string;
  timestamp: number;
  level: "info" | "warn" | "error" | "debug";
  message: string;
  source?: "stdout" | "stderr";
}

interface RuntimeSessionStore {
  storeExecutionSession: (
    sessionId: string,
    session: SessionRecord,
  ) => Promise<void>;
  getExecutionSession: (sessionId: string) => Promise<SessionRecord | null>;
  appendExecutionLog: (
    sessionId: string,
    entry: SessionLogEntry,
  ) => Promise<void>;
  getExecutionLogs: (
    sessionId: string,
    since?: number,
    taskId?: string,
  ) => Promise<SessionLogEntry[]>;
  deleteExecutionSession: (
    sessionId: string,
    expectedLease: SandboxExecutionLease,
  ) => Promise<void>;
}

function generateSessionId(): string {
  const randomBytes = new Uint8Array(8);
  crypto.getRandomValues(randomBytes);
  const randomHex = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sess_${Date.now()}_${randomHex}`;
}

function generateToken(): string {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const randomHex = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `tok_${randomHex}`;
}

function parseBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader) {
    return null;
  }
  const match = authHeader.match(/^Bearer (.+)$/);
  return match?.[1] ?? null;
}

function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }

  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i]! ^ bBytes[i]!;
  }
  return diff === 0;
}

function getRuntimeSessionStore(
  runtime: RuntimeStub,
): RuntimeSessionStore | null {
  const candidate = runtime as Record<string, unknown>;
  const storeExecutionSession = candidate.storeExecutionSession;
  const getExecutionSession = candidate.getExecutionSession;
  const appendExecutionLog = candidate.appendExecutionLog;
  const getExecutionLogs = candidate.getExecutionLogs;
  const deleteExecutionSession = candidate.deleteExecutionSession;

  if (
    typeof storeExecutionSession !== "function" ||
    typeof getExecutionSession !== "function" ||
    typeof appendExecutionLog !== "function" ||
    typeof getExecutionLogs !== "function" ||
    typeof deleteExecutionSession !== "function"
  ) {
    return null;
  }

  // Preserve the receiver. RPC stubs treat function helpers as remote names.
  return runtime as RuntimeStub & RuntimeSessionStore;
}

async function storeSession(
  runtime: RuntimeStub,
  sessionId: string,
  runId: string,
  taskId: string,
  repoPath: string,
  token: string,
  workspaceScope: WorkspaceScope,
  executionDomain?: ServerExecutionDomainBinding,
  nativeCheckoutIntent?: NativeCheckoutBootstrapIntent,
): Promise<{ expiresAt: number; lease: SandboxExecutionLease; nativeSandboxBinding?: NativeSandboxPhysicalBinding }> {
  const domain = executionDomain ? snapshotExecutionDomain(executionDomain) : undefined;
  const sessionStore = getRuntimeSessionStore(runtime);
  if (!sessionStore) {
    throw new Error("Session storage is unavailable");
  }

  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const lease = await createSandboxLease({
    executionDomain: domain,
    workspaceScope,
    owner: sessionId,
    correlationId: `secure-api:${sessionId}`,
    now,
  });
  await sessionStore.storeExecutionSession(sessionId, {
    runId,
    taskId,
    repoPath,
    expiresAt,
    token,
    createdAt: now,
    workspaceScope,
    lease,
    ...(domain ? { executionDomain: domain } : {}),
    ...(nativeCheckoutIntent ? { nativeCheckoutIntent } : {}),
  });
  const nativeSandboxBinding = domain?.domain === "legioncode_native"
    ? snapshotNativeSandboxPhysicalBinding((await sessionStore.getExecutionSession(sessionId))?.nativeSandboxBinding) : undefined;
  return { expiresAt, lease, ...(nativeSandboxBinding ? { nativeSandboxBinding } : {}) };
}

async function getActiveSession(
  runtime: RuntimeStub,
  sessionId: string,
): Promise<SessionRecord | null> {
  const sessionStore = getRuntimeSessionStore(runtime);
  if (!sessionStore) {
    return null;
  }

  const session = await sessionStore.getExecutionSession(sessionId);
  if (!session) {
    return null;
  }

  if (Date.now() > session.expiresAt) {
    await sessionStore.deleteExecutionSession(sessionId, session.lease);
    return null;
  }

  return session;
}

async function recordLog(
  runtime: RuntimeStub,
  sessionId: string,
  level: SessionLogEntry["level"],
  message: string,
  source?: SessionLogEntry["source"],
  taskId?: string,
): Promise<void> {
  const sessionStore = getRuntimeSessionStore(runtime);
  if (!sessionStore) {
    return;
  }

  await sessionStore.appendExecutionLog(sessionId, {
    taskId,
    timestamp: Date.now(),
    level,
    message: sanitizeLogText(message),
    source,
  });
}

export async function authorizeSessionRequest(
  request: Request,
  runtime: RuntimeStub,
  sessionId: string,
  allowOriginal = false,
): Promise<
  { ok: true; session: SessionRecord } | { ok: false; response: Response }
> {
  const sessionStore = getRuntimeSessionStore(runtime);
  const session = await sessionStore?.getExecutionSession(sessionId);
  if (!session || session.expiresAt <= Date.now() || (session.originalCheckout && !allowOriginal)) {
    return {
      ok: false,
      response: errorResponse(
        "Session not found or expired",
        "SESSION_NOT_FOUND",
        404,
      ),
    };
  }

  const providedToken = parseBearerToken(request);
  if (!providedToken || !constantTimeEqual(providedToken, session.token)) {
    return {
      ok: false,
      response: errorResponse("Unauthorized", "UNAUTHORIZED", 401),
    };
  }

  if (hasExecutionDomain(session)) {
    const domain = await validExecutionDomain(session);
    if (
      !domain ||
      !requestMatchesDomain(request, domain, session.workspaceScope)
    ) {
      return {
        ok: false,
        response: errorResponse(
          "Execution domain binding unavailable",
          "UNAUTHORIZED",
          401,
        ),
      };
    }
  }

  return { ok: true, session };
}

async function fetchManifest(runtime: RuntimeStub): Promise<unknown> {
  try {
    const getManifest = (runtime as Record<string, unknown>).getManifest;
    if (typeof getManifest !== "function") {
      return undefined;
    }
    const result = getManifest();
    return result instanceof Promise ? await result : result;
  } catch (error) {
    console.warn("[api/session] Failed to get manifest:", error);
    return undefined;
  }
}

function getRuntimeExecutionPort(
  runtime: RuntimeStub,
  requireOriginalNative = false,
  observation?: Parameters<AgentRuntime["executeTask"]>[3],
): Pick<SandboxExecutionPort, "executeTask"> &
  Partial<Pick<SandboxExecutionPort, "cancelTask" | "getNativeCommandClosure">> | null {
  const candidate = runtime as Record<string, unknown>;
  const executionPort = requireOriginalNative || observation ? undefined : candidate.executionPort;
  if (
    executionPort &&
    typeof executionPort === "object" &&
    typeof (executionPort as SandboxExecutionPort).executeTask === "function"
  ) {
    return executionPort as Pick<SandboxExecutionPort, "executeTask"> &
      Partial<Pick<SandboxExecutionPort, "cancelTask" | "getNativeCommandClosure">>;
  }

  const direct = runtime as RuntimeStub & Pick<AgentRuntime, "executeTask" | "cancelTask" | "getNativeCommandClosure">;
  if (typeof direct.executeTask !== "function") return null;
  return {
    executeTask: (sessionId, input) => observation
      ? direct.executeTask(sessionId, input, undefined, observation)
      : direct.executeTask(sessionId, input),
    ...(typeof direct.cancelTask === "function" ? {
      cancelTask: (leaseId: string, taskId: string) => direct.cancelTask(leaseId, taskId),
    } : {}),
    ...(typeof direct.getNativeCommandClosure === "function" ? {
      getNativeCommandClosure: (sessionId: string, lease: SandboxExecutionLease, taskId: string) =>
        direct.getNativeCommandClosure(sessionId, lease, taskId),
    } : {}),
  };
}

function extractSessionIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/api\/v1\/session\/(.+)$/);
  return match?.[1] ?? null;
}

function extractResumedSessionIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/api\/v1\/session\/([^/]+)\/resume$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function extractBorrowedSessionIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/api\/v1\/session\/([^/]+)\/borrow$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function parseExecutionResponse(result: unknown): ExecuteTaskResponse | null {
  const parsed = ExecuteTaskResponseSchema.safeParse(result);
  return parsed.success ? parsed.data : null;
}

function buildStatusFailure(input: TaskExecutionInput, status: Exclude<ExecuteTaskResponse["status"], "success">): ExecuteTaskResponse {
  return {
    taskId: input.taskId, leaseId: input.lease.leaseId, correlationId: input.lease.correlationId,
    status, retryable: false,
    error: status === "cancelled"
      ? { code: "SANDBOX_ABORTED", message: "Build status cancelled" }
      : { code: "BUILD_STATUS_UNCONFIRMED", message: "Build status unconfirmed" },
  };
}

// Only a bound, structurally valid observation may publish success. Never
// forward an untrusted error or use the returned identity to settle a task.
function buildStatusResult(input: TaskExecutionInput, raw: unknown): ExecuteTaskResponse {
  const result = parseExecutionResponse(raw);
  if (!result || result.taskId !== input.taskId || result.leaseId !== input.lease.leaseId ||
      result.correlationId !== input.lease.correlationId) return buildStatusFailure(input, "failure");
  if (result.status !== "success") return buildStatusFailure(input, result.status);
  if (result.error || result.nativeCommandClosure || !result.output) return buildStatusFailure(input, "failure");
  try {
    observedStatus.parse(JSON.parse(result.output));
    return result;
  } catch {
    return buildStatusFailure(input, "failure");
  }
}

function toTaskExecutionInput(
  request: ExecuteTaskRequest,
): Omit<TaskExecutionInput, "lease"> {
  return {
    taskId: request.taskId,
    action: request.action,
    params: request.params,
    timeout: request.timeout,
    retryable: request.retryable,
    borrowedLease: request.borrowedLease !== undefined,
  };
}

function getExecutionHttpStatus(result: ExecuteTaskResponse): number {
  if (result.status === "success") return 200;
  if (result.status === "timeout") return 504;
  if (result.status === "cancelled") return 499;
  if (result.status === "sandbox_unavailable") {
    return 503;
  }
  return 422;
}

function hasMatchingWorkspaceScope(
  session: SessionRecord,
  params: Record<string, unknown>,
): boolean {
  const requestedRunId = params.runId;
  if (requestedRunId !== undefined && requestedRunId !== session.runId) {
    return false;
  }
  const candidate = params.workspaceScope;
  if (!isWorkspaceScope(candidate)) {
    return false;
  }
  return workspaceScopesEqual(session.workspaceScope, candidate);
}

function workspaceScopesEqual(
  left: WorkspaceScope,
  right: WorkspaceScope,
): boolean {
  return (
    left.runId === right.runId &&
    left.threadId === right.threadId &&
    left.turnId === right.turnId &&
    left.runAttemptId === right.runAttemptId &&
    left.workspaceId === right.workspaceId &&
    left.root === right.root
  );
}

async function replaceDeadLease(
  runtime: RuntimeStub,
  sessionId: string,
  session: SessionRecord,
): Promise<void> {
  const sessionStore = getRuntimeSessionStore(runtime);
  if (!sessionStore) return;
  // Marked attempts require their canonical claim/recovery owner; never issue a replacement here.
  if (hasExecutionDomain(session)) return;
  if (session.lease.generation >= 1) {
    await sessionStore.storeExecutionSession(sessionId, {
      ...session,
      recoveryExhausted: true,
    });
    return;
  }
  const nextGeneration = session.lease.generation + 1;
  const replacement = await createSandboxLease({
    workspaceScope: session.workspaceScope,
    owner: sessionId,
    correlationId: `${session.lease.correlationId}:replacement-${nextGeneration}`,
    generation: nextGeneration,
  });
  await sessionStore.storeExecutionSession(sessionId, {
    ...session,
    lease: replacement,
    recoveryExhausted: false,
  });
}

function isWorkspaceScope(value: unknown): value is WorkspaceScope {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.runId === "string" &&
    typeof candidate.runAttemptId === "string" &&
    typeof candidate.workspaceId === "string" &&
    typeof candidate.root === "string"
  );
}

function getExecutionLogLevel(
  result: ExecuteTaskResponse,
): SessionLogEntry["level"] {
  return result.status === "success" ? "info" : "error";
}

function getExecutionLogMessage(result: ExecuteTaskResponse): string {
  const taskId = result.taskId.trim();
  const taskLabel = taskId.length > 0 ? `Task ${taskId}` : "Task";

  if (result.status === "success") {
    return `${taskLabel} executed successfully`;
  }

  if (result.error?.message) {
    return `${taskLabel} failed: ${result.error.message}`;
  }

  if (result.status === "timeout") {
    return `${taskLabel} execution timed out`;
  }

  if (result.status === "cancelled") {
    return `${taskLabel} execution was cancelled`;
  }

  return `${taskLabel} execution failed`;
}

function getExecutionLogSource(
  result: ExecuteTaskResponse,
): SessionLogEntry["source"] {
  return undefined;
}

export async function handleSavedPlan(request: Request, runtime: Pick<AgentRuntime, "savedPlan">,
  secret: string, authorizeLaunch: () => Promise<Response | null>) {
  const parsed = SavedPlanRequestSchema.safeParse(await request.json().catch(() => null));
  const sessions = new URL(request.url).searchParams.getAll("session");
  if (!parsed.success || sessions.length !== 1 || sessions[0] !== parsed.data.intent.brainSessionId)
    return errorResponse("Invalid saved Plan request", "INVALID_REQUEST", 400);
  try {
    // Read and Stop without credentials. Only verified, unpublished custody needs promotion.
    if (parsed.data.action !== "acquire") {
      const result = await runtime.savedPlan(secret, parsed.data);
      if (!result || !("requiresLaunch" in result))
        return jsonResponse(result ?? { stopped: true }, 200, { "Cache-Control": "private, no-store" });
    }
    const denied = await authorizeLaunch();
    if (denied) return denied;
    const receipt = await runtime.savedPlan(secret, parsed.data, generateSessionId(), generateToken());
    if (!receipt || "requiresLaunch" in receipt) throw new Error("Plan publication incomplete");
    return jsonResponse(receipt, 200, { "Cache-Control": "private, no-store" });
  } catch {
    return errorResponse("Saved Plan unavailable or unconfirmed", "PLAN_UNAVAILABLE", 409);
  }
}

export async function handleOriginalCheckout(request: Request, runtime: RuntimeStub): Promise<Response> {
  const parsed = OriginalCheckoutRequestSchema.safeParse(await request.json().catch(() => null));
  const sessions = new URL(request.url).searchParams.getAll("session");
  if (!parsed.success || sessions.length !== 1 || sessions[0] !== parsed.data.brainSessionId)
    return errorResponse("Invalid original checkout request", "INVALID_REQUEST", 400);
  const input = parsed.data;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const store = getRuntimeSessionStore(runtime);
    if (!store || typeof runtime.originalCheckout !== "function") throw new Error();
    if (input.action === "issue") {
      const { action: _action, restoration: _restoration, ...scope } = input;
      const sessionId = generateSessionId().replace("sess_", "sess_oc_");
      const token = generateToken();
      const createdAt = Date.now();
      const workspaceScope = { ...scope.workspaceScope, root: "/home/sandbox/checkouts/" + scope.checkoutId };
      const lease = await createSandboxLease({ workspaceScope, owner: sessionId,
        correlationId: "secure-api:" + sessionId, now: createdAt });
      lease.sandboxId = "oc-" + lease.sandboxId.slice(3);
      const expiresAt = lease.expiresAt;
      if (typeof runtime.issueOriginalCheckout !== "function") throw new Error();
      await (runtime as RuntimeStub & OriginalRuntime).issueOriginalCheckout(sessionId, {
        runId: workspaceScope.runId, taskId: "brain-session-" + scope.brainSessionId, repoPath: ".",
        workspaceScope, token, lease, createdAt, expiresAt,
      }, input);
      const stored = await store.getExecutionSession(sessionId);
      if (stored?.originalCheckout?.state !== "issued" || stored.lease.leaseId !== lease.leaseId ||
          stored.token !== token || stored.lease.sandboxId !== lease.sandboxId) throw new Error();
      return jsonResponse(OriginalCheckoutIssuedSchema.parse({
        state: "issued", original: scope, sessionId, token, lease, expiresAt,
      }), 201, headers);
    }
    const auth = await authorizeSessionRequest(request, runtime, input.sessionId, true);
    if (!auth.ok) return auth.response;
    if (!auth.session.originalCheckout) throw new Error();
    const result = await (runtime as RuntimeStub & OriginalRuntime).originalCheckout(input, auth.session.token);
    return jsonResponse(OriginalCheckoutReadySchema.parse(result), 200, headers);
  } catch {
    return errorResponse("Original checkout unavailable", "ORIGINAL_CHECKOUT_UNAVAILABLE", 409);
  }
}

export async function handleCreateSession(
  request: Request,
  runtime: RuntimeStub,
): Promise<Response> {
  console.log("[api/session] Handling session creation request");

  try {
    if (!getRuntimeSessionStore(runtime)) {
      return errorResponse(
        "Session storage unavailable",
        "SESSION_STORAGE_UNAVAILABLE",
        503,
      );
    }

    const validation = await validateRequestBody(
      request,
      SessionCreateRequestSchema,
    );
    if (!validation.valid) {
      console.warn(
        `[api/session] Validation failed: ${sanitizeLogText(validation.error)}`,
      );
      return errorResponse(validation.error, "INVALID_REQUEST", 400);
    }

    const { runId, taskId, repoPath, workspaceScope } = validation.data;
    const domain = validation.data.executionDomain ? snapshotExecutionDomain(validation.data.executionDomain) : undefined;
    if (domain && !requestMatchesDomain(request, domain, workspaceScope)) {
      return errorResponse("Execution domain binding unavailable", "EXECUTION_DOMAIN_BINDING_UNAVAILABLE", 409);
    }
    const sessionId = generateSessionId();
    const token = generateToken();
    const storedSession = await storeSession(
      runtime,
      sessionId,
      runId,
      taskId,
      repoPath,
      token,
      workspaceScope,
      domain,
      validation.data.nativeCheckoutIntent ? NativeCheckoutBootstrapIntentSchema.parse(validation.data.nativeCheckoutIntent) : undefined,
    );
    const manifest = await fetchManifest(runtime);

    const response: Record<string, unknown> = {
      sessionId,
      token,
      expiresAt: storedSession.expiresAt,
      lease: storedSession.lease,
      ...(storedSession.nativeSandboxBinding ? { nativeSandboxBinding: storedSession.nativeSandboxBinding } : {}),
    };
    if (manifest) {
      response.manifest = manifest;
    }

    console.log(
      `[api/session] Session created: ${sessionId.substring(0, 8)}...`,
    );
    return jsonResponse(response, 201);
  } catch (error) {
    const msg = sanitizeUnknownError(error);
    console.error(`[api/session] Unexpected error: ${sanitizeLogText(msg)}`);
    return errorResponse(msg, "INTERNAL_ERROR", 500);
  }
}

/** Returns an existing bearer only to the internal Brain service binding. */
export async function handleBorrowSession(
  request: Request,
  runtime: RuntimeStub,
): Promise<Response> {
  try {
    const sessionId = extractBorrowedSessionIdFromPath(
      new URL(request.url).pathname,
    );
    if (!sessionId) {
      return errorResponse("Invalid secure session ID", "INVALID_REQUEST", 400);
    }
    const validation = await validateRequestBody(
      request,
      SessionBorrowRequestSchema,
    );
    if (!validation.valid) {
      return errorResponse(validation.error, "INVALID_REQUEST", 400);
    }
    const sessionStore = getRuntimeSessionStore(runtime);
    if (!sessionStore) {
      return errorResponse(
        "Session storage unavailable",
        "SESSION_STORAGE_UNAVAILABLE",
        503,
      );
    }
    const session = await sessionStore.getExecutionSession(sessionId);
    const domain = validation.data.executionDomain ? snapshotExecutionDomain(validation.data.executionDomain) : undefined;
    if (session && (!await matchesStoredDomain(request, session, domain) ||
      (domain?.domain === "legioncode_native" && !samePhysicalBinding(session.nativeSandboxBinding, validation.data.nativeSandboxBinding)))) {
      return errorResponse("Execution domain binding unavailable", "EXECUTION_DOMAIN_BINDING_UNAVAILABLE", 409);
    }
    if (!isExactBorrowableSession(session, validation.data)) {
      return errorResponse(
        "The original secure checkout session is unavailable for Git borrowing",
        "SESSION_BORROW_UNAVAILABLE",
        503,
      );
    }
    if (sessionId.startsWith("sess_oc_") !== !!session.originalCheckout)
      throw new Error("Original checkout binding unavailable");
    const expected = request.headers.get(BUILD_RESERVATION);
    if (expected !== null) {
      if (!buildProofPattern.test(expected) || validation.data.nativeSandboxBinding ||
          validation.data.requireNativeBootstrap || validation.data.observeNativeGitIdentity) return buildUnavailable();
      const proof = await buildProof(request, runtime, sessionId, session);
      if (!proof || !constantTimeEqual(proof, expected)) return buildUnavailable();
      return jsonResponse({ sessionId, token: session.token, expiresAt: session.expiresAt,
        lease: session.lease }, 200, buildHeaders(proof));
    }
    if (session.originalCheckout) {
      const owner = session.originalCheckout;
      const sessions = new URL(request.url).searchParams.getAll("session");
      // Only the runtime can distinguish a live producer from a sealed task
      // whose final session write was interrupted. Inspect before rejecting it.
      if (owner.state !== "ready" || !owner.objectId ||
          !Number.isSafeInteger(owner.sequence) || session.lease.owner !== sessionId ||
          sessions.length !== 1 || sessions[0] !== owner.scope.brainSessionId ||
          validation.data.requireNativeBootstrap || validation.data.nativeSandboxBinding ||
          typeof runtime.originalCheckout !== "function") throw new Error("Original checkout unavailable");
      const reference = { ...owner.scope, sessionId, ...validation.data.lease };
      const proof = OriginalCheckoutReadySchema.parse(await (runtime as RuntimeStub & OriginalRuntime).originalCheckout({
        ...reference, action: "inspect",
      }, session.token));

      // Inspection can outlive the bearer or race another admission. Do not
      // yield between the final authoritative read and forming the response.
      const current = await sessionStore.getExecutionSession(sessionId);
      const fresh = current?.originalCheckout;
      if (!isExactBorrowableSession(current, validation.data) || hasExecutionDomain(current) ||
          current.token !== session.token || current.expiresAt !== session.expiresAt ||
          !sameSandboxExecutionLease(current.lease, session.lease) ||
          !fresh || fresh.state !== "ready" || fresh.activeTask || fresh.sequence !== owner.sequence ||
          fresh.objectId !== owner.objectId || fresh.reservationId !== owner.reservationId ||
          JSON.stringify(fresh.scope) !== JSON.stringify(owner.scope) ||
          JSON.stringify(proof) !== JSON.stringify(OriginalCheckoutReadySchema.parse({
            ...reference, state: fresh.state, setup: fresh.setup, reservationId: fresh.reservationId,
          }))) throw new Error("Original checkout changed");
      return jsonResponse({ sessionId, token: current.token, expiresAt: current.expiresAt,
        lease: current.lease }, 200, { "Cache-Control": "private, no-store" });
    }
    let nativeCheckoutReady: unknown, nativeGitIdentity: unknown;
    if (validation.data.observeNativeGitIdentity) {
      if (domain?.domain !== "legioncode_native" || typeof runtime.getNativeCheckoutQualifiedGitIdentity !== "function")
        return errorResponse("Original Native Git identity unavailable", "NATIVE_GIT_IDENTITY_REQUIRED", 409);
      try {
        const observed = await runtime.getNativeCheckoutQualifiedGitIdentity(sessionId, session.lease);
        nativeCheckoutReady = observed.evidence;
        nativeGitIdentity = observed.gitIdentity;
        if (!nativeCheckoutReady || !nativeGitIdentity) throw new Error("NATIVE_GIT_IDENTITY_UNAVAILABLE");
        const current = await sessionStore.getExecutionSession(sessionId);
        if (!isExactBorrowableSession(current, validation.data) || current.token !== session.token ||
            !await matchesStoredDomain(request, current, domain) ||
            !samePhysicalBinding(current.nativeSandboxBinding, validation.data.nativeSandboxBinding))
          throw new Error("NATIVE_GIT_IDENTITY_UNAVAILABLE");
      } catch { return errorResponse("Original Native Git identity unavailable", "NATIVE_GIT_IDENTITY_REQUIRED", 409); }
    } else if (validation.data.requireNativeBootstrap) {
      if (domain?.domain !== "legioncode_native" || typeof runtime.getNativeCheckoutReadyEvidence !== "function")
        return errorResponse("Original Native bootstrap evidence unavailable", "NATIVE_BOOTSTRAP_PROVENANCE_REQUIRED", 409);
      try { nativeCheckoutReady = await runtime.getNativeCheckoutReadyEvidence(sessionId, session.lease); }
      catch { return errorResponse("Original Native platform evidence unavailable", "NATIVE_BOOTSTRAP_PROVENANCE_REQUIRED", 409); }
    }
    return jsonResponse({
      ...(session.planAccess ? { reservationId: session.planAccess.generation } : {}),
      ...(nativeCheckoutReady ? { nativeCheckoutReady } : {}),
      ...(nativeGitIdentity ? { nativeGitIdentity } : {}),
      sessionId,
      token: session.token,
      expiresAt: session.expiresAt,
      lease: session.lease,
      ...(session.nativeSandboxBinding ? { nativeSandboxBinding: session.nativeSandboxBinding } : {}),
    }, 200, session.planAccess ? {
      "Cache-Control": "private, no-store", "X-Plan-Reservation": session.planAccess.generation,
    } : undefined);
  } catch (error) {
    const message = sanitizeUnknownError(error);
    console.error(`[api/session/borrow] Failed: ${sanitizeLogText(message)}`);
    return errorResponse(
      "The original secure checkout session is unavailable for Git borrowing",
      "SESSION_BORROW_UNAVAILABLE",
      503,
    );
  }
}

function isExactBorrowableSession(
  session: SessionRecord | null,
  expected: SessionBorrowRequest,
): session is SessionRecord {
  return !!session && !session.cleanupInProgress && !!session.token &&
    session.expiresAt > Date.now() && session.lease.expiresAt > Date.now() &&
    matchesBorrowedSessionIdentity(session, expected);
}

function matchesBorrowedSessionIdentity(session: SessionRecord, expected: SessionBorrowRequest): boolean {
  const lease = session.lease;
  return (
    session.runId === expected.runId &&
    lease.leaseId === expected.lease.leaseId &&
    lease.sandboxId === expected.lease.sandboxId &&
    lease.generation === expected.lease.generation &&
    workspaceScopesEqual(session.workspaceScope, expected.workspaceScope) &&
    workspaceScopesEqual(lease.workspaceScope, expected.workspaceScope)
  );
}

/** Internal service and exact session bearer are both required by this setup
 * command. It never accepts provider credentials, environment or proof bytes. */
export async function handleNativeCheckoutBootstrap(request: Request, runtime: RuntimeStub): Promise<Response> {
  const validation = await validateRequestBody(request, SessionNativeBootstrapRequestSchema);
  if (!validation.valid) return errorResponse("Invalid Native bootstrap request", "INVALID_REQUEST", 400);
  const auth = await authorizeSessionRequest(request, runtime, validation.data.sessionId);
  if (!auth.ok) return auth.response;
  if ((await validExecutionDomain(auth.session))?.domain !== "legioncode_native" || typeof runtime.bootstrapNativeCheckout !== "function")
    return errorResponse("Native bootstrap unavailable", "NATIVE_BOOTSTRAP_UNAVAILABLE", 409);
  try {
    const receipt = await runtime.bootstrapNativeCheckout(validation.data.sessionId, auth.session.lease, validation.data.gitToken);
    return jsonResponse({ receipt }, 200);
  } catch { return errorResponse("Original Native bootstrap requires reconciliation", "NATIVE_BOOTSTRAP_ORIGINAL_UNKNOWN", 409); }
}

/** The private route checks the service binding before this handler. The actor
 * owns snapshot execution and closure for the original Native lease. */
export async function handleNativeCheckoutSnapshot(
  request: Request,
  runtime: RuntimeStub,
  enforceExecutionSafety: () => Promise<Response | null>,
): Promise<Response> {
  const validation = await validateRequestBody(request, SessionNativeCheckoutSnapshotRequestSchema);
  if (!validation.valid) return errorResponse("Invalid Native checkout snapshot request", "INVALID_REQUEST", 400);
  const { sessionId, original, operation } = validation.data;
  const domain = original.executionDomain;
  const stopping = operation.kind === "stop";
  const unavailable = () => errorResponse("Original Native checkout snapshot unavailable", "NATIVE_CHECKOUT_SNAPSHOT_UNAVAILABLE", 409);
  if (domain?.domain !== "legioncode_native" || !original.nativeSandboxBinding || original.requireNativeBootstrap !== undefined ||
      original.observeNativeGitIdentity !== undefined || typeof runtime.executeNativeCheckoutSnapshot !== "function") return unavailable();
  try {
    const auth = await authorizeSessionRequest(request, runtime, sessionId);
    if (!auth.ok) return auth.response;
    if (auth.session.lease.owner !== sessionId || !await matchesStoredDomain(request, auth.session, domain) ||
        !samePhysicalBinding(auth.session.nativeSandboxBinding, original.nativeSandboxBinding)) return unavailable();
    if (stopping) {
      // A pending snapshot can still settle without qualifying the checkout again.
      if (!matchesBorrowedSessionIdentity(auth.session, original)) return unavailable();
    } else {
      if (!isExactBorrowableSession(auth.session, original) || request.signal.aborted) return unavailable();
      const safetyResponse = await enforceExecutionSafety();
      if (safetyResponse) return safetyResponse;
      if (request.signal.aborted) return unavailable();
    }
    const result = NativeCheckoutSnapshotResultSchema.parse(await runtime.executeNativeCheckoutSnapshot(
      sessionId, auth.session.lease, operation,
    ));
    if (result.kind !== operation.kind) return unavailable();
    if (result.kind === "capture" && operation.kind === "capture") {
      const { receipt } = result;
      const binding = receipt.binding;
      const scope = original.workspaceScope;
      if (receipt.operationId !== operation.dispatch.operationId || receipt.phase !== operation.dispatch.phase ||
          binding.sessionId !== sessionId || binding.leaseId !== original.lease.leaseId ||
          binding.sandboxId !== original.lease.sandboxId || binding.generation !== original.lease.generation ||
          binding.executionDomainDigest !== auth.session.lease.executionDomainDigest || binding.workspaceId !== scope.workspaceId ||
          binding.runId !== scope.runId || binding.threadId !== scope.threadId || binding.turnId !== scope.turnId ||
          binding.runAttemptId !== scope.runAttemptId) return unavailable();
    }
    if (!stopping) {
      const current = await authorizeSessionRequest(request, runtime, sessionId);
      if (!current.ok || current.session.lease.owner !== sessionId || !isExactBorrowableSession(current.session, original) ||
          !await matchesStoredDomain(request, current.session, domain) ||
          !samePhysicalBinding(current.session.nativeSandboxBinding, original.nativeSandboxBinding) ||
          request.signal.aborted) return unavailable();
    }
    return jsonResponse(result, 200, { "Cache-Control": "no-store" });
  } catch {
    return unavailable();
  }
}

/** The authenticated Brain service supplies the approved saved turn and the
 * session bearer. The original Secure actor still verifies authorization and
 * current physical ownership immediately before creating any Git process. */
export async function handleNativeArtifactCommit(request: Request, runtime: RuntimeStub): Promise<Response> {
  const validation = await validateRequestBody(request, SessionNativeArtifactCommitRequestSchema);
  if (!validation.valid) return errorResponse("Invalid saved artifact commit request", "INVALID_REQUEST", 400);
  const { sessionId, original, authorization } = validation.data;
  const auth = await authorizeSessionRequest(request, runtime, sessionId);
  if (!auth.ok) return auth.response;
  const domain = original.executionDomain;
  if (domain?.domain !== "legioncode_native" || !original.nativeSandboxBinding ||
      !isExactBorrowableSession(auth.session, original) ||
      !await matchesStoredDomain(request, auth.session, domain) ||
      !samePhysicalBinding(auth.session.nativeSandboxBinding, original.nativeSandboxBinding) ||
      typeof runtime.publishNativeCheckoutArtifact !== "function")
    return errorResponse("Original Native checkout unavailable", "NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE", 409);
  try {
    const receipt = NativeArtifactGitReceiptSchema.parse(await runtime.publishNativeCheckoutArtifact(
      sessionId, auth.session.lease, authorization,
    ));
    return jsonResponse({ receipt: nativeArtifactCommitReceiptForClient(receipt) }, 200);
  } catch {
    return errorResponse("Saved artifact commit outcome requires reconciliation", "NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED", 409);
  }
}

/** The internal lookup proof authorizes only an exact read. A retired session
 * has no usable bearer and cannot go through the live commit entry point. */
export async function handleNativeArtifactCommitLookup(request: Request, runtime: RuntimeStub): Promise<Response> {
  const validation = await validateRequestBody(request, SessionNativeArtifactCommitRequestSchema);
  if (!validation.valid) return errorResponse("Invalid saved artifact lookup", "INVALID_REQUEST", 400);
  const { sessionId, original, authorization } = validation.data;
  const scope = nativeArtifactReadScope(request, original);
  const headers = { "Cache-Control": "no-store" };
  if (!scope || typeof runtime.lookupNativeArtifactGitResult !== "function")
    return jsonResponse({ state: "unavailable" }, 200, headers);
  try {
    const result = NativeArtifactGitLookupResultSchema.parse(await runtime.lookupNativeArtifactGitResult(
      sessionId, scope, authorization,
    ));
    return jsonResponse(result.state === "settled"
      ? { state: "settled", receipt: nativeArtifactCommitReceiptForClient(result.receipt) }
      : result, 200, headers);
  } catch {
    return jsonResponse({ state: "unavailable" }, 200, headers);
  }
}

export async function handleNativeReviewedPack(request: Request, runtime: RuntimeStub): Promise<Response> {
  const validation = await validateRequestBody(request, SessionNativeReviewedPackRequestSchema);
  if (!validation.valid) return errorResponse("Invalid reviewed pack request", "INVALID_REQUEST", 400);
  const { sessionId, original, authorization, commitSha } = validation.data;
  const scope = nativeArtifactReadScope(request, original);
  if (!scope || typeof runtime.readNativeReviewedPack !== "function") return nativeReviewedPackUnavailable();
  try {
    const result: unknown = await runtime.readNativeReviewedPack(sessionId, scope, authorization, commitSha);
    return nativeReviewedPackResponse(request, result, commitSha);
  } catch {
    return nativeReviewedPackUnavailable();
  }
}

export async function handleNativeRetainedArtifactReceipt(request: Request, runtime: RuntimeStub): Promise<Response> {
  const validation = await validateRequestBody(request, SessionNativeRetainedArtifactReceiptRequestSchema);
  if (!validation.valid) return errorResponse("Invalid retained artifact request", "INVALID_REQUEST", 400);
  const { sessionId, original, authorization } = validation.data;
  const scope = nativeArtifactReadScope(request, original);
  const headers = { "Cache-Control": "no-store" };
  const unavailable = () => jsonResponse({ state: "unavailable" }, 200, headers);
  if (!scope || typeof runtime.lookupNativeRetainedArtifactReceipt !== "function") return unavailable();
  try {
    const result = NativeRetainedArtifactLookupResultSchema.parse(await runtime.lookupNativeRetainedArtifactReceipt(
      sessionId, scope, authorization,
    ));
    if (result.state !== "settled" || request.signal.aborted) return unavailable();
    return jsonResponse({ state: "settled", receipt: nativeArtifactCommitReceiptForClient(result.receipt) }, 200, headers);
  } catch {
    return unavailable();
  }
}

export async function handleNativeRetainedArtifactPack(request: Request, runtime: RuntimeStub): Promise<Response> {
  const validation = await validateRequestBody(request, SessionNativeRetainedArtifactPackRequestSchema);
  if (!validation.valid) return errorResponse("Invalid retained pack request", "INVALID_REQUEST", 400);
  const { sessionId, original, authorization, operationId, commitSha } = validation.data;
  const scope = nativeArtifactReadScope(request, original);
  if (!scope || typeof runtime.readNativeRetainedArtifactPack !== "function") return nativeReviewedPackUnavailable();
  try {
    const result: unknown = await runtime.readNativeRetainedArtifactPack(
      sessionId, scope, authorization, operationId, commitSha,
    );
    return nativeReviewedPackResponse(request, result, commitSha, operationId);
  } catch {
    return nativeReviewedPackUnavailable();
  }
}

function nativeReviewedPackUnavailable(): Response {
  return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
}

function nativeReviewedPackResponse(request: Request, result: unknown, commitSha: string, operationId?: string): Response {
  if (!result || typeof result !== "object" || !("receipt" in result) || !("pack" in result) ||
      !(result.pack instanceof Uint8Array)) return nativeReviewedPackUnavailable();
  const receipt = NativeArtifactGitReceiptSchema.parse(result.receipt);
  const pack = receipt.reviewedPack;
  if (receipt.outcome !== "committed" || receipt.candidateSha !== commitSha ||
      (operationId !== undefined && receipt.operationId !== operationId) ||
      !pack || result.pack.byteLength !== pack.byteLength || request.signal.aborted) return nativeReviewedPackUnavailable();
  return new Response(Uint8Array.from(result.pack), { headers: {
    "Content-Type": "application/x-git-packed-objects",
    "Content-Length": String(pack.byteLength),
    "Cache-Control": "no-store",
    "X-LegionCode-Git-Operation": receipt.operationId,
    "X-LegionCode-Git-Commit": receipt.candidateSha,
    "X-LegionCode-Pack-SHA256": pack.sha256,
    "X-LegionCode-Pack-Bytes": String(pack.byteLength),
  } });
}

function nativeArtifactReadScope(request: Request, original: SessionBorrowRequest) {
  const domain = original.executionDomain;
  if (domain?.domain !== "legioncode_native" || !original.nativeSandboxBinding ||
      original.requireNativeBootstrap !== undefined || original.observeNativeGitIdentity !== undefined ||
      !requestMatchesDomain(request, domain, original.workspaceScope)) return null;
  return {
    executionDomain: domain,
    nativeSandboxBinding: original.nativeSandboxBinding,
    workspaceScope: original.workspaceScope,
    lease: original.lease,
  };
}

function nativeArtifactCommitReceiptForClient(receipt: NativeArtifactGitReceipt) {
  // Existing commit clients receive the same wire receipt. The pack reference
  // stays with the original Secure owner for a separately authorized read.
  const projected = { ...receipt };
  delete projected.reviewedPack;
  return projected;
}

/**
 * Rotates the short-lived bearer for one exact persisted checkout session.
 *
 * Routing must authenticate this handler as an internal Brain service-binding
 * request before invocation. The caller must also prove the complete persisted
 * workspace and lease identity; no session, lease, or checkout is guessed or
 * replaced here.
 */
export async function handleResumeSession(
  request: Request,
  runtime: RuntimeStub,
): Promise<Response> {
  try {
    const sessionId = extractResumedSessionIdFromPath(
      new URL(request.url).pathname,
    );
    if (!sessionId) {
      return errorResponse("Invalid session ID", "INVALID_REQUEST", 400);
    }
    const validation = await validateRequestBody(
      request,
      SessionResumeRequestSchema,
    );
    if (!validation.valid) {
      return errorResponse(validation.error, "INVALID_REQUEST", 400);
    }
    const domain = validation.data.executionDomain
      ? snapshotExecutionDomain(validation.data.executionDomain)
      : undefined;
    if (
      domain &&
      !requestMatchesDomain(request, domain, validation.data.workspaceScope)
    ) {
      return errorResponse(
        "Execution domain binding unavailable",
        "EXECUTION_DOMAIN_BINDING_UNAVAILABLE",
        409,
      );
    }
    if (sessionId.startsWith("sess_oc_"))
      return errorResponse("Original checkout requires borrowing", "SESSION_BORROW_REQUIRED", 409);
    const rawSession =
      await getRuntimeSessionStore(runtime)?.getExecutionSession(sessionId);
    if (rawSession?.planAccess)
      return errorResponse("Saved Plan requires original borrowing", "SESSION_BORROW_REQUIRED", 409);
    if (
      rawSession &&
      (!(await matchesStoredDomain(request, rawSession, domain)) ||
        (domain?.domain === "legioncode_native" && !samePhysicalBinding(rawSession.nativeSandboxBinding, validation.data.nativeSandboxBinding)))
    ) {
      return errorResponse(
        "Execution domain binding unavailable",
        "EXECUTION_DOMAIN_BINDING_UNAVAILABLE",
        409,
      );
    }
    if (
      domain &&
      (!rawSession ||
        rawSession.expiresAt <= Date.now() ||
        rawSession.lease.expiresAt <= Date.now())
    ) {
      return errorResponse(
        "The original marked execution session is unavailable",
        "EXECUTION_DOMAIN_BINDING_UNAVAILABLE",
        503,
      );
    }
    const session = domain
      ? rawSession
      : await getActiveSession(runtime, sessionId);
    if (!session) {
      if (validation.data.lease.generation >= 1) {
        return errorResponse(
          "The isolated sandbox replacement budget is exhausted",
          "SANDBOX_RECOVERY_EXHAUSTED",
          503,
        );
      }
      const sessionStore = getRuntimeSessionStore(runtime);
      if (!sessionStore) {
        return errorResponse(
          "Session storage unavailable",
          "SESSION_STORAGE_UNAVAILABLE",
          503,
        );
      }
      const token = generateToken();
      const now = Date.now();
      const lease = await createSandboxLease({
        workspaceScope: validation.data.workspaceScope,
        owner: sessionId,
        correlationId: `secure-api:${sessionId}:recovery-${validation.data.lease.generation + 1}`,
        generation: validation.data.lease.generation + 1,
        now,
      });
      const recovered: SessionRecord = {
        runId: validation.data.workspaceScope.runId,
        taskId: `recovered-${validation.data.workspaceScope.runAttemptId}`,
        repoPath: ".",
        expiresAt: now + SESSION_TTL_MS,
        token,
        createdAt: now,
        workspaceScope: validation.data.workspaceScope,
        lease,
      };
      await sessionStore.storeExecutionSession(sessionId, recovered);
      return jsonResponse(
        {
          sessionId,
          token,
          expiresAt: recovered.expiresAt,
          lease,
          replaced: true,
        },
        200,
      );
    }
    if (
      !workspaceScopesEqual(
        session.workspaceScope,
        validation.data.workspaceScope,
      )
    ) {
      return errorResponse(
        "Persisted checkout identity does not match the secure session",
        "SESSION_SCOPE_MISMATCH",
        409,
      );
    }
    if (session.recoveryExhausted) {
      return errorResponse(
        "The isolated sandbox replacement budget is exhausted",
        "SANDBOX_RECOVERY_EXHAUSTED",
        503,
      );
    }
    const exactLease =
      session.lease.leaseId === validation.data.lease.leaseId &&
      session.lease.sandboxId === validation.data.lease.sandboxId &&
      session.lease.generation === validation.data.lease.generation;
    const pendingReplacement =
      session.lease.generation === validation.data.lease.generation + 1;
    if ((!exactLease && !pendingReplacement) || (domain && !exactLease)) {
      return errorResponse(
        "Persisted checkout lease generation does not match the secure session",
        "SESSION_SCOPE_MISMATCH",
        409,
      );
    }
    const sessionStore = getRuntimeSessionStore(runtime);
    if (!sessionStore) {
      return errorResponse(
        "Session storage unavailable",
        "SESSION_STORAGE_UNAVAILABLE",
        503,
      );
    }
    const token = generateToken();
    const resumed: SessionRecord = {
      ...session,
      token,
      expiresAt: Date.now() + SESSION_TTL_MS,
    };
    await sessionStore.storeExecutionSession(sessionId, resumed);
    return jsonResponse(
      {
        sessionId,
        token,
        expiresAt: resumed.expiresAt,
        lease: resumed.lease,
        ...(resumed.nativeSandboxBinding ? { nativeSandboxBinding: resumed.nativeSandboxBinding } : {}),
        replaced: pendingReplacement,
      },
      200,
    );
  } catch (error) {
    const message = sanitizeUnknownError(error);
    console.error(
      `[api/resume-session] status=failed error=${sanitizeLogText(message)}`,
    );
    return errorResponse(message, "INTERNAL_ERROR", 500);
  }
}

function requestMatchesDomain(
  request: Request,
  domain: ServerExecutionDomainBinding,
  workspace: WorkspaceScope,
): boolean {
  return (
    new URL(request.url).searchParams.get("session") ===
      domain.scope.brainSessionId && matchesDomainWorkspace(domain, workspace)
  );
}
async function matchesStoredDomain(
  request: Request,
  session: SessionRecord,
  expected: ServerExecutionDomainBinding | undefined,
): Promise<boolean> {
  if (!expected) return !hasExecutionDomain(session);
  const actual = await validExecutionDomain(session);
  return (
    !!actual &&
    sameExecutionDomain(actual, expected) &&
    requestMatchesDomain(request, actual, session.workspaceScope)
  );
}

export async function handleExecuteTask(
  request: Request,
  runtime: RuntimeStub,
  runtimeEventPublisher?: RuntimeEventPublisher,
  authorizeNativeDispatch?: () => Response | null,
): Promise<Response> {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  console.log(`[api/execute] requestId=${requestId} status=received`);

  try {
    const validation = await validateRequestBody(
      request,
      ExecuteTaskRequestSchema,
    );
    if (!validation.valid) {
      console.warn(
        `[api/execute] requestId=${requestId} status=validation-failed error=${sanitizeLogText(validation.error)} elapsedMs=${Date.now() - startedAt}`,
      );
      return errorResponse(validation.error, "INVALID_REQUEST", 400);
    }

    const { sessionId } = validation.data;
    console.log(
      `[api/execute] requestId=${requestId} sessionId=${sessionId} taskId=${validation.data.taskId} action=${validation.data.action} status=validated`,
    );
    const auth = await authorizeSessionRequest(request, runtime, sessionId, true);
    if (!auth.ok) {
      console.warn(
        `[api/execute] requestId=${requestId} sessionId=${sessionId} taskId=${validation.data.taskId} action=${validation.data.action} status=unauthorized elapsedMs=${Date.now() - startedAt}`,
      );
      return auth.response;
    }
    const borrowedLease = validation.data.borrowedLease;
    const original = auth.session.originalCheckout;
    if (sessionId.startsWith("sess_oc_") !== !!original)
      return errorResponse("Original binding unavailable", "ORIGINAL_OWNER_REQUIRED", 409);
    if (original) {
      const denied = authorizeNativeDispatch ? authorizeNativeDispatch() : errorResponse("Unauthorized", "UNAUTHORIZED", 401);
      if (denied) return denied;
      if (!borrowedLease || original.state !== "ready" ||
          original.scope.brainSessionId !== new URL(request.url).searchParams.get("session"))
        return errorResponse("Original operation unavailable", "ORIGINAL_OWNER_REQUIRED", 409);
    }
    if (borrowedLease && validation.data.action !== "git.execute" &&
        (validation.data.action !== "filesystem.execute" ||
          !borrowedFilesystemRead(validation.data.params, original?.scope.version === 2 && original.setup === "complete"))) {
      return errorResponse("Invalid borrowed checkout operation or arguments", "INVALID_REQUEST", 400);
    }
    if (
      borrowedLease &&
      (auth.session.expiresAt <= Date.now() ||
        auth.session.cleanupInProgress ||
        auth.session.lease.expiresAt <= Date.now() ||
        auth.session.lease.leaseId !== borrowedLease.leaseId ||
        auth.session.lease.sandboxId !== borrowedLease.sandboxId ||
        auth.session.lease.generation !== borrowedLease.generation)
    ) {
      return errorResponse(
        "The borrowed secure checkout lease is unavailable",
        "SESSION_BORROW_UNAVAILABLE",
        503,
      );
    }
    if (!hasMatchingWorkspaceScope(auth.session, validation.data.params)) {
      return errorResponse(
        "Execution workspace scope does not match the session scope",
        "WORKSPACE_SCOPE_MISMATCH",
        409,
      );
    }

    const operation = validation.data.params.action;
    if (operation === "capture_failed_build") {
      const denied = authorizeNativeDispatch ? authorizeNativeDispatch() : errorResponse("Unauthorized", "UNAUTHORIZED", 401);
      if (denied) return denied;
      const proof = request.headers.get(BUILD_RESERVATION);
      const { lease, token, expiresAt } = auth.session;
      if (!borrowedLease || original || hasExecutionDomain(auth.session) || auth.session.planAccess ||
          validation.data.action !== "git.execute" || validation.data.retryable || !runtime.captureFailedBuild ||
          !proof || !buildProofPattern.test(proof)) return buildUnavailable();
      try {
        request.signal.throwIfAborted();
        const capture = await runtime.captureFailedBuild(sessionId, lease, token, expiresAt, proof, validation.data.params);
        if (!currentBuildProof(auth.session, await buildProof(request, runtime, sessionId, auth.session), proof))
          return buildUnavailable();
        return jsonResponse({ taskId: validation.data.taskId, leaseId: lease.leaseId, capture }, 200, buildHeaders(proof));
      } catch {
        return buildUnavailable();
      }
    }
    if (operation === "workspace_restore_prepare" || operation === "workspace_restore" || operation === "workspace_restore_stop") {
      const denied = authorizeNativeDispatch ? authorizeNativeDispatch() : errorResponse("Unauthorized", "UNAUTHORIZED", 401);
      if (denied) return denied;
      const proof = request.headers.get(BUILD_RESERVATION);
      const { lease, token, expiresAt } = auth.session;
      if (!borrowedLease || original ||
          hasExecutionDomain(auth.session) || auth.session.planAccess || validation.data.action !== "git.execute" ||
          validation.data.retryable || !runtime.restoreWorkspace || !runtime.stopWorkspaceRestore)
        return buildUnavailable();
      try {
        const prepared = PreparedEnvironmentSchema.optional().parse(validation.data.params.prepared);
        if (operation === "workspace_restore_prepare") {
          if (!prepared || proof !== "observe") return buildUnavailable();
          const observed = await buildProof(request, runtime, sessionId, auth.session, prepared);
          if (!observed) return buildUnavailable();
          return jsonResponse({ taskId: validation.data.taskId, leaseId: lease.leaseId }, 200, buildHeaders(observed));
        }
        if (!proof || !buildProofPattern.test(proof)) return buildUnavailable();
        if (operation === "workspace_restore_stop") {
          await runtime.stopWorkspaceRestore(sessionId, lease, token, expiresAt, proof);
          return new Response(null, { status: 204 });
        }
        request.signal.throwIfAborted();
        const treeSha = await runtime.restoreWorkspace(sessionId, lease, token, expiresAt, proof, validation.data.params);
        if (!currentBuildProof(auth.session, await buildProof(request, runtime, sessionId, auth.session, prepared), proof))
          return buildUnavailable();
        return jsonResponse({ taskId: validation.data.taskId, leaseId: lease.leaseId, treeSha }, 200, buildHeaders(proof));
      } catch {
        return buildUnavailable();
      }
    }

    // Opt in only for an authenticated final status on an already running
    // checkout. Initial cold setup continues through ordinary bootstrap.
    const expected = request.headers.get(BUILD_RESERVATION);
    let observation: Parameters<AgentRuntime["executeTask"]>[3];
    if (expected !== null) {
      const denied = authorizeNativeDispatch ? authorizeNativeDispatch() : errorResponse("Unauthorized", "UNAUTHORIZED", 401);
      if (denied) return denied;
      if (!borrowedLease || validation.data.action !== "git.execute" ||
          validation.data.params.action !== "git_status" || validation.data.params.runId !== auth.session.runId ||
          (expected !== "observe" && !buildProofPattern.test(expected))) return buildUnavailable();
      const proof = await buildProof(request, runtime, sessionId, auth.session);
      if (!proof || (expected !== "observe" && !constantTimeEqual(proof, expected))) return buildUnavailable();
      observation = { proof, token: auth.session.token, expiresAt: auth.session.expiresAt };
    }
    const marked = hasExecutionDomain(auth.session);
    if (marked && auth.session.lease.expiresAt <= Date.now()) {
      return errorResponse(
        "The original marked lease has expired",
        "EXECUTION_DOMAIN_BINDING_UNAVAILABLE",
        409,
      );
    }
    if (marked || validation.data.action === "bash.execute") {
      const denied = authorizeNativeDispatch ? authorizeNativeDispatch() : errorResponse("Unauthorized", "UNAUTHORIZED", 401);
      if (denied !== null) return denied;
    }
    if (marked) {
      // The physical owner validates Ready on the original lease before dispatch.
      // The HTTP route cannot qualify the sandbox or use the generic port instead.
      if (borrowedLease || auth.session.cleanupInProgress || auth.session.lease.owner !== sessionId ||
          (await validExecutionDomain(auth.session))?.domain !== "legioncode_native" ||
          typeof runtime.getNativeCheckoutReadyEvidence !== "function" || typeof runtime.executeTask !== "function") {
        return errorResponse(
          "Marked execution requires its actual runtime owner",
          "EXECUTION_DOMAIN_NOT_READY",
          503,
        );
      }
    }
    // Both signed keys must fit before a plugin can have side effects.
    if (original || runtimeEventPublisher) {
      for (const eventType of ["runtime.task.started", "runtime.task.finished"] as const) {
        const key = buildTaskEventIdempotencyKey({ eventType, session: auth.session, sessionId, request: validation.data });
        if (!RuntimeEventIdempotencyKeySchema.safeParse(key).success)
          return errorResponse("Invalid task event identity", "INVALID_REQUEST", 400);
      }
    }
    const input = { ...toTaskExecutionInput(validation.data), lease: auth.session.lease };
    const publishStart = () => publishTaskEvent(runtimeEventPublisher, {
      eventType: "runtime.task.started",
      session: auth.session,
      sessionId,
      request: validation.data,
    });

    let runtimeResult: unknown;
    if (original) {
      const direct = runtime as RuntimeStub & OriginalRuntime;
      if (typeof direct.executeOriginalTask !== "function" || !runtimeEventPublisher)
        return errorResponse("Original admission unavailable", "ORIGINAL_OWNER_REQUIRED", 503);
      try {
        runtimeResult = await direct.executeOriginalTask(sessionId, input);
      } catch {
        // The actor may be gone. Do not call it again to log or infer an outcome.
        const unavailable = unconfirmedOriginalOperation(input);
        return jsonResponse(unavailable, getExecutionHttpStatus(unavailable));
      }
      if (runtimeResult === null)
        return errorResponse("Original operation unavailable", "ORIGINAL_OWNER_REQUIRED", 409);
    } else {
      const executionPort = getRuntimeExecutionPort(runtime, marked, observation);
      if (!executionPort) {
        await recordLog(
          runtime,
          sessionId,
          "warn",
          "Execution endpoint called but runtime task execution is not implemented",
          "stderr",
          validation.data.taskId,
        );
        return errorResponse(
          "Runtime execution is not implemented on this deployment",
          EXECUTION_NOT_IMPLEMENTED_CODE,
          501,
        );
      }
      await publishStart();
      if (observation) {
        if (!request.signal.aborted) {
          try {
            runtimeResult = await executionPort.executeTask(sessionId, input);
          } catch {
            // An unconfirmed dispatch still needs a terminal event for the original task.
            runtimeResult = null;
          }
        }
      } else runtimeResult = await executionPort.executeTask(sessionId, input, {
        onLog: async (entry) => {
          await recordLog(
            runtime,
            sessionId,
            entry.source === "stderr" ? "error" : "info",
            entry.message,
            entry.source,
            validation.data.taskId,
          );
        },
      });
    }
    let executionResult = observation
      ? buildStatusResult(input, runtimeResult)
      : parseExecutionResponse(runtimeResult);
    if (!executionResult || (original && (executionResult.taskId !== input.taskId ||
        executionResult.leaseId !== input.lease.leaseId || executionResult.correlationId !== input.lease.correlationId))) {
      console.error(
        `[api/execute] requestId=${requestId} sessionId=${sessionId} taskId=${validation.data.taskId} action=${validation.data.action} status=invalid-runtime-response elapsedMs=${Date.now() - startedAt}`,
      );
      return errorResponse(
        "Runtime returned an invalid execution response",
        "INVALID_RUNTIME_RESPONSE",
        502,
      );
    }

    if (observation) {
      if (executionResult.status === "success") {
        const proof = await buildProof(request, runtime, sessionId, auth.session);
        if (!currentBuildProof(auth.session, proof, observation.proof))
          executionResult = buildStatusFailure(input, "failure");
      }
      // Stop wins until we hand the single terminal event to the publisher.
      if (request.signal.aborted) executionResult = buildStatusFailure(input, "cancelled");
    }
    if (!original) await publishTaskEvent(runtimeEventPublisher, {
      eventType: "runtime.task.finished",
      session: auth.session,
      sessionId,
      request: validation.data,
      result: executionResult,
    });

    if (executionResult.status === "sandbox_unavailable" && !auth.session.planAccess && !marked && !borrowedLease &&
      executionResult.error?.code !== "NATIVE_COMMAND_CLOSURE_UNKNOWN" && executionResult.nativeCommandClosure?.state !== "unknown") {
      await replaceDeadLease(runtime, sessionId, auth.session);
    }

    await recordLog(
      runtime,
      sessionId,
      getExecutionLogLevel(executionResult),
      getExecutionLogMessage(executionResult),
      getExecutionLogSource(executionResult),
      executionResult.taskId,
    );

    console.log(
      `[api/execute] requestId=${requestId} sessionId=${sessionId} taskId=${executionResult.taskId} action=${validation.data.action} status=${executionResult.status} outputLength=${executionResult.output?.length ?? 0} durationMs=${executionResult.metrics?.duration ?? "none"} elapsedMs=${Date.now() - startedAt}`,
    );
    if (observation && executionResult.status === "success") {
      const proof = await buildProof(request, runtime, sessionId, auth.session);
      // Publication and logging can yield. Withhold stale evidence without
      // attempting to revise the already published outcome.
      if (request.signal.aborted) return jsonResponse(buildStatusFailure(input, "cancelled"), 499);
      if (!currentBuildProof(auth.session, proof, observation.proof))
        return jsonResponse(buildStatusFailure(input, "failure"), 409);
      return jsonResponse(executionResult, 200, buildHeaders(observation.proof));
    }
    return jsonResponse(
      executionResult,
      getExecutionHttpStatus(executionResult),
    );
  } catch (error) {
    const msg = sanitizeUnknownError(error);
    console.error(
      `[api/execute] requestId=${requestId} status=error elapsedMs=${Date.now() - startedAt} error=${JSON.stringify(msg)}`,
    );
    return errorResponse(msg, "INTERNAL_ERROR", 500);
  }
}

export async function handleDeleteSession(
  request: Request,
  runtime: RuntimeStub,
): Promise<Response> {
  console.log("[api/delete-session] Handling session deletion request");

  try {
    const url = new URL(request.url);
    const sessionId = extractSessionIdFromPath(url.pathname);
    if (!sessionId || sessionId.length < 5) {
      console.warn(`[api/delete-session] Invalid session ID: ${sessionId}`);
      return errorResponse("Invalid session ID", "INVALID_REQUEST", 400);
    }

    const auth = await authorizeSessionRequest(request, runtime, sessionId, true);
    if (!auth.ok) {
      return auth.response;
    }

    const sessionStore = getRuntimeSessionStore(runtime);
    if (!sessionStore) {
      return errorResponse(
        "Session storage unavailable",
        "SESSION_STORAGE_UNAVAILABLE",
        503,
      );
    }

    await sessionStore.deleteExecutionSession(sessionId, auth.session.lease);
    console.log(
      `[api/delete-session] Session deleted: ${sessionId.substring(0, 8)}...`,
    );

    return jsonResponse(
      {
        success: true,
        message: `Session ${sessionId} deleted successfully`,
      },
      200,
    );
  } catch (error) {
    const msg = sanitizeUnknownError(error);
    console.error(
      `[api/delete-session] Unexpected error: ${sanitizeLogText(msg)}`,
    );
    return errorResponse(msg, "INTERNAL_ERROR", 500);
  }
}

export async function handleCancelTask(
  request: Request,
  runtime: RuntimeStub,
): Promise<Response> {
  const validation = await validateRequestBody(
    request,
    CancelTaskRequestSchema,
  );
  if (!validation.valid) {
    return errorResponse(validation.error, "INVALID_REQUEST", 400);
  }

  const { sessionId, taskId } = validation.data;
  const auth = await authorizeSessionRequest(request, runtime, sessionId, true);
  if (!auth.ok) {
    return auth.response;
  }

  const executionPort = getRuntimeExecutionPort(runtime, !!auth.session.originalCheckout);
  if (!executionPort?.cancelTask) {
    return errorResponse(
      "Runtime task cancellation is not implemented on this deployment",
      EXECUTION_NOT_IMPLEMENTED_CODE,
      501,
    );
  }

  const cancelled = await executionPort.cancelTask(
    auth.session.lease.leaseId,
    taskId,
  );
  const nativeCommandClosure = await executionPort.getNativeCommandClosure?.(sessionId, auth.session.lease, taskId);
  return jsonResponse({ cancelled, taskId, ...(nativeCommandClosure ? { nativeCommandClosure } : {}) }, 200);
}

export async function addLog(
  runtime: RuntimeStub,
  sessionId: string,
  level: SessionLogEntry["level"],
  message: string,
  source?: SessionLogEntry["source"],
): Promise<void> {
  await recordLog(runtime, sessionId, level, message, source);
}

export async function getSession(
  runtime: RuntimeStub,
  sessionId: string,
): Promise<PublicSessionRecord | null> {
  const session = await getActiveSession(runtime, sessionId);
  if (!session) {
    return null;
  }
  const { executionDomainDigest: _digest, ...lease } = session.lease;
  return {
    runId: session.runId,
    taskId: session.taskId,
    repoPath: session.repoPath,
    expiresAt: session.expiresAt,
    createdAt: session.createdAt,
    workspaceScope: session.workspaceScope,
    lease,
  };
}

export async function isSessionValid(
  runtime: RuntimeStub,
  sessionId: string,
): Promise<boolean> {
  const session = await getActiveSession(runtime, sessionId);
  return session !== null;
}

function samePhysicalBinding(stored: unknown, supplied: unknown): boolean {
  try { return JSON.stringify(snapshotNativeSandboxPhysicalBinding(stored)) === JSON.stringify(snapshotNativeSandboxPhysicalBinding(supplied)); }
  catch { return false; }
}
