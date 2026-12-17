import { NativeSandboxPhysicalBindingSchema, snapshotNativeSandboxPhysicalBinding, type NativeSandboxPhysicalBinding } from "@repo/worker-protocol/private/native-sandbox-binding";
import { NativeCheckoutBootstrapIntentSchema, NativeCheckoutBootstrapReceiptSchema, parseNativeCheckoutReadyEvidence,
  parseNativeCheckoutGitIdentity, type NativeCheckoutBootstrapIntent } from "@repo/worker-protocol/private/native-checkout-bootstrap";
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
} from "@repo/platform-protocol";
import { z } from "zod";
import type { SecureExecutionWorkspaceScope } from "../../runtime/RuntimeWorkspaceScope";
import type { Env } from "../../types/ai";
import {
  sanitizeLogText,
  sanitizeUnknownError,
} from "../../core/security/LogSanitizer";
import { formatDiagnosticLogLine } from "../../lib/diagnostic-log";
import { parseNativeCommandClosure, type NativeCommandClosure } from "@repo/shared-types/native-command-closure";

const DEFAULT_EXECUTION_TIMEOUT_MS = 120_000;
const LOCAL_DEV_SESSION_RETRY_ATTEMPTS = 10;
const LOCAL_DEV_SESSION_RETRY_DELAY_MS = 500;
const EXECUTION_SESSION_REPO_PATH = ".";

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

export interface SecureExecutionSessionHandle {
  readonly nativeSandboxBinding?: NativeSandboxPhysicalBinding;
  readonly sessionId: string;
  readonly token: string;
  readonly expiresAt: number;
  readonly lease: {
    readonly leaseId: LeaseId;
    readonly sandboxId: string;
    readonly generation: number;
    readonly executionDomainDigest?: string;
  };
}

export interface SecureExecutionSessionPort {
  acquire(): Promise<SecureExecutionSessionHandle>;
  recoverAfterSandboxLoss(): Promise<SecureExecutionSessionHandle>;
  cancelTask(taskId: string): Promise<boolean>;
  cancelTaskWithNativeClosure?(taskId: string): Promise<{ cancelled: boolean; nativeCommandClosure: NativeCommandClosure | null }>;
  parseNativeClosure?(value: unknown, taskId: string): Promise<NativeCommandClosure | null>;
  release(): Promise<void>;
  bootstrapNativeCheckout?(gitToken?: string): Promise<void>;
  verifyNativeCheckoutReady?(intent: NativeCheckoutBootstrapIntent): Promise<void>;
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

  private async readOriginal(requireNativeBootstrap = false, observeNativeGitIdentity?: true): Promise<
    SecureExecutionSessionHandle & { nativeCheckoutReady?: unknown; nativeGitIdentity?: unknown }
  > {
    const reference = this.reference;
    if (!reference) {
      throw new Error(
        "Git borrowing requires the persisted checkout lease identity",
      );
    }
    await this.validateReferenceDomain();
    const response = await fetchWithTimeout(
      this.env.SECURE_API,
      `http://internal/api/v1/session/${encodeURIComponent(reference.secureSessionId)}/borrow?session=${encodeURIComponent(this.brainSessionId)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Runtime-Secret": this.requireInternalSecret(),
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
    if (!response.ok) {
      throw new Error(
        "The original secure checkout session is unavailable for Git borrowing",
      );
    }
    const body = await parseJsonResponse(response);
    const handle = SecureExecutionSessionResponseSchema.parse(body);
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
    const { session, identity } = await this.readQualifiedNativeOriginal(intent, true);
    if (!identity) throw new Error("NATIVE_GIT_IDENTITY_UNAVAILABLE");
    return { session, identity };
  }

  private async readQualifiedNativeOriginal(intent: NativeCheckoutBootstrapIntent, readGit?: true) {
    if (this.executionDomain?.domain !== "legioncode_native") throw new Error("NATIVE_BOOTSTRAP_SCOPE_REQUIRED");
    const expected = NativeCheckoutBootstrapIntentSchema.parse(intent);
    const original = await this.readOriginal(true, readGit);
    const evidence = parseNativeCheckoutReadyEvidence(original.nativeCheckoutReady);
    const binding = evidence.bootstrap.observation.binding;
    if (JSON.stringify(evidence.bootstrap.physicalBinding) !== JSON.stringify(original.nativeSandboxBinding) || JSON.stringify(evidence.bootstrap.intent) !== JSON.stringify(expected) ||
      binding.sessionId !== original.sessionId || binding.leaseId !== original.lease.leaseId || binding.sandboxId !== original.lease.sandboxId ||
      binding.generation !== original.lease.generation || binding.executionDomainDigest !== await executionDomainDigest(this.executionDomain) ||
      binding.workspaceId !== this.workspaceScope.workspaceId || binding.runId !== this.runId || binding.threadId !== this.workspaceScope.threadId ||
      binding.turnId !== this.workspaceScope.turnId || binding.runAttemptId !== this.workspaceScope.runAttemptId)
      throw new Error("NATIVE_BOOTSTRAP_PROVENANCE_MISMATCH");
    const identity = readGit ? parseNativeCheckoutGitIdentity(original.nativeGitIdentity, evidence) : undefined;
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
