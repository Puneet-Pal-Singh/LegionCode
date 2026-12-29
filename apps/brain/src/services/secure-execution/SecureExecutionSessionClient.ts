import { FailedWorkspaceCaptureSchema, SAVED_PLAN_PATH, SavedPlanIntentSchema, SavedPlanReceiptSchema, SavedPlanReservationSchema, savedPlanLeaseId, savedPlanCheckoutId, savedPlanRequestId,
  type SavedPlanIntent } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { CLOUD_FILESYSTEM_PATH, type CloudFilesystemRequest } from "@repo/worker-protocol/private/native-checkout-bootstrap";
export { archivePrefix } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { NativeSandboxPhysicalBindingSchema, snapshotNativeSandboxPhysicalBinding, type NativeSandboxPhysicalBinding } from "@repo/worker-protocol/private/native-sandbox-binding";
import { NativeArtifactGitLookupResultSchema, NativeArtifactGitPlanSchema, NativeArtifactGitReceiptSchema, NativeCheckoutBootstrapIntentSchema,
  CLOUD_AUTHORITY_QUERY, WORKSPACE_ONLY_PREFLIGHT_VERSION, WORKSPACE_CHECK_HEADER,
  NATIVE_CHECKOUT_PREFLIGHT_HEADER, NATIVE_CHECKOUT_PREFLIGHT_PATH, NATIVE_CHECKOUT_PREFLIGHT_VERSION,
  NATIVE_CHECKOUT_SNAPSHOT_PATH, NativeCheckoutSnapshotOperationSchema, NativeCheckoutSnapshotResultSchema,
  NativeCheckoutBootstrapReceiptSchema, nativeArtifactGitAuthorizationBytes, parseNativeCheckoutReadyEvidence,
  parseNativeCheckoutGitIdentity, NativeReviewedPackReferenceSchema, readVerifiedNativeReviewedPack,
  NativeRetainedArtifactLookupResultSchema, NativeRetainedArtifactSelectorSchema, nativeRetainedArtifactReadAuthorizationBytes,
  type NativeArtifactGitLookupResult, type NativeArtifactGitPlan, type NativeArtifactGitProofPurpose, type NativeCheckoutBootstrapIntent,
  type NativeArtifactGitReceipt, type NativeCheckoutGitIdentity, type NativeRetainedArtifactLookupResult,
  type NativeRetainedArtifactSelector, type NativeCheckoutSnapshotOperation, type NativeCheckoutSnapshotResult,
} from "@repo/worker-protocol/private/native-checkout-bootstrap";
import {
  ExecutionDomainDigestSchema,
  executionDomainDigest,
  snapshotExecutionDomain,
  type ServerExecutionDomainBinding,
} from "@repo/worker-protocol/private/execution-domain";
import {
  LeaseIdSchema,
  TaskCheckoutIdSchema,
  type LeaseId,
  type TaskCheckoutId,
  type TaskCheckout,
} from "@repo/platform-protocol";
import { z } from "zod";
import { GIT_STATUS_TIMEOUT_MS } from "../gitExecutionTimeouts";
import { parseSecureExecutionOutcome } from "./SecureExecutionContract";

import type { SecureExecutionWorkspaceScope } from "../../runtime/RuntimeWorkspaceScope";
import type { Env } from "../../types/ai";
import {
  sanitizeLogText,
  sanitizeUnknownError,
} from "../../core/security/LogSanitizer";
import { formatDiagnosticLogLine } from "../../lib/diagnostic-log";
import { parseNativeCommandClosure, type NativeCommandClosure } from "@repo/shared-types/native-command-closure";

export function parseFailedWorkspaceCapture(input: unknown) {
  return FailedWorkspaceCaptureSchema.parse(input);
}
export type FailedWorkspaceCapture = ReturnType<typeof parseFailedWorkspaceCapture>;

const buildReservationHeader = "X-Build-Reservation";
const buildReservationPattern = /^[0-9a-f]{64}$/;
const DEFAULT_EXECUTION_TIMEOUT_MS = 120_000;
const LOCAL_DEV_SESSION_RETRY_ATTEMPTS = 10;
const LOCAL_DEV_SESSION_RETRY_DELAY_MS = 500;
const EXECUTION_SESSION_REPO_PATH = ".";
const CHECKOUT_PREFLIGHT_TIMEOUT_MS = 10_000;
const CHECKOUT_SNAPSHOT_RECEIPT_MAX_BYTES = 64 * 1024;
const CHECKOUT_SNAPSHOT_DIFF_MAX_BYTES = 5_000_000;

/** A deployment precondition only. A positive result cannot attest a checkout
 * or authorize tools, and never returns a session or deployment identifier. */
export async function resolveSecureCloudAuthority(env: Env) {
  return (await resolveSecureCloudCapabilities(env)).authority;
}

export async function resolveSecureCloudCapabilities(env: Env): Promise<{
  authority: "workspace" | "signed"; workspaceChecks: boolean;
}> {
  if (env.NATIVE_CHECKOUT_MODE !== undefined && env.NATIVE_CHECKOUT_MODE !== "signed")
    throw new Error("INVALID_CHECKOUT_MODE");
  // Restrict automatic negotiation to the paired development services. Other
  // deployments keep their explicit, server-selected checkout policy.
  const automatic = env.NATIVE_CHECKOUT_MODE === undefined && env.ENVIRONMENT === "development";
  if (!automatic && env.NATIVE_CHECKOUT_MODE === undefined) return { authority: "workspace", workspaceChecks: false };
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!secret) throw new Error("NATIVE_CHECKOUT_PREFLIGHT_UNAVAILABLE");
  const signal = AbortSignal.timeout(CHECKOUT_PREFLIGHT_TIMEOUT_MS);
  try {
    const query = automatic ? `?${CLOUD_AUTHORITY_QUERY}=1` : "";
    const response = await env.SECURE_API.fetch(`http://internal${NATIVE_CHECKOUT_PREFLIGHT_PATH}${query}`, {
      method: "GET", redirect: "manual", signal: signal as import("@cloudflare/workers-types").AbortSignal, headers: { "X-Internal-Runtime-Secret": secret },
    });
    if (!signal.aborted && !response.redirected && response.status === 204 && response.body === null) {
      const authority = response.headers.get(NATIVE_CHECKOUT_PREFLIGHT_HEADER);
      if (authority === NATIVE_CHECKOUT_PREFLIGHT_VERSION) return { authority: "signed", workspaceChecks: false };
      if (automatic && authority === WORKSPACE_ONLY_PREFLIGHT_VERSION)
        return { authority: "workspace", workspaceChecks: response.headers.get(WORKSPACE_CHECK_HEADER) === "offline-v1" };
    }
    await response.body?.cancel();
  } catch { /* The probe has no resource or session side effects. */ }
  throw new Error("NATIVE_CHECKOUT_PREFLIGHT_UNAVAILABLE");
}

const SecureExecutionSessionResponseSchema = z
  .object({
    nativeSandboxBinding: NativeSandboxPhysicalBindingSchema.optional(),
    sessionId: z.string().min(1),
    token: z.string().min(1),
    expiresAt: z.number().int().positive(),
    lease: z
      .object({
        leaseId: LeaseIdSchema,
        sandboxId: z.string().min(1),
        generation: z.number().int().nonnegative(),
        executionDomainDigest: ExecutionDomainDigestSchema.optional(),
      })
      .passthrough(),
  })
  .passthrough();

const SecureExecutionSessionErrorResponseSchema = z
  .object({
    code: z.string().min(1),
    error: z.string().min(1),
  })
  .passthrough();

export class SecureExecutionSessionRecoveryError extends Error {
  readonly code = "SANDBOX_RECOVERY_EXHAUSTED" as const;
  readonly retryable = false as const;

  constructor() {
    super("The task sandbox replacement budget is exhausted.");
    this.name = "SecureExecutionSessionRecoveryError";
  }
}

export type RegisterPlan = (requestId: string, stop: () => Promise<void>) => () => void;
export interface PlanGuard {
  register: RegisterPlan;
  check(): void;
}

export interface SecureExecutionSessionHandle {
  readonly reservationId?: string;
  readonly nativeSandboxBinding?: NativeSandboxPhysicalBinding;
  readonly sessionId: string;
  readonly token: string;
  readonly expiresAt: number;
  readonly lease: {
    readonly leaseId: LeaseId;
    readonly sandboxId: string;
    readonly generation: number;
    readonly correlationId?: string;
    readonly executionDomainDigest?: string;
  };
}

export type NativeCheckoutSnapshotClient = (
  operation: NativeCheckoutSnapshotOperation,
) => Promise<NativeCheckoutSnapshotResult>;

export interface SecureExecutionSessionPort {
  /** Only an original-only session may require Git to borrow its persisted lease. */
  readonly borrowedLease?: Pick<SecureExecutionSessionHandle["lease"], "leaseId" | "sandboxId" | "generation">;
  acquire(): Promise<SecureExecutionSessionHandle>;
  recoverAfterSandboxLoss(): Promise<SecureExecutionSessionHandle>;
  cancelTask(taskId: string): Promise<boolean>;
  cancelTaskWithNativeClosure?(taskId: string): Promise<{ cancelled: boolean; nativeCommandClosure: NativeCommandClosure | null }>;
  parseNativeClosure?(value: unknown, taskId: string): Promise<NativeCommandClosure | null>;
  release(): Promise<void>;
  bootstrapNativeCheckout?(gitToken?: string): Promise<void>;
  verifyNativeCheckoutReady?(intent: NativeCheckoutBootstrapIntent): Promise<void>;
  verifyNativeCheckoutBuildBase?(intent: NativeCheckoutBootstrapIntent): Promise<SecureExecutionSessionHandle>;
  bindNativeCheckoutSnapshots?(intent: NativeCheckoutBootstrapIntent): Promise<NativeCheckoutSnapshotClient>;
}

export interface PersistedSecureExecutionSessionReference {
  readonly nativeSandboxBinding?: NativeSandboxPhysicalBinding;
  readonly secureSessionId: string;
  readonly leaseId: LeaseId;
  readonly sandboxId: string;
  readonly generation: number;
  readonly executionDomainDigest?: string;
}

/**
 * Owns one secure session and its matching sandbox lease. The handle is
 * reusable by checkout issuance and runtime tools, while release remains
 * idempotent and scoped to this exact session token.
 */
export class SecureExecutionSessionClient implements SecureExecutionSessionPort {
  private sessionPromise: Promise<SecureExecutionSessionHandle> | null = null;
  private originalPromise: Promise<SecureExecutionSessionHandle> | null = null;
  private releasePromise: Promise<void> | null = null;
  private reference: PersistedSecureExecutionSessionReference | undefined;
  private readonly executionDomain: ServerExecutionDomainBinding | undefined;

  constructor(
    private readonly env: Env,
    private readonly brainSessionId: string,
    private readonly runId: string,
    private readonly workspaceScope: SecureExecutionWorkspaceScope,
    persistedReference?: PersistedSecureExecutionSessionReference,
    executionDomain?: ServerExecutionDomainBinding,
    private readonly nativeCheckoutIntent?: NativeCheckoutBootstrapIntent,
    private readonly requireOriginalBuild?: () => Promise<boolean>,
  ) {
    this.nativeCheckoutIntent = nativeCheckoutIntent ? Object.freeze(NativeCheckoutBootstrapIntentSchema.parse(nativeCheckoutIntent)) : undefined;
    this.reference = persistedReference
      ? snapshotPersistedSecureExecutionSessionReference(persistedReference)
      : undefined;
    this.workspaceScope = Object.freeze({ ...workspaceScope });
    this.executionDomain = executionDomain
      ? snapshotExecutionDomain(executionDomain)
      : undefined;
    if (this.executionDomain?.domain === "legioncode_native" && this.reference && !this.reference.nativeSandboxBinding)
      throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
    const scope = this.executionDomain?.scope;
    if (
      (this.reference &&
        !!this.reference.executionDomainDigest !== !!this.executionDomain) ||
      (scope &&
        (scope.brainSessionId !== brainSessionId ||
          scope.runId !== runId ||
          scope.workspaceId !== workspaceScope.workspaceId ||
          scope.threadId !== workspaceScope.threadId ||
          scope.turnId !== workspaceScope.turnId ||
          scope.runAttemptId !== workspaceScope.runAttemptId ||
          workspaceScope.runId !== runId))
    ) {
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    }
  }

  acquireSavedPlan(input: { intent: SavedPlanIntent; patch: string; guard: PlanGuard }, gitToken: string) {
    if (this.sessionPromise || this.reference || this.executionDomain || this.nativeCheckoutIntent || !gitToken)
      throw new Error("Fresh unsigned Plan required");
    this.originalPromise = this.prepareSavedPlan(input.intent, input.patch, input.guard, gitToken);
    this.sessionPromise = this.originalPromise;
    return this.originalPromise;
  }

  private async prepareSavedPlan(raw: SavedPlanIntent, patch: string, guard: PlanGuard, gitToken: string) {
    const intent = SavedPlanIntentSchema.parse(raw);
    const requestId = await savedPlanRequestId(intent);
    if (intent.brainSessionId !== this.brainSessionId || this.runId !== intent.workspaceScope.runId ||
        Object.entries(intent.workspaceScope).some(([key, value]) =>
          this.workspaceScope[key as keyof SecureExecutionWorkspaceScope] !== value))
      throw new Error("Saved Plan scope changed");
    const send = async (action: "lookup" | "acquire" | "stop") => {
      const body = JSON.stringify({ action, intent, ...(action === "acquire" ? { patch, gitToken } : {}) });
      if (action !== "stop") guard.check();
      const response = await fetchWithTimeout(this.env.SECURE_API,
        "http://internal" + SAVED_PLAN_PATH + "?session=" + encodeURIComponent(this.brainSessionId), {
          method: "POST", redirect: "manual", body,
          headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": this.requireInternalSecret() },
        }, action === "acquire" ? DEFAULT_EXECUTION_TIMEOUT_MS : CHECKOUT_PREFLIGHT_TIMEOUT_MS);
      if (response.status !== 200 || response.redirected) throw new Error("Saved Plan unavailable");
      return await response.json();
    };
    const unregister = guard.register(requestId, async () => {
      z.object({ stopped: z.literal(true) }).strict().parse(await send("stop"));
    });
    try {
      let result = await send("lookup");
      if (z.object({ absent: z.literal(true), requestId: z.literal(requestId) }).strict().safeParse(result).success) {
        try { result = await send("acquire"); }
        catch { result = await send("lookup"); }
      }
      const receipt = SavedPlanReceiptSchema.parse(result);
      guard.check();
      if (receipt.requestId !== requestId || receipt.headSha !== intent.repository.authorizedCommitId ||
          receipt.treeSha !== intent.snapshot.terminalTreeSha || receipt.expiresAt <= Date.now())
        throw new Error("Saved Plan receipt mismatch");
      this.reference = { secureSessionId: receipt.sessionId, leaseId: LeaseIdSchema.parse(receipt.leaseId),
        sandboxId: receipt.sandboxId, generation: receipt.generation };
      const handle = await this.readOriginal(false, undefined, receipt.reservationId);
      guard.check();
      if (handle.expiresAt !== receipt.expiresAt || receipt.expiresAt <= Date.now())
        throw new Error("Saved Plan lease mismatch");
      return handle;
    } finally {
      unregister();
    }
  }

  async acquire(): Promise<SecureExecutionSessionHandle> {
    if (!this.sessionPromise) {
      this.sessionPromise = this.createValidated();
    }
    try {
      const session = await this.sessionPromise;
      await this.validateDomainHandle(session);
      this.reference = toPersistedReference(session);
      return session;
    } catch (error) {
      // A bound or explicitly borrowed original cannot be recreated after an
      // observer failure. Its original rejected operation remains retained.
      if (!this.executionDomain && !this.originalPromise) this.sessionPromise = null;
      throw error;
    }
  }

  async borrowOriginal(): Promise<SecureExecutionSessionHandle> {
    if (!this.originalPromise) this.originalPromise = this.readOriginal();
    // Seed before awaiting so tools/cancel cannot enter replacement-capable
    // acquisition while the exact original borrow is still in flight.
    if (!this.sessionPromise) this.sessionPromise = this.originalPromise;
    const handle = await this.originalPromise;
    this.reference = toPersistedReference(handle);
    return handle;
  }

  private parsePlanBorrow(body: unknown, reference: PersistedSecureExecutionSessionReference, reservation: string | null) {
    const { workspaceId, threadId, turnId, runAttemptId, root } = this.workspaceScope;
    const reservationId = SavedPlanReservationSchema.parse(reservation);
    if (savedPlanLeaseId(reservationId) !== reference.leaseId)
      throw new Error("Saved Plan physical generation changed");
    return SecureExecutionSessionResponseSchema.omit({ nativeSandboxBinding: true }).extend({
      reservationId: z.literal(reservationId),
      lease: SecureExecutionSessionResponseSchema.shape.lease.omit({ executionDomainDigest: true }).extend({
        owner: z.literal(reference.secureSessionId), correlationId: z.literal("secure-api:" + reference.secureSessionId),
        expiresAt: z.number().int().positive(), mutationMode: z.literal("serialized"),
        workspaceScope: z.object({
          runId: z.literal(this.runId), threadId: z.literal(threadId), workspaceId: z.literal(workspaceId),
          turnId: z.literal(turnId), runAttemptId: z.literal(runAttemptId), root: z.literal(root),
        }).strict(),
      }).strict(),
    }).strict().refine(value => value.expiresAt === value.lease.expiresAt).parse(body);
  }

  async observeBuildStatus(session: SecureExecutionSessionHandle, baseCommitSha: string,
    check: () => void, signal?: AbortSignal) {
    const reference = this.reference;
    if (!reference || this.executionDomain || session.sessionId !== reference.secureSessionId ||
        session.lease.leaseId !== reference.leaseId || session.lease.sandboxId !== reference.sandboxId ||
        session.lease.generation !== reference.generation)
      throw new Error("Build session unavailable");
    const { leaseId, sandboxId, generation } = reference;
    const taskId = crypto.randomUUID();
    const timeout = AbortSignal.timeout(GIT_STATUS_TIMEOUT_MS);
    const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const secret = this.requireInternalSecret();
    cancellation.throwIfAborted();
    check();
    const response = await fetchWithTimeout(this.env.SECURE_API,
      `http://internal/api/v1/execute?session=${encodeURIComponent(this.brainSessionId)}`, {
        method: "POST", redirect: "manual",
        signal: cancellation as import("@cloudflare/workers-types").AbortSignal,
        headers: {
          Authorization: `Bearer ${session.token}`, "Content-Type": "application/json",
          "X-Internal-Runtime-Secret": secret, [buildReservationHeader]: "observe",
        },
        body: JSON.stringify({
          sessionId: session.sessionId, borrowedLease: { leaseId, sandboxId, generation },
          taskId, action: "git.execute", timeout: GIT_STATUS_TIMEOUT_MS,
          params: { action: "git_status", baseCommitSha, runId: this.runId, workspaceScope: this.workspaceScope },
        }),
      }, GIT_STATUS_TIMEOUT_MS);
    const proof = response.headers.get(buildReservationHeader);
    if (response.status !== 200 || response.redirected || !proof || !buildReservationPattern.test(proof))
      throw new Error("Build reservation unavailable");
    const result = parseSecureExecutionOutcome(await parseJsonResponse(response));
    cancellation.throwIfAborted();
    check();
    if (result?.status !== "success" || result.error || !result.output || result.taskId !== taskId ||
        result.leaseId !== leaseId || !result.correlationId ||
        result.correlationId !== session.lease.correlationId)
      throw new Error("Build status unavailable");
    return { proof, output: result.output };
  }

  async captureFailedBuild(checkout: TaskCheckout, baseCommitSha: string, proof: string, signal?: AbortSignal) {
    const secret = this.requireInternalSecret();
    const session = await this.borrowBuild(proof, signal);
    const { leaseId, sandboxId, generation } = checkout;
    if (session.nativeSandboxBinding || session.lease.executionDomainDigest ||
        session.sessionId !== checkout.secureSessionId || session.lease.leaseId !== leaseId ||
        session.lease.sandboxId !== sandboxId || session.lease.generation !== generation ||
        checkout.status !== "active" || !(session.expiresAt > Date.now()))
      throw new Error("Original Build unavailable");
    const taskId = crypto.randomUUID();
    const timeout = AbortSignal.timeout(30_000);
    const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
    stop.throwIfAborted();
    const response = await this.env.SECURE_API.fetch(`http://internal/api/v1/execute?session=${encodeURIComponent(this.brainSessionId)}`, {
      method: "POST", redirect: "manual", signal: stop as import("@cloudflare/workers-types").AbortSignal,
      headers: { Authorization: "Bearer " + session.token, "Content-Type": "application/json",
        "X-Internal-Runtime-Secret": secret, [buildReservationHeader]: proof },
      body: JSON.stringify({ sessionId: session.sessionId, taskId, action: "git.execute",
        borrowedLease: { leaseId, sandboxId, generation },
        params: { action: "capture_failed_build", workspaceScope: this.workspaceScope,
          checkoutId: checkout.checkoutId, baseCommitSha, baseTreeSha: checkout.startTreeId } }),
    });
    if (response.status !== 200 || response.redirected || response.headers.get(buildReservationHeader) !== proof)
      throw new Error("Build capture unavailable");
    const { capture } = z.object({ taskId: z.literal(taskId), leaseId: z.literal(leaseId),
      capture: FailedWorkspaceCaptureSchema }).strict().parse(await response.json());
    stop.throwIfAborted();
    if (capture.baseCommitSha !== baseCommitSha || capture.baseTreeSha !== checkout.startTreeId)
      throw new Error("Build capture base changed");
    return capture;
  }

  borrowBuild(proof: string, signal?: AbortSignal): Promise<SecureExecutionSessionHandle> {
    if (!buildReservationPattern.test(proof) || this.executionDomain) throw new Error("Invalid Build reservation");
    return this.readOriginal(false, undefined, undefined, { proof, signal });
  }

  // Plan and Build share this root. It requires original custody but proves neither mode.
  private async hasRestoredRoot(reference: PersistedSecureExecutionSessionReference) {
    return !this.executionDomain && !reference.secureSessionId.startsWith("sess_oc_") &&
      this.workspaceScope.root === canonicalTaskCheckoutRoot(await savedPlanCheckoutId(
        this.workspaceScope.workspaceId, this.workspaceScope.runAttemptId));
  }

  private async readOriginal(requireNativeBootstrap = false, observeNativeGitIdentity?: true, reservationId?: string,
    build?: { proof: string; signal?: AbortSignal }): Promise<
    SecureExecutionSessionHandle & { nativeCheckoutReady?: unknown; nativeGitIdentity?: unknown }
  > {
    const reference = this.reference;
    if (!reference) {
      throw new Error(
        "Git borrowing requires the persisted checkout lease identity",
      );
    }
    await this.validateReferenceDomain();
    const restored = await this.hasRestoredRoot(reference);
    // Secure currently issues only Plan borrow receipts for restored checkouts.
    if (restored && (build || this.requireOriginalBuild))
      throw new Error("Saved Build issuance proof unavailable");
    const response = await fetchWithTimeout(
      this.env.SECURE_API,
      `http://internal/api/v1/session/${encodeURIComponent(reference.secureSessionId)}/borrow?session=${encodeURIComponent(this.brainSessionId)}`,
      {
        method: "POST",
        ...(restored || build ? { redirect: "manual" as const } : {}),
        ...(build?.signal ? { signal: build.signal as import("@cloudflare/workers-types").AbortSignal } : {}),
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Runtime-Secret": this.requireInternalSecret(),
          ...(build ? { [buildReservationHeader]: build.proof } : {}),
        },
        body: JSON.stringify({
          runId: this.runId,
          ...(requireNativeBootstrap ? { requireNativeBootstrap: true } : {}),
          ...(observeNativeGitIdentity ? { observeNativeGitIdentity: true } : {}),
          workspaceScope: this.workspaceScope,
          ...(reference.nativeSandboxBinding ? { nativeSandboxBinding: reference.nativeSandboxBinding } : {}),
          ...(this.executionDomain ? { executionDomain: this.executionDomain } : {}),
          lease: {
            leaseId: reference.leaseId,
            sandboxId: reference.sandboxId,
            generation: reference.generation,
          },
        }),
      },
      DEFAULT_EXECUTION_TIMEOUT_MS,
    );
    if (!response.ok || ((restored || build) && (response.status !== 200 || response.redirected)) ||
        (build && response.headers.get(buildReservationHeader) !== build.proof)) {
      throw new Error(
        "The original secure checkout session is unavailable for Git borrowing",
      );
    }
    const body = await parseJsonResponse(response);
    const physical = response.headers.get("X-Plan-Reservation");
    if (restored !== (physical !== null) || (reservationId && physical !== reservationId) ||
        (restored && (reference.generation !== 0 || response.headers.has(buildReservationHeader))) ||
        (!restored && body && typeof body === "object" && "reservationId" in body))
      throw new Error("Saved Plan reservation mismatch");
    const handle = physical !== null
      ? this.parsePlanBorrow(body, reference, physical)
      : SecureExecutionSessionResponseSchema.parse(body);
    const nativeCheckoutReady = requireNativeBootstrap && body && typeof body === "object" && "nativeCheckoutReady" in body
      ? body.nativeCheckoutReady : undefined;
    await this.validateDomainHandle(handle);
    const exactLease = handle.sessionId === reference.secureSessionId &&
      handle.lease.leaseId === reference.leaseId &&
      handle.lease.sandboxId === reference.sandboxId &&
      handle.lease.generation === reference.generation;
    const leaseExpiry = (handle.lease as { expiresAt?: unknown }).expiresAt;
    if (
      !exactLease ||
      typeof leaseExpiry !== "number" ||
      leaseExpiry <= Date.now()
    ) {
      throw new Error(
        "The original secure checkout lease is unavailable for Git borrowing",
      );
    }
    return Object.freeze({
      ...handle,
      ...(requireNativeBootstrap ? { nativeCheckoutReady } : {}),
      lease: Object.freeze({ ...handle.lease }),
    });
  }

  async recoverAfterSandboxLoss(): Promise<SecureExecutionSessionHandle> {
    if (this.executionDomain || this.originalPromise) {
      throw new Error("SECURE_ORIGINAL_SESSION_RECOVERY_REQUIRED");
    }
    const reference = this.reference;
    if (!reference) {
      await this.acquire();
    }
    const recoverableReference = this.reference;
    if (!recoverableReference) {
      throw new Error(
        "Secure execution session cannot recover without persisted lease identity",
      );
    }
    const recovered = await this.resume(recoverableReference);
    await this.validateDomainHandle(recovered);
    this.reference = toPersistedReference(recovered);
    this.sessionPromise = Promise.resolve(recovered);
    this.releasePromise = null;
    return recovered;
  }

  async release(): Promise<void> {
    if (!this.releasePromise) {
      this.releasePromise = this.releaseNow();
    }
    return await this.releasePromise;
  }

  async cancelTask(taskId: string): Promise<boolean> {
    return (await this.cancelTaskRequest(taskId, "observed")).cancelled;
  }

  async cancelTaskWithNativeClosure(taskId: string): Promise<{ cancelled: boolean; nativeCommandClosure: NativeCommandClosure | null }> {
    return await this.cancelTaskRequest(taskId, "retained");
  }

  private async cancelTaskRequest(taskId: string, lifetime: "observed" | "retained"): Promise<{ cancelled: boolean; nativeCommandClosure: NativeCommandClosure | null }> {
    const session = await this.acquire();
    const url = `http://internal/api/v1/cancel?session=${encodeURIComponent(this.brainSessionId)}`;
    const init = {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sessionId: session.sessionId, taskId }),
    };
    const response = lifetime === "retained" ? await this.env.SECURE_API.fetch(url, init)
      : await fetchWithTimeout(this.env.SECURE_API, url, init, DEFAULT_EXECUTION_TIMEOUT_MS);
    const body = await parseJsonResponse(response);
    if (!response.ok) {
      const error = SecureExecutionSessionErrorResponseSchema.safeParse(body);
      throw new Error(
        sanitizeLogText(
          error.success ? error.data.error : "Failed to cancel secure task",
        ),
      );
    }
    const parsed = z.object({ cancelled: z.boolean(), nativeCommandClosure: z.unknown().optional() }).parse(body);
    return { cancelled: parsed.cancelled, nativeCommandClosure: await this.parseNativeClosure(parsed.nativeCommandClosure, taskId) };
  }

  /** Private evidence is checked against the originally acquired authenticated
   * session. Reading a response never provisions or recovers a replacement. */
  async parseNativeClosure(value: unknown, taskId: string): Promise<NativeCommandClosure | null> {
    if (this.executionDomain?.domain !== "legioncode_native") return null;
    const pending = this.sessionPromise;
    if (!pending) return null;
    const session = await pending;
    const reference = this.reference;
    if (!reference || reference.secureSessionId !== session.sessionId || reference.leaseId !== session.lease.leaseId ||
      reference.sandboxId !== session.lease.sandboxId || reference.generation !== session.lease.generation) return null;
    return parseNativeCommandClosure(value, {
      executionDomainDigest: await executionDomainDigest(this.executionDomain),
      sessionId: session.sessionId, leaseId: session.lease.leaseId, sandboxId: session.lease.sandboxId,
      generation: session.lease.generation, taskId, workspaceId: this.workspaceScope.workspaceId,
      workspaceRoot: this.workspaceScope.root, runId: this.runId, threadId: this.workspaceScope.threadId,
      turnId: this.workspaceScope.turnId, runAttemptId: this.workspaceScope.runAttemptId,
    });
  }

  async bootstrapNativeCheckout(gitToken?: string): Promise<void> {
    const pending = this.sessionPromise;
    if (!pending || !this.nativeCheckoutIntent || this.executionDomain?.domain !== "legioncode_native") throw new Error("NATIVE_BOOTSTRAP_SCOPE_REQUIRED");
    const session = await pending;
    await this.validateDomainHandle(session);
    // No observer retry and no recursive acquire: the issuance owner already
    // awaited this original handle before entering its Git credential owner.
    const response = await this.env.SECURE_API.fetch(
      `http://internal/api/v1/session/native-bootstrap?session=${encodeURIComponent(this.brainSessionId)}`, {
        method: "POST", headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json",
          "X-Internal-Runtime-Secret": this.requireInternalSecret() },
        body: JSON.stringify({ sessionId: session.sessionId, ...(gitToken ? { gitToken } : {}) }),
      });
    const text = await response.text(); // Retain the original body through EOF even on failure.
    if (!response.ok) throw new Error("NATIVE_BOOTSTRAP_ORIGINAL_UNKNOWN");
    const body = JSON.parse(text) as { receipt?: unknown };
    const receipt = NativeCheckoutBootstrapReceiptSchema.parse(body.receipt);
    const binding = receipt.observation.binding;
    if (JSON.stringify(receipt.physicalBinding) !== JSON.stringify(session.nativeSandboxBinding) || JSON.stringify(receipt.intent) !== JSON.stringify(this.nativeCheckoutIntent) || binding.sessionId !== session.sessionId ||
      binding.leaseId !== session.lease.leaseId || binding.sandboxId !== session.lease.sandboxId || binding.generation !== session.lease.generation ||
      binding.executionDomainDigest !== await executionDomainDigest(this.executionDomain)) throw new Error("NATIVE_BOOTSTRAP_RECEIPT_MISMATCH");
  }

  async verifyNativeCheckoutReady(intent: NativeCheckoutBootstrapIntent): Promise<void> {
    await this.borrowQualifiedNativeOriginal(intent);
  }

  /** The physical owner verifies qualification and issues the same original
   * handle in one response. Never use a prior borrowed handle for this check. */
  async borrowQualifiedNativeOriginal(intent: NativeCheckoutBootstrapIntent): Promise<SecureExecutionSessionHandle> {
    return (await this.readQualifiedNativeOriginal(intent)).session;
  }

  async borrowQualifiedNativeGitOriginal(intent: NativeCheckoutBootstrapIntent) {
    const { session, identity } = await this.readQualifiedNativeOriginal(intent, { observeGit: true });
    if (!identity) throw new Error("NATIVE_GIT_IDENTITY_UNAVAILABLE");
    return { session, identity };
  }

  async verifyNativeCheckoutBuildBase(intent: NativeCheckoutBootstrapIntent): Promise<SecureExecutionSessionHandle> {
    const expectedTip = intent.authorizedCommitId;
    const { session, identity } = await this.readQualifiedNativeOriginal(intent, {
      observeGit: true,
      allowGitHubRepositoryCaseDifference: true,
    });
    if (identity?.tipSha !== expectedTip) throw new Error("NATIVE_BUILD_BASE_MISMATCH");
    return session;
  }

  async bindNativeCheckoutSnapshots(intent: NativeCheckoutBootstrapIntent): Promise<NativeCheckoutSnapshotClient> {
    const expected = NativeCheckoutBootstrapIntentSchema.parse(intent);
    const { session, identity } = await this.readQualifiedNativeOriginal(expected, {
      observeGit: true,
      allowGitHubRepositoryCaseDifference: true,
    });
    const executionDomain = this.executionDomain;
    const nativeSandboxBinding = session.nativeSandboxBinding;
    if (executionDomain?.domain !== "legioncode_native" || !nativeSandboxBinding ||
        !identity || identity.tipSha !== expected.authorizedCommitId)
      throw new Error("NATIVE_SNAPSHOT_ORIGINAL_UNAVAILABLE");
    const lease = {
      leaseId: session.lease.leaseId,
      sandboxId: session.lease.sandboxId,
      generation: session.lease.generation,
    };
    const original = { runId: this.runId, workspaceScope: this.workspaceScope, executionDomain, nativeSandboxBinding, lease };
    const headers = { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json",
      "X-Internal-Runtime-Secret": this.requireInternalSecret() };
    const url = `http://internal${NATIVE_CHECKOUT_SNAPSHOT_PATH}?session=${encodeURIComponent(this.brainSessionId)}`;
    const expectedBinding = JSON.stringify(identity.binding);
    return async input => {
      const operation = NativeCheckoutSnapshotOperationSchema.parse(input);
      const reference = this.reference;
      const now = Date.now();
      const leaseExpiry = (session.lease as { expiresAt?: unknown }).expiresAt;
      if (!reference || reference.secureSessionId !== session.sessionId ||
          reference.leaseId !== lease.leaseId || reference.sandboxId !== lease.sandboxId ||
          reference.generation !== lease.generation || reference.executionDomainDigest !== session.lease.executionDomainDigest ||
          JSON.stringify(reference.nativeSandboxBinding) !== JSON.stringify(nativeSandboxBinding) ||
          (operation.kind !== "stop" && (session.expiresAt <= now || typeof leaseExpiry !== "number" || leaseExpiry <= now)))
        throw new Error("NATIVE_SNAPSHOT_ORIGINAL_UNAVAILABLE");

      // Stop has its own operation on this same loan. Do not cancel or replace
      // the capture fetch, because its response owns the original settlement.
      const response = await this.env.SECURE_API.fetch(url, {
        method: "POST", redirect: "manual", headers,
        body: JSON.stringify({ sessionId: session.sessionId, original, operation }),
      });
      const result = await readNativeCheckoutSnapshotResult(response, operation.kind);
      if (operation.kind === "capture" && result.kind === "capture" &&
          (result.receipt.operationId !== operation.dispatch.operationId || result.receipt.phase !== operation.dispatch.phase ||
            result.receipt.checkoutId !== expected.checkoutId || result.receipt.headSha !== expected.authorizedCommitId ||
            JSON.stringify(result.receipt.binding) !== expectedBinding))
        throw new Error("NATIVE_SNAPSHOT_RECEIPT_MISMATCH");
      return result;
    };
  }

  /** This private call consumes the same handle used to observe the exact
   * Native checkout. It never renews, retries or chooses a replacement. */
  async publishNativeCheckoutArtifact(
    original: { readonly session: SecureExecutionSessionHandle; readonly identity: NativeCheckoutGitIdentity },
    input: NativeArtifactGitPlan,
  ) {
    const plan = NativeArtifactGitPlanSchema.parse(input);
    const { session, identity } = original;
    const reference = this.reference;
    const domain = this.executionDomain;
    if (domain?.domain !== "legioncode_native" || !reference || !session.nativeSandboxBinding ||
        reference.secureSessionId !== session.sessionId || reference.leaseId !== session.lease.leaseId ||
        reference.sandboxId !== session.lease.sandboxId || reference.generation !== session.lease.generation)
      throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");
    await this.validateDomainHandle(session);
    const { binding } = identity;
    if (binding.sessionId !== session.sessionId || binding.leaseId !== session.lease.leaseId ||
        binding.sandboxId !== session.lease.sandboxId || binding.generation !== session.lease.generation ||
        binding.executionDomainDigest !== session.lease.executionDomainDigest ||
        binding.workspaceId !== this.workspaceScope.workspaceId || binding.runId !== this.runId ||
        binding.threadId !== this.workspaceScope.threadId || binding.turnId !== this.workspaceScope.turnId ||
        binding.runAttemptId !== this.workspaceScope.runAttemptId)
      throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");

    const leaseExpiry = (session.lease as { expiresAt?: unknown }).expiresAt;
    if (typeof leaseExpiry !== "number" || !Number.isSafeInteger(leaseExpiry))
      throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");
    const expiresAt = Math.min(Date.now() + DEFAULT_EXECUTION_TIMEOUT_MS, session.expiresAt, leaseExpiry);
    const { secret, authorization, operationId } = await this.signNativeArtifactGitOperation(binding, plan, expiresAt, "commit");
    const remainingMs = expiresAt - Date.now();
    if (remainingMs <= 0) throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), remainingMs);
    try {
      const response = await this.env.SECURE_API.fetch(
        `http://internal/api/v1/session/native-artifact-commit?session=${encodeURIComponent(this.brainSessionId)}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json",
            "X-Internal-Runtime-Secret": secret },
          signal: abort.signal as import("@cloudflare/workers-types").AbortSignal,
          body: JSON.stringify({
            sessionId: session.sessionId,
            original: {
              runId: this.runId,
              workspaceScope: this.workspaceScope,
              nativeSandboxBinding: session.nativeSandboxBinding,
              executionDomain: domain,
              lease: { leaseId: session.lease.leaseId, sandboxId: session.lease.sandboxId, generation: session.lease.generation },
            },
            authorization,
          }),
        });
      const body: unknown = JSON.parse(await response.text());
      if (!response.ok || abort.signal.aborted) throw new Error("NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED");
      const { receipt } = z.object({ receipt: NativeArtifactGitReceiptSchema }).strict().parse(body);
      if (receipt.operationId !== operationId || receipt.artifactId !== plan.artifactId ||
          receipt.artifactSha256 !== plan.artifactSha256 || receipt.expectedOld !== plan.expectedOld ||
          receipt.terminalTree !== plan.terminalTree ||
          JSON.stringify(receipt.identity) !== JSON.stringify({ ...identity, tipSha: receipt.identity.tipSha }))
        throw new Error("NATIVE_ARTIFACT_GIT_RECEIPT_MISMATCH");
      return receipt;
    } catch {
      // The branch may already have changed. Report no result without
      // attempting a second effect or releasing the original settlement owner.
      throw new Error("NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED");
    } finally {
      clearTimeout(timer);
    }
  }

  /** Read original durable publication history, even after the lease expired.
   * The persisted original reference never becomes a mutation bearer. */
  async lookupNativeCheckoutArtifact(
    input: NativeArtifactGitPlan,
    workingBranch: string,
  ): Promise<NativeArtifactGitLookupResult> {
    const scope = await this.prepareNativeArtifactRead(input, "lookup");
    if (!scope) return { state: "unavailable" };
    const { binding, plan, secret, payload, expiresAt, operationId } = scope;
    const remainingMs = expiresAt - Date.now();
    if (remainingMs <= 0) return { state: "unavailable" };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), remainingMs);
    try {
      const response = await this.env.SECURE_API.fetch(
        `http://internal/api/v1/session/native-artifact-commit-result?session=${encodeURIComponent(this.brainSessionId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": secret },
          signal: abort.signal as import("@cloudflare/workers-types").AbortSignal,
          body: JSON.stringify(payload),
        });
      const body: unknown = JSON.parse(await response.text());
      if (!response.ok || abort.signal.aborted) return { state: "unavailable" };
      const result = NativeArtifactGitLookupResultSchema.parse(body);
      if (result.state !== "settled") return result;
      if (result.receipt.operationId !== operationId ||
          !this.matchesNativeArtifactReceipt(result.receipt, binding, { ...plan, workingBranch }))
        return { state: "unavailable" };
      return result;
    } catch {
      return { state: "unavailable" };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Private binary read for publication of a previously verified commit. */
  async readNativeCheckoutReviewedPack(input: NativeArtifactGitPlan, commitSha: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const scope = await this.prepareNativeArtifactRead(input, { readPackFor: commitSha });
    if (!scope) throw new Error("NATIVE_REVIEWED_PACK_UNAVAILABLE");
    return await this.readNativeReviewedPack("native-reviewed-pack", scope, scope.operationId, commitSha, signal);
  }

  /** Recover a committed receipt from the original checkout without recreating its approval or borrowing a lease. */
  async lookupRetainedNativeCheckoutArtifact(
    input: NativeRetainedArtifactSelector,
    signal: AbortSignal,
  ): Promise<NativeRetainedArtifactLookupResult> {
    try {
      signal.throwIfAborted();
      const scope = await this.prepareRetainedNativeArtifactRead(input, "receipt");
      const remainingMs = (scope?.expiresAt ?? 0) - Date.now();
      if (!scope || remainingMs <= 0) return { state: "unavailable" };
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(remainingMs)]);
      const response = await this.env.SECURE_API.fetch(
        `http://internal/api/v1/session/native-retained-artifact-receipt?session=${encodeURIComponent(this.brainSessionId)}`, {
          method: "POST", redirect: "manual", signal: bounded as import("@cloudflare/workers-types").AbortSignal,
          headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": scope.secret },
          body: JSON.stringify(scope.payload),
        });
      if (response.status !== 200 || response.redirected) {
        await response.body?.cancel().catch(() => undefined);
        return { state: "unavailable" };
      }
      const result = NativeRetainedArtifactLookupResultSchema.parse(await response.json());
      bounded.throwIfAborted();
      if (result.state !== "settled" || result.receipt.outcome !== "committed" ||
          !this.matchesNativeArtifactReceipt(result.receipt, scope.binding, scope.selector))
        return { state: "unavailable" };
      return result;
    } catch {
      return { state: "unavailable" };
    }
  }

  async readRetainedNativeCheckoutReviewedPack(
    selector: NativeRetainedArtifactSelector,
    operation: { readonly operationId: string; readonly commitSha: string },
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const scope = await this.prepareRetainedNativeArtifactRead(selector, operation);
    if (!scope) throw new Error("NATIVE_REVIEWED_PACK_UNAVAILABLE");
    return await this.readNativeReviewedPack("native-retained-artifact-pack", scope, operation.operationId,
      operation.commitSha, signal);
  }

  private async readNativeReviewedPack(
    route: "native-reviewed-pack" | "native-retained-artifact-pack",
    scope: { readonly expiresAt: number; readonly secret: string; readonly payload: object },
    operationId: string,
    commitSha: string,
    signal: AbortSignal,
  ) {
    const remainingMs = scope.expiresAt - Date.now();
    if (remainingMs <= 0) throw new Error("NATIVE_REVIEWED_PACK_UNAVAILABLE");
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(remainingMs)]);
    const response = await this.env.SECURE_API.fetch(
      `http://internal/api/v1/session/${route}?session=${encodeURIComponent(this.brainSessionId)}`, {
        method: "POST", redirect: "manual", signal: bounded as import("@cloudflare/workers-types").AbortSignal,
        headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": scope.secret },
        body: JSON.stringify({ ...scope.payload, commitSha }),
      },
    );
    const length = response.headers.get("X-LegionCode-Pack-Bytes");
    const wireLength = response.headers.get("Content-Length");
    const reference = NativeReviewedPackReferenceSchema.safeParse({
      sha256: response.headers.get("X-LegionCode-Pack-SHA256"),
      byteLength: length && /^[1-9][0-9]*$/u.test(length) ? Number(length) : undefined,
    });
    if (response.status !== 200 || response.redirected ||
        response.headers.get("Content-Type") !== "application/x-git-packed-objects" ||
        response.headers.get("X-LegionCode-Git-Operation") !== operationId ||
        response.headers.get("X-LegionCode-Git-Commit") !== commitSha ||
        (wireLength !== null && wireLength !== length) || !reference.success) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("NATIVE_REVIEWED_PACK_UNAVAILABLE");
    }
    return await readVerifiedNativeReviewedPack(response.body as ReadableStream<Uint8Array> | null, reference.data, bounded);
  }

  private async prepareNativeArtifactRead(
    input: NativeArtifactGitPlan,
    purpose: Exclude<NativeArtifactGitProofPurpose, "commit">,
  ) {
    const plan = NativeArtifactGitPlanSchema.parse(input);
    const original = await this.prepareNativeArtifactReadScope();
    if (!original) return null;
    const { binding, expiresAt, reference } = original;
    const { secret, authorization, operationId } = await this.signNativeArtifactGitOperation(binding, plan, expiresAt, purpose);
    return { binding, plan, secret, operationId, expiresAt, payload: { ...reference, authorization } };
  }

  private async prepareRetainedNativeArtifactRead(
    input: NativeRetainedArtifactSelector,
    purpose: Parameters<typeof nativeRetainedArtifactReadAuthorizationBytes>[3],
  ) {
    const selector = NativeRetainedArtifactSelectorSchema.parse(input);
    const original = await this.prepareNativeArtifactReadScope();
    if (!original) return null;
    const { binding, expiresAt, reference } = original;
    const { secret, proof } = await this.signNativeArtifactBytes(
      nativeRetainedArtifactReadAuthorizationBytes(binding, selector, expiresAt, purpose));
    return {
      binding, expiresAt, secret, selector,
      payload: {
        ...reference,
        authorization: { version: 1, selector, expiresAt, proof },
        ...(purpose === "receipt" ? {} : { operationId: purpose.operationId, commitSha: purpose.commitSha }),
      },
    };
  }

  private async prepareNativeArtifactReadScope() {
    const reference = this.reference;
    const domain = this.executionDomain;
    if (domain?.domain !== "legioncode_native" || !reference?.nativeSandboxBinding) return null;
    const executionDomainDigest = await this.validateReferenceDomain();
    if (!executionDomainDigest) return null;
    const binding = {
      sessionId: reference.secureSessionId,
      leaseId: reference.leaseId,
      sandboxId: reference.sandboxId,
      generation: reference.generation,
      executionDomainDigest,
    };
    const expiresAt = Date.now() + 30_000;
    return {
      binding, expiresAt,
      reference: {
        sessionId: binding.sessionId,
        original: {
          runId: this.runId,
          workspaceScope: this.workspaceScope,
          nativeSandboxBinding: reference.nativeSandboxBinding,
          executionDomain: domain,
          lease: { leaseId: binding.leaseId, sandboxId: binding.sandboxId, generation: binding.generation },
        },
      },
    };
  }

  private matchesNativeArtifactReceipt(
    receipt: NativeArtifactGitReceipt,
    binding: Parameters<typeof nativeArtifactGitAuthorizationBytes>[0],
    selector: NativeRetainedArtifactSelector,
  ): boolean {
    const observed = receipt.identity.binding;
    return receipt.artifactId === selector.artifactId && receipt.artifactSha256 === selector.artifactSha256 &&
      receipt.expectedOld === selector.expectedOld && receipt.terminalTree === selector.terminalTree &&
      receipt.identity.branch === selector.workingBranch &&
      observed.sessionId === binding.sessionId && observed.leaseId === binding.leaseId &&
      observed.sandboxId === binding.sandboxId && observed.generation === binding.generation &&
      observed.executionDomainDigest === binding.executionDomainDigest &&
      observed.workspaceId === this.workspaceScope.workspaceId && observed.runId === this.runId &&
      observed.threadId === this.workspaceScope.threadId && observed.turnId === this.workspaceScope.turnId &&
      observed.runAttemptId === this.workspaceScope.runAttemptId;
  }

  private async signNativeArtifactGitOperation(
    binding: Parameters<typeof nativeArtifactGitAuthorizationBytes>[0],
    plan: NativeArtifactGitPlan,
    expiresAt: number,
    purpose: NativeArtifactGitProofPurpose,
  ) {
    const { secret, proof } = await this.signNativeArtifactBytes(
      nativeArtifactGitAuthorizationBytes(binding, plan, expiresAt, purpose));
    const operationId = binaryHex(await crypto.subtle.digest("SHA-256", nativeArtifactGitAuthorizationBytes(binding, plan, 0)));
    return { secret, operationId, authorization: { version: 1, plan, expiresAt, proof } };
  }

  private async signNativeArtifactBytes(bytes: Uint8Array<ArrayBuffer>) {
    const secret = this.requireInternalSecret();
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", key, bytes);
    return { secret, proof: binaryHex(signature) };
  }

  private async readQualifiedNativeOriginal(intent: NativeCheckoutBootstrapIntent,
    options?: { observeGit: true; allowGitHubRepositoryCaseDifference?: true }) {
    if (this.executionDomain?.domain !== "legioncode_native") throw new Error("NATIVE_BOOTSTRAP_SCOPE_REQUIRED");
    const expected = NativeCheckoutBootstrapIntentSchema.parse(intent);
    const original = await this.readOriginal(true, options?.observeGit);
    const evidence = parseNativeCheckoutReadyEvidence(original.nativeCheckoutReady);
    const binding = evidence.bootstrap.observation.binding;
    const observed = evidence.bootstrap.intent;
    // GitHub repository names are case-insensitive. The receipt's entire remaining intent is exact.
    const comparableIntent = options?.allowGitHubRepositoryCaseDifference && expected.repositoryUrl.startsWith("https://github.com/") &&
      observed.repositoryUrl.toLowerCase() === expected.repositoryUrl.toLowerCase()
      ? { ...observed, repositoryUrl: expected.repositoryUrl }
      : observed;
    if (JSON.stringify(evidence.bootstrap.physicalBinding) !== JSON.stringify(original.nativeSandboxBinding) || JSON.stringify(comparableIntent) !== JSON.stringify(expected) ||
      binding.sessionId !== original.sessionId || binding.leaseId !== original.lease.leaseId || binding.sandboxId !== original.lease.sandboxId ||
      binding.generation !== original.lease.generation || binding.executionDomainDigest !== await executionDomainDigest(this.executionDomain) ||
      binding.workspaceId !== this.workspaceScope.workspaceId || binding.runId !== this.runId || binding.threadId !== this.workspaceScope.threadId ||
      binding.turnId !== this.workspaceScope.turnId || binding.runAttemptId !== this.workspaceScope.runAttemptId)
      throw new Error("NATIVE_BOOTSTRAP_PROVENANCE_MISMATCH");
    const identity = options?.observeGit ? parseNativeCheckoutGitIdentity(original.nativeGitIdentity, evidence) : undefined;
    const leaseExpiry = (original.lease as { expiresAt?: unknown }).expiresAt;
    const now = Date.now();
    if (original.expiresAt <= now || typeof leaseExpiry !== "number" || leaseExpiry <= now)
      throw new Error("The original secure checkout lease is unavailable for Git borrowing");
    const session: SecureExecutionSessionHandle = Object.freeze({
      sessionId: original.sessionId,
      token: original.token,
      expiresAt: original.expiresAt,
      lease: original.lease,
      nativeSandboxBinding: snapshotNativeSandboxPhysicalBinding(original.nativeSandboxBinding),
    });
    return { session, identity };
  }

  private async validateReferenceDomain(): Promise<string | undefined> {
    const expected = this.executionDomain
      ? await executionDomainDigest(this.executionDomain)
      : undefined;
    if (this.reference && this.reference.executionDomainDigest !== expected) {
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    }
    return expected;
  }

  private async validateDomainHandle(
    session: SecureExecutionSessionHandle,
  ): Promise<void> {
    if (this.executionDomain?.domain === "legioncode_native") {
      const selected = snapshotNativeSandboxPhysicalBinding(session.nativeSandboxBinding);
      if (this.reference && JSON.stringify(selected) !== JSON.stringify(this.reference.nativeSandboxBinding))
        throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
    } else if (session.nativeSandboxBinding) throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
    if (
      session.lease.executionDomainDigest !==
      (await this.validateReferenceDomain())
    ) {
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    }
  }

  private async createValidated(): Promise<SecureExecutionSessionHandle> {
    const session = await this.create();
    await this.validateDomainHandle(session);
    return Object.freeze({
      ...session,
      lease: Object.freeze({ ...session.lease }),
    });
  }

  private async create(): Promise<SecureExecutionSessionHandle> {
    if (this.reference) {
      // Resume can rotate credentials or adopt a replacement before bootstrap.
      if (this.requireOriginalBuild && await this.requireOriginalBuild()) return this.readOriginal();
      return this.executionDomain
        ? await this.borrowOriginal()
        : await this.resume(this.reference);
    }
    const internalSecret = this.requireInternalSecret();
    const maximumAttempts = this.executionDomain
      ? 1
      : LOCAL_DEV_SESSION_RETRY_ATTEMPTS;
    for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
      const response = await fetchWithTimeout(
        this.env.SECURE_API,
        `http://internal/api/v1/session?session=${encodeURIComponent(this.brainSessionId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Internal-Runtime-Secret": internalSecret,
          },
          body: JSON.stringify({
            runId: this.runId,
            taskId: `brain-session-${this.brainSessionId}`,
            repoPath: EXECUTION_SESSION_REPO_PATH,
            workspaceScope: this.workspaceScope,
            ...(this.executionDomain ? { executionDomain: this.executionDomain } : {}),
            ...(this.nativeCheckoutIntent ? { nativeCheckoutIntent: this.nativeCheckoutIntent } : {}),
          }),
        },
        DEFAULT_EXECUTION_TIMEOUT_MS,
      );

      if (response.ok) {
        const body = await parseJsonResponse(response);
        return SecureExecutionSessionResponseSchema.parse(body);
      }

      const message =
        (await response.text()) || "Failed to create secure execution session";
      if (attempt < maximumAttempts && isLocalDevSessionProxyMiss(message)) {
        console.log(
          formatDiagnosticLogLine("execution/tool", "session-retry", {
            runId: this.runId,
            sessionId: this.brainSessionId,
            attempt,
            maxAttempts: maximumAttempts,
          }),
        );
        await sleep(LOCAL_DEV_SESSION_RETRY_DELAY_MS);
        continue;
      }
      throw new Error(sanitizeLogText(message));
    }
    throw new Error("Failed to create secure execution session");
  }

  private async resume(
    reference: PersistedSecureExecutionSessionReference,
  ): Promise<SecureExecutionSessionHandle> {
    if (await this.hasRestoredRoot(reference))
      throw new Error("SECURE_ORIGINAL_SESSION_RECOVERY_REQUIRED");
    const response = await fetchWithTimeout(
      this.env.SECURE_API,
      `http://internal/api/v1/session/${encodeURIComponent(reference.secureSessionId)}/resume?session=${encodeURIComponent(this.brainSessionId)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Runtime-Secret": this.requireInternalSecret(),
        },
        body: JSON.stringify({
          workspaceScope: this.workspaceScope,
          ...(reference.nativeSandboxBinding ? { nativeSandboxBinding: reference.nativeSandboxBinding } : {}),
          ...(this.executionDomain ? { executionDomain: this.executionDomain } : {}),
          lease: {
            leaseId: reference.leaseId,
            sandboxId: reference.sandboxId,
            generation: reference.generation,
          },
        }),
      },
      DEFAULT_EXECUTION_TIMEOUT_MS,
    );
    if (!response.ok) {
      const responseText = await response.text();
      const errorBody = SecureExecutionSessionErrorResponseSchema.safeParse(
        parseJsonText(responseText),
      );
      if (
        errorBody.success &&
        errorBody.data.code === "SANDBOX_RECOVERY_EXHAUSTED"
      ) {
        throw new SecureExecutionSessionRecoveryError();
      }
      const detail = sanitizeLogText(
        responseText || "Failed to resume secure execution session",
      );
      throw new Error(
        `Secure execution session resume failed with HTTP ${response.status}: ${detail}`,
      );
    }
    const handle = SecureExecutionSessionResponseSchema.parse(
      await parseJsonResponse(response),
    );
    const exactLease =
      handle.lease.leaseId === reference.leaseId &&
      handle.lease.sandboxId === reference.sandboxId &&
      handle.lease.generation === reference.generation;
    const replacementLease =
      handle.lease.generation === reference.generation + 1 &&
      handle.lease.leaseId !== reference.leaseId &&
      handle.lease.sandboxId !== reference.sandboxId;
    if (
      handle.sessionId !== reference.secureSessionId ||
      (!exactLease && !replacementLease)
    ) {
      throw new Error(
        "Secure execution session resume returned mismatched checkout identity",
      );
    }
    return handle;
  }

  private requireInternalSecret(): string {
    const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
    if (!secret) {
      throw new Error(
        "Internal runtime authentication is required for secure execution sessions",
      );
    }
    return secret;
  }

  private async releaseNow(): Promise<void> {
    const sessionPromise = this.sessionPromise;
    if (!sessionPromise) return;

    let session: SecureExecutionSessionHandle;
    try {
      session = await sessionPromise;
    } catch (error) {
      console.error(
        formatDiagnosticLogLine("execution/lease", "release-skipped", {
          runId: this.runId,
          sessionId: this.brainSessionId,
          reason: "session-creation-failed",
          error: sanitizeUnknownError(error),
        }),
      );
      return;
    }

    const response = await fetchWithTimeout(
      this.env.SECURE_API,
      `http://internal/api/v1/session/${encodeURIComponent(session.sessionId)}?session=${encodeURIComponent(this.brainSessionId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.token}` },
      },
      DEFAULT_EXECUTION_TIMEOUT_MS,
    );
    if (response.status === 404) {
      console.warn(
        formatDiagnosticLogLine("execution/lease", "release-missing", {
          runId: this.runId,
          sessionId: this.brainSessionId,
          secureSessionId: session.sessionId,
          leaseId: session.lease.leaseId,
          httpStatus: response.status,
        }),
      );
      return;
    }
    if (!response.ok) {
      const detail = sanitizeLogText((await response.text()) || "unknown");
      throw new Error(
        `Secure execution lease release failed with HTTP ${response.status}: ${detail}`,
      );
    }
    console.log(
      formatDiagnosticLogLine("execution/lease", "released", {
        runId: this.runId,
        sessionId: this.brainSessionId,
        secureSessionId: session.sessionId,
        leaseId: session.lease.leaseId,
        httpStatus: response.status,
      }),
    );
  }
}

export function toPersistedReference(
  session: SecureExecutionSessionHandle,
): PersistedSecureExecutionSessionReference {
  return {
    ...(session.nativeSandboxBinding ? { nativeSandboxBinding: snapshotNativeSandboxPhysicalBinding(session.nativeSandboxBinding) } : {}),
    secureSessionId: session.sessionId,
    leaseId: session.lease.leaseId,
    sandboxId: session.lease.sandboxId,
    generation: session.lease.generation,
    ...(session.lease.executionDomainDigest
      ? { executionDomainDigest: session.lease.executionDomainDigest }
      : {}),
  };
}

export function canonicalTaskCheckoutRoot(checkoutId: TaskCheckoutId): string {
  return `/home/sandbox/checkouts/${TaskCheckoutIdSchema.parse(checkoutId)}`;
}

async function parseJsonResponse(
  response: Awaited<ReturnType<Env["SECURE_API"]["fetch"]>>,
): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(
      `Expected JSON response from secure execution API: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

async function readNativeCheckoutSnapshotResult(
  response: Awaited<ReturnType<Env["SECURE_API"]["fetch"]>>,
  kind: NativeCheckoutSnapshotOperation["kind"],
): Promise<NativeCheckoutSnapshotResult> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("NATIVE_SNAPSHOT_RESPONSE_UNAVAILABLE");
  const limit = kind === "diff" ? CHECKOUT_SNAPSHOT_DIFF_MAX_BYTES : CHECKOUT_SNAPSHOT_RECEIPT_MAX_BYTES;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (chunk.value.byteLength !== 0 && bytes <= limit) chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (response.status !== 200 || response.redirected || bytes > limit)
    throw new Error("NATIVE_SNAPSHOT_RESPONSE_UNAVAILABLE");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const text = chunks.map(chunk => decoder.decode(chunk, { stream: true })).join("") + decoder.decode();
  const result = NativeCheckoutSnapshotResultSchema.safeParse(parseJsonText(text));
  if (!result.success || result.data.kind !== kind) throw new Error("NATIVE_SNAPSHOT_RESPONSE_UNAVAILABLE");
  return result.data;
}

function binaryHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchWithTimeout(
  service: Env["SECURE_API"],
  input: string,
  init: Parameters<Env["SECURE_API"]["fetch"]>[1],
  timeoutMs: number,
): Promise<Awaited<ReturnType<Env["SECURE_API"]["fetch"]>>> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Execution request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([service.fetch(input, init), timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

function isLocalDevSessionProxyMiss(message: string): boolean {
  return (
    /No matching request handler|Couldn't find a destination service/u.test(
      message,
    ) ||
    /couldn't find a local dev session/iu.test(message) ||
    /entrypoint of service .* to proxy to/iu.test(message)
  );
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function sleep(durationMs: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, durationMs));
}

export function snapshotPersistedSecureExecutionSessionReference(value: unknown): PersistedSecureExecutionSessionReference {
  const parsed = z.object({ secureSessionId: z.string().min(1), leaseId: LeaseIdSchema, sandboxId: z.string().min(1),
    generation: z.number().int().nonnegative().safe(), executionDomainDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    nativeSandboxBinding: NativeSandboxPhysicalBindingSchema.optional() }).strict().parse(value);
  return Object.freeze({ ...parsed, ...(parsed.nativeSandboxBinding ? { nativeSandboxBinding: snapshotNativeSandboxPhysicalBinding(parsed.nativeSandboxBinding) } : {}) });
}

/** Validate PG original-reference custody against the canonical checkout tuple.
 * Parsing alone cannot establish this association or derive a physical binding. */
export function validateNativeOriginalSessionReference(
  value: unknown,
  expected: Pick<PersistedSecureExecutionSessionReference, "secureSessionId" | "leaseId" | "sandboxId" | "generation"> & {
    readonly executionDomainDigest: string;
  },
): PersistedSecureExecutionSessionReference {
  const original = snapshotPersistedSecureExecutionSessionReference(value);
  if (!original.nativeSandboxBinding || original.secureSessionId !== expected.secureSessionId ||
    original.leaseId !== expected.leaseId || original.sandboxId !== expected.sandboxId ||
    original.generation !== expected.generation || original.executionDomainDigest === undefined ||
    original.executionDomainDigest !== expected.executionDomainDigest) {
    throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
  }
  return original;
}

export async function filesystemOperation(env: Env, body: CloudFilesystemRequest, session?: { id: string; token: string }) {
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!secret) throw new Error("Missing execution service");
  const query = session ? "?session=" + encodeURIComponent(session.id) : "";
  const response = await env.SECURE_API.fetch("http://internal" + CLOUD_FILESYSTEM_PATH + query, {
    method: "POST", redirect: "manual", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": secret,
      ...(session ? { Authorization: "Bearer " + session.token } : {}) },
  });
  const data = await response.json().catch(() => null) as { inspection?: unknown; snapshot?: unknown; restored?: unknown; stage?: unknown } | null;
  if (!response.ok || !data) {
    if (body.action === "inspect") {
      const failure = typeof data?.stage === "string" ? data.stage : "";
      const detail = ["display", "capture", "timeout", "display permissions", "display authentication",
        "desktop startup", "control", "disconnected", "comparison", "preview restore"].includes(failure)
        ? "Cloud " + failure + " failed. " : "";
      throw new AppServerOperationError(409, "conflict", failure === "starting"
        ? "Another request is preparing this preview. Try again shortly."
        : detail + (body.target.kind === "preview" ? "Retry the setup preview."
          : "Retry or open the saved turn review for earlier changes."));
    }
    const stage = typeof data?.stage === "string" && ["authorization", "checkout", "installation", "archive", "verification", "restore"].includes(data.stage)
      ? data.stage : "sandbox preparation";
    throw new AppServerOperationError(409, "conflict", "Cloud " + stage + " failed. Check repository access and setup commands. The previous publication is unchanged.");
  }
  return data;
}
