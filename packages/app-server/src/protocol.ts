import { PersonalSkillRequest, PersonalSkillResult } from "@repo/platform-protocol/skills";
export { LocalSubagentLifecycleEventsParamsSchema, LocalSubagentLifecycleEventChunkParamsSchema, type LocalSubagentLifecycleEventsParams, type LocalSubagentLifecycleEventChunkParams } from "./local-subagent-graph-schema.js";
import { LocalSubagentGraphParamsSchema, LocalSubagentGraphResultSchema, LocalSubagentRequestsParamsSchema, LocalSubagentRequestsResultSchema, LocalSubagentLifecycleEventsParamsSchema, LocalSubagentLifecycleEventChunkParamsSchema } from "./local-subagent-graph-schema.js";
export { LocalSubagentGraphParamsSchema, LocalSubagentGraphResultSchema, LocalSubagentRequestsParamsSchema, LocalSubagentRequestsResultSchema, type LocalSubagentGraphParams, type LocalSubagentGraphResult, type LocalSubagentRequestsParams, type LocalSubagentRequestsResult } from "./local-subagent-graph-schema.js";
import { CloudInspectionSchema, CloudInspectionResultSchema } from "@repo/platform-protocol";
import { LocalSkillsParamsSchema, LocalSkillsResultSchema } from "./skills/contract.js";
export { LocalSkillsParamsSchema, type LocalSkillsParams, type LocalSkillsResult } from "./skills/contract.js";
import {
  HarnessTeamReadSchema, HarnessTeamRequestSchema, HarnessTeamResponseSchema,
  HarnessTeamSnapshotRequestSchema, HarnessTeamSnapshotSchema,
  HarnessTeamDetailRequestSchema, HarnessTeamDetailSchema,
} from "@repo/platform-protocol";
import { HarnessConnectionsListRequestSchema, HarnessConnectionsListResponseSchema, HarnessSetupRequestSchema, HarnessSetupResponseSchema, HarnessStatusRequestSchema, HarnessStatusResponseSchema, HarnessModelsRequestSchema, HarnessModelsResponseSchema, HarnessGenerateRequestSchema, HarnessGenerateResponseSchema, HarnessSelectionReadRequestSchema, HarnessSelectionResponseSchema, HarnessSelectRequestSchema } from "@repo/platform-protocol";
import { HarnessOpenCodeGoQuotaRequestSchema, HarnessOpenCodeGoQuotaResponseSchema } from "@repo/platform-protocol";
import { BYOKPreferenceSchema, BYOKPreferencesUpdateRequestSchema, BYOKResolutionSchema, BYOKResolveRequestSchema } from "@repo/shared-types";
import { BYOKCredentialSchema, BYOKCredentialConnectRequestSchema, BYOKCredentialUpdateRequestSchema, BYOKCredentialValidateRequestSchema, BYOKCredentialValidateResponseSchema } from "@repo/shared-types";
import {
  HostedWorkspaceConfigurationReadRequestSchema, HostedWorkspaceConfigurationUpdateRequestSchema, HostedWorkspaceConfigurationSchema,
  HostedWorkspaceSelectRequestSchema, HostedWorkspaceListResponseSchema, HostedWorkspaceSelectResponseSchema,
  HostedSessionParamsSchema, HostedSessionCreateRequestSchema, HostedSessionRenameRequestSchema,
  HostedSessionWorkspaceContextRequestSchema, HostedSessionWorkspaceContextSchema,
  HostedSessionPullRequestsResponseSchema,
  HostedSessionReadReceiptRequestSchema, HostedSessionReadReceiptSchema,
  HostedSessionActivityReviewRequestSchema, HostedSessionActivityReviewResponseSchema,
  HostedSessionsResponseSchema, HostedArchivedSessionsResponseSchema, HostedSessionResponseSchema,
  RepositoryBranchesRequestSchema, RepositoryBranchesResponseSchema,
  RepositoryContentsRequestSchema, RepositoryContentsResultSchema,
  RepositoryListRequestSchema, RepositoryListResponseSchema,
  RepositoryTreeRequestSchema, RepositoryTreeResponseSchema,
  APP_SERVER_PROTOCOL_VERSION,
  ChatRequestBodySchema,
  ChatImageAttachmentRefSchema,
  HarnessAdmissionSelectionSchema, HarnessNextSelectionSchema, isDeviceChat, matchesReviewRequest, requestedReviews, requestsPreviousPatchReview,
  LocalTurnConfigurationSchema,
  HostedChatSubmissionResultSchema,
  ConversationHistoryRequestSchema,
  ConversationHistoryResponseSchema,
  ConversationHistoryMessageSchema,
  ItemIdSchema,
  CodeArtifactContentRequestSchema,
  CodeArtifactContentResponseSchema,
  AppServerErrorSchema,
  AppServerInitializeResponseSchema,
  LocalWorkspaceGrantResponseSchema,
  LocalWorkspaceProjectsResponseSchema,
  LocalWorkspaceGrantSchema,
  ProviderIdSchema,
  ModelIdSchema,
  ThreadInputImageSchema,
  ThreadInputContentSchema,
  ThreadIdSchema,
  WorkspaceIdSchema,
  EventCursorSchema,
  EventIdempotencyKeySchema,
  TurnAdmissionSchema,
  ThreadSchema,
  RunIdSchema,
  TurnIdSchema,
  RunAttemptIdSchema,
  TurnScopeBootstrapSchema,
  TurnScopeBootstrapRequestSchema,
  TurnScopeReadQuerySchema,
  ReplayLifecycleEventsRequestSchema,
  ReplayLifecycleEventsResponseSchema,
  ReadLifecycleEventChunkRequestSchema,
  ReadLifecycleEventChunkResponseSchema,
  GetTurnDiffRequestSchema,
  GetTurnDiffResponseSchema,
  CommitTurnArtifactRequestSchema,
  CommitTurnArtifactResponseSchema,
  ReadTurnArtifactCommitRequestSchema,
  ReadTurnArtifactCommitResponseSchema,
  SubmitLifecycleApprovalRequestSchema,
  SubmitUserInputResponseRequestSchema,
  InterruptSubagentParamsSchema,
  MessageSubagentParamsSchema,
  InterruptSubagentResultSchema,
  MessageSubagentResultSchema,
  TurnPermissionsParamsSchema,
  CompactTurnRequestSchema,
  TurnPermissionsResultSchema,
  CompactTurnResponseSchema,
  LifecycleEventSchema,
  type LifecycleEvent,
  InterruptTurnRequestSchema,
  InterruptTurnResponseSchema,
  EnqueueThreadInputCommandSchema,
  ListThreadInputsCommandSchema,
  RemoveThreadInputCommandSchema,
  ResumeTurnCommandSchema,
  ResumeTurnReceiptSchema,
  StartQueuedThreadInputCommandSchema,
  SteerQueuedThreadInputCommandSchema,
  SteerTurnCommandSchema,
  ThreadInputQueueSnapshotSchema,
  ThreadInputReceiptSchema,
  UpdateThreadInputCommandSchema,
} from "@repo/platform-protocol";
import {
  BYOKDiscoveredProviderModelsResponseSchema,
  BYOKDiscoveredProviderModelsQuerySchema,
  BYOKDiscoveredProviderModelsRefreshResponseSchema,
  BYOKProviderSlugSchema,
  NormalizedProviderErrorSchema,
  ProviderRegistryEntrySchema,
} from "@repo/shared-types";
import {
  EditArtifactDiffResponseSchema,
  EditArtifactIdentitySchema,
  PromptArtifactReviewSourceSchema,
} from "@repo/shared-types";
import { z } from "zod";
import { ReviewedHandoffRequest, ReviewedHandoffResponse } from "./reviewed-handoffs.js";
export { ReviewedHandoffResponse, reviewedHandoffMessagesSchema, type ReviewedHandoffSnapshot, type ReviewedHandoffResult } from "./reviewed-handoffs.js";


const SectionName = z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/u);
export const SidebarPreferencesSchema = z.object({
  sections: z.array(SectionName).max(64),
  sectionOrder: z.array(z.string().max(72)).max(68).optional(),
  placements: z.array(z.object({
    key: z.string().max(200).regex(/^(?:chat:[0-9a-f-]{36}|project:[a-z0-9_.-]+\/[a-z0-9_.-]+)$/u),
    section: SectionName.nullable(),
    position: z.number().int().nonnegative().max(1_000_000).optional(),
    pinned: z.boolean().optional(),
  }).strict()).max(1000),
}).strict().refine(({ sections, sectionOrder, placements }) =>
  (!sectionOrder || (new Set(sectionOrder).size === sectionOrder.length &&
    sectionOrder.every(id => ["pinned", "projects", "recents", "archived"].includes(id) ||
      (id.startsWith("section:") && sections.includes(id.slice(8)))))) &&
  new Set(sections.map(name => name.toLowerCase())).size === sections.length &&
  new Set(placements.map(item => item.key)).size === placements.length &&
  placements.every(item => item.section === null || sections.includes(item.section)));
export type SidebarPreferences = z.infer<typeof SidebarPreferencesSchema>;
const SidebarRequest = z.object({
  owner: z.string().uuid(),
  update: z.object({ revision: z.number().int().nonnegative(), preferences: SidebarPreferencesSchema }).strict().optional(),
}).strict();
const SidebarResponse = z.object({
  conflict: z.boolean(), revision: z.number().int().nonnegative(), preferences: SidebarPreferencesSchema,
}).strict();
export type SidebarResult = z.infer<typeof SidebarResponse>;

const GitRequestContextSchema = z.object({
  runId: z.string().min(1),
  sessionId: z.string().min(1).optional(),
}).strict();

const HostedArtifactIdSchema = z.string().regex(/^art_[a-f0-9]{64}$/u);
const HostedArtifactDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const HostedSavedCommitApprovalLineSchema = z.string().min(1).max(512)
  .refine((value) => value === value.trim() && !/[\x00-\x1f\x7f<>]/u.test(value));
const SavedTurnIdentitySchema = z.object({
  sessionId: z.string().min(1).max(160),
  turnId: TurnIdSchema,
  artifactSha256: HostedArtifactDigestSchema,
}).strict();
// Only a target lookup can request the workspace publication path. Never
// propagate its selector into the Native commit or recovery contracts.
export const HostedSavedCommitTargetRequestSchema = SavedTurnIdentitySchema.extend({
  draftWorkspaceId: z.string().min(1).max(200).optional(),
});
export const HostedSavedCommitRecoveryRequestSchema = SavedTurnIdentitySchema.extend({
  artifactId: HostedArtifactIdSchema,
}).strict();
export const HostedSavedCommitRequestSchema = HostedSavedCommitRecoveryRequestSchema.extend({
  message: z.string().min(1).max(1024)
    .refine((value) => value === value.trim() && !/[\x00-\x1f\x7f]/u.test(value)),
  authorName: HostedSavedCommitApprovalLineSchema,
  authorEmail: HostedSavedCommitApprovalLineSchema.refine((value) => /^[^\s@]+@[^\s@]+$/u.test(value)),
}).strict();
const HostedPublicationCommitShaSchema = z.string().regex(/^[a-f0-9]{40}(?![\s\S])/u);
const HostedPublicationStageSchema = z.enum(["push", "pull_request"]);
const HostedPublicationBranchSchema = z.string().regex(/^legioncode\/[a-f0-9]{32}(?![\s\S])/u);
const HostedPublicationBaseSchema = z.object({
  owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?![\s\S])/u),
  repository: z.string().regex(/^[A-Za-z0-9_.-]{1,100}(?![\s\S])/u),
  branch: z.string().min(1).max(240),
  sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u),
}).strict();
export const HostedSavedDraftBodySchema = z.string().max(8192).refine((value) =>
  !value.includes("\u0000") && new TextEncoder().encode(JSON.stringify(value)).byteLength <= 16 * 1024);
const HostedSavedDraftSchema = z.object({
  title: z.string().min(1).max(256).refine((value) => value === value.trim() && !/[\x00-\x1f\x7f]/u.test(value)),
  body: HostedSavedDraftBodySchema,
}).strict();
// Workspace checkouts publish the reviewed diff directly, without a Native Git lease.
export const HostedWorkspaceDraftRequestSchema = HostedSavedCommitRequestSchema.omit({ artifactId: true }).extend({
  base: HostedPublicationBaseSchema.extend({ sha: HostedPublicationCommitShaSchema }),
  draft: HostedSavedDraftSchema,
  authority: z.literal("workspace"),
}).strict();
export type HostedWorkspaceDraftRequest = z.infer<typeof HostedWorkspaceDraftRequestSchema>;
const HostedSavedPublicationIdentityShape = {
  commitSha: HostedPublicationCommitShaSchema,
  base: HostedPublicationBaseSchema.extend({ sha: HostedPublicationCommitShaSchema }),
};
export const HostedSavedPublicationRequestSchema = HostedSavedCommitRequestSchema.extend({
  action: z.enum(["publish", "lookup", "complete_draft"]),
  ...HostedSavedPublicationIdentityShape,
  draft: HostedSavedDraftSchema,
}).strict();
const HostedRecoveredSavedPublicationIdentitySchema = HostedSavedCommitRecoveryRequestSchema.extend(
  HostedSavedPublicationIdentityShape,
);
export const HostedRecoveredSavedPublicationRequestSchema = z.discriminatedUnion("action", [
  HostedRecoveredSavedPublicationIdentitySchema.extend({ action: z.literal("lookup") }).strict(),
  HostedRecoveredSavedPublicationIdentitySchema.extend({ action: z.literal("publish"), draft: HostedSavedDraftSchema }).strict(),
  HostedRecoveredSavedPublicationIdentitySchema.extend({ action: z.literal("complete_draft"), draft: HostedSavedDraftSchema }).strict(),
]);
export const HostedSavedPublicationResultSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("published"), commitSha: HostedPublicationCommitShaSchema, branch: HostedPublicationBranchSchema,
    pullRequestNumber: z.number().int().positive().safe(),
    baseChanged: z.boolean(),
    pullRequestUrl: z.string().max(256).regex(/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*(?![\s\S])/u),
  }).strict(),
  z.object({
    state: z.literal("pushed"), commitSha: HostedPublicationCommitShaSchema, branch: HostedPublicationBranchSchema,
    canCreateDraft: z.boolean(),
  }).strict(),
  z.object({ state: z.literal("collision"), stage: HostedPublicationStageSchema }).strict(),
  z.object({ state: z.literal("indeterminate"), stage: HostedPublicationStageSchema }).strict(),
  z.object({ state: z.literal("unavailable") }).strict(),
]);
export type HostedSavedPublicationRequest = z.infer<typeof HostedSavedPublicationRequestSchema>;
export type HostedRecoveredSavedPublicationRequest = z.infer<typeof HostedRecoveredSavedPublicationRequestSchema>;
export type HostedSavedPublicationResult = z.infer<typeof HostedSavedPublicationResultSchema>;

const HostedSavedCommitBranchSchema = z.string().regex(/^task\/[A-Za-z0-9_.-]+$/u);
export const HostedSavedCommitTargetSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("unavailable"), reason: z.literal("github_access").optional() }).strict(),
  SavedTurnIdentitySchema.extend({
    state: z.literal("workspace"),
    draftWorkspaceId: z.string().min(1).max(200),
    publicationBase: HostedPublicationBaseSchema.extend({ sha: HostedPublicationCommitShaSchema }),
  }),
  SavedTurnIdentitySchema.extend({
    state: z.literal("available"),
    artifactId: HostedArtifactIdSchema,
    branch: HostedSavedCommitBranchSchema,
    commitAvailable: z.boolean(),
    publicationBase: HostedPublicationBaseSchema.optional(),
  }).strict(),
]);
const HostedSavedCommitReceiptSchema = z.object({
  state: z.literal("committed"),
  commitSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
  branch: HostedSavedCommitBranchSchema,
}).strict();
const HostedSavedCommitUnavailableSchema = z.object({ state: z.literal("unavailable") }).strict();
export const HostedSavedCommitRecoveryResultSchema = z.discriminatedUnion("state", [
  HostedSavedCommitReceiptSchema,
  HostedSavedCommitUnavailableSchema,
]);
export const HostedSavedCommitResultSchema = z.discriminatedUnion("state", [
  HostedSavedCommitReceiptSchema,
  z.object({ state: z.literal("unchanged") }).strict(),
  z.object({ state: z.literal("closed_before_ref") }).strict(),
  z.object({ state: z.literal("pending") }).strict(),
  z.object({ state: z.literal("reconciliation_required") }).strict(),
  HostedSavedCommitUnavailableSchema,
]);
export type HostedSavedCommitTargetRequest = z.infer<typeof HostedSavedCommitTargetRequestSchema>;
export type HostedSavedCommitRecoveryRequest = z.infer<typeof HostedSavedCommitRecoveryRequestSchema>;
export type HostedSavedCommitRecoveryResult = z.infer<typeof HostedSavedCommitRecoveryResultSchema>;
export type HostedSavedCommitRequest = z.infer<typeof HostedSavedCommitRequestSchema>;
export type HostedSavedCommitTarget = z.infer<typeof HostedSavedCommitTargetSchema>;
export type HostedSavedCommitResult = z.infer<typeof HostedSavedCommitResultSchema>;

const GitFileStatusSchema = z.object({
  path: z.string(),
  status: z.enum(["modified", "added", "deleted", "renamed", "untracked"]),
  additions: z.number(),
  deletions: z.number(),
  isStaged: z.boolean(),
}).strict();
const GitCommitIdentitySchema = z.object({
  authorName: z.string(),
  authorEmail: z.string(),
  source: z.enum(["workspace_git_config", "github_profile", "user_input"]),
  verified: z.boolean(),
}).strict();
const GitStatusResponseSchema = z.union([
  z.object({
    files: z.array(GitFileStatusSchema), ahead: z.number(), behind: z.number(),
    branch: z.string(), comparisonBase: z.string().optional(), comparisonSnapshot: z.string().uuid().optional(), comparisonTruncated: z.boolean().optional(),
    lineCountsPartial: z.literal(true).optional(), repoIdentity: z.string().nullable().optional(),
    headSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).nullable().optional(),
    commitIdentity: GitCommitIdentitySchema.nullable().optional(),
    hasStaged: z.boolean(), hasUnstaged: z.boolean(), gitAvailable: z.literal(true),
  }).strict(),
  z.object({
    files: z.tuple([]), ahead: z.literal(0), behind: z.literal(0), branch: z.literal(""),
    repoIdentity: z.string().nullable().optional(), commitIdentity: z.null().optional(),
    hasStaged: z.literal(false), hasUnstaged: z.literal(false), gitAvailable: z.literal(false),
    recoverableCode: z.literal("NOT_A_GIT_REPOSITORY"),
  }).strict(),
]);
const GitDiffResponseSchema = z.object({
  oldPath: z.string(), newPath: z.string(), hunks: z.array(z.object({
    oldStart: z.number(), oldLines: z.number(), newStart: z.number(), newLines: z.number(),
    lines: z.array(z.object({ type: z.enum(["unchanged", "added", "deleted"]), content: z.string(), oldLineNumber: z.number().optional(), newLineNumber: z.number().optional() }).strict()),
    header: z.string(),
  }).strict()), isBinary: z.boolean(), isNewFile: z.boolean(), isDeleted: z.boolean(),
}).strict();
const GitMutationSuccessSchema = z.object({ success: z.literal(true) }).strict();
const GitBranchResultSchema = z.object({ success: z.literal(true), branch: z.string() }).strict();
const GitPushResultSchema = z.object({ success: z.literal(true), branch: z.string(), remote: z.string() }).strict();
const GitPullRequestResultSchema = z.object({ success: z.literal(true), pullRequest: z.object({
  draft: z.boolean().optional(),
  number: z.number(), title: z.string(), url: z.string(), state: z.enum(["open", "closed"]), head: z.string(), base: z.string(),
}).strict() }).strict();
const GitCommitRequestSchema = z.object({
  message: z.string().min(1), files: z.array(z.string().min(1)).min(1),
  authorName: z.string().min(1).optional(), authorEmail: z.string().email().optional(),
}).strict().superRefine((value, context) => {
  if ((value.authorName === undefined) !== (value.authorEmail === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "authorName and authorEmail must be provided together" });
  }
});

export { APP_SERVER_PROTOCOL_VERSION, AppServerErrorSchema };

export const AppServerProviderErrorSchema = NormalizedProviderErrorSchema.extend({
  statusCode: z.number().int().min(400).max(599),
}).strict();

const EmptyParamsSchema = z.object({}).strict();
export const LocalProviderPreferenceScopeSchema = LocalWorkspaceGrantSchema.pick({ workspaceId: true, grantedAt: true }).strict();
export type LocalProviderPreferenceScope = z.infer<typeof LocalProviderPreferenceScopeSchema>;

const ProviderSelectionSchema = z.object({
  providerId: ProviderIdSchema,
  modelId: z.string().min(1).max(256).refine((value) => value.trim() === value),
}).strict();
const LocalModelVisibilitySchema = z.record(z.array(z.string()));
const LocalModelVisibilityScopeParamsSchema = z.object({
  localScope: LocalProviderPreferenceScopeSchema.optional(),
}).strict();
const LocalModelVisibilitySetParamsSchema = LocalModelVisibilityScopeParamsSchema.extend({
  providerId: ProviderSelectionSchema.shape.providerId,
  modelIds: z.array(ProviderSelectionSchema.shape.modelId),
});
const ClientSchema = z
  .object({
    id: z.string().min(1).max(120),
    version: z.string().min(1).max(120),
  })
  .strict();
const WorkspaceGrantSourceSchema = z.union([
  z.object({ selectionToken: z.string().min(1).max(512) }).strict(),
  z.object({ path: z.string().min(1).max(4_096) }).strict(),
]);

const LocalChildRequestSchema = z.object({
  parentThreadId: ThreadIdSchema,
  requestId: z.string().uuid(),
}).strict();
export type LocalChildRequest = z.infer<typeof LocalChildRequestSchema>;

// Disjoint from randomly assigned root IDs. The same request always addresses
// one creation stream, including after a lost response or a host restart.
export function localChildThreadId(child: LocalChildRequest) {
  return ThreadIdSchema.parse(`thr_child_${child.requestId.toLowerCase()}`);
}

export const ThreadCreateParamsSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    expectedWorkspace: LocalWorkspaceGrantSchema.pick({ workspaceId: true, grantedAt: true }).strict().optional(),
    child: LocalChildRequestSchema.optional(),
  })
  .strict()
  .refine(request => !request.child || request.expectedWorkspace, "Local children require a workspace grant");
export const ThreadRenameParamsSchema = z
  .object({ threadId: ThreadIdSchema, title: z.string().trim().min(1).max(80) })
  .strict();

// A 24k UTF-16 prompt can require six JSON bytes per code unit, plus envelope metadata.
export const MAX_LOCAL_APP_SERVER_REQUEST_BYTES = 256 * 1024;
export const MAX_LOCAL_APP_SERVER_IMAGES = 4;
export const LOCAL_APP_SERVER_IMAGE_REQUEST_HEADER = "x-legioncode-image-request";
// Four images, at most 5 MiB each and 10 MiB decoded in total. Base64 is ASCII;
// the normal request budget separately covers text and escaped image metadata.
export const MAX_LOCAL_APP_SERVER_IMAGE_REQUEST_BYTES =
  4 * Math.ceil((10 * 1024 * 1024) / 3) + MAX_LOCAL_APP_SERVER_REQUEST_BYTES;

/** Budget eligibility only. Canonical start/queue/steer owners and the shared
 * media codec still validate/decode/normalize every image before publication. */
export function isLocalAppServerImageRequest(request: AppServerRequest): boolean {
  let images: unknown;
  switch (request.method) {
    case "turn/start": images = request.params.images; break;
    case "turn/steer":
    case "thread/input/enqueue":
    case "thread/input/update": images = request.params.content.images; break;
    default: return false;
  }
  return Array.isArray(images) && images.length > 0 && images.length <= MAX_LOCAL_APP_SERVER_IMAGES;
}
export function localAppServerRequestByteLimit(request: AppServerRequest): number {
  return isLocalAppServerImageRequest(request)
    ? MAX_LOCAL_APP_SERVER_IMAGE_REQUEST_BYTES : MAX_LOCAL_APP_SERVER_REQUEST_BYTES;
}
export function assertLocalAppServerRequestBudget(request: AppServerRequest, serialized?: string): void {
  const body = serialized ?? JSON.stringify(request);
  const limit = localAppServerRequestByteLimit(request);
  if (body.length > limit || new TextEncoder().encode(body).byteLength > limit) {
    throw new Error("Local App Server request exceeds its method byte budget");
  }
}


const ReviewTargetsSchema = z.array(HarnessNextSelectionSchema).min(1).max(3)
  .refine(targets => new Set(targets.map(target => target.harness)).size === targets.length,
    "Choose one model per reviewer.");
export const NativeReviewTargetsSchema = ReviewTargetsSchema.refine(targets =>
  targets.every(target => isDeviceChat(target) && (target.harness === "codex" || target.harness === "claude" ||
    (target.harness === "opencode" && /^opencode\/[a-z0-9][a-z0-9._-]*-free$/.test(target.modelId)))),
  "Choose a Codex, Claude or free OpenCode reviewer.");

// Verify each route against the same explicit request used to populate the composer.
function matchesReviewPrompt(prompt: string, targets: z.infer<typeof ReviewTargetsSchema>) {
  const requests = requestedReviews(prompt);
  return requests.length === targets.length && targets.every((target, index) => {
    const requested = requests[index]!;
    return requested.kind === target.harness &&
      matchesReviewRequest(requested, target.modelId);
  });
}

/** Local operations carry intent; the runtime supplies canonical admission records. */
export const LocalTurnStartParamsSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  threadId: ThreadIdSchema,
  queuedSource: RemoveThreadInputCommandSchema.pick({ threadId: true, itemId: true, expectedVersion: true }).optional(),
  clientRequestId: EventIdempotencyKeySchema,
  prompt: z.string().max(24_000),
  images: z.array(ThreadInputImageSchema).max(MAX_LOCAL_APP_SERVER_IMAGES).optional(),
  mode: LocalTurnConfigurationSchema.shape.mode.optional(),
  productMode: LocalTurnConfigurationSchema.shape.productMode.optional(),
  harnessSelection: HarnessAdmissionSelectionSchema.optional(),
  reviewTargets: ReviewTargetsSchema.optional(),
  reasoningEffort: LocalTurnConfigurationSchema.shape.reasoningEffort,
  contextAction: LocalTurnConfigurationSchema.shape.contextAction,
  personalSkills: LocalTurnConfigurationSchema.shape.personalSkills,
  mcpTools: LocalTurnConfigurationSchema.shape.mcpTools,
  expectedSelection: z.object({
    providerId: ProviderIdSchema,
    modelId: ModelIdSchema,
  }).strict().optional(),
}).strict().superRefine((value, context) => {
  if (value.reviewTargets) {
    const lead = value.harnessSelection?.selection;
    const integrated = lead && lead.instanceId !== "desktop-cli" && (lead.harness === "codex" ||
      ((lead.harness === "claude" || lead.harness === "opencode") && requestsPreviousPatchReview(value.prompt))) &&
      value.reviewTargets.every(target => target.instanceId !== "desktop-cli" && target.harness !== lead.harness &&
        (target.harness === "codex" || target.harness === "opencode" || target.harness === "claude"));
    const native = lead === null && value.expectedSelection && value.mode === "build" && !value.queuedSource &&
      NativeReviewTargetsSchema.safeParse(value.reviewTargets).success;
    if (!(integrated || native) || !matchesReviewPrompt(value.prompt, value.reviewTargets)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["reviewTargets"],
        message: "Choose one model per supported reviewer for this turn." });
    }
  }
  if (value.mcpTools !== undefined && value.mode !== "build") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["mcpTools"],
      message: "MCP tools are available only in local Build mode." });
  }
  if (value.reasoningEffort !== undefined && value.expectedSelection === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["expectedSelection"],
      message: "Reasoning effort requires an explicit provider and model" });
  }
  // Local field bounds above stay stricter; the shared content owner decides
  // whether text/image input is present, including image-only submissions.
  const content = ThreadInputContentSchema.safeParse({ text: value.prompt, images: value.images ?? [] });
  if (!content.success) {
    for (const issue of content.error.issues) {
      if (issue.path.length === 0) context.addIssue({ ...issue, path: ["prompt"] });
    }
  }
});
export type LocalTurnStartParams = z.infer<typeof LocalTurnStartParamsSchema>;
export const LocalThreadHistoryMessagesContinuationSchema = z.object({
  turnIds: z.array(TurnIdSchema).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, "History Turn IDs must be unique"),
  throughCursor: EventCursorSchema,
  direction: z.enum(["forward", "backward"]),
  cursor: EventCursorSchema.nullable(),
}).strict();
export type LocalThreadHistoryMessagesContinuation = z.infer<typeof LocalThreadHistoryMessagesContinuationSchema>;
export const LocalThreadHistoryMessagesWindowSchema = z.object({
  turnIds: LocalThreadHistoryMessagesContinuationSchema.shape.turnIds,
  throughCursor: EventCursorSchema,
  firstCursor: EventCursorSchema.nullable(), lastCursor: EventCursorSchema.nullable(),
  hasEarlier: z.boolean(), hasLater: z.boolean(),
  lastUserByTurn: z.array(z.object({ turnId: TurnIdSchema, itemId: ItemIdSchema }).strict()).min(1).max(100),
}).strict().superRefine((window, context) => {
  if (window.lastUserByTurn.length !== window.turnIds.length || window.lastUserByTurn.some((last, index) => last.turnId !== window.turnIds[index]))
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Last-user identities must match the exact history Turn set" });
  if ((window.firstCursor === null) !== (window.lastCursor === null))
    context.addIssue({ code: z.ZodIssueCode.custom, message: "History window cursor boundaries must agree" });
});
export type LocalThreadHistoryMessagesWindow = z.infer<typeof LocalThreadHistoryMessagesWindowSchema>;
export const LocalThreadHistoryParamsSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  threadId: ThreadIdSchema,
  afterCursor: EventCursorSchema.nullable().optional(),
  /** Explicit bounded tail; omitted keeps the existing forward cursor behavior. */
  latest: z.boolean().optional(),
  messageLimit: z.number().int().min(1).max(100).optional(),
  messagesContinuation: LocalThreadHistoryMessagesContinuationSchema.optional(),
  /** Maximum whole Turns; the response byte budget can return fewer rows. */
  limit: z.number().int().min(1).max(100).optional(),
}).strict().refine((params) => !params.latest || params.afterCursor == null,
  "Latest history cannot be combined with an after cursor").refine((params) => !params.messagesContinuation ||
    (params.latest === undefined && params.afterCursor === undefined && params.limit === undefined),
  "User-message continuation cannot change the admission page");
export type LocalThreadHistoryParams = z.infer<typeof LocalThreadHistoryParamsSchema>;
export const LocalThreadHistoryResultSchema = z.object({
  messages: z.array(ConversationHistoryMessageSchema).max(100),
  messagesWindow: LocalThreadHistoryMessagesWindowSchema.optional(),
  messagesContinuation: LocalThreadHistoryMessagesContinuationSchema.optional(),
  admissions: z.array(TurnAdmissionSchema),
  nextCursor: EventCursorSchema.nullable(),
  /** Present on latest requests, measured by a real one-row lookbehind. */
  hasEarlier: z.boolean().optional(),
}).strict().superRefine((result, context) => {
  const window = result.messagesWindow;
  const continuation = result.messagesContinuation;
  if (!window) {
    if (result.messages.length || continuation)
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Saved user messages require their canonical window" });
    return;
  }
  if ((window.firstCursor === null) !== (result.messages.length === 0))
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Saved message rows must match their window boundaries" });
  if (continuation && (continuation.throughCursor !== window.throughCursor ||
      continuation.turnIds.length !== window.turnIds.length || continuation.turnIds.some((turnId, index) => turnId !== window.turnIds[index]) ||
      continuation.cursor !== (continuation.direction === "forward" ? window.lastCursor : window.firstCursor) ||
      !(continuation.direction === "forward" ? window.hasLater : window.hasEarlier)))
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Saved message continuation must match the exact snapshot window" });
});
export type LocalThreadHistoryResult = z.infer<typeof LocalThreadHistoryResultSchema>;
const reviewTaskKey = z.string().regex(/^[a-f0-9]{64}$/);
export const LocalReviewParamsSchema = z.object({
  workspaceId: WorkspaceIdSchema, threadId: ThreadIdSchema,
  action: z.enum(["list", "cancel", "ack", "retry", "recheck"]),
  id: reviewTaskKey.optional(),
}).strict().refine(p => (p.action === "list") === (p.id === undefined));
export type LocalReviewParams = z.infer<typeof LocalReviewParamsSchema>;
const LocalReviewsSchema = z.array(z.object({
  id: reviewTaskKey, parent: TurnIdSchema, harness: z.string(), model: z.string(),
  state: z.enum(["queued", "dispatching", "running", "completed", "failed", "cancelled", "uncertain"]),
  delivery: z.enum(["waiting", "pending", "parent", "chat"]),
  result: z.string().max(12000).optional(),
}).strict()).max(24);
export type LocalReviews = z.infer<typeof LocalReviewsSchema>;

export const LocalTurnInterruptParamsSchema = z.object({
  // These hosted-only fields are never accepted on a local command.
  sessionId: z.never().optional(),
  orchestratorBackend: z.never().optional(),
  workspaceId: WorkspaceIdSchema,
  threadId: ThreadIdSchema,
  runId: RunIdSchema,
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type LocalTurnInterruptParams = z.infer<typeof LocalTurnInterruptParamsSchema>;

export const HostedTurnScopeReserveParamsSchema = TurnScopeBootstrapRequestSchema.pick({
  runId: true,
  sessionId: true,
  clientMessageId: true,
  revisionOfTurnId: true,
}).extend({ clientMessageId: TurnScopeBootstrapRequestSchema.shape.clientMessageId.unwrap() }).strict();
const HostedTurnScopeReadParamsSchema = TurnScopeReadQuerySchema.strict();
const HostedTurnInterruptParamsSchema = InterruptTurnRequestSchema.extend({
  orchestratorBackend: z.enum(["execution-engine-v1", "cloudflare_agents"]).optional(),
}).strict();
const ArtifactReviewLatestParamsSchema = EditArtifactIdentitySchema.extend({
  runId: z.string().min(1),
  sessionId: z.string().min(1).optional(),
}).strict();
const ArtifactReviewByMessageParamsSchema = EditArtifactIdentitySchema.extend({
  runId: z.string().min(1),
  assistantMessageId: z.string().min(1),
}).strict();
const ArtifactDiffParamsSchema = EditArtifactIdentitySchema.extend({
  artifactId: z.string().uuid(),
  path: z.string().min(1),
}).strict();
const ArtifactReviewLookupResultSchema = z.object({
  source: PromptArtifactReviewSourceSchema.nullable(),
  status: z.union([z.literal(200), z.literal(204)]),
}).strict().refine(
  (result) => (result.status === 200) === (result.source !== null),
  "Artifact review lookup status must match its source",
);
export const CheckoutReadParamsSchema = z.object({
  runId: RunIdSchema,
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
  sessionId: z.string().min(1),
  path: z.string().min(1).max(4096),
}).strict();
export const InspectionParamsSchema = z.object({
  sessionId: z.string().min(1).max(256),
  runId: RunIdSchema.optional(),
  operation: CloudInspectionSchema,
}).strict();
export const CheckoutListFilesParamsSchema = CheckoutReadParamsSchema.extend({
  offset: z.number().int().min(0).optional(),
});
export const CheckoutListFilesResultSchema = z.object({
  entries: z.array(z.object({
    name: z.string().min(1),
    type: z.enum(["file", "directory"]),
  }).strict()).max(200),
  truncated: z.boolean(),
  nextOffset: z.number().int().positive().nullable(),
}).strict().refine(
  (result) => result.truncated === (result.nextOffset !== null),
  "A truncated directory page must provide its next offset",
);
export const CheckoutReadFileResultSchema = z.object({
  output: z.string(),
  isBinary: z.boolean(),
}).strict();
export type CheckoutListFilesResult = z.infer<typeof CheckoutListFilesResultSchema>;
export type CheckoutReadFileResult = z.infer<typeof CheckoutReadFileResultSchema>;

/** Grant-scoped live reads: no synthetic Turn, Run or hosted Session identity. */
export const LOCAL_WORKSPACE_PATH_MAX_BYTES = 500;
// At six JSON bytes per raw control byte this remains below the 1 MiB transport cap.
// Services reject larger files with 413/workspace_file_too_large, never partial content.
export const LOCAL_WORKSPACE_FILE_PREVIEW_MAX_BYTES = 64 * 1024;
export const LOCAL_WORKSPACE_DIRECTORY_PAGE_MAX_BYTES = 64 * 1024;
export const LOCAL_WORKSPACE_DIRECTORY_CURSOR_MAX_CHARS = 16 * 1024;
const LocalWorkspaceRelativePathSchema = z.string().min(1).max(LOCAL_WORKSPACE_PATH_MAX_BYTES).refine(
  (path) => new TextEncoder().encode(path).byteLength <= LOCAL_WORKSPACE_PATH_MAX_BYTES &&
    !path.includes("\0") && !path.includes("\\") &&
    (path === "." || path.split("/").every((part) => part !== "" && part !== "." && part !== "..")),
  "Workspace path must be relative and at most 500 UTF-8 bytes",
);
export const LocalWorkspaceListFilesParamsSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  path: LocalWorkspaceRelativePathSchema,
  cursor: z.string().min(1).max(LOCAL_WORKSPACE_DIRECTORY_CURSOR_MAX_CHARS).regex(/^[A-Za-z0-9_-]+$/).nullable().optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict();
export const LocalWorkspaceReadFileParamsSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  path: LocalWorkspaceRelativePathSchema.refine((path) => path !== ".", "Read requires a file path"),
}).strict();
export const LocalWorkspaceFileEntrySchema = z.object({
  name: LocalWorkspaceRelativePathSchema.refine((name) => name !== "." && !name.includes("/"), "Directory entry requires one name"),
  path: LocalWorkspaceRelativePathSchema,
  kind: z.enum(["file", "directory", "symlink", "other"]),
  bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  mode: z.number().int().min(0).max(0o7777),
  unavailableReason: z.literal("reserved_path").optional(),
}).strict();
export const LocalWorkspaceListFilesResultSchema = z.object({
  path: LocalWorkspaceRelativePathSchema,
  entries: z.array(LocalWorkspaceFileEntrySchema).max(200),
  truncated: z.boolean(),
  nextCursor: z.string().min(1).max(LOCAL_WORKSPACE_DIRECTORY_CURSOR_MAX_CHARS).regex(/^[A-Za-z0-9_-]+$/).nullable(),
}).strict().refine(
  (result) => result.truncated === (result.nextCursor !== null) && (!result.truncated || result.entries.length > 0),
  "A truncated directory page must include entries and its opaque next cursor",
).refine(
  (result) => result.entries.every((entry) => entry.path === (result.path === "." ? entry.name : `${result.path}/${entry.name}`)),
  "Directory entries must belong to the returned relative directory",
).refine(
  (result) => new TextEncoder().encode(JSON.stringify(result)).byteLength <= LOCAL_WORKSPACE_DIRECTORY_PAGE_MAX_BYTES,
  "Workspace directory page exceeds the native serialized byte budget",
);
export const LocalWorkspaceReadFileResultSchema = CheckoutReadFileResultSchema.refine(
  (result) => new TextEncoder().encode(result.output).byteLength <= LOCAL_WORKSPACE_FILE_PREVIEW_MAX_BYTES,
  "Workspace file exceeds the 64 KiB preview limit",
);
export type LocalWorkspaceFileEntry = z.infer<typeof LocalWorkspaceFileEntrySchema>;
export type LocalWorkspaceListFilesResult = z.infer<typeof LocalWorkspaceListFilesResultSchema>;
export type LocalWorkspaceListFilesParams = z.infer<typeof LocalWorkspaceListFilesParamsSchema>;
export type LocalWorkspaceReadFileParams = z.infer<typeof LocalWorkspaceReadFileParamsSchema>;

/** Current filename suggestions only; no content, Git object or saved-artifact identity. */
export const LOCAL_WORKSPACE_MENTION_CATALOG_MAX_BYTES = 256 * 1024;
export const LocalWorkspaceFileMentionsParamsSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  path: LocalWorkspaceRelativePathSchema,
}).strict();
export const LocalWorkspaceFileMentionsResultSchema = z.object({
  path: LocalWorkspaceRelativePathSchema,
  files: z.array(LocalWorkspaceRelativePathSchema.refine((path) => path !== ".")).max(4_000),
  truncated: z.boolean(),
  truncationReason: z.enum(["pages", "entries", "files", "bytes", "depth", "deadline"]).nullable(),
}).strict().refine(
  (result) => result.truncated === (result.truncationReason !== null) &&
    new Set(result.files).size === result.files.length &&
    result.files.every((path) => result.path === "." || path.startsWith(`${result.path}/`)) &&
    new TextEncoder().encode(JSON.stringify(result)).byteLength <= LOCAL_WORKSPACE_MENTION_CATALOG_MAX_BYTES,
  "Filename catalog must preserve its bounded relative scope and truncation receipt",
);
export type LocalWorkspaceFileMentionsParams = z.infer<typeof LocalWorkspaceFileMentionsParamsSchema>;
export type LocalWorkspaceFileMentionsResult = z.infer<typeof LocalWorkspaceFileMentionsResultSchema>;
/** Original image preview bytes are transferred in chunks beneath the existing
 * response-body cap; no filesystem path or durable data URL crosses this port. */
export const CHAT_IMAGE_CHUNK_MAX_BYTES = 256 * 1024;
const ChatImageReadRangeShape = {
  offset: z.number().int().min(0).max(5 * 1024 * 1024),
  limit: z.number().int().min(1).max(CHAT_IMAGE_CHUNK_MAX_BYTES).optional(),
};
export const ChatImageReadParamsSchema = z.union([
  z.object({
    turnId: TurnIdSchema,
    queuedItemId: z.string().uuid().optional(),
    attachmentId: ChatImageAttachmentRefSchema.shape.attachmentId,
    ...ChatImageReadRangeShape,
  }).strict(),
  z.object({
    sessionId: HostedSessionParamsSchema.shape.sessionId,
    reference: ChatImageAttachmentRefSchema,
    ...ChatImageReadRangeShape,
  }).strict(),
]);
export const ChatImageReadResultSchema = z.object({
  reference: ChatImageAttachmentRefSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  offset: z.number().int().min(0).max(5 * 1024 * 1024),
  byteLength: z.number().int().min(1).max(CHAT_IMAGE_CHUNK_MAX_BYTES),
  dataBase64: z.string().min(4).max(4 * Math.ceil(CHAT_IMAGE_CHUNK_MAX_BYTES / 3)).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u),
  nextOffset: z.number().int().positive().max(5 * 1024 * 1024).nullable(),
}).strict().refine((chunk) =>
  chunk.dataBase64.length === 4 * Math.ceil(chunk.byteLength / 3) &&
  chunk.offset + chunk.byteLength <= chunk.reference.byteSize &&
  chunk.nextOffset === (chunk.offset + chunk.byteLength < chunk.reference.byteSize ? chunk.offset + chunk.byteLength : null),
  "Image chunk must preserve its exact byte range and immutable reference",
);
export type ChatImageReadParams = z.infer<typeof ChatImageReadParamsSchema>;
export type ChatImageReadResult = z.infer<typeof ChatImageReadResultSchema>;


const LocalWorkspaceGitComparisonRefSchema = z.string().max(512).regex(/^refs\/(?:heads|remotes)\/[^\s\x00-\x1f]+$/u);
const LocalWorkspaceGitScopeSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  comparison: z.literal("branch").optional(),
  comparisonRef: LocalWorkspaceGitComparisonRefSchema.optional(),
}).strict();
export const LocalWorkspaceGitStatusParamsSchema = LocalWorkspaceGitScopeSchema.refine(
  ({ comparison, comparisonRef }) => comparisonRef === undefined || comparison === "branch",
);
export const LocalWorkspaceGitDiffParamsSchema = LocalWorkspaceGitScopeSchema.extend({
  path: LocalWorkspaceRelativePathSchema.refine((path) => path !== ".", "Git diff requires a file path"),
  staged: z.boolean().optional(),
  comparisonSnapshot: z.string().uuid().optional(),
}).strict().refine(({ comparison, comparisonRef, comparisonSnapshot }) =>
  (comparisonRef === undefined && comparisonSnapshot === undefined) || comparison === "branch",
);
export const LocalWorkspaceGitComparisonRefsParamsSchema = z.object({ workspaceId: WorkspaceIdSchema }).strict();
const LocalWorkspaceGitComparisonRefsResultSchema = z.object({
  refs: z.array(LocalWorkspaceGitComparisonRefSchema).max(4096),
  truncated: z.boolean(),
}).strict();
export type LocalWorkspaceGitStatusParams = z.infer<typeof LocalWorkspaceGitStatusParamsSchema>;
export type LocalWorkspaceGitDiffParams = z.infer<typeof LocalWorkspaceGitDiffParamsSchema>;
export type LocalWorkspaceGitComparisonRefsResult = z.infer<typeof LocalWorkspaceGitComparisonRefsResultSchema>;
export const LocalWorkspaceWorktreesParamsSchema = LocalWorkspaceGrantSchema.pick({
  workspaceId: true, grantedAt: true,
}).strict();
export const LocalWorkspaceWorktreesResultSchema = z.object({
  worktrees: z.array(LocalWorkspaceGrantSchema.pick({
    workspaceId: true, displayName: true, branch: true,
  }).strict()).max(256),
}).strict();
export type LocalWorkspaceWorktreesParams = z.infer<typeof LocalWorkspaceWorktreesParamsSchema>;
export type LocalWorkspaceWorktreesResult = z.infer<typeof LocalWorkspaceWorktreesResultSchema>;

const GitStatusParamsSchema = z.union([GitRequestContextSchema, LocalWorkspaceGitStatusParamsSchema]);
const HostedGitDiffParamsSchema = GitRequestContextSchema.extend({
  path: z.string().min(1).optional(),
  staged: z.boolean().optional(),
}).strict();
const GitDiffParamsSchema = z.union([HostedGitDiffParamsSchema, LocalWorkspaceGitDiffParamsSchema]);
const GitStageParamsSchema = GitRequestContextSchema.extend({
  files: z.array(z.string().min(1)),
  unstage: z.boolean().optional(),
}).strict();
const GitCommitParamsSchema = GitRequestContextSchema.extend({
  payload: GitCommitRequestSchema,
}).strict();
const GitBranchParamsSchema = GitRequestContextSchema.extend({
  payload: z.object({ branch: z.string().min(1) }).strict(),
}).strict();
const GitPushParamsSchema = GitRequestContextSchema.extend({
  payload: z.object({ branch: z.string().min(1), remote: z.string().min(1).optional() }).strict(),
}).strict();
const GitPullRequestParamsSchema = GitRequestContextSchema.extend({
  payload: z.object({
    owner: z.string().min(1), repo: z.string().min(1), title: z.string().min(1),
    body: z.string().optional(), base: z.string().min(1).optional(), draft: z.boolean().optional(),
  }).strict(),
}).strict();

export const AppServerMethodSchema = z.enum([
  "harness/connections/list",
  "harness/opencode-go/quota",
  "harness/setup",
  "harness/status",
  "harness/models",
  "harness/team/read",
  "harness/team/command",
  "harness/generate",
  "harness/selection/read",
  "harness/selection/select",
  "initialize",
  "session/history",
  "session/list",
  "session/create",
  "session/rename",
  "sidebar/preferences",
  "handoff/reviewed",
  "session/pin",
  "session/unpin",
  "session/archive",
  "session/unarchive",
  "session/delete",
  "session/archived",
  "session/readReceipt",
  "session/activityReview",
  "session/workspaceContext",
  "session/pullRequests",
  "turn/start",
  "turn/get",
  "thread/history",
  "turn/reserve",
  "turn/submit",
  "turn/scope",
  "turn/reviews",
  "turn/interrupt",
  "turn/steer",
  "turn/resume",
  "thread/input/enqueue",
  "thread/input/list",
  "thread/input/update",
  "thread/input/remove",
  "thread/input/steer",
  "thread/input/start",
  "thread/subagentGraph",
  "thread/subagentRequests",
  "turn/lifecycleEvents",
  "turn/subagentLifecycleEvents",
  "turn/subagentLifecycleEventChunk",
  "turn/lifecycleEventChunk",
  "turn/diff",
  "turn/approval",
  "turn/userInput",
  "turn/interruptSubagent",
  "turn/messageSubagent",
  "turn/permissions",
  "turn/compact",
  "artifact/reviewLatest",
  "artifact/reviewByMessage",
  "artifact/diff",
  "checkout/inspect",
  "checkout/listFiles",
  "checkout/readFile",
  "git/status",
  "git/comparisonRefs",
  "git/diff",
  "git/stage",
  "git/commit",
  "git/commitTurnArtifact",
  "git/readTurnArtifactCommit",
  "git/hostedSavedCommitTarget",
  "git/commitHostedSavedArtifact",
  "git/lookupHostedSavedCommit",
  "git/publishHostedWorkspaceDraft",
  "git/publishHostedSavedArtifact",
  "git/recoverHostedSavedCommit",
  "git/publishRecoveredHostedSavedArtifact",
  "git/branch",
  "git/push",
  "git/pullRequest",
  "artifact/codeContent",

  "workspace/configuration/read",
  "workspace/configuration/update",
  "workspace/list",
  "workspace/select",
  "repository/list",
  "repository/branches",
  "repository/tree",
  "repository/contents",
  "workspace/listFiles",
  "account/skills",
  "workspace/skills",
  "workspace/fileMentions",
  "media/readImage",
  "workspace/readFile",
  "workspace/current",
  "workspace/localProjects",
  "workspace/localWorktrees",
  "workspace/forgetLocalProject",
  "workspace/grant",
  "workspace/grants",
  "workspace/selectGrant",
  "workspace/revoke",
  "thread/list",
  "thread/create",
  "thread/get",
  "thread/rename",
  "thread/pin",
  "thread/unpin",
  "thread/archive",
  "thread/activityReview",
  "thread/unarchive",
  "provider/catalog",
  "provider/models",
  "provider/models/refresh",
  "provider/preferences/read",
  "provider/preferences/update",
  "provider/local-model-visibility/read",
  "provider/local-model-visibility/set",
  "provider/resolve",

  "provider/credentials/list",
  "provider/credentials/connect",
  "provider/credentials/update",
  "provider/credentials/disconnect",
  "provider/credentials/validate",

  "provider/current",
  "provider/select",
  "provider/clear",
]);

const AppServerRequestShape = {
  protocolVersion: z.literal(APP_SERVER_PROTOCOL_VERSION),
};

export const AppServerRequestSchema = z.discriminatedUnion("method", [
  z.object({ ...AppServerRequestShape, method: z.literal("harness/connections/list"), params: HarnessConnectionsListRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/opencode-go/quota"), params: HarnessOpenCodeGoQuotaRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/setup"), params: HarnessSetupRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/status"), params: HarnessStatusRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/models"), params: HarnessModelsRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/team/read"), params: z.union([
    HarnessTeamReadSchema, HarnessTeamSnapshotRequestSchema, HarnessTeamDetailRequestSchema,
  ]) }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/team/command"), params: HarnessTeamRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/generate"), params: HarnessGenerateRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/selection/read"), params: HarnessSelectionReadRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("harness/selection/select"), params: HarnessSelectRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/configuration/read"), params: HostedWorkspaceConfigurationReadRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/configuration/update"), params: HostedWorkspaceConfigurationUpdateRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/list"), params: EmptyParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/select"), params: HostedWorkspaceSelectRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("repository/list"), params: RepositoryListRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("repository/branches"), params: RepositoryBranchesRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("repository/tree"), params: RepositoryTreeRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("repository/contents"), params: RepositoryContentsRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/list"), params: z.object({ includeActivity: z.boolean().optional(), includeActivityContext: z.boolean().optional(), includeDispatch: z.boolean().optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/create"), params: HostedSessionCreateRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/rename"), params: HostedSessionRenameRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("sidebar/preferences"), params: SidebarRequest }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("handoff/reviewed"), params: ReviewedHandoffRequest }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/pin"), params: HostedSessionParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/unpin"), params: HostedSessionParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/archive"), params: HostedSessionParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/unarchive"), params: HostedSessionParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/delete"), params: HostedSessionParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/archived"), params: z.object({ includeDispatch: z.boolean().optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/readReceipt"), params: HostedSessionReadReceiptRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/activityReview"), params: HostedSessionActivityReviewRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/workspaceContext"), params: HostedSessionWorkspaceContextRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("session/pullRequests"), params: HostedSessionParamsSchema.extend({ includePublishedTurn: z.literal(true).optional() }) }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/start"), params: LocalTurnStartParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/get"), params: z.object({ turnId: TurnIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/history"), params: LocalThreadHistoryParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/reserve"), params: HostedTurnScopeReserveParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/submit"), params: ChatRequestBodySchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/scope"), params: HostedTurnScopeReadParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/reviews"), params: LocalReviewParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/interrupt"), params: z.union([HostedTurnInterruptParamsSchema, LocalTurnInterruptParamsSchema]) }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/steer"), params: SteerTurnCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/resume"), params: ResumeTurnCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/input/enqueue"), params: EnqueueThreadInputCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/input/list"), params: ListThreadInputsCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/input/update"), params: UpdateThreadInputCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/input/remove"), params: RemoveThreadInputCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/input/steer"), params: SteerQueuedThreadInputCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/input/start"), params: StartQueuedThreadInputCommandSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/subagentGraph"), params: LocalSubagentGraphParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/subagentRequests"), params: LocalSubagentRequestsParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/lifecycleEvents"), params: ReplayLifecycleEventsRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/subagentLifecycleEvents"), params: LocalSubagentLifecycleEventsParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/subagentLifecycleEventChunk"), params: LocalSubagentLifecycleEventChunkParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/lifecycleEventChunk"), params: ReadLifecycleEventChunkRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/diff"), params: GetTurnDiffRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/approval"), params: SubmitLifecycleApprovalRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/userInput"), params: SubmitUserInputResponseRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/interruptSubagent"), params: InterruptSubagentParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/messageSubagent"), params: MessageSubagentParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/permissions"), params: TurnPermissionsParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("turn/compact"), params: CompactTurnRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("artifact/reviewLatest"), params: ArtifactReviewLatestParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("artifact/reviewByMessage"), params: ArtifactReviewByMessageParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("artifact/diff"), params: ArtifactDiffParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("checkout/inspect"), params: InspectionParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("checkout/listFiles"), params: CheckoutListFilesParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("checkout/readFile"), params: CheckoutReadParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/comparisonRefs"), params: LocalWorkspaceGitComparisonRefsParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/status"), params: GitStatusParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/diff"), params: GitDiffParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/stage"), params: GitStageParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/commit"), params: GitCommitParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/commitTurnArtifact"), params: CommitTurnArtifactRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/readTurnArtifactCommit"), params: ReadTurnArtifactCommitRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/hostedSavedCommitTarget"), params: HostedSavedCommitTargetRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/commitHostedSavedArtifact"), params: HostedSavedCommitRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/lookupHostedSavedCommit"), params: HostedSavedCommitRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/publishHostedWorkspaceDraft"), params: HostedWorkspaceDraftRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/publishHostedSavedArtifact"), params: HostedSavedPublicationRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/recoverHostedSavedCommit"), params: HostedSavedCommitRecoveryRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/publishRecoveredHostedSavedArtifact"), params: HostedRecoveredSavedPublicationRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/branch"), params: GitBranchParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/push"), params: GitPushParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("git/pullRequest"), params: GitPullRequestParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("artifact/codeContent"), params: CodeArtifactContentRequestSchema }).strict(),

  z.object({ ...AppServerRequestShape, method: z.literal("session/history"), params: ConversationHistoryRequestSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("initialize"), params: z.object({ client: ClientSchema, requestedCapabilities: z.array(z.string().min(1).max(120)).max(100) }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/listFiles"), params: LocalWorkspaceListFilesParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("account/skills"), params: PersonalSkillRequest }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/skills"), params: LocalSkillsParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/fileMentions"), params: LocalWorkspaceFileMentionsParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("media/readImage"), params: ChatImageReadParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/readFile"), params: LocalWorkspaceReadFileParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/current"), params: EmptyParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/localProjects"), params: EmptyParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/localWorktrees"), params: LocalWorkspaceWorktreesParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/forgetLocalProject"), params: z.object({ workspaceId: WorkspaceIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/grant"), params: WorkspaceGrantSourceSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/grants"), params: EmptyParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/selectGrant"), params: z.object({ workspaceId: WorkspaceIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("workspace/revoke"), params: z.object({ workspaceId: WorkspaceIdSchema.optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/list"), params: EmptyParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/create"), params: ThreadCreateParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/get"), params: z.object({ threadId: ThreadIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/rename"), params: ThreadRenameParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/pin"), params: z.object({ threadId: ThreadIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/unpin"), params: z.object({ threadId: ThreadIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/archive"), params: z.object({ threadId: ThreadIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/activityReview"), params: z.object({ threadId: ThreadIdSchema, terminalTurnId: TurnIdSchema, settled: z.boolean() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("thread/unarchive"), params: z.object({ threadId: ThreadIdSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/catalog"), params: z.object({ runId: RunIdSchema.optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/models"), params: z.object({ providerId: ProviderIdSchema, runId: RunIdSchema.optional(), query: BYOKDiscoveredProviderModelsQuerySchema.strict().optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/models/refresh"), params: z.object({ providerId: BYOKProviderSlugSchema, runId: RunIdSchema.optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/preferences/read"), params: z.object({ runId: RunIdSchema.optional(), localScope: LocalProviderPreferenceScopeSchema.optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/preferences/update"), params: z.object({ runId: RunIdSchema.optional(), localScope: LocalProviderPreferenceScopeSchema.optional(), request: BYOKPreferencesUpdateRequestSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/local-model-visibility/read"), params: LocalModelVisibilityScopeParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/local-model-visibility/set"), params: LocalModelVisibilitySetParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/resolve"), params: z.object({ runId: RunIdSchema.optional(), request: BYOKResolveRequestSchema.strict() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/credentials/list"), params: z.object({ runId: RunIdSchema.optional() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/credentials/connect"), params: z.object({ runId: RunIdSchema.optional(), request: BYOKCredentialConnectRequestSchema }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/credentials/update"), params: z.object({ runId: RunIdSchema.optional(), credentialId: z.string().min(1), request: BYOKCredentialUpdateRequestSchema.strict() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/credentials/disconnect"), params: z.object({ runId: RunIdSchema.optional(), credentialId: z.string().min(1) }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/credentials/validate"), params: z.object({ runId: RunIdSchema.optional(), credentialId: z.string().min(1), request: BYOKCredentialValidateRequestSchema.strict() }).strict() }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/current"), params: EmptyParamsSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/select"), params: ProviderSelectionSchema }).strict(),
  z.object({ ...AppServerRequestShape, method: z.literal("provider/clear"), params: EmptyParamsSchema }).strict(),
]);
export type AppServerRequest = z.infer<typeof AppServerRequestSchema>;
export type AppServerMethod = z.infer<typeof AppServerMethodSchema>;

const ApprovalReceiptSchema: z.ZodType<LifecycleEvent, z.ZodTypeDef, unknown> = LifecycleEventSchema.refine(
  (event) => event.type === "approval.decided",
  "Expected a recorded approval decision",
);

const UserInputReceiptSchema: z.ZodType<LifecycleEvent, z.ZodTypeDef, unknown> = LifecycleEventSchema.refine(
  (event) => event.type === "user_input.responded",
  "Expected a recorded user input response",
);

const subagentResults = {
  "thread/subagentGraph": LocalSubagentGraphResultSchema,
  "thread/subagentRequests": LocalSubagentRequestsResultSchema,
  "turn/subagentLifecycleEvents": ReplayLifecycleEventsResponseSchema,
  "turn/subagentLifecycleEventChunk": ReadLifecycleEventChunkResponseSchema,
} as const;

const harnessResults = {
  "harness/connections/list": HarnessConnectionsListResponseSchema,
  "harness/opencode-go/quota": HarnessOpenCodeGoQuotaResponseSchema,
  "harness/setup": HarnessSetupResponseSchema,
  "harness/status": HarnessStatusResponseSchema,
  "harness/models": HarnessModelsResponseSchema,
  "harness/team/read": z.union([HarnessTeamResponseSchema, HarnessTeamSnapshotSchema, HarnessTeamDetailSchema]),
  "harness/team/command": HarnessTeamResponseSchema,
  "harness/generate": HarnessGenerateResponseSchema,
  "harness/selection/read": HarnessSelectionResponseSchema,
  "harness/selection/select": HarnessSelectionResponseSchema,
} as const;

const serverResults = {
  "workspace/configuration/read": HostedWorkspaceConfigurationSchema,
  "workspace/configuration/update": HostedWorkspaceConfigurationSchema,
  "workspace/list": HostedWorkspaceListResponseSchema,
  "workspace/select": HostedWorkspaceSelectResponseSchema,
  "repository/list": RepositoryListResponseSchema,
  "repository/branches": RepositoryBranchesResponseSchema,
  "repository/tree": RepositoryTreeResponseSchema,
  "repository/contents": RepositoryContentsResultSchema,
  "session/list": HostedSessionsResponseSchema,
  "session/create": HostedSessionResponseSchema,
  "session/rename": HostedSessionResponseSchema,
  "sidebar/preferences": SidebarResponse,
  "handoff/reviewed": ReviewedHandoffResponse,
  "session/pin": HostedSessionResponseSchema,
  "session/unpin": HostedSessionResponseSchema,
  "session/archive": HostedSessionResponseSchema,
  "session/unarchive": HostedSessionResponseSchema,
  "session/delete": z.object({ deleted: z.literal(true) }).strict(),
  "session/archived": HostedArchivedSessionsResponseSchema,
  "session/readReceipt": HostedSessionReadReceiptSchema,
  "session/activityReview": HostedSessionActivityReviewResponseSchema,
  "session/workspaceContext": HostedSessionWorkspaceContextSchema,
  "session/pullRequests": HostedSessionPullRequestsResponseSchema,
  "turn/start": z.object({ admission: TurnAdmissionSchema }).strict(),
  "turn/get": z.object({ admission: TurnAdmissionSchema }).strict(),
  "thread/history": LocalThreadHistoryResultSchema,
  "turn/reserve": TurnScopeBootstrapSchema,
  "turn/submit": HostedChatSubmissionResultSchema,
  "turn/scope": TurnScopeBootstrapSchema,
  "turn/reviews": LocalReviewsSchema,
  "turn/interrupt": InterruptTurnResponseSchema,
  "turn/steer": ThreadInputReceiptSchema,
  "turn/resume": ResumeTurnReceiptSchema,
  "thread/input/enqueue": ThreadInputReceiptSchema,
  "thread/input/list": ThreadInputQueueSnapshotSchema,
  "thread/input/update": ThreadInputReceiptSchema,
  "thread/input/remove": ThreadInputReceiptSchema,
  "thread/input/steer": ThreadInputReceiptSchema,
  "thread/input/start": ThreadInputReceiptSchema,
  "turn/lifecycleEvents": ReplayLifecycleEventsResponseSchema,
  "turn/lifecycleEventChunk": ReadLifecycleEventChunkResponseSchema,
  "turn/diff": GetTurnDiffResponseSchema,
  "turn/approval": ApprovalReceiptSchema,
  "turn/userInput": UserInputReceiptSchema,
  "turn/interruptSubagent": InterruptSubagentResultSchema,
  "turn/messageSubagent": MessageSubagentResultSchema,
  "turn/permissions": TurnPermissionsResultSchema,
  "turn/compact": CompactTurnResponseSchema,
} as const;

const workspaceResults = {
  "artifact/reviewLatest": ArtifactReviewLookupResultSchema,
  "artifact/reviewByMessage": ArtifactReviewLookupResultSchema,
  "artifact/diff": EditArtifactDiffResponseSchema,
  "checkout/inspect": CloudInspectionResultSchema,
  "checkout/listFiles": CheckoutListFilesResultSchema,
  "checkout/readFile": CheckoutReadFileResultSchema,
  "git/status": GitStatusResponseSchema,
  "git/comparisonRefs": LocalWorkspaceGitComparisonRefsResultSchema,
  "git/diff": GitDiffResponseSchema,
  "git/stage": GitMutationSuccessSchema,
  "git/commit": GitMutationSuccessSchema,
  "git/commitTurnArtifact": CommitTurnArtifactResponseSchema,
  "git/readTurnArtifactCommit": ReadTurnArtifactCommitResponseSchema,
  "git/hostedSavedCommitTarget": HostedSavedCommitTargetSchema,
  "git/commitHostedSavedArtifact": HostedSavedCommitResultSchema,
  "git/lookupHostedSavedCommit": HostedSavedCommitResultSchema,
  "git/publishHostedWorkspaceDraft": HostedSavedPublicationResultSchema,
  "git/publishHostedSavedArtifact": HostedSavedPublicationResultSchema,
  "git/recoverHostedSavedCommit": HostedSavedCommitRecoveryResultSchema,
  "git/publishRecoveredHostedSavedArtifact": HostedSavedPublicationResultSchema,
  "git/branch": GitBranchResultSchema,
  "git/push": GitPushResultSchema,
  "git/pullRequest": GitPullRequestResultSchema,
  "artifact/codeContent": CodeArtifactContentResponseSchema,

  "session/history": ConversationHistoryResponseSchema,
  initialize: AppServerInitializeResponseSchema,
  "workspace/listFiles": LocalWorkspaceListFilesResultSchema,
  "account/skills": PersonalSkillResult,
  "workspace/skills": LocalSkillsResultSchema,
  "workspace/fileMentions": LocalWorkspaceFileMentionsResultSchema,
  "media/readImage": ChatImageReadResultSchema,
  "workspace/readFile": LocalWorkspaceReadFileResultSchema,
  "workspace/current": LocalWorkspaceGrantResponseSchema,
  "workspace/localProjects": LocalWorkspaceProjectsResponseSchema,
  "workspace/localWorktrees": LocalWorkspaceWorktreesResultSchema,
  "workspace/forgetLocalProject": z.object({ forgotten: z.literal(true) }).strict(),
  "workspace/grant": LocalWorkspaceGrantResponseSchema,
  "workspace/grants": z.object({ grants: z.array(LocalWorkspaceGrantSchema) }).strict(),
  "workspace/selectGrant": LocalWorkspaceGrantResponseSchema,
  "workspace/revoke": z.object({ revoked: z.literal(true) }).strict(),
  "thread/list": z.object({ threads: z.array(ThreadSchema) }).strict(),
  "thread/create": z.object({ thread: ThreadSchema }).strict(),
  "thread/get": z.object({ thread: ThreadSchema }).strict(),
  "thread/rename": z.object({ thread: ThreadSchema }).strict(),
  "thread/pin": z.object({ thread: ThreadSchema }).strict(),
  "thread/unpin": z.object({ thread: ThreadSchema }).strict(),
  "thread/archive": z.object({ thread: ThreadSchema }).strict(),
  "thread/activityReview": z.object({ thread: ThreadSchema }).strict(),
  "thread/unarchive": z.object({ thread: ThreadSchema }).strict(),
} as const;

const providerResults = {
  "provider/catalog": z.object({ providers: ProviderRegistryEntrySchema.array() }).strict(),
  "provider/models": BYOKDiscoveredProviderModelsResponseSchema,
  "provider/models/refresh": BYOKDiscoveredProviderModelsRefreshResponseSchema,
  "provider/preferences/read": BYOKPreferenceSchema,
  "provider/preferences/update": BYOKPreferenceSchema,
  "provider/local-model-visibility/read": LocalModelVisibilitySchema,
  "provider/local-model-visibility/set": LocalModelVisibilitySchema,
  "provider/resolve": BYOKResolutionSchema,

  "provider/credentials/list": BYOKCredentialSchema.array(),
  "provider/credentials/connect": BYOKCredentialSchema,
  "provider/credentials/update": BYOKCredentialSchema,
  "provider/credentials/disconnect": z.object({ disconnected: z.literal(true) }).strict(),
  "provider/credentials/validate": BYOKCredentialValidateResponseSchema,

  "provider/current": z.object({ selection: ProviderSelectionSchema.nullable() }).strict(),
  "provider/select": z.object({ selection: ProviderSelectionSchema }).strict(),
  "provider/clear": z.object({ selection: z.null() }).strict(),
} as const;

export const AppServerResultSchemas: typeof harnessResults & typeof serverResults &
  typeof workspaceResults & typeof providerResults & typeof subagentResults = {
  ...harnessResults,
  ...serverResults,
  ...workspaceResults,
  ...providerResults,
  ...subagentResults,
};

export const AppServerSuccessResponseSchema = z.discriminatedUnion("method", [
  success("harness/connections/list", AppServerResultSchemas["harness/connections/list"]),
  success("harness/opencode-go/quota", AppServerResultSchemas["harness/opencode-go/quota"]),
  success("harness/setup", AppServerResultSchemas["harness/setup"]),
  success("harness/status", AppServerResultSchemas["harness/status"]),
  success("harness/models", AppServerResultSchemas["harness/models"]),
  success("harness/team/read", AppServerResultSchemas["harness/team/read"]),
  success("harness/team/command", AppServerResultSchemas["harness/team/command"]),
  success("harness/generate", AppServerResultSchemas["harness/generate"]),
  success("harness/selection/read", AppServerResultSchemas["harness/selection/read"]),
  success("harness/selection/select", AppServerResultSchemas["harness/selection/select"]),
  success("workspace/configuration/read", AppServerResultSchemas["workspace/configuration/read"]),
  success("workspace/configuration/update", AppServerResultSchemas["workspace/configuration/update"]),
  success("workspace/list", AppServerResultSchemas["workspace/list"]),
  success("workspace/select", AppServerResultSchemas["workspace/select"]),
  success("repository/list", AppServerResultSchemas["repository/list"]),
  success("repository/branches", AppServerResultSchemas["repository/branches"]),
  success("repository/tree", AppServerResultSchemas["repository/tree"]),
  success("repository/contents", AppServerResultSchemas["repository/contents"]),
  success("session/list", AppServerResultSchemas["session/list"]),
  success("session/create", AppServerResultSchemas["session/create"]),
  success("session/rename", AppServerResultSchemas["session/rename"]),
  success("sidebar/preferences", AppServerResultSchemas["sidebar/preferences"]),
  success("handoff/reviewed", AppServerResultSchemas["handoff/reviewed"]),
  success("session/pin", AppServerResultSchemas["session/pin"]),
  success("session/unpin", AppServerResultSchemas["session/unpin"]),
  success("session/archive", AppServerResultSchemas["session/archive"]),
  success("session/unarchive", AppServerResultSchemas["session/unarchive"]),
  success("session/delete", AppServerResultSchemas["session/delete"]),
  success("session/archived", AppServerResultSchemas["session/archived"]),
  success("session/readReceipt", AppServerResultSchemas["session/readReceipt"]),
  success("session/activityReview", AppServerResultSchemas["session/activityReview"]),
  success("session/workspaceContext", AppServerResultSchemas["session/workspaceContext"]),
  success("session/pullRequests", AppServerResultSchemas["session/pullRequests"]),
  success("turn/start", AppServerResultSchemas["turn/start"]),
  success("turn/get", AppServerResultSchemas["turn/get"]),
  success("thread/history", AppServerResultSchemas["thread/history"]),
  success("turn/reserve", AppServerResultSchemas["turn/reserve"]),
  success("turn/submit", AppServerResultSchemas["turn/submit"]),
  success("turn/scope", AppServerResultSchemas["turn/scope"]),
  success("turn/reviews", AppServerResultSchemas["turn/reviews"]),
  success("turn/interrupt", AppServerResultSchemas["turn/interrupt"]),
  success("turn/steer", AppServerResultSchemas["turn/steer"]),
  success("turn/resume", AppServerResultSchemas["turn/resume"]),
  success("thread/input/enqueue", AppServerResultSchemas["thread/input/enqueue"]),
  success("thread/input/list", AppServerResultSchemas["thread/input/list"]),
  success("thread/input/update", AppServerResultSchemas["thread/input/update"]),
  success("thread/input/remove", AppServerResultSchemas["thread/input/remove"]),
  success("thread/input/steer", AppServerResultSchemas["thread/input/steer"]),
  success("thread/input/start", AppServerResultSchemas["thread/input/start"]),
  success("thread/subagentGraph", AppServerResultSchemas["thread/subagentGraph"]),
  success("thread/subagentRequests", AppServerResultSchemas["thread/subagentRequests"]),
  success("turn/lifecycleEvents", AppServerResultSchemas["turn/lifecycleEvents"]),
  success("turn/subagentLifecycleEvents", AppServerResultSchemas["turn/subagentLifecycleEvents"]),
  success("turn/subagentLifecycleEventChunk", AppServerResultSchemas["turn/subagentLifecycleEventChunk"]),
  success("turn/lifecycleEventChunk", AppServerResultSchemas["turn/lifecycleEventChunk"]),
  success("turn/diff", AppServerResultSchemas["turn/diff"]),
  success("turn/approval", AppServerResultSchemas["turn/approval"]),
  success("turn/userInput", AppServerResultSchemas["turn/userInput"]),
  success("turn/interruptSubagent", AppServerResultSchemas["turn/interruptSubagent"]),
  success("turn/messageSubagent", AppServerResultSchemas["turn/messageSubagent"]),
  success("turn/permissions", AppServerResultSchemas["turn/permissions"]),
  success("turn/compact", AppServerResultSchemas["turn/compact"]),
  success("artifact/reviewLatest", AppServerResultSchemas["artifact/reviewLatest"]),
  success("artifact/reviewByMessage", AppServerResultSchemas["artifact/reviewByMessage"]),
  success("artifact/diff", AppServerResultSchemas["artifact/diff"]),
  success("checkout/inspect", AppServerResultSchemas["checkout/inspect"]),
  success("checkout/listFiles", AppServerResultSchemas["checkout/listFiles"]),
  success("checkout/readFile", AppServerResultSchemas["checkout/readFile"]),
  success("git/status", AppServerResultSchemas["git/status"]),
  success("git/comparisonRefs", AppServerResultSchemas["git/comparisonRefs"]),
  success("git/diff", AppServerResultSchemas["git/diff"]),
  success("git/stage", AppServerResultSchemas["git/stage"]),
  success("git/commit", AppServerResultSchemas["git/commit"]),
  success("git/commitTurnArtifact", AppServerResultSchemas["git/commitTurnArtifact"]),
  success("git/readTurnArtifactCommit", AppServerResultSchemas["git/readTurnArtifactCommit"]),
  success("git/hostedSavedCommitTarget", AppServerResultSchemas["git/hostedSavedCommitTarget"]),
  success("git/commitHostedSavedArtifact", AppServerResultSchemas["git/commitHostedSavedArtifact"]),
  success("git/lookupHostedSavedCommit", AppServerResultSchemas["git/lookupHostedSavedCommit"]),
  success("git/publishHostedWorkspaceDraft", AppServerResultSchemas["git/publishHostedWorkspaceDraft"]),
  success("git/publishHostedSavedArtifact", AppServerResultSchemas["git/publishHostedSavedArtifact"]),
  success("git/recoverHostedSavedCommit", AppServerResultSchemas["git/recoverHostedSavedCommit"]),
  success("git/publishRecoveredHostedSavedArtifact", AppServerResultSchemas["git/publishRecoveredHostedSavedArtifact"]),
  success("git/branch", AppServerResultSchemas["git/branch"]),
  success("git/push", AppServerResultSchemas["git/push"]),
  success("git/pullRequest", AppServerResultSchemas["git/pullRequest"]),
  success("artifact/codeContent", AppServerResultSchemas["artifact/codeContent"]),

  success("session/history", AppServerResultSchemas["session/history"]),
  success("initialize", AppServerResultSchemas.initialize),
  success("workspace/listFiles", AppServerResultSchemas["workspace/listFiles"]),
  success("account/skills", AppServerResultSchemas["account/skills"]),
  success("workspace/skills", AppServerResultSchemas["workspace/skills"]),
  success("workspace/fileMentions", AppServerResultSchemas["workspace/fileMentions"]),
  success("media/readImage", AppServerResultSchemas["media/readImage"]),
  success("workspace/readFile", AppServerResultSchemas["workspace/readFile"]),
  success("workspace/current", AppServerResultSchemas["workspace/current"]),
  success("workspace/localProjects", AppServerResultSchemas["workspace/localProjects"]),
  success("workspace/localWorktrees", AppServerResultSchemas["workspace/localWorktrees"]),
  success("workspace/forgetLocalProject", AppServerResultSchemas["workspace/forgetLocalProject"]),
  success("workspace/grant", AppServerResultSchemas["workspace/grant"]),
  success("workspace/grants", AppServerResultSchemas["workspace/grants"]),
  success("workspace/selectGrant", AppServerResultSchemas["workspace/selectGrant"]),
  success("workspace/revoke", AppServerResultSchemas["workspace/revoke"]),
  success("thread/list", AppServerResultSchemas["thread/list"]),
  success("thread/create", AppServerResultSchemas["thread/create"]),
  success("thread/get", AppServerResultSchemas["thread/get"]),
  success("thread/rename", AppServerResultSchemas["thread/rename"]),
  success("thread/pin", AppServerResultSchemas["thread/pin"]),
  success("thread/unpin", AppServerResultSchemas["thread/unpin"]),
  success("thread/archive", AppServerResultSchemas["thread/archive"]),
  success("thread/activityReview", AppServerResultSchemas["thread/activityReview"]),
  success("thread/unarchive", AppServerResultSchemas["thread/unarchive"]),
  success("provider/catalog", AppServerResultSchemas["provider/catalog"]),
  success("provider/models", AppServerResultSchemas["provider/models"]),
  success("provider/models/refresh", AppServerResultSchemas["provider/models/refresh"]),
  success("provider/preferences/read", AppServerResultSchemas["provider/preferences/read"]),
  success("provider/preferences/update", AppServerResultSchemas["provider/preferences/update"]),
  success("provider/local-model-visibility/read", AppServerResultSchemas["provider/local-model-visibility/read"]),
  success("provider/local-model-visibility/set", AppServerResultSchemas["provider/local-model-visibility/set"]),
  success("provider/resolve", AppServerResultSchemas["provider/resolve"]),

  success("provider/credentials/list", AppServerResultSchemas["provider/credentials/list"]),
  success("provider/credentials/connect", AppServerResultSchemas["provider/credentials/connect"]),
  success("provider/credentials/update", AppServerResultSchemas["provider/credentials/update"]),
  success("provider/credentials/disconnect", AppServerResultSchemas["provider/credentials/disconnect"]),
  success("provider/credentials/validate", AppServerResultSchemas["provider/credentials/validate"]),

  success("provider/current", AppServerResultSchemas["provider/current"]),
  success("provider/select", AppServerResultSchemas["provider/select"]),
  success("provider/clear", AppServerResultSchemas["provider/clear"]),
]);

export const AppServerFailureResponseSchema = z
  .object({
    protocolVersion: z.literal(APP_SERVER_PROTOCOL_VERSION),
    method: AppServerMethodSchema,
    ok: z.literal(false),
    error: z.union([AppServerErrorSchema, AppServerProviderErrorSchema]),
  })
  .strict();

export const AppServerResponseSchema: z.ZodUnion<[
  typeof AppServerSuccessResponseSchema,
  typeof AppServerFailureResponseSchema,
]> = z.union([
  AppServerSuccessResponseSchema,
  AppServerFailureResponseSchema,
]);
export type AppServerResponse = z.infer<typeof AppServerResponseSchema>;
export type AppServerSuccessResponse = z.infer<
  typeof AppServerSuccessResponseSchema
>;
export type AppServerFailureResponse = z.infer<
  typeof AppServerFailureResponseSchema
>;

type SuccessResponseSchema<Method extends AppServerMethod> = z.ZodObject<{
  protocolVersion: z.ZodLiteral<typeof APP_SERVER_PROTOCOL_VERSION>;
  method: z.ZodLiteral<Method>;
  ok: z.ZodLiteral<true>;
  result: (typeof AppServerResultSchemas)[Method];
}, "strict">;

function success<const Method extends AppServerMethod>(
  method: Method,
  result: (typeof AppServerResultSchemas)[Method],
): SuccessResponseSchema<Method> {
  return z
    .object({
      protocolVersion: z.literal(APP_SERVER_PROTOCOL_VERSION),
      method: z.literal(method),
      ok: z.literal(true),
      result,
    })
    .strict();
}
