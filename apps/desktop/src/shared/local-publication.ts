import { ArtifactIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { DesktopGitHubPullRequestUrlSchema } from "./desktop-api";
import { HostedRequestScopeSchema } from "./hosted-request";

const operationId = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const repository = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}(?![\s\S])/u);
const scope = HostedRequestScopeSchema.pick({ target: true, accountId: true, generation: true });
export type DesktopLocalPublicationScope = z.infer<typeof scope>;
const reviewedCommit = { turnId: TurnIdSchema, artifactId: ArtifactIdSchema, commitSha: objectId };
const preflightRejection = z.object({
  status: z.literal("preflight-rejected"),
  reason: z.enum(["repository-unavailable", "base-unavailable", "base-mismatch"]),
}).strict();
export type DesktopLocalPublicationPreflightRejection = z.infer<typeof preflightRejection>;

/** Commands handled in Desktop Main before the ordinary loopback transport. */
export const DesktopLocalPublicationCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("local-publication-status"), scope }).strict(),
  z.object({
    type: z.literal("publish-reviewed-commit"),
    scope,
    ...reviewedCommit,
    repository,
    baseBranch: z.string().min(1).max(240),
    title: z.string().min(1).max(256).regex(/^[^\0\r\n]+$/u),
    body: z.string().max(32_768).refine((value) => !value.includes("\0")),
  }).strict(),
  z.object({ type: z.literal("read-reviewed-publication"), scope, ...reviewedCommit }).strict(),
  z.object({ type: z.literal("reconcile-local-publication"), scope, operationId }).strict(),
]);

export type DesktopLocalPublicationCommand = z.infer<typeof DesktopLocalPublicationCommandSchema>;

export const DesktopLocalPublicationReplySchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("available") }).strict(),
  z.object({
    status: z.literal("published"),
    number: z.number().int().positive().safe(),
    url: DesktopGitHubPullRequestUrlSchema,
    commitSha: objectId,
  }).strict(),
  z.object({ status: z.literal("pushed"), operationId }).strict(),
  z.object({ status: z.literal("indeterminate"), operationId }).strict(),
  z.object({ status: z.literal("cancelled") }).strict(),
  preflightRejection,
  z.object({ status: z.literal("no-recorded-publication") }).strict(),
  z.object({ status: z.literal("unavailable") }).strict(),
  z.object({ status: z.literal("collision") }).strict(),
]);
