import { SavedPlanIntentSchema, savedPlanCheckoutId, savedPlanRequestId } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { SavedBuildIntentSchema, savedBuildRequestId } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { PlanRestoreSchema, OriginalRestoreSchema, RestorePatchSchema, type OriginalRestore } from "./original-restore";
import { NativeSandboxPhysicalBindingSchema } from "@repo/worker-protocol/private/native-sandbox-binding";
import { NativeArtifactGitAuthorizationSchema, NativeArtifactGitReceiptSchema, NativeCheckoutBootstrapIntentSchema,
  NativeCheckoutSnapshotOperationSchema, NativeRetainedArtifactReadAuthorizationSchema } from "@repo/worker-protocol/private/native-checkout-bootstrap";
/**
 * HTTP API Schemas
 * Zod validation for all HTTP endpoints
 *
 * SOLID: Single responsibility (request/response validation)
 * Type Safety: All inputs validated at runtime
 */

import { z } from "zod";
import { NativeCommandClosureSchema } from "@repo/shared-types/native-command-closure";
import { ServerExecutionDomainBindingSchema, ExecutionDomainDigestSchema } from "@repo/worker-protocol/private/execution-domain";

/**
 * Session Management Schemas
 */

import { FailedWorkspaceBaseSchema } from "@repo/worker-protocol/private/native-checkout-bootstrap";

const WorkspaceScopeSchema = z
  .object({
    runId: z.string().min(1),
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    runAttemptId: z.string().min(1),
    workspaceId: z.string().min(1),
    root: z.string().min(1),
  })
  .strict();

export const FailedBuildRequestSchema = FailedWorkspaceBaseSchema.extend({
  action: z.literal("capture_failed_build"),
  workspaceScope: WorkspaceScopeSchema,
  checkoutId: z.string().regex(/^checkout_[A-Za-z0-9_-]{1,128}$/),
}).refine(input => input.workspaceScope.root === "/home/sandbox/checkouts/" + input.checkoutId);

export const SessionCreateRequestSchema = z
  .object({
    runId: z.string().min(1, "runId required"),
    taskId: z.string().min(1, "taskId required"),
    repoPath: z
      .string()
      .min(1, "repoPath required")
      .refine(
        (path) => !path.startsWith("/"),
        "repoPath must be relative, not absolute",
      )
      .refine(
        (path) => !path.includes(".."),
        "repoPath must not contain path traversal",
      ),
    workspaceScope: WorkspaceScopeSchema,
    executionDomain: ServerExecutionDomainBindingSchema.optional(),
    nativeCheckoutIntent: NativeCheckoutBootstrapIntentSchema.optional(),
    metadata: z.record(z.unknown()).optional(),
  })
  .superRefine((value, context) => {
    if (value.workspaceScope && value.workspaceScope.runId !== value.runId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["workspaceScope", "runId"],
        message: "workspaceScope.runId must match runId",
      });
    }
  });

export type SessionCreateRequest = z.infer<typeof SessionCreateRequestSchema>;

export const SessionCreateResponseSchema = z.object({
  nativeSandboxBinding: NativeSandboxPhysicalBindingSchema.optional(),
  sessionId: z.string().min(1),
  token: z.string().min(1),
  expiresAt: z.number().int().positive(),
  manifest: z.unknown().optional(),
  lease: z.object({
    leaseId: z.string().min(1),
    sandboxId: z.string().min(1),
    workspaceScope: WorkspaceScopeSchema,
    owner: z.string().min(1),
    correlationId: z.string().min(1),
    expiresAt: z.number().int().positive(),
    generation: z.number().int().nonnegative(),
    mutationMode: z.enum(["serialized", "read_only"]),
    executionDomainDigest: ExecutionDomainDigestSchema.optional(),
  }),
});

export type SessionCreateResponse = z.infer<typeof SessionCreateResponseSchema>;

// Dedicated route: older create handlers strip unknown fields and could issue
// an ordinary session. Only the authenticated admission service supplies scope.
const originalId = z.string().regex(/^[A-Za-z0-9_.:-]{1,256}$/);
export const OriginalCheckoutScopeSchema = z.object({
  version: z.literal(2),
  repository: z.object({
    owner: z.string().max(39).regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/),
    name: z.string().max(100).regex(/^[A-Za-z0-9_.-]+$/)
      .refine(name => name !== "." && name !== ".." && !/\.git$/i.test(name)),
    authorizedCommitId: z.string().regex(/^(?!0{40}$)[a-f0-9]{40}$/),
  }).strict(),
  brainSessionId: originalId,
  userId: originalId,
  checkoutId: z.string().regex(/^checkout_[a-zA-Z0-9_-]{1,128}$/),
  workspaceScope: z.object({
    workspaceId: originalId, runAttemptId: originalId, threadId: originalId,
    turnId: originalId, runId: z.string().max(128).regex(/^run_[a-zA-Z0-9][a-zA-Z0-9_-]{5,127}$/),
  }).strict(),
}).strict();
export type OriginalCheckoutScope = z.infer<typeof OriginalCheckoutScopeSchema>;

const restoreParams = z.object({
  action: z.literal("git_restore_progress"),
  runId: z.string().min(1).max(128),
  workspaceScope: WorkspaceScopeSchema,
  reservationId: z.string().uuid(),
  restoration: OriginalRestoreSchema,
  patch: RestorePatchSchema,
}).strict();

export async function verifyOriginalRestore(params: unknown, reservationId: string, issued?: OriginalRestore) {
  if (!issued) return null;
  const parsed = restoreParams.safeParse(params);
  if (!parsed.success || parsed.data.reservationId !== reservationId) return null;
  const { restoration, patch, workspaceScope } = parsed.data;
  // Compare schema-ordered values, independent of storage or JSON key order.
  if (JSON.stringify(restoration) !== JSON.stringify(OriginalRestoreSchema.parse(issued))) return null;
  if (!await matchesPatch(restoration, patch)) return null;
  return { evidence: restoration, patch, workspaceScope };
}

async function matchesPatch(restoration: OriginalRestore, patch: string) {
  const bytes = new TextEncoder().encode(patch);
  if (bytes.length !== restoration.snapshot.byteLength) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("") === restoration.snapshot.patchSha256;
}

export const PreparedEnvironmentSchema = z.object({
  id: z.string().uuid(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  network: z.enum(["open", "restricted"]).nullable(),
}).strict();
export type PreparedEnvironment = z.infer<typeof PreparedEnvironmentSchema>;

export const WorkspaceRestoreSchema = z.object({
  prepared: PreparedEnvironmentSchema.optional(),
  inspectOnly: z.literal(true).optional(),
  action: z.literal("workspace_restore"),
  workspaceScope: WorkspaceScopeSchema,
  restoration: PlanRestoreSchema,
  patch: z.union([RestorePatchSchema, z.literal("")]),
}).strict().refine(({ restoration, workspaceScope }) =>
  restoration.runAttemptId === workspaceScope.runAttemptId &&
  restoration.snapshot.workspaceId === workspaceScope.workspaceId &&
  restoration.snapshot.threadId === workspaceScope.threadId &&
  workspaceScope.root === "/home/sandbox/checkouts/" + restoration.checkoutId)
  .refine(({ restoration, patch }) => matchesPatch(restoration, patch), "Invalid saved progress");

const originalReference = OriginalCheckoutScopeSchema.extend({
  sessionId: z.string().regex(/^sess_oc_[0-9]+_[a-f0-9]{16}$/),
  leaseId: z.string().regex(/^lease_[0-9a-f-]{36}$/),
  sandboxId: z.string().regex(/^oc-[0-9a-f]{60}$/),
  generation: z.literal(0),
});
export const OriginalCheckoutRequestSchema = z.discriminatedUnion("action", [
  OriginalCheckoutScopeSchema.extend({ action: z.literal("issue"), restoration: OriginalRestoreSchema.optional() }),
  originalReference.extend({ action: z.literal("start"), claim: z.literal("active") }),
  originalReference.extend({ action: z.literal("inspect") }),
]).refine(input => {
  if (input.action !== "issue" || !input.restoration) return true;
  return matchesRestoreScope(input, input.restoration);
}, "Restoration does not belong to this checkout");

function matchesRestoreScope(input: OriginalCheckoutScope, restoration: OriginalRestore) {
  const { snapshot, checkoutId, runAttemptId } = restoration;
  return checkoutId === input.checkoutId && runAttemptId === input.workspaceScope.runAttemptId &&
    snapshot.userId === input.userId && snapshot.workspaceId === input.workspaceScope.workspaceId &&
    snapshot.threadId === input.workspaceScope.threadId && snapshot.baseCommitSha === input.repository.authorizedCommitId;
}
export type OriginalCheckoutRequest = z.infer<typeof OriginalCheckoutRequestSchema>;
export const OriginalCheckoutReadySchema = originalReference.extend({
  state: z.literal("ready"), reservationId: z.string().uuid(),
  setup: z.enum(["fresh", "cloned", "complete"]),
});
export const OriginalCheckoutIssuedSchema = SessionCreateResponseSchema.pick({
  sessionId: true, token: true, lease: true, expiresAt: true,
}).extend({
  state: z.literal("issued"), original: OriginalCheckoutScopeSchema,
}).strict();

export const SessionResumeRequestSchema = z
  .object({
    nativeSandboxBinding: NativeSandboxPhysicalBindingSchema.optional(),
    executionDomain: ServerExecutionDomainBindingSchema.optional(),
    workspaceScope: WorkspaceScopeSchema,
    lease: z
      .object({
        leaseId: z.string().min(1),
        sandboxId: z.string().min(1),
        generation: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();

export type SessionResumeRequest = z.infer<typeof SessionResumeRequestSchema>;

export const SessionBorrowRequestSchema = z.object({
  nativeSandboxBinding: NativeSandboxPhysicalBindingSchema.optional(),
  executionDomain: ServerExecutionDomainBindingSchema.optional(),
  runId: z.string().min(1),
  requireNativeBootstrap: z.boolean().optional(),
  observeNativeGitIdentity: z.literal(true).optional(),
  workspaceScope: WorkspaceScopeSchema,
  lease: z.object({
    leaseId: z.string().min(1),
    sandboxId: z.string().min(1),
    generation: z.number().int().nonnegative(),
  }).strict(),
}).strict().superRefine((value, context) => {
  if (value.observeNativeGitIdentity && (!value.requireNativeBootstrap || value.executionDomain?.domain !== "legioncode_native")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["observeNativeGitIdentity"],
      message: "The Git identity read requires an exact Native bootstrap qualification request",
    });
  }
  if (value.workspaceScope.runId !== value.runId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["workspaceScope", "runId"],
      message: "workspaceScope.runId must match runId",
    });
  }
});

export const SessionNativeBootstrapRequestSchema = z.object({
  sessionId: z.string().min(1),
  gitToken: z.string().min(1).max(8192).optional(),
}).strict();

export const SessionNativeCheckoutSnapshotRequestSchema = z.object({
  sessionId: z.string().min(1).max(160),
  original: SessionBorrowRequestSchema,
  operation: NativeCheckoutSnapshotOperationSchema,
}).strict();

export const SessionNativeArtifactCommitRequestSchema = z.object({
  sessionId: z.string().min(1).max(160),
  original: SessionBorrowRequestSchema,
  authorization: NativeArtifactGitAuthorizationSchema,
}).strict();

export const SessionNativeReviewedPackRequestSchema = SessionNativeArtifactCommitRequestSchema.extend({
  commitSha: NativeArtifactGitReceiptSchema.innerType().shape.candidateSha,
});

export const SessionNativeRetainedArtifactReceiptRequestSchema = SessionNativeArtifactCommitRequestSchema.extend({
  authorization: NativeRetainedArtifactReadAuthorizationSchema,
});

export const SessionNativeRetainedArtifactPackRequestSchema = SessionNativeRetainedArtifactReceiptRequestSchema.extend({
  operationId: NativeArtifactGitReceiptSchema.innerType().shape.operationId,
  commitSha: NativeArtifactGitReceiptSchema.innerType().shape.candidateSha,
});

export type SessionBorrowRequest = z.infer<typeof SessionBorrowRequestSchema>;

/**
 * Task Execution Schemas
 */

export const ExecuteTaskRequestSchema = z.object({
  sessionId: z.string().min(1, "sessionId required"),
  taskId: z.string().min(1, "taskId required"),
  action: z.string().min(1, "action required"),
  params: z.record(z.unknown()),
  timeout: z.number().int().positive().optional(),
  retryable: z.boolean().optional(),
  borrowedLease: z.object({
    leaseId: z.string().min(1),
    sandboxId: z.string().min(1),
    generation: z.number().int().nonnegative(),
  }).strict().optional(),
});

export type ExecuteTaskRequest = z.infer<typeof ExecuteTaskRequestSchema>;

export const CancelTaskRequestSchema = z
  .object({
    sessionId: z.string().min(1, "sessionId required"),
    taskId: z.string().min(1, "taskId required"),
  })
  .strict();

export type CancelTaskRequest = z.infer<typeof CancelTaskRequestSchema>;

export const ExecuteTaskResponseSchema = z.object({
  nativeCommandClosure: NativeCommandClosureSchema.optional(),
  taskId: z.string().min(1),
  leaseId: z.string().min(1),
  correlationId: z.string().min(1),
  status: z.enum(["success", "failure", "timeout", "cancelled", "sandbox_unavailable"]),
  retryable: z.boolean(),
  output: z.string().optional(),
  error: z
    .object({
      code: z.string().min(1),
      message: z.string().min(1),
      details: z.unknown().optional(),
    })
    .optional(),
  metrics: z
    .object({
      duration: z.number().int().nonnegative(),
      memoryUsed: z.number().nonnegative().optional(),
    })
    .optional(),
});

export type ExecuteTaskResponse = z.infer<typeof ExecuteTaskResponseSchema>;


/**
 * Session Cleanup Schemas
 */

export const DeleteSessionResponseSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
});

export type DeleteSessionResponse = z.infer<typeof DeleteSessionResponseSchema>;

/**
 * Error Response Schema
 */

export const ErrorResponseSchema = z.object({
  error: z.string(),
  code: z.string(),
  details: z.unknown().optional(),
  timestamp: z.number().int().positive(),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/**
 * Helper: Validate request body with Zod
 */
export async function validateRequestBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ valid: true; data: T } | { valid: false; error: string }> {
  try {
    const body = await request.json();
    const result = schema.safeParse(body);

    if (!result.success) {
      const messages = result.error.errors
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      return { valid: false, error: messages };
    }

    return { valid: true, data: result.data };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid JSON";
    return { valid: false, error: `Request parsing failed: ${msg}` };
  }
}

/**
 * Helper: Validate query parameters with Zod
 */
export function validateQueryParams<T>(
  url: URL,
  schema: z.ZodType<T>,
): { valid: true; data: T } | { valid: false; error: string } {
  try {
    const params: Record<string, string | null> = {};

    for (const [key, value] of url.searchParams.entries()) {
      params[key] = value;
    }

    const result = schema.safeParse(params);

    if (!result.success) {
      const messages = result.error.errors
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      return { valid: false, error: messages };
    }

    return { valid: true, data: result.data };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Query parsing failed";
    return { valid: false, error: msg };
  }
}

/**
 * Helper: Create JSON response
 */
export function jsonResponse<T>(
  data: T,
  status: number = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

/**
 * Helper: Create error response
 */
export function errorResponse(
  error: string,
  code: string,
  status: number = 400,
  details?: unknown,
): Response {
  const response: ErrorResponse = {
    error,
    code,
    details,
    timestamp: Date.now(),
  };
  return jsonResponse(response, status);
}

/**
 * Helper: Extract path parameter
 */
export function getPathParam(url: URL, paramIndex: number): string | null {
  const parts = url.pathname.split("/");
  return parts[paramIndex] || null;
}

/**
 * Chat History Schemas
 */
export const ChatHistoryQuerySchema = z.object({
  runId: z.string().min(1, "runId required"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ChatHistoryQuery = z.infer<typeof ChatHistoryQuerySchema>;

export const ChatMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.string().min(1, "content required"),
  idempotencyKey: z.string().optional(),
});

export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatAppendRequestSchema = z
  .object({
    message: ChatMessageSchema.optional(),
    messages: z.array(ChatMessageSchema).optional(),
    idempotencyKey: z.string().optional(),
  })
  .refine(
    (data) => data.message || (data.messages && data.messages.length > 0),
    "Either message or messages array must be provided",
  );

export type ChatAppendRequest = z.infer<typeof ChatAppendRequestSchema>;

const planRequest = z.object({ intent: SavedPlanIntentSchema }).strict();
export const SavedPlanRequestSchema = z.discriminatedUnion("action", [
  planRequest.extend({ action: z.literal("acquire"), patch: RestorePatchSchema.or(z.literal("")),
    gitToken: z.string().min(1).max(4096).regex(/^[!-~]+$/) }),
  planRequest.extend({ action: z.literal("lookup") }),
  planRequest.extend({ action: z.literal("stop") }),
]);
export type SavedPlanRequest = z.infer<typeof SavedPlanRequestSchema>;

// Physical capability held by Secure. The preparation receipt alone is public
// to the authenticated issuer and never grants checkout access.
export const SavedBuildAccessSchema = z.object({
  kind: z.literal("build"),
  sessionId: z.string().regex(/^sess_[0-9]+_[a-f0-9]{16}$/),
  leaseId: z.string().regex(/^lease_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  accessId: z.string().uuid(),
  sandboxId: z.string().regex(/^sb-[a-f0-9]{60}$/),
  root: z.string().regex(/^\/home\/sandbox\/checkouts\/checkout_[a-f0-9]{48}$/),
  preparation: z.enum(["verify", "apply"]),
  receipt: z.object({
    state: z.literal("prepared"),
    requestId: z.string().regex(/^[a-f0-9]{64}$/),
    reservationId: z.string().uuid(),
    expiresAt: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    treeSha: z.string().regex(/^[a-f0-9]{40}$/),
  }).strict(),
}).strict().refine(({ accessId, receipt, leaseId }) =>
  accessId !== receipt.reservationId && accessId !== leaseId.slice(6));
export type SavedBuildAccess = z.infer<typeof SavedBuildAccessSchema>;

const buildRequest = z.object({ intent: SavedBuildIntentSchema }).strict();
export const SavedBuildRequestSchema = z.discriminatedUnion("action", [
  buildRequest.extend({ action: z.literal("prepare"), expiresAt: z.number().int().positive(),
    patch: RestorePatchSchema.or(z.literal("")), gitToken: z.string().min(1).max(4096).regex(/^[!-~]+$/) }),
  buildRequest.extend({ action: z.literal("lookup") }),
  buildRequest.extend({ action: z.literal("publish"), access: SavedBuildAccessSchema }),
  buildRequest.extend({ action: z.literal("stop"), access: SavedBuildAccessSchema.optional() }),
]);
export type SavedBuildRequest = z.infer<typeof SavedBuildRequestSchema>;

export async function validateSavedBuild(request: SavedBuildRequest) {
  const restoration = await validateSavedBinding(request);
  return { restoration, requestId: await savedBuildRequestId(request.intent) };
}

export async function validateSavedPlan(request: SavedPlanRequest) {
  const restoration = await validateSavedBinding(request);
  return { restoration, requestId: await savedPlanRequestId(request.intent) };
}

async function validateSavedBinding(request: SavedPlanRequest | SavedBuildRequest) {
  const { workspaceScope, checkoutId, userId, brainSessionId, repository, snapshot, baseTreeSha } = request.intent;
  const { root: _root, ...scope } = workspaceScope;
  const restoration = PlanRestoreSchema.parse({ snapshot, baseTreeSha, checkoutId, runAttemptId: scope.runAttemptId });
  const owner = OriginalCheckoutScopeSchema.parse({ version: 2, workspaceScope: scope,
    checkoutId, userId, brainSessionId, repository });
  if (!matchesRestoreScope(owner, restoration) ||
      (snapshot.byteLength === 0 && !await matchesPatch(restoration, "")) ||
      checkoutId !== await savedPlanCheckoutId(scope.workspaceId, scope.runAttemptId) ||
      ("patch" in request && !await matchesPatch(restoration, request.patch)))
    throw new Error(request.intent.mode === "plan" ? "Saved Plan binding mismatch" : "Saved Build binding mismatch");
  return restoration;
}
