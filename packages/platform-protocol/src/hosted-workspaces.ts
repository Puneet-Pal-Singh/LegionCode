import { cloudEnvironmentLimits, CloudAccessSchema, CloudSecretWriteSchema } from "./cloud-access.js";
import { z } from "zod";

// Persisted hosted repository/workspace records are distinct from local grants.
export const HostedWorkspaceSelectRequestSchema = z.object({
  repository: z.object({ owner: z.string().min(1), name: z.string().min(1) }).strict(),
  selectedBranch: z.string().min(1),
}).strict();
export const HostedWorkspaceRepositorySchema = z.object({
  id: z.string(), provider: z.string(), owner: z.string(), name: z.string(),
  fullName: z.string(), repoUrl: z.string(), defaultBranch: z.string(),
  providerRepoId: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(),
}).strict();
export const HostedWorkspaceRecordSchema = z.object({
  id: z.string(), userId: z.string(), repoId: z.string(), name: z.string(),
  defaultBranch: z.string(), lastSelectedBranch: z.string(),
  status: z.enum(["active", "archived"]), createdAt: z.string(),
  updatedAt: z.string(), lastOpenedAt: z.string(),
}).strict();
export const HostedWorkspaceSelectionSchema = z.object({
  workspaceId: z.string(), repoId: z.string(), selectedBranch: z.string(),
  repository: HostedWorkspaceRepositorySchema, workspaceName: z.string(), updatedAt: z.string(),
}).strict();
export const HostedWorkspaceListItemSchema = z.object({
  repository: HostedWorkspaceRepositorySchema, workspace: HostedWorkspaceRecordSchema,
  selected: z.boolean(),
}).strict();
export const HostedWorkspaceListResponseSchema = z.object({
  workspaces: z.array(HostedWorkspaceListItemSchema), selection: HostedWorkspaceSelectionSchema.nullable(),
}).strict();
export const HostedWorkspaceSelectResponseSchema = z.object({ selection: HostedWorkspaceSelectionSchema }).strict();
export type HostedWorkspaceSelectRequest = z.infer<typeof HostedWorkspaceSelectRequestSchema>;
export type HostedWorkspaceRepository = z.infer<typeof HostedWorkspaceRepositorySchema>;
export type HostedWorkspaceRecord = z.infer<typeof HostedWorkspaceRecordSchema>;
export type HostedWorkspaceSelection = z.infer<typeof HostedWorkspaceSelectionSchema>;
export type HostedWorkspaceListItem = z.infer<typeof HostedWorkspaceListItemSchema>;
export type HostedWorkspaceListResponse = z.infer<typeof HostedWorkspaceListResponseSchema>;

const repositoryPart = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_.-]+$/).refine(
  (part) => part !== "." && part !== "..",
);
export const CloudEnvironmentDefinitionSchema = z.object({
  access: CloudAccessSchema.optional(),
  description: z.string().max(cloudEnvironmentLimits.description).optional(),
  name: z.string().trim().min(1).max(cloudEnvironmentLimits.name).regex(/^[^\r\n]+$/),
  repositories: z.array(z.object({
    id: z.string().regex(/^[1-9][0-9]{0,19}$/),
    owner: repositoryPart,
    name: repositoryPart,
  }).strict()).min(1).max(cloudEnvironmentLimits.repositories).refine(
    (repos) => new Set(repos.map((repo) => repo.id)).size === repos.length,
  ),
  installScript: z.string().max(cloudEnvironmentLimits.installScript),
  startInstructions: z.string().max(cloudEnvironmentLimits.startInstructions),
}).strict();
const revision = z.string().uuid().nullable();
const environmentId = z.string().uuid();
const commit = z.string().regex(/^[0-9a-f]{40}$/);
export const CloudFilesystemSnapshotSchema = z.object({
  version: z.literal(1),
  id: z.string().uuid(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive().safe(),
  preparedAt: z.string().datetime(),
  access: CloudAccessSchema.optional(),
  startInstructions: z.string().max(cloudEnvironmentLimits.startInstructions).optional(),
  repositories: z.array(z.object({
    id: z.string().regex(/^[1-9][0-9]{0,19}$/),
    owner: repositoryPart,
    name: repositoryPart,
    commit, tree: commit,
  }).strict()).min(1).max(cloudEnvironmentLimits.repositories),
}).strict();
export type CloudFilesystemSnapshot = z.infer<typeof CloudFilesystemSnapshotSchema>;
export const CloudEnvironmentCatalogSchema = z.object({
  revision,
  defaults: z.record(z.string().regex(/^[1-9][0-9]{0,19}$/), environmentId).optional(),
  environments: z.array(z.object({
    id: environmentId,
    draft: CloudEnvironmentDefinitionSchema,
    prepared: CloudFilesystemSnapshotSchema.optional(),
    published: CloudEnvironmentDefinitionSchema.optional(),
    snapshot: CloudFilesystemSnapshotSchema.optional(),
  }).strict()).max(cloudEnvironmentLimits.environments),
}).strict();
const CloudEnvironmentChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), revision, id: environmentId.optional(), draft: CloudEnvironmentDefinitionSchema, secretWrites: z.array(CloudSecretWriteSchema).max(16).optional() }).strict(),
  z.object({ action: z.literal("apply"), revision, id: environmentId, sessionId: z.string().min(1).max(200), snapshotId: environmentId }).strict(),
  z.object({ action: z.literal("setup"), revision, id: environmentId, sessionId: z.string().uuid(), automatic: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal("build"), revision, id: environmentId, expectedRevisions: z.array(commit).min(1).max(cloudEnvironmentLimits.repositories).optional(),
    verifiedStartInstructions: CloudEnvironmentDefinitionSchema.shape.startInstructions.optional() }).strict(),
  z.object({ action: z.literal("publish"), revision, id: environmentId }).strict(),
  z.object({ action: z.literal("select"), revision, id: environmentId.nullable() }).strict(),
  z.object({ action: z.literal("delete"), revision, id: environmentId }).strict(),
]);
export type CloudEnvironmentDefinition = z.infer<typeof CloudEnvironmentDefinitionSchema>;
export type CloudEnvironmentCatalog = z.infer<typeof CloudEnvironmentCatalogSchema>;
export type CloudEnvironmentChange = z.infer<typeof CloudEnvironmentChangeSchema>;

// Saved primary-repository configuration; deliberately contains no machine state.
export const HostedWorkspaceConfigurationReadRequestSchema = z
  .object({
    workspaceId: z.string().min(1).max(200),
    includeEnvironments: z.boolean().optional(),
    includeDraftSupport: z.literal(true).optional(),
    checkRepositoryAccess: z.literal(true).optional(),
    includeWorkspaceChecks: z.literal(true).optional(),
  })
  .strict();
const WorkspaceNameSchema = z.string().trim().min(1).max(200);
const WorkspaceBranchSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (branch) =>
      !branch.startsWith("-") &&
      !branch.startsWith("/") &&
      !branch.endsWith("/") &&
      !branch.endsWith(".") &&
      !branch.includes("..") &&
      !branch.includes("@{") &&
      !Array.from(branch).some((character) =>
        character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127 || "~^:?*[\\".includes(character),
      ) &&
      branch
        .split("/")
        .every(
          (part) =>
            part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"),
        ),
    "Invalid branch name",
  );
// This is a selection, never checkout authority. Brain verifies every repository
// and resolves the actual commit before persisting a new hosted conversation.
const CheckoutAuthority = z.enum(["workspace", "signed"]);
export const CloudDestinationSchema = z.object({
  authority: CheckoutAuthority.optional(),
  repositoryId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  branch: WorkspaceBranchSchema,
  revision: z.string().uuid().nullable(),
  environmentId: z.string().uuid().nullable(),
  snapshotId: z.string().uuid().nullable(),
}).strict().refine(value => (value.environmentId === null) === (value.snapshotId === null),
  "A published environment requires its exact snapshot");

export const HostedWorkspaceConfigurationUpdateRequestSchema = z
  .object({
    workspaceId: z.string().min(1).max(200),
    expectedVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    patch: z
      .object({
        name: WorkspaceNameSchema.optional(),
        environmentChange: CloudEnvironmentChangeSchema.optional(),
        pin: z.object({ sessionId: z.string().uuid(), destination: CloudDestinationSchema }).strict().optional(),
        selectedBranch: WorkspaceBranchSchema.optional(),
      })
      .strict()
      .refine(
        (patch) =>
          [patch.pin, patch.environmentChange, patch.name !== undefined || patch.selectedBranch !== undefined].filter(Boolean).length === 1,
        "Provide a configuration change",
      ),
  })
  .strict();
export const HostedWorkspaceConfigurationSchema = z
  .object({
    workspaceId: z.string().min(1),
    repository: HostedWorkspaceRepositorySchema,
    catalog: CloudEnvironmentCatalogSchema.optional(),
    checkoutAuthority: CheckoutAuthority.nullable().optional(),
    workspaceChecks: z.boolean().optional(),
    // An on-demand read probe only. Never grants checkout or publication.
    repositoryAccess: z.enum(["readable", "missing_grant", "denied", "changed", "unavailable"]).optional(),
    workspaceDraftsAvailable: z.boolean().optional(),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    name: z.string(),
    selectedBranch: z.string(),
  })
  .strict();
export type HostedWorkspaceConfigurationReadRequest = z.infer<
  typeof HostedWorkspaceConfigurationReadRequestSchema
>;
export type HostedWorkspaceConfigurationUpdateRequest = z.infer<
  typeof HostedWorkspaceConfigurationUpdateRequestSchema
>;
export type HostedWorkspaceConfiguration = z.infer<
  typeof HostedWorkspaceConfigurationSchema
>;
