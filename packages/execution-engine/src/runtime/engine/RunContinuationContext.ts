import type {
  AgenticLoopToolLifecycleEvent,
  RepositoryContext,
  RunContinuationState,
  RunWorkspaceBootstrapState,
} from "../types.js";
import type { Run } from "../run/index.js";

const CONTINUATION_PROMPT_PATTERN =
  /^\s*(?:continue|continue\?|go on|resume|retry|try again|finish (?:it|that)|do it|same repo|pick up where you left off)\b/i;

export function createRunContinuationState(
  run: Run,
): RunContinuationState | undefined {
  const toolLifecycle = run.metadata.agenticLoop?.toolLifecycle ?? [];
  const baselineRestorableEdits =
    run.metadata.workspaceBootstrap?.clonedDuringBootstrap
      ? run.metadata.continuation?.restorableEdits
      : undefined;
  const restorableEdits = collectRestorableEdits(
    toolLifecycle,
    baselineRestorableEdits,
  );
  const completedFiles = [
    ...new Set(
      toolLifecycle.flatMap((event) =>
        event.status === "completed" && event.metadata?.family === "edit"
          ? [event.metadata.filePath]
          : [],
      ),
    ),
  ];
  const completedGitSteps = [
    ...new Set(
      toolLifecycle.flatMap((event) => {
        if (event.status !== "completed") {
          return [];
        }
        const summary = summarizeCompletedGitStep(event);
        return summary ? [summary] : [];
      }),
    ),
  ];
  const failedEvent = [...toolLifecycle]
    .reverse()
    .find((event) => event.status === "failed");
  const hasTrustedGitCommitIdentity =
    hasVerifiedGitHubProfileCommitIdentity(toolLifecycle);

  if (
    !run.metadata.prompt &&
    !run.output?.content &&
    completedFiles.length === 0 &&
    restorableEdits.length === 0 &&
    completedGitSteps.length === 0 &&
    !failedEvent
  ) {
    return undefined;
  }

  return {
    previousPrompt: run.metadata.prompt,
    previousOutput: run.output?.content,
    previousStopReason: run.metadata.agenticLoop?.stopReason,
    completedFiles,
    restorableEdits,
    completedGitSteps,
    hasTrustedGitCommitIdentity,
    activeBranch: resolveActiveBranch(run),
    failedToolName: failedEvent?.toolName,
    failedToolDetail: failedEvent?.detail,
    failedCommand:
      failedEvent?.metadata?.family === "shell"
        ? failedEvent.metadata.command
        : undefined,
    recordedAt: new Date().toISOString(),
  };
}

function collectRestorableEdits(
  toolLifecycle: AgenticLoopToolLifecycleEvent[] | undefined,
  baselineEdits: Array<{ filePath: string; content: string }> = [],
): Array<{ filePath: string; content: string }> {
  const latestByFile = new Map<string, { filePath: string; content: string }>();
  for (const edit of baselineEdits) {
    if (
      typeof edit.filePath !== "string" ||
      edit.filePath.trim().length === 0 ||
      typeof edit.content !== "string"
    ) {
      continue;
    }
    latestByFile.set(edit.filePath, {
      filePath: edit.filePath,
      content: edit.content,
    });
  }

  if (!toolLifecycle) {
    return Array.from(latestByFile.values());
  }

  for (const event of toolLifecycle) {
    if (event.status !== "completed" || event.metadata?.family !== "edit") {
      continue;
    }
    const restorationContent = event.metadata.restorationContent;
    if (
      typeof event.metadata.filePath !== "string" ||
      event.metadata.filePath.trim().length === 0 ||
      typeof restorationContent !== "string"
    ) {
      continue;
    }
    latestByFile.set(event.metadata.filePath, {
      filePath: event.metadata.filePath,
      content: restorationContent,
    });
  }

  return Array.from(latestByFile.values());
}

export function buildAgenticLoopWorkspaceContext(input: {
  repositoryContext?: RepositoryContext;
  prompt: string;
  continuation?: RunContinuationState;
  workspaceBootstrap?: RunWorkspaceBootstrapState;
}): string | undefined {
  const lines = buildRepositoryContextLines(input.repositoryContext);
  appendWorkspaceBootstrapLines(lines, input.workspaceBootstrap);
  const continuation = shouldApplyContinuationContext(
    input.prompt,
    input.continuation,
  )
    ? input.continuation
    : undefined;

  if (continuation) {
    lines.push(
      "Continuation context: This follow-up turn is on the same workspace state. Continue from the last completed work instead of restarting from scratch.",
    );
    lines.push(`Previous request: ${continuation.previousPrompt}`);

    if (continuation.completedFiles.length > 0) {
      lines.push(
        `Files already changed in the workspace: ${continuation.completedFiles.join(", ")}`,
      );
    }

    if (continuation.completedGitSteps.length > 0) {
      lines.push("Git progress already completed in this workspace:");
      for (const step of continuation.completedGitSteps) {
        lines.push(`- ${step}`);
      }
    }

    if (continuation.activeBranch) {
      lines.push(`Previous branch: ${continuation.activeBranch}`);
    }

    if (continuation.failedToolName && continuation.failedToolDetail) {
      lines.push(
        `Previous failure: ${summarizeLine(
          continuation.failedToolDetail,
        )}`,
      );
    }

    if (continuation.previousOutput) {
      lines.push(
        `Previous assistant summary: ${summarizeLine(continuation.previousOutput)}`,
      );
    }

    if (
      isLocalDiffScopeDecisionFailure(continuation) &&
      !hasExplicitScopeResponse(input.prompt)
    ) {
      lines.push(
        "Clarify which files are in scope before making changes.",
      );
    }

    lines.push(
      "Do not repeat successful inspection or rewrite already-updated files unless the current workspace proves the change is missing.",
    );
  }

  if (lines.length === 0) {
    return undefined;
  }

  return lines.join("\n");
}

function buildRepositoryContextLines(
  repositoryContext: RepositoryContext | undefined,
): string[] {
  if (!repositoryContext) {
    return [];
  }

  const repoName =
    repositoryContext.owner && repositoryContext.repo
      ? `${repositoryContext.owner}/${repositoryContext.repo}`
      : (repositoryContext.repo ?? repositoryContext.owner);
  const lines: string[] = [];

  if (repoName) {
    lines.push(`Repository: ${repoName}`);
  }

  if (repositoryContext.branch) {
    lines.push(`Branch: ${repositoryContext.branch}`);
  }

  return lines;
}

function shouldApplyContinuationContext(
  prompt: string,
  continuation: RunContinuationState | undefined,
): continuation is RunContinuationState {
  if (!continuation) {
    return false;
  }

  return CONTINUATION_PROMPT_PATTERN.test(prompt.trim());
}

function summarizeLine(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= 180) {
    return normalized;
  }
  return `${normalized.slice(0, 177)}...`;
}

function appendWorkspaceBootstrapLines(
  lines: string[],
  workspaceBootstrap: RunWorkspaceBootstrapState | undefined,
): void {
  if (!workspaceBootstrap) {
    return;
  }

  if (!workspaceBootstrap.requested) {
    lines.push(
      "Workspace bootstrap state: skipped (no repository context was selected for this turn).",
    );
    return;
  }

  const readiness = workspaceBootstrap.ready ? "ready" : "blocked";
  const modeSuffix = workspaceBootstrap.mode
    ? `, mode=${workspaceBootstrap.mode}`
    : "";
  lines.push(
    `Workspace bootstrap state: ${readiness} (status=${workspaceBootstrap.status}${modeSuffix}).`,
  );

  if (workspaceBootstrap.expectedMiss) {
    lines.push(
      "Bootstrap note: the last bootstrap miss is expected startup noise, not a generic platform failure.",
    );
  }

  if (workspaceBootstrap.message) {
    lines.push(`Latest bootstrap detail: ${summarizeLine(workspaceBootstrap.message)}`);
  }
}

function isLocalDiffScopeDecisionFailure(
  continuation: RunContinuationState,
): boolean {
  if (
    continuation.failedToolName !== "git_stage" &&
    continuation.failedToolName !== "git_commit" &&
    continuation.failedToolName !== "git_push"
  ) {
    return false;
  }

  return /scope decision|diff scope|which files|target scope/i.test(
    continuation.failedToolDetail ?? "",
  );
}

function hasExplicitScopeResponse(prompt: string): boolean {
  return /\b(files?|scope|only|just|stage|commit|push)\b/i.test(prompt);
}

function summarizeCompletedGitStep(
  event: AgenticLoopToolLifecycleEvent,
): string | null {
  switch (event.toolName) {
    case "git_branch_create":
      return summarizeGitStep("Branch created", event.detail, event.metadata);
    case "git_commit":
      return summarizeGitStep("Commit created", event.detail, event.metadata);
    case "git_push":
      return summarizeGitStep("Branch pushed", event.detail, event.metadata);
    case "git_pull":
      return summarizeGitStep("Branch synced", event.detail, event.metadata);
    case "git_create_pull_request":
      return summarizeGitStep(
        "Pull request created",
        event.detail,
        event.metadata,
      );
    default:
      return null;
  }
}

function summarizeGitStep(
  label: string,
  detail: string | undefined,
  metadata: AgenticLoopToolLifecycleEvent["metadata"],
): string {
  const preview =
    metadata && "preview" in metadata && typeof metadata.preview === "string"
      ? summarizeLine(metadata.preview)
      : "";
  const normalizedDetail = detail ? summarizeLine(detail) : "";
  const suffix = preview || normalizedDetail;
  return suffix ? `${label}: ${suffix}` : label;
}

function hasVerifiedGitHubProfileCommitIdentity(
  toolLifecycle: AgenticLoopToolLifecycleEvent[],
): boolean {
  for (const event of [...toolLifecycle].reverse()) {
    if (event.status !== "completed" || event.toolName !== "git_commit") {
      continue;
    }
    if (event.metadata?.family !== "git") {
      continue;
    }
    return (
      event.metadata.commitIdentitySource === "github_profile" &&
      event.metadata.commitIdentityVerified === true
    );
  }

  return false;
}

function resolveActiveBranch(run: Run): string | undefined {
  const toolLifecycle = run.metadata.agenticLoop?.toolLifecycle ?? [];
  for (const event of [...toolLifecycle].reverse()) {
    if (event.status !== "completed") {
      continue;
    }
    const branch = readBranchFromLifecycleEvent(event);
    if (branch) {
      return branch;
    }
  }
  const repositoryBranch = run.input.repositoryContext?.branch?.trim();
  return repositoryBranch && repositoryBranch.length > 0
    ? repositoryBranch
    : undefined;
}

function readBranchFromLifecycleEvent(
  event: AgenticLoopToolLifecycleEvent,
): string | undefined {
  if (event.metadata?.family !== "git") {
    return undefined;
  }

  const directBranch = event.metadata.branch?.trim();
  if (directBranch) {
    return directBranch;
  }

  if (
    (event.toolName === "git_branch_create" ||
      event.toolName === "git_branch_switch" ||
      event.toolName === "git_pull" ||
      event.toolName === "git_push") &&
    typeof event.metadata.preview === "string"
  ) {
    const previewBranch = event.metadata.preview.trim();
    if (previewBranch.length > 0 && previewBranch !== "origin") {
      return previewBranch;
    }
  }

  return undefined;
}
