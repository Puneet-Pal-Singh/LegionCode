import { isTeamTool, teamTools, type TeamInputs } from "./HostedTeamTools.js";
import { pullRequestCapabilities, pullRequestSchemas, pullRequestTools, type PullRequestInputs } from "./PullRequestTools.js";
import { discoveryDefinition, type DiscoveryInput } from "./ToolDiscovery.js";
import { mcpCallDefinition, type McpCall } from "./McpCallTool.js";
import { webSearchDefinition, type WebSearchInput } from "./WebSearchTool.js";
import {
  RUN_EXECUTABLE_TOOL_INPUT_SCHEMA,
  RUN_EXECUTABLE_TOOL_DEFINITION,
} from "./RunExecutableTool.js";
export {
  RUN_EXECUTABLE_TOOL_INPUT_SCHEMA,
  type RunExecutableToolInput,
} from "./RunExecutableTool.js";
import { readPreExecutionRejection } from "./PreExecutionRejection.js";
import { LocalSubagentAssignmentSchema as SPAWN_INPUT } from "@repo/platform-protocol";
import type { CoreTool } from "ai";
import { isModelFacingCodingTool } from "./ModelFacingCodingTools.js";
import { z } from "zod";

const PermissionRiskLevelSchema = z.enum(["low", "medium", "high", "critical"]);
type PermissionRiskLevel = z.infer<typeof PermissionRiskLevelSchema>;

const PolicyDomainSchema = z.enum([
  "command",
  "path",
  "network",
  "git",
  "package_manager",
  "secret",
  "external_service",
  "tool",
]);
type PolicyDomain = z.infer<typeof PolicyDomainSchema>;

export const MAX_TOOL_PATH_LENGTH = 500;
export const MAX_TOOL_COMMAND_LENGTH = 500;
export const MAX_TOOL_PATTERN_LENGTH = 200;
export const MAX_TOOL_WRITE_CONTENT_LENGTH = 200_000;
export const MAX_TOOL_SEARCH_RESULTS = 200;
export const MAX_TOOL_READ_LINES = 1_000;

export type ToolSandboxClass =
  | "read"
  | "write"
  | "shell"
  | "network"
  | "git"
  | "approval";

export interface ToolPermissionPolicy {
  mode: "allow" | "approval_required" | "deny";
  scope: "workspace" | "remote" | "repository" | "host_user";
}

export interface ToolTokenPolicy {
  maxOutputBytes: number;
  maxLineBytes?: number;
  maxResults?: number;
  continuationHint?: string;
}

export type ToolOutputRenderer =
  | "text"
  | "json"
  | "diff"
  | "shell"
  | "git"
  | "github";

export const ToolBackendCapabilitySchema = z.enum([
  "filesystem_read",
  "filesystem_write",
  "web_search",
  "single_executable_nofork",
  "mcp",
  "tool_discovery",
  "hosted_team",
  "shell",
  "git",
  "network",
  "github",
  "github_cli",
  "formatter",
  "approval",
]);
export type ToolBackendCapability = z.infer<typeof ToolBackendCapabilitySchema>;

export const ToolParallelismSchema = z.enum([
  "parallel_safe",
  "exclusive_tool_selection",
  "exclusive_workspace_write",
  "exclusive_git_mutation",
  "serial_remote_mutation",
]);
export type ToolParallelism = z.infer<typeof ToolParallelismSchema>;

export const ToolRendererHintSchema = z.enum([
  "text",
  "json",
  "diff",
  "shell",
  "git",
  "github",
]);
export type ToolRendererHint = z.infer<typeof ToolRendererHintSchema>;

export const TOOL_EVIDENCE_KINDS = [
  "file_read",
  "file_search",
  "file_edit",
  "git_diff",
  "git_status",
  "command_run",
] as const;
export type ToolEvidenceKind = (typeof TOOL_EVIDENCE_KINDS)[number];

export const ToolModelCapabilitySchema = z.enum(["patch_application"]);
export type ToolModelCapability = z.infer<typeof ToolModelCapabilitySchema>;

export const ToolPermissionMetadataSchema = z
  .object({
    domain: PolicyDomainSchema,
    subject: z.string().min(1),
    action: z.string().min(1).optional(),
    riskLevel: PermissionRiskLevelSchema,
  })
  .strict();
export interface ToolPermissionMetadata extends z.infer<
  typeof ToolPermissionMetadataSchema
> {}

export interface ToolArtifact {
  title: string;
  kind: "file" | "diff" | "log";
  path?: string;
  content?: string;
}

export interface ToolDiagnostic {
  severity: "info" | "warning" | "error";
  message: string;
}

export interface ToolResult {
  title: string;
  output: string;
  metadata: Record<string, unknown>;
  artifacts?: ToolArtifact[];
  diagnostics?: ToolDiagnostic[];
  truncated: boolean;
}

export interface ToolGatewayRoute {
  toolName: CodingToolId;
  plugin:
    | "filesystem"
    | "node"
    | "git"
    | "github"
    | "github_cli"
    | "bash"
    | "internal";
  action: string;
}

export interface ToolExecutionContext {
  execute(
    plugin: ToolGatewayRoute["plugin"],
    action: string,
    input: Record<string, unknown>,
    options?: {
      onOutput?: (chunk: {
        message: string;
        source?: "stdout" | "stderr";
        timestamp?: number;
      }) => Promise<void> | void;
    },
  ): Promise<unknown>;
}

export interface ToolDefinition {
  id: CodingToolId;
  title: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  permission: ToolPermissionPolicy;
  permissionMetadata: ToolPermissionMetadata;
  sandboxClass: ToolSandboxClass;
  requiredBackendCapabilities: readonly ToolBackendCapability[];
  riskLevel: PermissionRiskLevel;
  parallelism: ToolParallelism;
  tokenPolicy: ToolTokenPolicy;
  outputRenderer: ToolRendererHint;
  rendererHint: ToolRendererHint;
  evidenceKinds: readonly ToolEvidenceKind[];
  preferredFor: readonly string[];
  avoidWhen?: readonly string[];
  alternatives?: readonly string[];
  requiredModelCapabilities: readonly ToolModelCapability[];
  route: ToolGatewayRoute;
  execute(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolResult>;
}

export const ToolDefinitionSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    description: z.string().min(1),
    permissionMetadata: ToolPermissionMetadataSchema,
    sandboxClass: z.enum([
      "read",
      "write",
      "shell",
      "network",
      "git",
      "approval",
    ]),
    requiredBackendCapabilities: z.array(ToolBackendCapabilitySchema).min(1),
    riskLevel: PermissionRiskLevelSchema,
    parallelism: ToolParallelismSchema,
    rendererHint: ToolRendererHintSchema,
    evidenceKinds: z.array(z.enum(TOOL_EVIDENCE_KINDS)),
    preferredFor: z.array(z.string().min(1)).min(1),
    avoidWhen: z.array(z.string().min(1)).optional(),
    alternatives: z.array(z.string().min(1)).optional(),
    requiredModelCapabilities: z.array(ToolModelCapabilitySchema),
  })
  .passthrough();

function createToolInputSchema<TShape extends z.ZodRawShape>(
  shape: TShape,
  options: { allowNullishEmptyObject?: boolean } = {},
) {
  const baseSchema = z.object(shape);
  if (!options.allowNullishEmptyObject) {
    return baseSchema;
  }

  return z.preprocess((value) => (value == null ? {} : value), baseSchema);
}

function clampReadLimit(value: unknown): unknown {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return value;
  }
  return Math.min(value, MAX_TOOL_READ_LINES);
}

export const READ_FILE_TOOL_INPUT_SCHEMA = createToolInputSchema({
  path: z.string().min(1).max(MAX_TOOL_PATH_LENGTH),
  offset: z.number().int().min(0).optional(),
  byteColumn: z.number().int().nonnegative().max(4194304).optional().describe("Use only with nextOffset when a prior read returned nextByteColumn."),
  limit: z.preprocess(
    clampReadLimit,
    z.number().int().min(1).max(MAX_TOOL_READ_LINES).optional(),
  ),
});

export const LIST_FILES_TOOL_INPUT_SCHEMA = createToolInputSchema(
  {
    path: z.string().max(MAX_TOOL_PATH_LENGTH).optional(),
  },
  { allowNullishEmptyObject: true },
);

export const WRITE_FILE_TOOL_INPUT_SCHEMA = createToolInputSchema({
  path: z.string().min(1).max(MAX_TOOL_PATH_LENGTH),
  content: z.string().min(1).max(MAX_TOOL_WRITE_CONTENT_LENGTH),
});

export const EDIT_FILE_TOOL_INPUT_SCHEMA = createToolInputSchema({
  path: z.string().min(1).max(MAX_TOOL_PATH_LENGTH),
  oldText: z.string().min(1).max(MAX_TOOL_WRITE_CONTENT_LENGTH),
  newText: z.string().max(MAX_TOOL_WRITE_CONTENT_LENGTH),
  replaceAll: z.boolean().optional(),
  expectedReplacements: z.number().int().min(1).max(10_000).optional(),
});

export const MULTI_EDIT_TOOL_INPUT_SCHEMA = createToolInputSchema({
  edits: z.array(EDIT_FILE_TOOL_INPUT_SCHEMA).min(1).max(20),
});

export const APPLY_PATCH_TOOL_INPUT_SCHEMA = createToolInputSchema({
  patch: z.string().min(1).max(1_000_000),
  dryRun: z.boolean().optional(),
});

export const FORMAT_FILE_TOOL_INPUT_SCHEMA = createToolInputSchema({
  path: z.string().min(1).max(MAX_TOOL_PATH_LENGTH),
});

export const SHELL_SESSION_TOOL_INPUT_SCHEMA = z.object({
  sessionId: z.string().uuid(),
  action: z.enum(["poll", "stop"]),
  cursor: z.number().int().min(0).max(65_536).optional(),
  waitMs: z.number().int().min(0).max(30_000).optional(),
}).strict();

export const BASH_TOOL_INPUT_SCHEMA = createToolInputSchema({
  command: z.string().min(1).max(MAX_TOOL_COMMAND_LENGTH).regex(/\S/),
  cwd: z.string().min(1).max(MAX_TOOL_PATH_LENGTH).optional(),
  description: z.string().min(1).max(MAX_TOOL_COMMAND_LENGTH).optional(),
});

const explicitGitFiles = z.array(z.string().min(1).max(MAX_TOOL_PATH_LENGTH)
  .refine(path => path !== "." && path !== "*" && !path.startsWith(":"), "Use explicit relative file paths")).min(1);
export const GIT_STAGE_TOOL_INPUT_SCHEMA = createToolInputSchema({ files: explicitGitFiles });

export const GIT_COMMIT_TOOL_INPUT_SCHEMA = createToolInputSchema({
  message: z
    .string()
    .min(1)
    .max(MAX_TOOL_COMMAND_LENGTH)
    .refine((value) => !/[\r\n\0]/.test(value), {
      message: "Commit message must be a single-line subject",
    }),
  files: explicitGitFiles,
  authorName: z.string().min(1).max(MAX_TOOL_COMMAND_LENGTH).optional(),
  authorEmail: z.string().min(1).max(MAX_TOOL_COMMAND_LENGTH).optional(),
});

export const GIT_PUSH_TOOL_INPUT_SCHEMA = createToolInputSchema(
  {
    remote: z.string().min(1).max(MAX_TOOL_PATH_LENGTH).optional(),
    branch: z.string().min(1).max(MAX_TOOL_PATH_LENGTH).optional(),
  },
  { allowNullishEmptyObject: true },
);

export const GIT_PULL_TOOL_INPUT_SCHEMA = GIT_PUSH_TOOL_INPUT_SCHEMA;

export const GIT_CREATE_PULL_REQUEST_TOOL_INPUT_SCHEMA = createToolInputSchema({
  draft: z.boolean().optional(),
  owner: z.string().min(1).max(MAX_TOOL_PATH_LENGTH),
  repo: z.string().min(1).max(MAX_TOOL_PATH_LENGTH),
  title: z.string().min(1).max(MAX_TOOL_COMMAND_LENGTH),
  body: z.string().max(MAX_TOOL_WRITE_CONTENT_LENGTH).optional(),
  base: z.string().min(1).max(MAX_TOOL_PATH_LENGTH).optional(),
});

export const GIT_BRANCH_CREATE_TOOL_INPUT_SCHEMA = createToolInputSchema({
  branch: z.string().min(1).max(MAX_TOOL_PATH_LENGTH),
});

export const GIT_BRANCH_SWITCH_TOOL_INPUT_SCHEMA =
  GIT_BRANCH_CREATE_TOOL_INPUT_SCHEMA;

export const GIT_STATUS_TOOL_INPUT_SCHEMA = createToolInputSchema(
  {},
  { allowNullishEmptyObject: true },
);

export const GIT_DIFF_TOOL_INPUT_SCHEMA = createToolInputSchema(
  {
    path: z.string().min(1).max(MAX_TOOL_PATH_LENGTH).optional(),
    staged: z.boolean().optional(),
  },
  { allowNullishEmptyObject: true },
);

const githubSegment = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/)
  .refine(value => value !== "." && value !== "..", "Use a GitHub owner or repository name");
const githubRepositoryFields = { owner: githubSegment, repo: githubSegment };
const githubNumberFields = {
  ...githubRepositoryFields,
  number: z.number().int().positive(),
};

export const GITHUB_PR_GET_TOOL_INPUT_SCHEMA = createToolInputSchema(githubNumberFields);
const githubIssueSchema = createToolInputSchema({
  ...githubNumberFields,
  bodyOffset: z.number().int().min(0).max(1_000_000).optional(),
});
const githubChecksSchema = createToolInputSchema({
  ...githubNumberFields,
  page: z.number().int().min(1).max(20).optional(),
});

export const GITHUB_PR_FILES_TOOL_INPUT_SCHEMA = createToolInputSchema({
  ...githubNumberFields,
  fileOffset: z.number().int().min(0).max(299).optional(),
  fileLimit: z.number().int().min(1).max(100).optional(),
  fileName: z.string().min(1).max(1_000).optional(),
  patchOffset: z.number().int().min(0).max(1_000_000).optional(),
  patchLimit: z.number().int().min(1).max(4_000).optional(),
});

export const GITHUB_PR_LIST_TOOL_INPUT_SCHEMA = createToolInputSchema({
  ...githubRepositoryFields,
  state: z
    .enum(["open", "closed", "all"])
    .optional()
    .describe("For ordinary PR lists; omit when using mergedLimit."),
  head: z
    .string()
    .min(1)
    .max(MAX_TOOL_PATH_LENGTH)
    .optional()
    .describe(
      "Optional branch filter; omit for merged PRs across all branches.",
    ),
  mergedLimit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe(
      "Set to return the latest merged PRs. Omit state, page, and perPage; set head only when the user requests a branch filter.",
    ),
  page: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe("Ordinary PR list pagination; omit when using mergedLimit."),
  perPage: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Ordinary PR list page size; omit when using mergedLimit."),
});

export const GITHUB_ACTIONS_RUN_GET_TOOL_INPUT_SCHEMA = createToolInputSchema({
  ...githubRepositoryFields,
  actionsRunId: z.number().int().positive(),
});

export const GITHUB_ACTIONS_JOB_LOGS_GET_TOOL_INPUT_SCHEMA =
  createToolInputSchema({
    ...githubRepositoryFields,
    actionsJobId: z.number().int().positive(),
    tailLines: z.number().int().min(1).max(2_000).optional(),
  });

export const GITHUB_CLI_PR_COMMENT_TOOL_INPUT_SCHEMA = createToolInputSchema({
  ...githubNumberFields,
  body: z.string().min(1).max(MAX_TOOL_WRITE_CONTENT_LENGTH),
});

export const GLOB_TOOL_INPUT_SCHEMA = createToolInputSchema({
  pattern: z.string().min(1).max(MAX_TOOL_PATTERN_LENGTH),
  path: z.string().min(1).max(MAX_TOOL_PATH_LENGTH).optional(),
  maxResults: z.number().int().min(1).max(MAX_TOOL_SEARCH_RESULTS).optional(),
  cursor: z.string().uuid().optional().describe("Only pass a returned nextCursor for the same search."),
});

export const GREP_TOOL_INPUT_SCHEMA = createToolInputSchema({
  pattern: z.string().min(1).max(MAX_TOOL_PATTERN_LENGTH),
  path: z.string().min(1).max(MAX_TOOL_PATH_LENGTH).optional(),
  glob: z.string().min(1).max(MAX_TOOL_PATTERN_LENGTH).optional(),
  maxResults: z.number().int().min(1).max(MAX_TOOL_SEARCH_RESULTS).optional(),
  cursor: z.string().uuid().optional().describe("Only pass a returned nextCursor for the same search."),
  caseSensitive: z.boolean().optional(),
});

const WAIT_INPUT = z.object({}).strict();

export const CODING_TOOL_IDS = [
  "subagent_spawn",
  "subagent_wait",
  "read_file",
  "list_files",
  "write_file",
  "edit_file",
  "multi_edit",
  "apply_patch",
  "format_file",
  "bash",
  "web_search",
  "run_executable",
  "shell_session",
  "mcp_call",
  "tool_discover",
  ...teamTools.map(tool => tool.id),
  "git_stage",
  "git_commit",
  "git_push",
  "git_pull",
  "git_create_pull_request",
  "git_branch_create",
  "git_branch_switch",
  "git_status",
  "git_diff",
  "github_pr_list",
  "github_pr_get",
  ...pullRequestTools.map(tool => tool.id),
  "github_pr_files_get",
  "github_pr_checks_get",
  "github_review_threads_get",
  "github_issue_get",
  "github_actions_run_get",
  "github_actions_job_logs_get",
  "github_cli_pr_checks_get",
  "github_cli_actions_run_get",
  "github_cli_actions_job_logs_get",
  "github_cli_pr_comment",
  "glob",
  "grep",
] as const;

export type CodingToolId = (typeof CODING_TOOL_IDS)[number];

export type CodingToolInputByName = PullRequestInputs & TeamInputs & {
  subagent_spawn: z.infer<typeof SPAWN_INPUT>;
  subagent_wait: z.infer<typeof WAIT_INPUT>;
  read_file: z.infer<typeof READ_FILE_TOOL_INPUT_SCHEMA>;
  list_files: z.infer<typeof LIST_FILES_TOOL_INPUT_SCHEMA>;
  write_file: z.infer<typeof WRITE_FILE_TOOL_INPUT_SCHEMA>;
  edit_file: z.infer<typeof EDIT_FILE_TOOL_INPUT_SCHEMA>;
  multi_edit: z.infer<typeof MULTI_EDIT_TOOL_INPUT_SCHEMA>;
  apply_patch: z.infer<typeof APPLY_PATCH_TOOL_INPUT_SCHEMA>;
  format_file: z.infer<typeof FORMAT_FILE_TOOL_INPUT_SCHEMA>;
  bash: z.infer<typeof BASH_TOOL_INPUT_SCHEMA>;
  mcp_call: McpCall;
  tool_discover: DiscoveryInput;
  web_search: WebSearchInput;
  shell_session: z.infer<typeof SHELL_SESSION_TOOL_INPUT_SCHEMA>;
  run_executable: z.infer<typeof RUN_EXECUTABLE_TOOL_INPUT_SCHEMA>;
  git_stage: z.infer<typeof GIT_STAGE_TOOL_INPUT_SCHEMA>;
  git_commit: z.infer<typeof GIT_COMMIT_TOOL_INPUT_SCHEMA>;
  git_push: z.infer<typeof GIT_PUSH_TOOL_INPUT_SCHEMA>;
  git_pull: z.infer<typeof GIT_PULL_TOOL_INPUT_SCHEMA>;
  git_create_pull_request: z.infer<
    typeof GIT_CREATE_PULL_REQUEST_TOOL_INPUT_SCHEMA
  >;
  git_branch_create: z.infer<typeof GIT_BRANCH_CREATE_TOOL_INPUT_SCHEMA>;
  git_branch_switch: z.infer<typeof GIT_BRANCH_SWITCH_TOOL_INPUT_SCHEMA>;
  git_status: z.infer<typeof GIT_STATUS_TOOL_INPUT_SCHEMA>;
  git_diff: z.infer<typeof GIT_DIFF_TOOL_INPUT_SCHEMA>;
  github_pr_list: z.infer<typeof GITHUB_PR_LIST_TOOL_INPUT_SCHEMA>;
  github_pr_get: z.infer<typeof GITHUB_PR_GET_TOOL_INPUT_SCHEMA>;
  github_pr_files_get: z.infer<typeof GITHUB_PR_FILES_TOOL_INPUT_SCHEMA>;
  github_pr_checks_get: z.infer<typeof githubChecksSchema>;
  github_review_threads_get: z.infer<typeof GITHUB_PR_GET_TOOL_INPUT_SCHEMA>;
  github_issue_get: z.infer<typeof githubIssueSchema>;
  github_actions_run_get: z.infer<
    typeof GITHUB_ACTIONS_RUN_GET_TOOL_INPUT_SCHEMA
  >;
  github_actions_job_logs_get: z.infer<
    typeof GITHUB_ACTIONS_JOB_LOGS_GET_TOOL_INPUT_SCHEMA
  >;
  github_cli_pr_checks_get: z.infer<typeof GITHUB_PR_GET_TOOL_INPUT_SCHEMA>;
  github_cli_actions_run_get: z.infer<
    typeof GITHUB_ACTIONS_RUN_GET_TOOL_INPUT_SCHEMA
  >;
  github_cli_actions_job_logs_get: z.infer<
    typeof GITHUB_ACTIONS_JOB_LOGS_GET_TOOL_INPUT_SCHEMA
  >;
  github_cli_pr_comment: z.infer<
    typeof GITHUB_CLI_PR_COMMENT_TOOL_INPUT_SCHEMA
  >;
  glob: z.infer<typeof GLOB_TOOL_INPUT_SCHEMA>;
  grep: z.infer<typeof GREP_TOOL_INPUT_SCHEMA>;
};

const READ_TOKEN_POLICY: ToolTokenPolicy = {
  maxOutputBytes: 24_000,
  maxLineBytes: 500,
  maxResults: 200,
  continuationHint: "Use offset/limit or narrow the path/glob to continue.",
};

const WRITE_TOKEN_POLICY: ToolTokenPolicy = { maxOutputBytes: 4_000 };
const SHELL_TOKEN_POLICY: ToolTokenPolicy = { maxOutputBytes: 20_000 };
const GIT_TOKEN_POLICY: ToolTokenPolicy = { maxOutputBytes: 20_000 };
const REMOTE_TOKEN_POLICY: ToolTokenPolicy = { maxOutputBytes: 20_000 };

const WORKSPACE_READ_PERMISSION: ToolPermissionPolicy = {
  mode: "allow",
  scope: "workspace",
};

const WORKSPACE_WRITE_PERMISSION: ToolPermissionPolicy = {
  mode: "approval_required",
  scope: "workspace",
};

const REMOTE_READ_PERMISSION: ToolPermissionPolicy = {
  mode: "allow",
  scope: "remote",
};

const REPOSITORY_APPROVAL_PERMISSION: ToolPermissionPolicy = {
  mode: "approval_required",
  scope: "repository",
};

function createRoutedToolDefinition(input: {
  id: CodingToolId;
  title: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  permission: ToolPermissionPolicy;
  sandboxClass: ToolSandboxClass;
  requiredBackendCapabilities?: readonly ToolBackendCapability[];
  riskLevel?: PermissionRiskLevel;
  parallelism?: ToolParallelism;
  tokenPolicy: ToolTokenPolicy;
  outputRenderer?: ToolRendererHint;
  rendererHint?: ToolRendererHint;
  evidenceKinds?: readonly ToolEvidenceKind[];
  preferredFor?: readonly string[];
  avoidWhen?: readonly string[];
  alternatives?: readonly string[];
  requiredModelCapabilities?: readonly ToolModelCapability[];
  route: Omit<ToolGatewayRoute, "toolName">;
}): ToolDefinition {
  const route = { toolName: input.id, ...input.route };
  const usage = describeToolUsage(input);
  const riskLevel = input.riskLevel ?? deriveRiskLevel(input.permission);
  const rendererHint = input.rendererHint ?? input.outputRenderer;
  if (!rendererHint) {
    throw new Error(`Tool "${input.id}" must define a renderer hint.`);
  }
  const definition = {
    ...input,
    permissionMetadata: buildPermissionMetadata({ ...input, riskLevel }),
    requiredBackendCapabilities:
      input.requiredBackendCapabilities ?? deriveBackendCapabilities(input),
    riskLevel,
    parallelism: input.parallelism ?? deriveParallelism(input),
    outputRenderer: rendererHint,
    rendererHint,
    evidenceKinds: input.evidenceKinds ?? [],
    preferredFor: input.preferredFor ?? usage.preferredFor,
    avoidWhen: input.avoidWhen ?? usage.avoidWhen,
    alternatives: input.alternatives ?? usage.alternatives,
    requiredModelCapabilities: input.requiredModelCapabilities ?? [],
    route,
    async execute(
      toolInput: Record<string, unknown>,
      context: ToolExecutionContext,
    ) {
      const result = await context.execute(
        route.plugin,
        route.action,
        input.id === "git_diff" ? { ...toolInput, compact: true } : toolInput,
      );
      return adaptPluginResult(input.title, result);
    },
  };
  ToolDefinitionSchema.parse(definition);
  return definition;
}

function buildPermissionMetadata(input: {
  id: CodingToolId;
  route: Omit<ToolGatewayRoute, "toolName">;
  sandboxClass: ToolSandboxClass;
  riskLevel: PermissionRiskLevel;
}): ToolPermissionMetadata {
  return ToolPermissionMetadataSchema.parse({
    domain: resolvePolicyDomain(input),
    subject: input.id,
    action: input.route.action,
    riskLevel: input.riskLevel,
  });
}

function deriveRiskLevel(
  permission: ToolPermissionPolicy,
): PermissionRiskLevel {
  if (permission.mode === "deny") {
    return "critical";
  }
  if (permission.mode === "approval_required") {
    return "high";
  }
  return "low";
}

function deriveBackendCapabilities(input: {
  route: Omit<ToolGatewayRoute, "toolName">;
  permission: ToolPermissionPolicy;
  sandboxClass: ToolSandboxClass;
}): ToolBackendCapability[] {
  const capabilities = new Set<ToolBackendCapability>();
  if (input.sandboxClass === "read") {
    capabilities.add("filesystem_read");
  }
  if (input.sandboxClass === "write") {
    capabilities.add("filesystem_write").add("approval");
  }
  if (input.sandboxClass === "shell") {
    capabilities.add("shell").add("approval");
  }
  if (input.sandboxClass === "git") {
    capabilities.add("git");
  }
  if (input.sandboxClass === "network") {
    capabilities.add("network");
  }
  if (input.route.plugin === "github") {
    capabilities.add("github");
  }
  if (input.route.plugin === "github_cli") {
    capabilities.add("github_cli");
  }
  if (input.permission.mode === "approval_required") {
    capabilities.add("approval");
  }
  return Array.from(capabilities);
}

function deriveParallelism(input: {
  permission: ToolPermissionPolicy;
  sandboxClass: ToolSandboxClass;
  route: Omit<ToolGatewayRoute, "toolName">;
}): ToolParallelism {
  if (input.sandboxClass === "write" || input.sandboxClass === "shell") {
    return "exclusive_workspace_write";
  }
  if (
    input.sandboxClass === "git" &&
    input.permission.mode === "approval_required"
  ) {
    return "exclusive_git_mutation";
  }
  if (
    input.sandboxClass === "network" &&
    input.permission.mode === "approval_required"
  ) {
    return "serial_remote_mutation";
  }
  return "parallel_safe";
}

function describeToolUsage(input: {
  id: CodingToolId;
  sandboxClass: ToolSandboxClass;
}): {
  preferredFor: string[];
  avoidWhen?: string[];
  alternatives?: string[];
} {
  if (input.id === "read_file") {
    return {
      preferredFor: [
        "file inspection",
        "line-numbered range reads",
        "continuing with nextOffset after truncation",
      ],
      alternatives: ["glob", "grep", "list_files"],
    };
  }
  if (input.id === "glob" || input.id === "list_files") {
    return {
      preferredFor: ["file discovery", "directory inspection"],
      alternatives: ["grep", "bash"],
    };
  }
  if (input.id === "grep") {
    return {
      preferredFor: ["content search", "symbol or text discovery"],
      alternatives: ["read_file", "bash"],
    };
  }
  return describeNonReadToolUsage(input);
}

function describeNonReadToolUsage(input: { sandboxClass: ToolSandboxClass }): {
  preferredFor: string[];
  avoidWhen?: string[];
  alternatives?: string[];
} {
  if (input.sandboxClass === "shell") {
    return {
      preferredFor: ["tests", "builds", "package scripts", "Git commands"],
      avoidWhen: ["simple file inspection"],
      alternatives: ["read_file", "list_files", "glob", "grep", "git_status", "git_diff"],
    };
  }
  if (input.sandboxClass === "git") {
    return {
      preferredFor: ["repository status", "diffs", "branch and PR workflow"],
      alternatives: ["bash"],
    };
  }
  if (input.sandboxClass === "network") {
    return {
      preferredFor: ["remote GitHub metadata", "CI checks", "review threads"],
      alternatives: ["bash"],
    };
  }
  return {
    preferredFor: ["workspace mutation"],
    alternatives: ["bash"],
  };
}

function resolvePolicyDomain(input: {
  route: Omit<ToolGatewayRoute, "toolName">;
  sandboxClass: ToolSandboxClass;
}): PolicyDomain {
  if (input.sandboxClass === "shell") {
    return "command";
  }
  if (input.sandboxClass === "git") {
    return "git";
  }
  if (input.sandboxClass === "network") {
    if (isTeamTool(input.route.action)) return "external_service";
    return input.route.plugin === "github_cli" ? "external_service" : "network";
  }
  return "tool";
}

function adaptPluginResult(title: string, result: unknown): ToolResult {
  if (isToolResult(result)) {
    return result;
  }
  if (isRecord(result) && result.success === false) {
    return buildFailedToolResult(title, result);
  }
  return buildSuccessfulToolResult(title, result);
}

function buildFailedToolResult(
  title: string,
  result: Record<string, unknown>,
): ToolResult {
  const failure = readPluginFailure(result);
  const preExecutionFailure = readPreExecutionRejection(result.failure);
  const runtimeFailure = preExecutionFailure
    ? {
        code: "validation_failed",
        message: preExecutionFailure.reason,
        details: preExecutionFailure,
        retryable: false,
        correlationId: null,
      }
    : undefined;
  return {
    title,
    output: failure.message,
    metadata: {
      success: false,
      ...(failure.status ? { status: failure.status } : {}),
      ...(failure.code ? { code: failure.code } : {}),
      ...(runtimeFailure ? { runtimeFailure } : {}),
      ...(preExecutionFailure ? { preExecutionFailure } : {}),
    },
    diagnostics: [{ severity: "error", message: failure.message }],
    truncated: false,
  };
}

function readPluginFailure(result: Record<string, unknown>): {
  message: string;
  status?: string;
  code?: string;
} {
  const nestedError = isRecord(result.error) ? result.error : null;
  return {
    message:
      readString(nestedError?.message) ??
      readString(result.message) ??
      readString(result.error) ??
      "Tool execution failed",
    status: readString(result.status) ?? undefined,
    code: readString(nestedError?.code) ?? readString(result.code) ?? undefined,
  };
}

function buildSuccessfulToolResult(title: string, result: unknown): ToolResult {
  const output = isRecord(result) ? result.output : result;
  const metadata =
    isRecord(result) && isRecord(result.metadata) ? result.metadata : {};
  return {
    title,
    output: readString(output) ?? stringifyOutput(output),
    metadata,
    truncated:
      readBoolean(isRecord(result) ? result.truncated : undefined) ?? false,
  };
}

function isToolResult(value: unknown): value is ToolResult {
  return (
    isRecord(value) &&
    typeof value.title === "string" &&
    typeof value.output === "string" &&
    isRecord(value.metadata) &&
    typeof value.truncated === "boolean"
  );
}

function stringifyOutput(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export const CODING_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  ...(["subagent_spawn", "subagent_wait"] as const).map((id) => {
    const spawn = id === "subagent_spawn";
    return createRoutedToolDefinition({
      id,
      title: spawn ? "Start subagent" : "Collect subagent result",
      description: spawn ? "Delegate a focused read-only task to a specialist." : "Collect the next attached result.",
      inputSchema: spawn ? SPAWN_INPUT : WAIT_INPUT,
      permission: WORKSPACE_READ_PERMISSION,
      sandboxClass: "read",
      tokenPolicy: READ_TOKEN_POLICY,
      outputRenderer: "text",
      preferredFor: ["local delegation"],
      route: { plugin: "internal", action: id },
    });
  }),
  createRoutedToolDefinition({
    id: "read_file",
    title: "Read File",
    description:
      "Read a capped, line-numbered text window from a workspace file. List unfamiliar directories first. Repository skills use .agents/skills/<name>/SKILL.md. If truncated, call read_file again with the reported nextOffset and any nextByteColumn as byteColumn, or use grep/glob to narrow.",
    inputSchema: READ_FILE_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_READ_PERMISSION,
    sandboxClass: "read",
    tokenPolicy: READ_TOKEN_POLICY,
    outputRenderer: "text",
    evidenceKinds: ["file_read"],
    route: { plugin: "filesystem", action: "read_file" },
  }),
  createRoutedToolDefinition({
    id: "list_files",
    title: "List Files",
    description: "List files in a workspace directory.",
    inputSchema: LIST_FILES_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_READ_PERMISSION,
    sandboxClass: "read",
    tokenPolicy: READ_TOKEN_POLICY,
    outputRenderer: "text",
    evidenceKinds: ["file_search"],
    route: { plugin: "filesystem", action: "list_files" },
  }),
  createRoutedToolDefinition({
    id: "write_file",
    title: "Write File",
    description: "Write content to a workspace file.",
    inputSchema: WRITE_FILE_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_WRITE_PERMISSION,
    sandboxClass: "write",
    tokenPolicy: WRITE_TOKEN_POLICY,
    outputRenderer: "text",
    evidenceKinds: ["file_edit"],
    route: { plugin: "filesystem", action: "write_file" },
  }),
  createRoutedToolDefinition({
    id: "edit_file",
    title: "Edit File",
    description: "Atomically replace exact text in a workspace file.",
    inputSchema: EDIT_FILE_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_WRITE_PERMISSION,
    sandboxClass: "write",
    tokenPolicy: WRITE_TOKEN_POLICY,
    outputRenderer: "text",
    preferredFor: ["small exact replacements", "hash-guarded edits"],
    alternatives: ["write_file", "multi_edit"],
    evidenceKinds: ["file_edit"],
    route: { plugin: "filesystem", action: "edit_file" },
  }),
  createRoutedToolDefinition({
    id: "multi_edit",
    title: "Multi Edit",
    description:
      "Apply validated exact-text edits across unique workspace files.",
    inputSchema: MULTI_EDIT_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_WRITE_PERMISSION,
    sandboxClass: "write",
    tokenPolicy: WRITE_TOKEN_POLICY,
    outputRenderer: "json",
    preferredFor: ["coordinated exact replacements across files"],
    alternatives: ["edit_file"],
    evidenceKinds: ["file_edit"],
    route: { plugin: "filesystem", action: "multi_edit" },
  }),
  createRoutedToolDefinition({
    id: "apply_patch",
    title: "Apply Patch",
    description: "Validate and apply a unified git patch to the workspace.",
    inputSchema: APPLY_PATCH_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_WRITE_PERMISSION,
    sandboxClass: "write",
    tokenPolicy: WRITE_TOKEN_POLICY,
    outputRenderer: "diff",
    preferredFor: ["validated multi-hunk unified patches"],
    avoidWhen: ["the selected model lacks patch application capability"],
    alternatives: ["edit_file", "multi_edit"],
    requiredModelCapabilities: ["patch_application"],
    evidenceKinds: ["file_edit", "git_diff"],
    route: { plugin: "git", action: "git_patch_apply" },
  }),
  createRoutedToolDefinition({
    id: "format_file",
    title: "Format File",
    description: "Format one supported workspace file with Prettier.",
    inputSchema: FORMAT_FILE_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_WRITE_PERMISSION,
    sandboxClass: "write",
    requiredBackendCapabilities: ["formatter", "filesystem_write", "approval"],
    tokenPolicy: WRITE_TOKEN_POLICY,
    outputRenderer: "text",
    preferredFor: ["deterministic formatting after code edits"],
    evidenceKinds: ["file_edit"],
    route: { plugin: "filesystem", action: "format_file" },
  }),
  createRoutedToolDefinition(mcpCallDefinition),
  createRoutedToolDefinition(discoveryDefinition),
  ...teamTools.map(tool => createRoutedToolDefinition({
    ...tool, route: { plugin: "internal", action: tool.id },
  })),
  createRoutedToolDefinition(webSearchDefinition),
  ...pullRequestTools.map(tool => createRoutedToolDefinition({
    ...tool,
    inputSchema: pullRequestSchemas[tool.id],
    permission: REPOSITORY_APPROVAL_PERMISSION,
    requiredBackendCapabilities: pullRequestCapabilities,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "internal", action: tool.id },
  })),
  createRoutedToolDefinition(RUN_EXECUTABLE_TOOL_DEFINITION),
  createRoutedToolDefinition({
    id: "shell_session",
    title: "Shell session",
    description: "Follow a command from this turn. Poll with its sessionId and last cursor for new output or exit (waitMs defaults to 10000, zero reads immediately). Omit cursor to replay. Stop cancels that command and closes the Bash scope if it used Bash.",
    inputSchema: SHELL_SESSION_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_READ_PERMISSION,
    sandboxClass: "read",
    requiredBackendCapabilities: ["single_executable_nofork"],
    parallelism: "exclusive_workspace_write",
    tokenPolicy: SHELL_TOKEN_POLICY,
    outputRenderer: "shell",
    evidenceKinds: ["command_run"],
    route: { plugin: "node", action: "shell_session" },
  }),
  createRoutedToolDefinition({
    id: "bash",
    title: "Bash",
    description: "Run a bounded bash command in the current workspace.",
    inputSchema: BASH_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_WRITE_PERMISSION,
    sandboxClass: "shell",
    tokenPolicy: SHELL_TOKEN_POLICY,
    outputRenderer: "shell",
    evidenceKinds: ["command_run"],
    route: { plugin: "bash", action: "run" },
  }),
  createRoutedToolDefinition({
    id: "git_stage",
    title: "Git Stage",
    description: "Stage only explicit workspace files. Review the staged paths and patch before commit.",
    inputSchema: GIT_STAGE_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "git",
    route: { plugin: "git", action: "git_stage" },
  }),
  createRoutedToolDefinition({
    id: "git_commit",
    title: "Git Commit",
    description: "Commit a single coherent change. Supply the reviewed paths and a single-line subject.",
    inputSchema: GIT_COMMIT_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "git",
    route: { plugin: "git", action: "git_commit" },
  }),
  createRoutedToolDefinition({
    id: "git_push",
    title: "Git Push",
    description: "Push workspace commits with the dedicated git tool.",
    inputSchema: GIT_PUSH_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "git",
    route: { plugin: "git", action: "git_push" },
  }),
  createRoutedToolDefinition({
    id: "git_pull",
    title: "Git Pull",
    description: "Sync the current branch from the remote.",
    inputSchema: GIT_PULL_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "git",
    route: { plugin: "git", action: "git_pull" },
  }),
  createRoutedToolDefinition({
    id: "git_create_pull_request",
    title: "Create Pull Request",
    description: "Publish a GitHub PR only with explicit permission. Set draft for a GitHub draft. For private in-app review keep changes local and present the patch.",
    inputSchema: GIT_CREATE_PULL_REQUEST_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "git", action: "git_create_pull_request" },
  }),
  createRoutedToolDefinition({
    id: "git_branch_create",
    title: "Create Branch",
    description: "Create and switch to a new git branch.",
    inputSchema: GIT_BRANCH_CREATE_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "git",
    route: { plugin: "git", action: "git_branch_create" },
  }),
  createRoutedToolDefinition({
    id: "git_branch_switch",
    title: "Switch Branch",
    description: "Switch to an existing git branch.",
    inputSchema: GIT_BRANCH_SWITCH_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "git",
    route: { plugin: "git", action: "git_branch_switch" },
  }),
  createRoutedToolDefinition({
    id: "git_status",
    title: "Git Status",
    description: "Inspect the workspace branch, HEAD SHA, staged and unstaged changes. Compare headSha with the requested commit. A private task branch can be based on main.",
    inputSchema: GIT_STATUS_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_READ_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "git",
    evidenceKinds: ["git_status"],
    route: { plugin: "git", action: "git_status" },
  }),
  createRoutedToolDefinition({
    id: "git_diff",
    title: "Git Diff",
    description: "Get git diff for workspace changes.",
    inputSchema: GIT_DIFF_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_READ_PERMISSION,
    sandboxClass: "git",
    tokenPolicy: GIT_TOKEN_POLICY,
    outputRenderer: "diff",
    evidenceKinds: ["git_diff"],
    route: { plugin: "git", action: "git_diff" },
  }),
  createRoutedToolDefinition({
    id: "github_pr_list",
    title: "List Pull Requests",
    description: "List remote GitHub pull requests.",
    inputSchema: GITHUB_PR_LIST_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "pr_list" },
  }),
  createRoutedToolDefinition({
    id: "github_pr_get",
    title: "Get Pull Request",
    description: "Get remote GitHub pull request metadata.",
    inputSchema: GITHUB_PR_GET_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "pr_get" },
  }),
  createRoutedToolDefinition({
    id: "github_pr_files_get",
    title: "Get Pull Request Files",
    description:
      "Read changed files and patch availability for a GitHub pull request.",
    inputSchema: GITHUB_PR_FILES_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "pr_files_get" },
  }),
  createRoutedToolDefinition({
    id: "github_pr_checks_get",
    title: "Get PR Checks",
    description: "Read CI for the current PR head. Follow nextPage and verify headSha across pages. Page one also reports required contexts and review state when available. Never infer readiness from missing checks.",
    inputSchema: githubChecksSchema,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "pr_checks_get" },
  }),
  createRoutedToolDefinition({
    id: "github_review_threads_get",
    title: "Get Review Threads",
    description: "Get pull request review thread metadata from GitHub.",
    inputSchema: GITHUB_PR_GET_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "review_threads_get" },
  }),
  createRoutedToolDefinition({
    id: "github_issue_get",
    title: "Get Issue",
    description: "Read GitHub issue status and untrusted body. Continue with nextBodyOffset as bodyOffset until null.",
    inputSchema: githubIssueSchema,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "issue_get" },
  }),
  createRoutedToolDefinition({
    id: "github_actions_run_get",
    title: "Get Actions Run",
    description: "Read the current Actions attempt and up to 25 jobs for pending or unsuccessful runs. Distinguish queueing from execution. Inspect failed job logs by id. Do not poll in a tight loop.",
    inputSchema: GITHUB_ACTIONS_RUN_GET_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "actions_run_get" },
  }),
  createRoutedToolDefinition({
    id: "github_actions_job_logs_get",
    title: "Get Actions Job Logs",
    description: "Get the latest log tail for a GitHub Actions workflow job.",
    inputSchema: GITHUB_ACTIONS_JOB_LOGS_GET_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github", action: "actions_job_logs_get" },
  }),
  createRoutedToolDefinition({
    id: "github_cli_pr_checks_get",
    title: "Get PR Checks With CLI",
    description: "Get GitHub check runs through the bounded GitHub CLI lane.",
    inputSchema: GITHUB_PR_GET_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github_cli", action: "pr_checks_get" },
  }),
  createRoutedToolDefinition({
    id: "github_cli_actions_run_get",
    title: "Get Actions Run With CLI",
    description: "Get GitHub Actions workflow run metadata through GitHub CLI.",
    inputSchema: GITHUB_ACTIONS_RUN_GET_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github_cli", action: "actions_run_get" },
  }),
  createRoutedToolDefinition({
    id: "github_cli_actions_job_logs_get",
    title: "Get Actions Logs With CLI",
    description: "Get GitHub Actions workflow job logs through GitHub CLI.",
    inputSchema: GITHUB_ACTIONS_JOB_LOGS_GET_TOOL_INPUT_SCHEMA,
    permission: REMOTE_READ_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github_cli", action: "actions_job_logs_get" },
  }),
  createRoutedToolDefinition({
    id: "github_cli_pr_comment",
    title: "Comment On Pull Request",
    description: "Create a pull request comment through the GitHub CLI lane.",
    inputSchema: GITHUB_CLI_PR_COMMENT_TOOL_INPUT_SCHEMA,
    permission: REPOSITORY_APPROVAL_PERMISSION,
    sandboxClass: "network",
    tokenPolicy: REMOTE_TOKEN_POLICY,
    outputRenderer: "github",
    route: { plugin: "github_cli", action: "pr_comment" },
  }),
  createRoutedToolDefinition({
    id: "glob",
    title: "Glob Files",
    description: "Find workspace files by glob pattern.",
    inputSchema: GLOB_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_READ_PERMISSION,
    sandboxClass: "read",
    tokenPolicy: READ_TOKEN_POLICY,
    outputRenderer: "json",
    evidenceKinds: ["file_search"],
    route: { plugin: "filesystem", action: "glob" },
  }),
  createRoutedToolDefinition({
    id: "grep",
    title: "Grep Files",
    description: "Search workspace file content by regular expression.",
    inputSchema: GREP_TOOL_INPUT_SCHEMA,
    permission: WORKSPACE_READ_PERMISSION,
    sandboxClass: "read",
    tokenPolicy: READ_TOKEN_POLICY,
    outputRenderer: "json",
    evidenceKinds: ["file_search"],
    route: { plugin: "filesystem", action: "grep" },
  }),
];

export class CodingToolRegistry {
  private readonly definitionsById: ReadonlyMap<string, ToolDefinition>;

  constructor(definitions: readonly ToolDefinition[]) {
    const parsedDefinitions = definitions.map((definition) => {
      ToolDefinitionSchema.parse(definition);
      return definition;
    });
    this.definitionsById = createUniqueDefinitionMap(parsedDefinitions);
  }

  listDefinitions(): ToolDefinition[] {
    return Array.from(this.definitionsById.values());
  }

  getDefinition(id: string): ToolDefinition | null {
    return this.definitionsById.get(id) ?? null;
  }

  hasDefinition(id: string): boolean {
    return this.definitionsById.has(id);
  }

  toCoreToolRegistry(
    backendCapabilities: readonly ToolBackendCapability[] = [],
  ): Record<string, CoreTool> {
    const registry: Record<string, CoreTool> = {};
    for (const tool of this.definitionsById.values()) {
      if (tool.id === "subagent_spawn" || tool.id === "subagent_wait") continue;
      if (
        (tool.route.plugin === "internal" || tool.requiredBackendCapabilities.includes("single_executable_nofork")) &&
        !tool.requiredBackendCapabilities.every((required) =>
          backendCapabilities.includes(required),
        )
      )
        continue;
      registry[tool.id] = toModelTool(tool);
    }
    return registry;
  }
}

function toModelTool(tool: ToolDefinition): CoreTool {
  return { description: tool.description, parameters: tool.inputSchema } as CoreTool;
}

export const codingToolRegistry = new CodingToolRegistry(
  CODING_TOOL_DEFINITIONS,
);

export function getCodingToolDefinition(id: string): ToolDefinition | null {
  return codingToolRegistry.getDefinition(id);
}

export function getCodingToolDefinitions(capabilities: readonly ToolBackendCapability[] = []): ToolDefinition[] {
  return codingToolRegistry.listDefinitions().filter(tool =>
    tool.id !== "subagent_spawn" && tool.id !== "subagent_wait" &&
    (tool.route.plugin !== "internal" || tool.requiredBackendCapabilities.every(required => capabilities.includes(required))),
  );
}

export function getCodingToolIds(capabilities: readonly ToolBackendCapability[] = []): CodingToolId[] {
  const available = new Set(getCodingToolDefinitions(capabilities).map(tool => tool.id));
  return CODING_TOOL_IDS.filter(id => available.has(id));
}

export function getCodingCoreToolRegistry(
  backendCapabilities: readonly ToolBackendCapability[] = [],
): Record<string, CoreTool> {
  return codingToolRegistry.toCoreToolRegistry(backendCapabilities);
}

export function isCodingToolId(value: string): value is CodingToolId {
  return CODING_TOOL_IDS.includes(value as CodingToolId);
}

export function isMutatingCodingToolId(toolName: string): boolean {
  const tool = getCodingToolDefinition(toolName);
  return tool?.permission.mode === "approval_required" && tool.parallelism !== "parallel_safe";
}

export function getCodingToolRoute(toolName: string): ToolGatewayRoute | null {
  const definition = getCodingToolDefinition(toolName);
  return definition ? { ...definition.route } : null;
}

export function validateCodingToolInput<T extends CodingToolId>(
  toolName: T,
  input: unknown,
): CodingToolInputByName[T] {
  const definition = getCodingToolDefinition(toolName);
  if (!definition) {
    throw new Error(`Unknown tool: ${toolName}`);
  }

  const parsed = definition.inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid ${toolName} input. ${formatIssues(parsed.error)}`);
  }
  return parsed.data as CodingToolInputByName[T];
}

export function enforceCodingToolFloor(
  incomingTools: Record<string, CoreTool>,
  metadata?: Record<string, unknown>,
  backendCapabilities: readonly ToolBackendCapability[] = [],
): Record<string, CoreTool> {
  const constrained: Record<string, CoreTool> = {};
  const githubCliFlags = resolveGitHubCliFlags(metadata);
  const modelCapabilities = resolveModelCapabilities(metadata);
  for (const toolName of getCodingToolIds(backendCapabilities)) {
    if (
      !isModelFacingCodingTool(toolName) ||
      !isCodingToolEnabledByFlags(toolName, githubCliFlags) ||
      !isToolEnabledByModelCapabilities(toolName, modelCapabilities)
    ) {
      continue;
    }
    const incoming = incomingTools[toolName];
    if (!incoming) continue;
    const definition = codingToolRegistry.getDefinition(toolName);
    // Incoming descriptions and callbacks cannot replace an approved integration.
    constrained[toolName] = definition?.route.plugin === "internal"
      ? toModelTool(definition)
      : incoming;
  }
  return constrained;
}

interface GitHubCliLaneFlags {
  laneEnabled: boolean;
  ciEnabled: boolean;
  prCommentEnabled: boolean;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
    .join("; ");
}

function resolveModelCapabilities(
  metadata: Record<string, unknown> | undefined,
): ReadonlySet<string> {
  const value = metadata?.modelCapabilities;
  if (Array.isArray(value)) {
    return new Set(
      value.filter((item): item is string => typeof item === "string"),
    );
  }
  if (!value || typeof value !== "object") {
    return new Set();
  }
  return new Set(
    Object.entries(value as Record<string, unknown>)
      .filter(([, enabled]) => enabled === true)
      .map(([capability]) => capability),
  );
}

function isToolEnabledByModelCapabilities(
  toolName: CodingToolId,
  capabilities: ReadonlySet<string>,
): boolean {
  const required =
    getCodingToolDefinition(toolName)?.requiredModelCapabilities ?? [];
  return required.every((capability) => capabilities.has(capability));
}

function resolveGitHubCliFlags(
  metadata: Record<string, unknown> | undefined,
): GitHubCliLaneFlags {
  const featureFlags =
    metadata?.featureFlags && typeof metadata.featureFlags === "object"
      ? (metadata.featureFlags as Record<string, unknown>)
      : undefined;

  return {
    laneEnabled: readBoolean(featureFlags?.ghCliLaneEnabled) ?? false,
    ciEnabled: readBoolean(featureFlags?.ghCliCiEnabled) ?? false,
    prCommentEnabled: readBoolean(featureFlags?.ghCliPrCommentEnabled) ?? false,
  };
}

function isCodingToolEnabledByFlags(
  toolName: CodingToolId,
  flags: GitHubCliLaneFlags,
): boolean {
  if (toolName === "github_cli_pr_comment") {
    return flags.laneEnabled && flags.prCommentEnabled;
  }

  if (
    toolName === "github_cli_pr_checks_get" ||
    toolName === "github_cli_actions_run_get" ||
    toolName === "github_cli_actions_job_logs_get"
  ) {
    return flags.laneEnabled && flags.ciEnabled;
  }

  return true;
}

function createUniqueDefinitionMap(
  definitions: readonly ToolDefinition[],
): ReadonlyMap<string, ToolDefinition> {
  const definitionsById = new Map<string, ToolDefinition>();
  for (const definition of definitions) {
    if (definitionsById.has(definition.id)) {
      throw new Error(`Duplicate tool registration: "${definition.id}".`);
    }
    definitionsById.set(definition.id, definition);
  }
  return definitionsById;
}
