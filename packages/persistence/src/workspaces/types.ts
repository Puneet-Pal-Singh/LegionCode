export const WORKSPACE_STATUSES = ["active", "archived"] as const;

export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];

export interface RepositoryRecord {
  id: string;
  provider: string;
  owner: string;
  name: string;
  fullName: string;
  repoUrl: string;
  defaultBranch: string;
  providerRepoId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceRecord {
  id: string;
  userId: string;
  repoId: string;
  name: string;
  defaultBranch: string;
  lastSelectedBranch: string;
  status: WorkspaceStatus;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string;
}

export interface WorkspaceSelectionRecord {
  userId: string;
  selectedWorkspaceId: string;
  selectedRepoId: string;
  selectedBranch: string;
  updatedAt: string;
}

export interface UpsertRepositoryInput {
  provider: string;
  owner: string;
  name: string;
  fullName: string;
  repoUrl: string;
  defaultBranch: string;
  providerRepoId?: string | null;
  now: string;
}

export interface SelectWorkspaceInput {
  userId: string;
  repository: UpsertRepositoryInput;
  workspaceName?: string;
  selectedBranch: string;
  now: string;
}

export interface WorkspaceBootstrapRecord {
  repository: RepositoryRecord;
  workspace: WorkspaceRecord;
  selection: WorkspaceSelectionRecord;
}

export interface WorkspaceListItem {
  repository: RepositoryRecord;
  workspace: WorkspaceRecord;
  selected: boolean;
}

/** Configuration of an existing primary-repository workspace; not execution readiness. */
export interface WorkspaceConfigurationRecord {
  repository: RepositoryRecord;
  workspace: WorkspaceRecord;
  version: number;
}

/** Canonical namespace identity cannot be rebound by selection or settings writes. */
export class RepositoryIdentityConflictError extends Error {
  constructor() {
    super(
      "Repository identity conflict; reviewed identity recovery is required",
    );
    this.name = "RepositoryIdentityConflictError";
  }
}

export interface UpdateWorkspaceConfigurationInput {
  userId: string;
  workspaceId: string;
  expectedVersion: number;
  /** Private binding captured from an owned saved record, never public input. */
  expectedRepository: { id: string; providerRepoId: string };
  patch: { name?: string; selectedBranch?: string };
  now: string;
}

export type WorkspaceConfigurationUpdateResult =
  | { status: "updated"; configuration: WorkspaceConfigurationRecord }
  | { status: "conflict" }
  | { status: "not_found" };

export interface WorkspaceRepository {
  findWorkspaceConfiguration(
    userId: string,
    workspaceId: string,
  ): Promise<WorkspaceConfigurationRecord | null>;
  updateWorkspaceConfiguration(
    input: UpdateWorkspaceConfigurationInput,
  ): Promise<WorkspaceConfigurationUpdateResult>;
  selectWorkspace(
    input: SelectWorkspaceInput,
  ): Promise<WorkspaceBootstrapRecord>;
  findWorkspaceSelection(
    userId: string,
  ): Promise<WorkspaceBootstrapRecord | null>;
  listWorkspaces(userId: string, workspaceId?: string): Promise<WorkspaceListItem[]>;
}

export function buildWorkspaceStatusSqlList(): string {
  return WORKSPACE_STATUSES.map((status) => `'${status}'`).join(", ");
}
