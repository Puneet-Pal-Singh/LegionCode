import { z } from "zod";

import { ProtocolTimestampSchema } from "./common.js";
import { ThreadSchema } from "./conversation.js";
import { WorkspaceIdSchema } from "./ids.js";

export const LocalWorkspaceReadinessSchema = z.enum([
  "ready",
  "missing",
  "invalid",
]);
export type LocalWorkspaceReadiness = z.infer<
  typeof LocalWorkspaceReadinessSchema
>;

export const LocalWorkspaceCapabilitySchema = z.enum(["filesystem", "git"]);
export type LocalWorkspaceCapability = z.infer<
  typeof LocalWorkspaceCapabilitySchema
>;

export const LocalWorkspaceGrantSchema = z
  .object({
    workspaceId: WorkspaceIdSchema,
    displayName: z.string().min(1).max(255),
    repositoryIdentity: z.string().min(1).max(2_048).nullable(),
    /** Navigation hint from an explicit GitHub origin. Never authorizes checkout or publication. */
    githubRepository: z.string().regex(
      /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i,
    ).nullable().optional(),
    branch: z.string().min(1).max(240).nullable(),
    readiness: LocalWorkspaceReadinessSchema,
    capabilities: z.array(LocalWorkspaceCapabilitySchema).max(10),
    reason: z.string().min(1).max(500).nullable(),
    grantedAt: ProtocolTimestampSchema,
  })
  .strict();
export type LocalWorkspaceGrant = z.infer<typeof LocalWorkspaceGrantSchema>;

export const LocalWorkspaceGrantPathSchema = z
  .string()
  .min(1)
  .max(4_096);

export const GrantLocalWorkspaceRequestSchema = z
  .object({
    path: LocalWorkspaceGrantPathSchema,
    expectedRepository: LocalWorkspaceGrantSchema.shape.githubRepository.unwrap().unwrap().optional(),
  })
  .strict();
export type GrantLocalWorkspaceRequest = z.infer<
  typeof GrantLocalWorkspaceRequestSchema
>;

export const LocalWorkspaceGrantResponseSchema = z
  .object({
    grant: LocalWorkspaceGrantSchema.nullable(),
  })
  .strict();
export type LocalWorkspaceGrantResponse = z.infer<
  typeof LocalWorkspaceGrantResponseSchema
>;

// Git's normalized identity does not retain the remote scheme. Navigation
// therefore omits it; even a qualified host can originate from a file URI.
/** Navigation metadata only; none of these records grants filesystem access. */
export const LocalWorkspaceProjectSchema = z.discriminatedUnion("association", [
  z.object({
    association: z.literal("known"),
    workspaceId: WorkspaceIdSchema,
    displayName: LocalWorkspaceGrantSchema.shape.displayName,
    repositoryIdentity: z.null(),
    githubRepository: LocalWorkspaceGrantSchema.shape.githubRepository,
    lastOpenedAt: ProtocolTimestampSchema,
  }).strict(),
  z.object({
    association: z.literal("unlinked"),
    workspaceId: WorkspaceIdSchema,
    displayName: z.null(),
    repositoryIdentity: z.null(),
    lastOpenedAt: z.null(),
  }).strict(),
]);
export type LocalWorkspaceProject = z.infer<typeof LocalWorkspaceProjectSchema>;

/** Local navigation is separate from hosted workspace selection and live grants. */
export const LocalWorkspaceProjectsResponseSchema = z.object({
  projects: z.array(LocalWorkspaceProjectSchema),
  threads: z.array(ThreadSchema),
  selectedWorkspaceId: WorkspaceIdSchema.nullable(),
}).strict();
export type LocalWorkspaceProjectsResponse = z.infer<typeof LocalWorkspaceProjectsResponseSchema>;
