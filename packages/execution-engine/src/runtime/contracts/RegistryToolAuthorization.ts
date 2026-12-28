import { CommitReviewSchema } from "@repo/shared-types";
import { isPullRequestTool } from "../tools/PullRequestTools.js";
import {
  evaluatePermission,
  isRoutineWorkspaceEdit,
  type PermissionPolicy,
  type PermissionRequest,
  type PolicyDecisionResult,
} from "@repo/permission-policy";
import {
  ApprovalIdSchema,
  toPublicProtocolError,
  ApprovalExecutionPresentationSchema,
  ItemIdSchema,
  JsonRecordSchema,
  LifecycleToolDisplaySchema,
  type ThreadId,
  type WorkspaceId,
  type LifecycleToolFamily,
  type PermissionProfileId,
  type RunMode,
} from "@repo/platform-protocol";
import type {
  ToolAuthorizationPort,
  ToolAuthorizationResult,
  WorkerToolApproval,
} from "@repo/runtime-kernel";
import {
  codingToolRegistry,
  MULTI_EDIT_TOOL_INPUT_SCHEMA,
  RUN_EXECUTABLE_TOOL_INPUT_SCHEMA,
  type ToolDefinition,
} from "../tools/CodingToolRegistry.js";
import { sanitizeRuntimeEventText } from "../events/RuntimeEventSanitizer.js";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";
import { isPlanInspectionTool } from "@repo/runtime-kernel/ports";
import { MCP_CALL_SIZE_HINT } from "../tools/McpCallTool.js";
import type { RiskyActionCategory } from "@repo/shared-types";
import { digest, grantKeys, grantMinutes, grantResource } from "./ApprovalGrantResources.js";
import { WEB_SEARCH_ENDPOINT } from "../tools/WebSearchTool.js";

const READ_ONLY_RUN_MODES = new Set<RunMode>(["ask", "review", "plan"]);

export interface PermissionPolicyResolver {
  /** A live permission change starts a fresh, turn-local grant scope. */
  revision?(): number;
  resolve(permissionProfileId: PermissionProfileId): Promise<PermissionPolicy>;
}

export interface ApprovalGrantReader {
  /** Local approvals expire with the specific physical workspace grant. */
  readonly workspaceGrantedAt?: string;
  supportsTool?(toolId: string): boolean;
  issueReadAccess?(): Promise<{ binding: string; expiresAtMs: number } | null>;
  matchingDecisionMs?(input: Parameters<ApprovalGrantReader["hasMatchingInChatGrant"]>[0]): Promise<number | null>;
  hasMatchingInChatGrant(input: {
    threadId: ThreadId;
    workspaceId: WorkspaceId;
    matcherKey: string;
    workspaceEditKey?: string;
    userId: string;
    validAfter: string;
  }): Promise<boolean>;
}

export class RegistryToolAuthorization implements ToolAuthorizationPort {
  constructor(
    private readonly policies: PermissionPolicyResolver,
    private readonly grants?: ApprovalGrantReader,
    private readonly authenticatedOwnerUserId?: string,
    private readonly availableToolIds: ReadonlySet<string> = new Set(),
    private readonly reviewedGit?: import("@repo/shared-types").ReviewedGitPort,
  ) {}

  // A reused grant has no worker approval receipt. Keep its exact call binding
  // inside this turn and consume it only once, outside model-controlled input.
  private readonly issueReads = new Map<string, {
    binding: string; matcherKey: string; revision: number;
    expiresAtMs: number;
    checkGrant?: () => Promise<boolean>;
  }>();

  takeIssueBinding(callId: string, matcherKey: string, approval?: WorkerToolApproval | null) {
    const read = this.issueReads.get(callId);
    this.issueReads.delete(callId);
    if (!read || read.matcherKey !== matcherKey || read.revision !== (this.policies.revision?.() ?? 0) ||
        (read.checkGrant ? approval != null : !approval || approval.decidedBy !== this.authenticatedOwnerUserId ||
          approval.requestMetadata.issueReadBinding !== read.binding)) return undefined;
    const assertCanDispatch = (accessExpiresAtMs?: number) => {
      if (accessExpiresAtMs !== undefined) read.expiresAtMs = Math.min(read.expiresAtMs, accessExpiresAtMs);
      if (!Number.isSafeInteger(read.expiresAtMs) || !(read.expiresAtMs > Date.now()))
        throw new Error("GitHub issue authorization expired.");
      if (read.revision !== (this.policies.revision?.() ?? 0))
        throw new Error("GitHub issue permissions changed.");
    };
    return {
      issueReadBinding: read.binding,
      assertCanDispatch,
      prepareRelease: async () => {
        if (read.checkGrant && !await read.checkGrant()) throw new Error("GitHub issue grant expired.");
        const current = await this.grants?.issueReadAccess?.();
        if (!current || current.binding !== read.binding) throw new Error("GitHub issue access changed.");
        return () => assertCanDispatch(current.expiresAtMs);
      },
    };
  }

  async authorize(
    input: Parameters<ToolAuthorizationPort["authorize"]>[0],
  ): Promise<ToolAuthorizationResult> {
    const resolved = resolveRegisteredToolCall(input.toolCall);
    if (resolved.status === "rejected") {
      return resolved;
    }
    if (input.run.mode === "plan" && (
      !isPlanInspectionTool(resolved.definition.id) ||
      isPrivatePlanPath(resolved.toolCall.input.path) ||
      resolved.definition.sandboxClass !== "read" ||
      !this.availableToolIds.has(resolved.definition.id)
    )) {
      return reject("tool_policy_denied", "Plan can only inspect the selected workspace.");
    }
    // Registration alone does not mean this turn has the integration.
    // Check before creating any approval or consulting stored grants.
    const internal = resolved.definition.route.plugin === "internal";
    const internalApproval = internal && resolved.definition.id !== "tool_discover";
    // Cloud search requires a fresh gateway receipt. Local search can recheck
    // an exact approved query against its canonical workspace before dispatch.
    const localSearch = resolved.definition.id === "web_search" &&
      Boolean(this.grants?.workspaceGrantedAt) && this.grants?.supportsTool?.("web_search") === true;
    const singleUse = internalApproval && !localSearch;
    if (input.run.mode === "auto_edit" && this.availableToolIds.size > 0 && !this.availableToolIds.has(resolved.definition.id))
      return reject("tool_policy_denied", "Tool unavailable for this turn or not selected.");
    if (internal && (
      input.run.mode !== "auto_edit" ||
      input.run.executionCapability !== "repository" ||
      !this.availableToolIds.has(resolved.definition.id)
    )) {
      return reject("tool_policy_denied", `${resolved.definition.title} is unavailable for this turn.`);
    }
    if (isReadOnlyMutation(input.run.mode, resolved.definition)) {
      return reject(
        "tool_policy_denied",
        `Run mode "${input.run.mode}" does not permit mutating tool "${resolved.definition.id}".`,
      );
    }

    const revision = this.policies.revision?.() ?? 0;
    const policy = await this.policies.resolve(input.run.permissionProfileId);
    if (revision !== (this.policies.revision?.() ?? 0)) {
      return reject("tool_policy_denied", "Permissions changed while reviewing this action.");
    }
    const decision = evaluatePermission(
      policy,
      buildPermissionRequest(resolved.definition, resolved.toolCall.input),
    );
    if (decision.effect === "deny") {
      return reject("tool_policy_denied", decision.reason);
    }
    const issue = resolved.definition.id === "github_issue_get";
    const commit = resolved.definition.id === "git_commit";
    if ((internalApproval || commit || issue) && decision.effect !== "ask") {
      return reject("tool_policy_denied", `${resolved.definition.title} requires explicit approval.`);
    }
    if (decision.effect === "allow") {
      return { status: "authorized", toolCall: resolved.toolCall };
    }
    if (decision.matchedRule?.reviewer === "workspace_edit" && !singleUse &&
        input.run.mode === "auto_edit" && input.run.executionCapability === "repository" &&
        resolved.definition.sandboxClass === "write" && resolved.definition.route.plugin === "filesystem" &&
        isRoutineWorkspaceEdit(resolved.definition.id, resolved.toolCall.input)) {
      return { status: "authorized", toolCall: resolved.toolCall };
    }
    const matcherKey = await createGrantMatcherKey(
      resolved.definition.id,
      resolved.toolCall.input,
    );
    const toolId = resolved.definition.id;
    if (commit) {
      if (!this.reviewedGit || !this.availableToolIds.has(toolId) ||
          input.run.mode !== "auto_edit" || input.run.executionCapability !== "repository" ||
          !hasAuthenticatedGrantIdentity(input.run, this.authenticatedOwnerUserId))
        return reject("tool_policy_denied", "Commit review requires an authenticated repository turn.");
      const ask = mapAskDecision(decision, resolved, input, matcherKey);
      if (ask.status !== "approval_required") return ask;
      try {
        const review = CommitReviewSchema.parse(await this.reviewedGit.prepare(resolved.toolCall.toolCallId,
          ask.request.approvalId, resolved.toolCall.input));
        if (review.workspaceId !== input.run.workspaceId || review.toolCallId !== resolved.toolCall.toolCallId ||
            review.approvalId !== ask.request.approvalId || review.expiresAt <= Date.now() ||
            revision !== (this.policies.revision?.() ?? 0)) throw new Error("Review changed");
        return { ...ask, requiresPublicationSettlement: true, request: { ...ask.request,
          question: "Commit these exact staged changes once? Review the full before and after text, modes and author.",
          metadata: { ...ask.request.metadata, commitReview: JsonRecordSchema.parse(review) },
        } };
      } catch {
        const failure = toPublicProtocolError({ code: "command_failed", retryable: false, details: { reason: "git_review_unavailable" } });
        return { ...reject("tool_policy_denied", failure.message), failure };
      }
    }
    const grants = !singleUse && this.grants?.supportsTool?.(toolId) !== false &&
      input.run.mode === "auto_edit" && input.run.executionCapability === "repository" &&
      hasAuthenticatedGrantIdentity(input.run, this.authenticatedOwnerUserId)
      ? this.grants : undefined;
    const access = issue ? await grants?.issueReadAccess?.() : undefined;
    const binding = access?.binding;
    const callId = resolved.toolCall.toolCallId;
    if (issue && (!grants?.matchingDecisionMs || !binding || !/^[a-f0-9]{64}$/.test(binding)))
      return reject("tool_policy_denied", "A current GitHub issue authorization is required.");
    const resource = grants && grantResource(toolId, resolved.toolCall.input, matcherKey, binding ?? undefined);
    if (!resource || !grants) return mapAskDecision(decision, resolved, input, matcherKey);

    const { keys, workspaceEditKey } = await grantKeys(resource, input.run, grants.workspaceGrantedAt, revision);
    const lifetimeMs = grantMinutes * 60_000;
    const query = (key: string) => ({
      threadId: input.run.threadId,
      workspaceId: input.run.workspaceId,
      userId: input.run.userId,
      matcherKey: key,
      workspaceEditKey,
      validAfter: new Date(Date.now() - lifetimeMs).toISOString(),
    });
    const coverage = () => Promise.all(keys.map(key => grants.hasMatchingInChatGrant(query(key))));
    // Pin this call to the original decisions. A later refresh can cover only a new call.
    const deadlines = access ? await Promise.all(keys.map(async key => {
      const at = await grants.matchingDecisionMs?.(query(key));
      return typeof at === "number" && Number.isSafeInteger(at) && at > 0 && at <= Date.now()
        ? at + lifetimeMs : 0;
    })) : undefined;
    const covered = deadlines ? deadlines.map(end => end > Date.now()) : await coverage();
    if (revision !== (this.policies.revision?.() ?? 0)) {
      return reject("tool_policy_denied", "Permissions changed while reviewing this action.");
    }
    const reused = covered.length > 0 && covered.every(Boolean);
    if (access && deadlines) {
      if (this.issueReads.has(callId)) return reject("tool_policy_denied", "Duplicate GitHub issue request.");
      this.issueReads.set(callId, {
        binding: access.binding, matcherKey, revision,
        expiresAtMs: reused ? Math.min(access.expiresAtMs, ...deadlines) : access.expiresAtMs,
        checkGrant: reused ? async () => (await coverage()).every(Boolean) : undefined,
      });
    }
    if (reused) {
      return { status: "authorized", toolCall: resolved.toolCall };
    }
    const missing = resource.targets.filter((_, index) => !covered[index]);
    const lifetime = grants.workspaceGrantedAt && !revision ? "this chat and workspace" : "this run";
    const duration = `Up to ${grantMinutes} minutes in ${lifetime} with these permissions.`;
    return mapAskDecision(decision, resolved, input, matcherKey, {
      keys: keys.filter((_, index) => !covered[index]),
      workspaceGrantedAt: grants.workspaceGrantedAt,
      issueReadBinding: binding ?? undefined,
      label: resource.label,
      description: `${resource.description} ${duration}`,
      workspaceEditKey,
      duration,
      missingPaths: resource.kind === "replace" && missing.length < keys.length ? missing : [],
    });
  }
}

type AuthorizationInput = Parameters<ToolAuthorizationPort["authorize"]>[0];
type RegisteredToolCall = {
  status: "registered";
  definition: ToolDefinition;
  toolCall: AuthorizationInput["toolCall"];
};

function resolveRegisteredToolCall(
  toolCall: AuthorizationInput["toolCall"],
):
  | RegisteredToolCall
  | Extract<ToolAuthorizationResult, { status: "rejected" }> {
  const definition = codingToolRegistry.getDefinition(toolCall.toolName);
  if (definition === null) {
    return reject(
      "tool_not_registered",
      `Tool "${toolCall.toolName}" is not registered.`,
    );
  }
  const parsedInput = definition.inputSchema.safeParse(toolCall.input);
  if (!parsedInput.success) {
    return reject(
      "invalid_tool_input",
      definition.id === "mcp_call" && parsedInput.error.issues.some(issue => issue.message === MCP_CALL_SIZE_HINT)
        ? MCP_CALL_SIZE_HINT
        : `Input for tool "${definition.id}" does not match its registered schema.`,
    );
  }
  return {
    status: "registered",
    definition,
    toolCall: {
      ...toolCall,
      input: JsonRecordSchema.parse(parsedInput.data),
      display: LifecycleToolDisplaySchema.parse({
        title: definition.title,
        family: resolveWorkflowFamily(definition),
        namespace: definition.route.action,
        ...buildSafeInputSummary(definition, parsedInput.data),
      }),
    },
  };
}

function resolveWorkflowFamily(
  definition: ToolDefinition,
): LifecycleToolFamily {
  if (definition.id === "mcp_call") return "mcp";
  if (definition.id === "web_search" || isPullRequestTool(definition.id)) return "web";
  if (definition.evidenceKinds.includes("file_edit")) return "edit";
  if (definition.evidenceKinds.includes("file_search")) return "search";
  if (definition.evidenceKinds.includes("file_read")) return "read";
  if (definition.evidenceKinds.includes("git_diff")) return "git";
  if (definition.evidenceKinds.includes("git_status")) return "git";
  if (definition.evidenceKinds.includes("command_run")) return "shell";
  if (
    definition.route.plugin === "github" ||
    definition.route.plugin === "github_cli"
  ) {
    return "web";
  }
  return "generic";
}

function buildSafeInputSummary(
  definition: ToolDefinition,
  input: unknown,
): { inputSummary: string } | Record<string, never> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const family = resolveWorkflowFamily(definition);
  const record = input as Record<string, unknown>;
  if (definition.id === "mcp_call") {
    return { inputSummary: `${record.server} / ${record.tool}` };
  }
  if (definition.id === "web_search") return { inputSummary: String(record.query) };
  if (definition.id === "shell_session") {
    return { inputSummary: record.action === "stop" ? "Stop command" : "Check command output" };
  }
  if (definition.id === "run_executable") {
    return {
      inputSummary: JSON.stringify({
        executable: record.executable,
        args: record.args,
        cwd: record.cwd ?? ".",
      }).slice(0, 280),
    };
  }
  const candidateKeys =
    family === "read" || family === "edit"
      ? ["path", "filePath", "file"]
      : family === "search"
        ? ["query", "pattern", "path"]
        : family === "git"
          ? ["operation", "action"]
          : [];
  for (const key of candidateKeys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() && !value.includes("\n")) {
      return { inputSummary: value.trim().slice(0, 280) };
    }
  }
  return {};
}

function mapAskDecision(
  decision: Extract<PolicyDecisionResult, { effect: "ask" }>,
  resolved: RegisteredToolCall,
  input: AuthorizationInput,
  matcherKey: string,
  grant?: {
    keys: string[];
    issueReadBinding?: string;
    workspaceGrantedAt: string | undefined;
    label: string;
    description: string;
    missingPaths: string[];
    workspaceEditKey?: string;
    duration: string;
  },
): ToolAuthorizationResult {
  const { definition, toolCall } = resolved;
  const category = resolveApprovalCategory(definition);
  const presentation = buildApprovalExecutionPresentation(definition, toolCall.input);
  return {
    status: "approval_required",
    toolCall,
    request: {
      approvalId: createApprovalId(toolCall.toolCallId),
      itemId: createApprovalItemId(toolCall.toolCallId),
      question: grant?.missingPaths.length
        ? `Allow this edit? Additional access needed for ${grant.missingPaths.join(", ")}.`
        : approvalQuestion(definition, toolCall.input, decision.approval.prompt),
      options: [
        {
          id: "approve",
          label: "Approve",
          description: "Allow this exact tool call",
        },
        ...(grant ? [{
          id: "allow_matching_in_chat",
          label: grant.label,
          description: grant.description,
        }] : []),
        ...(grant?.workspaceEditKey ? [{
          id: "allow_workspace_edits_in_chat",
          label: "Allow small workspace edits",
          description: `Small replacements in other code and text files too. Sensitive or whole-file changes still ask. ${grant.duration}`,
        }] : []),
        { id: "deny", label: "Deny", description: null },
      ],
      metadata: {
        toolName: definition.id,
        action: definition.permissionMetadata.action ?? definition.id,
        ...(category ? { category } : {}),
        ...(presentation ? { presentation } : {}),
        riskLevel: decision.riskLevel,
        permissionProfileId: input.run.permissionProfileId,
        grantMatcherKey: matcherKey,
        grantWorkspaceId: input.run.workspaceId,
        ...(grant?.issueReadBinding ? { issueReadBinding: grant.issueReadBinding } : {}),
        ...(grant ? { grantResourceKeys: grant.keys } : {}),
        ...(grant?.workspaceEditKey ? { grantWorkspaceEditKey: grant.workspaceEditKey } : {}),
        ...(grant?.workspaceGrantedAt ? { grantWorkspaceGrantedAt: grant.workspaceGrantedAt } : {}),
      },
    },
  };
}

function approvalQuestion(definition: ToolDefinition, input: Record<string, unknown>, prompt: string) {
  if (isPullRequestTool(definition.id)) {
    const { owner, repo, number, ...changes } = input;
    const target = `${owner}/${repo}#${number}`;
    const question = `${definition.title} for ${target} on GitHub?`;
    if (definition.id === "github_pr_attach") return question;
    const { body, ...fields } = changes;
    const summary = Object.keys(fields).length ? "\n" + JSON.stringify(fields) : "";
    const bodyText = typeof body === "string" ? "\nPR body " + JSON.stringify(body) : "";
    const full = question + summary + bodyText;
    return full.length <= 2000 ? full : full.slice(0, 1940) + "… (PR body preview truncated)";
  }
  if (definition.route.plugin === "github" || definition.route.plugin === "github_cli") {
    const target = input.actionsRunId ?? input.actionsJobId ?? input.number;
    const reference = typeof target === "number" ? `#${target}` : "";
    return `Allow “${definition.title}” for ${input.owner}/${input.repo}${reference} on GitHub?`;
  }
  if (definition.id === "mcp_call") return `${prompt}\n${JSON.stringify(input)}`;
  if (definition.id === "web_search") {
    return `Send this search query to Exa (${new URL(WEB_SEARCH_ENDPOINT).hostname})?\n${JSON.stringify(input.query)}`;
  }
  return prompt;
}

function resolveApprovalCategory(
  definition: ToolDefinition,
): RiskyActionCategory | undefined {
  if (definition.id === "mcp_call" || definition.id === "run_executable") return "outside_workspace";
  switch (definition.permissionMetadata.domain) {
    case "command":
      return "shell_command";
    case "git":
      return "git_mutation";
    case "network":
    case "external_service":
      return "network_external";
    case "tool":
      return definition.sandboxClass === "write"
        ? "filesystem_write"
        : undefined;
    case "path":
    case "package_manager":
    case "secret":
      return undefined;
  }
}

function buildApprovalExecutionPresentation(
  definition: ToolDefinition,
  input: Record<string, unknown>,
) {
  if (definition.id === "bash" && typeof input.command === "string") {
    return ApprovalExecutionPresentationSchema.parse({
      kind: "shell",
      title: definition.title,
      command: sanitizeRuntimeEventText(input.command),
      cwd: sanitizeRuntimeEventText(readString(input.cwd) ?? "."),
    });
  }
  if (definition.sandboxClass === "write") {
    const paths = definition.id === "multi_edit"
      ? MULTI_EDIT_TOOL_INPUT_SCHEMA.parse(input).edits.map((edit) => edit.path)
      : typeof input.path === "string" ? [input.path] : [];
    if (paths.length) {
      return ApprovalExecutionPresentationSchema.parse({
        kind: "files",
        title: definition.title,
        paths: paths.map(sanitizeRuntimeEventText),
      });
    }
  }
  if (definition.id !== "run_executable") return null;
  const parsed = RUN_EXECUTABLE_TOOL_INPUT_SCHEMA.parse(input);
  return ApprovalExecutionPresentationSchema.parse({
    kind: "executable",
    title: definition.title,
    executable: parsed.executable,
    args: parsed.args,
    cwd: parsed.cwd ?? ".",
  });
}

export async function createGrantMatcherKey(
  toolId: string,
  input: Record<string, unknown>,
): Promise<string> {
  // The model's explanation is not executed. Keep all other fields byte-exact.
  const matchingInput = { ...input };
  if (toolId === "bash" || toolId === "run_executable") delete matchingInput.description;
  return `input:${toolId}:sha256:${await digest(stableJson(matchingInput))}`;
}

function hasAuthenticatedGrantIdentity(
  run: AuthorizationInput["run"],
  authenticatedOwnerUserId: string | undefined,
): boolean {
  return (
    typeof run.userId === "string" &&
    run.userId.trim().length > 0 &&
    authenticatedOwnerUserId === run.userId &&
    typeof run.threadId === "string" &&
    run.threadId.trim().length > 0 &&
    typeof run.workspaceId === "string" &&
    run.workspaceId.trim().length > 0
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) as string;
}

function isReadOnlyMutation(
  mode: RunMode,
  definition: ToolDefinition,
): boolean {
  return (
    READ_ONLY_RUN_MODES.has(mode) && definition.parallelism !== "parallel_safe"
  );
}

function buildPermissionRequest(
  definition: ToolDefinition,
  input: Record<string, unknown>,
): PermissionRequest {
  const { domain, subject, action } = definition.permissionMetadata;
  switch (domain) {
    case "command":
      return { domain, command: readString(input.command) ?? subject };
    case "path":
      return {
        domain,
        path: readString(input.path) ?? subject,
        operation: definition.sandboxClass === "read" ? "read" : "write",
      };
    case "network":
      return {
        domain,
        url: isPullRequestTool(definition.id) ? `https://api.github.com/repos/${input.owner}/${input.repo}/pulls/${input.number}`
          : definition.id === "web_search" ? WEB_SEARCH_ENDPOINT : buildNetworkUrl(input, subject),
        operation: "fetch",
      };
    case "git":
      return { domain, operation: action ?? subject };
    case "package_manager":
      return { domain, manager: subject, operation: action ?? subject };
    case "secret":
      return { domain, secretRef: subject, operation: "use" };
    case "external_service":
      return { domain, service: subject, operation: action ?? subject };
    case "tool":
      return { domain, toolName: subject, action };
  }
}

function buildNetworkUrl(
  input: Record<string, unknown>,
  fallbackPath: string,
): string {
  const directUrl = readString(input.url);
  if (directUrl) {
    return directUrl;
  }
  const owner = readString(input.owner);
  const repo = readString(input.repo);
  return owner && repo
    ? `https://github.com/${owner}/${repo}`
    : `https://github.com/${fallbackPath}`;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function createApprovalId(toolCallId: string) {
  return ApprovalIdSchema.parse(toolCallId.replace(/^toolcall_/, "appr_"));
}

function createApprovalItemId(toolCallId: string) {
  return ItemIdSchema.parse(toolCallId.replace(/^toolcall_/, "itm_approval_"));
}

function reject(
  code: Extract<ToolAuthorizationResult, { status: "rejected" }>["code"],
  reason: string,
): Extract<ToolAuthorizationResult, { status: "rejected" }> {
  return { status: "rejected", code, reason };
}
