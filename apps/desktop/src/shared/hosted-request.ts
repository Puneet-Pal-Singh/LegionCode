import { z } from "zod";
import { AppServerEnvironmentIdSchema, HostedSessionParamsSchema, WorkspaceScopeIdSchema } from "@repo/platform-protocol";
import { HostedTargetSchema } from "./hosted-account";
import {
  AppServerRequestSchema,
  AppServerResponseSchema,
  type AppServerRequest,
  type AppServerResponse,
} from "@legioncode/app-server/protocol";

export const CANCEL_HOSTED_DRAFT = "desktop:cancel-hosted-draft";
export const HOSTED_REQUEST_CHANNEL = "desktop:hosted-request";
export const HOSTED_RESPONSE_CHANNEL = "desktop:hosted-response";
const MAX_REQUEST_BYTES = 32 * 1024;
const MAX_IMAGE_REQUEST_BYTES = MAX_REQUEST_BYTES + 4 * Math.ceil(10 * 1024 * 1024 / 3) + 4 * 256;

export const HostedRequestScopeSchema = z.object({
  target: HostedTargetSchema,
  accountId: z.string().min(1).max(256),
  generation: z.number().int().safe().nonnegative(),
  expectedWorkspaceId: z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict();
export type HostedRequestScope = z.infer<typeof HostedRequestScopeSchema>;

export const HostedRequestSchema = z.object({
  requestId: z.string().uuid(),
  scope: HostedRequestScopeSchema,
  serializedEnvelope: z.string().min(1).max(MAX_IMAGE_REQUEST_BYTES),
}).strict();
export const CancelHostedDraftSchema = HostedRequestSchema.pick({ requestId: true, scope: true });
export type HostedRequest = z.infer<typeof HostedRequestSchema>;

/** The host checks this independently of the renderer. Leaving a view
 * must never interrupt a prompt, approval, or other state-changing request. */
export function isCancelableHostedRequest(method: AppServerRequest["method"]): boolean {
  return method === "harness/team/read" || method === "harness/team/command" ||
    method === "harness/selection/read" || method === "harness/generate" || method === "session/history" ||
    method === "session/workspaceContext" || method === "session/pullRequests" ||
    method === "turn/scope" || method === "turn/lifecycleEvents" ||
    method === "turn/lifecycleEventChunk" || method === "media/readImage" ||
    method === "thread/input/list" || method === "git/status" || method === "git/diff";
}

const AcknowledgementIdSchema = z.string().max(256).nullable();
export const HostedResponseMetadataSchema = z.object({
  status: z.number().int().min(100).max(599),
  runId: AcknowledgementIdSchema,
  threadId: AcknowledgementIdSchema,
  turnId: AcknowledgementIdSchema,
  runAttemptId: AcknowledgementIdSchema,
}).strict();
export type HostedResponseMetadata = z.infer<typeof HostedResponseMetadataSchema>;

export const HostedResponseEventSchema = z.object({
  requestId: z.string().uuid(),
  scope: HostedRequestScopeSchema,
  metadata: HostedResponseMetadataSchema,
}).strict();
export type HostedResponseEvent = z.infer<typeof HostedResponseEventSchema>;

const ResultShape = {
  requestId: z.string().uuid(),
  scope: HostedRequestScopeSchema,
  metadata: HostedResponseMetadataSchema.nullable(),
};
type HostedRequestResultBase = { requestId: string; scope: HostedRequestScope; metadata: HostedResponseMetadata | null };
export type HostedRequestResult = HostedRequestResultBase & (
  | { ok: true; payload: AppServerResponse }
  | { ok: false; error: {
      code: "transport" | "timeout" | "aborted" | "server_error" | "invalid_response";
      message: string;
      statusCode?: number;
    } }
);
export const HostedRequestResultSchema: z.ZodType<HostedRequestResult, z.ZodTypeDef, unknown> = z.discriminatedUnion("ok", [
  z.object({ ...ResultShape, ok: z.literal(true), payload: AppServerResponseSchema }).strict(),
  z.object({
    ...ResultShape,
    ok: z.literal(false),
    error: z.object({
      code: z.enum(["transport", "timeout", "aborted", "server_error", "invalid_response"]),
      message: z.string().min(1).max(256),
      statusCode: z.number().int().min(100).max(599).optional(),
    }).strict(),
  }).strict(),
]);

const HOSTED_METHODS: ReadonlySet<AppServerRequest["method"]> = new Set([
  "initialize", "sidebar/preferences", "handoff/reviewed", "session/history", "session/list", "session/create", "session/rename",
  "session/pin", "session/unpin", "session/archive", "session/unarchive", "session/delete",
  "session/archived", "session/readReceipt", "session/activityReview", "session/workspaceContext", "session/pullRequests",
  "turn/reserve", "turn/submit", "turn/scope", "turn/interrupt", "turn/steer", "turn/resume",
  "thread/input/enqueue", "thread/input/list", "thread/input/update", "thread/input/remove",
  "thread/input/steer", "thread/input/start", "turn/lifecycleEvents", "turn/lifecycleEventChunk",
  "turn/diff", "turn/approval", "turn/userInput", "turn/permissions", "turn/interruptSubagent", "turn/messageSubagent", "turn/compact", "artifact/reviewLatest", "artifact/reviewByMessage",
  "artifact/diff", "checkout/inspect", "checkout/listFiles", "checkout/readFile", "git/status", "git/diff",
  "git/stage", "git/commit", "git/branch", "git/push", "git/pullRequest", "artifact/codeContent",
  "git/hostedSavedCommitTarget", "git/commitHostedSavedArtifact", "git/lookupHostedSavedCommit", "git/publishHostedSavedArtifact",
  "git/publishHostedWorkspaceDraft",
  "git/recoverHostedSavedCommit", "git/publishRecoveredHostedSavedArtifact",
  "account/skills", "workspace/configuration/read", "workspace/configuration/update", "workspace/list", "workspace/select",
  "repository/list", "repository/branches", "repository/tree", "repository/contents",
  "provider/catalog", "provider/models", "provider/models/refresh", "provider/preferences/read",
  "provider/preferences/update", "provider/resolve", "provider/credentials/list",
  "provider/credentials/connect", "provider/credentials/update", "provider/credentials/disconnect",
  "provider/credentials/validate",
  "media/readImage",
  "harness/connections/list", "harness/setup", "harness/status", "harness/models", "harness/generate",
  "harness/selection/read", "harness/selection/select", "harness/team/read", "harness/team/command",
]);

/** These are the existing hosted ingress hints, derived only from a validated method. */
export function hostedRequestHeaders(method: AppServerRequest["method"]): Record<string, string> {
  return ["turn/submit", "turn/steer", "turn/userInput", "thread/input/enqueue", "thread/input/update", "provider/preferences/update"].includes(method)
    ? { "X-LegionCode-AppServer-Method": method }
    : {};
}

export function parseHostedEnvelope(serializedEnvelope: string): AppServerRequest {
  if (serializedEnvelope.length > MAX_IMAGE_REQUEST_BYTES) throw new Error("Hosted request is too large");
  const request = AppServerRequestSchema.parse(JSON.parse(serializedEnvelope));
  if (!HOSTED_METHODS.has(request.method)) throw new Error("Method is unavailable on the hosted connection");
  if (request.method === "media/readImage" && !("sessionId" in request.params)) {
    throw new Error("Local image scope cannot use the hosted connection");
  }
  if ((request.method === "provider/preferences/read" || request.method === "provider/preferences/update") && request.params.localScope !== undefined) {
    throw new Error("Local provider scope cannot use the hosted connection");
  }
  const limit = request.method === "harness/team/command" ? 256 * 1024 :
    request.method === "harness/generate" ? 200 * 1024 :
    request.method === "turn/userInput" ? 68 * 1024 :
    Object.keys(hostedRequestHeaders(request.method)).length ? MAX_IMAGE_REQUEST_BYTES : MAX_REQUEST_BYTES;
  if (new TextEncoder().encode(serializedEnvelope).byteLength > limit) throw new Error("Hosted request is too large");
  return request;
}

/** Brain authorizes the conversation against the authenticated principal. */
export function assertHostedHarnessScope(request: AppServerRequest, scope: HostedRequestScope): void {
  const { expectedWorkspaceId } = scope;
  switch (request.method) {
    case "harness/team/read":
    case "harness/team/command":
    case "harness/selection/read":
    case "harness/selection/select":
      HostedSessionParamsSchema.shape.sessionId.parse(request.params.sessionId);
      AppServerEnvironmentIdSchema.parse(request.params.environmentId);
      break;
    case "harness/connections/list":
    case "harness/setup":
    case "harness/status":
    case "harness/models":
    case "harness/generate":
      break;
    default:
      return;
  }
  if (request.params.workspaceId !== expectedWorkspaceId || !WorkspaceScopeIdSchema.safeParse(expectedWorkspaceId).success)
    throw new Error("Hosted agent settings require the current workspace");
}

export function sameHostedScope(left: HostedRequestScope, right: HostedRequestScope): boolean {
  return left.target === right.target && left.accountId === right.accountId && left.generation === right.generation &&
    left.expectedWorkspaceId === right.expectedWorkspaceId;
}
