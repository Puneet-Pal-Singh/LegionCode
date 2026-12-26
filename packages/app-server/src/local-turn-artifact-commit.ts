import {
  CommitTurnArtifactRequestSchema,
  CommitTurnArtifactResponseSchema,
  type CommitTurnArtifactRequest,
  type CommitTurnArtifactResponse,
} from "@repo/platform-protocol";
import { GitServiceError } from "@repo/git-service/errors";
import { LocalGitOperationError, type LocalGitService } from "./local-git.js";
import type { LocalTurnArtifactReads } from "./local-turn-artifact-reads.js";
import { AppServerOperationError } from "./server.js";

type CommitOperation = LocalGitService["commit"];
type CommitReceipt = Awaited<ReturnType<CommitOperation>> &
  Pick<CommitTurnArtifactResponse, "cleanupStatus">;

const NANOSECONDS_PER_MILLISECOND = 1_000_000n;

export function savedCommitWaitMs(deadlineNs: bigint): number {
  const remainingNs = deadlineNs - process.hrtime.bigint();
  return remainingNs <= 0n
    ? 0
    : Number(
        (remainingNs + NANOSECONDS_PER_MILLISECOND - 1n) /
          NANOSECONDS_PER_MILLISECOND,
      );
}

/** Scope translation only. The existing read owner authorizes the saved source;
 * the injected Git owner still verifies publication, grant and mutation safety.
 * Trusted composition must leave this service absent while mutations are blocked.
 */
export class LocalTurnArtifactCommitService {
  constructor(
    private readonly options: {
      readonly reads: Pick<LocalTurnArtifactReads, "getTurnDiffArtifact">;
      readonly deliveryTimeoutMs?: number;
      readonly git: {
        commit(command: Parameters<CommitOperation>[0], deadlineNs?: bigint): Promise<CommitReceipt>;
      };
    },
  ) {}

  async commitTurnArtifact(
    input: CommitTurnArtifactRequest,
  ): Promise<CommitTurnArtifactResponse> {
    const deadlineNs = this.options.deliveryTimeoutMs === undefined
      ? undefined
      : process.hrtime.bigint() +
        BigInt(this.options.deliveryTimeoutMs) * NANOSECONDS_PER_MILLISECOND;
    const request = CommitTurnArtifactRequestSchema.parse(input);
    const source = await this.readSource(request.turnId, deadlineNs);
    if (!source) {
      throw new AppServerOperationError(
        409,
        "conflict",
        "The selected turn has no published immutable diff",
        "artifact_unavailable",
        false,
      );
    }
    if (
      source.admission.turn.id !== request.turnId ||
      source.diff.turnId !== request.turnId
    ) {
      throw new AppServerOperationError(
        503,
        "server_unavailable",
        "Saved turn artifact identity could not be verified",
        "identity_mismatch",
        false,
      );
    }
    const changed = source.diff.files.filter((file) => file.status !== "unchanged");
    const selected = request.selection.kind === "all"
      ? changed
      : request.selection.paths.map((path) => {
          const file = changed.find((entry) => entry.path === path);
          if (!file) {
            throw new AppServerOperationError(
              400,
              "invalid_request",
              "Selected paths must belong to the saved turn changes",
              "artifact_selection_invalid",
              false,
            );
          }
          return file;
        });
    // A saved rename is one change: its old and new entries travel together.
    const paths = [...new Set(selected.flatMap((file) =>
      file.status === "renamed" && file.previousPath !== null
        ? [file.path, file.previousPath]
        : [file.path],
    ))];
    if (paths.length === 0) {
      throw new AppServerOperationError(
        409, "conflict", "The selected turn has no saved changes to commit",
        "artifact_unavailable", false,
      );
    }
    // A delayed source read must never open an already expired commit.
    if (deadlineNs !== undefined && process.hrtime.bigint() >= deadlineNs)
      throw preparationTimedOut();
    // The shared read just reauthorized this exact admission. No asynchronous
    // work intervenes before the Git owner's own grant/publication checks.
    try {
      const command: Parameters<CommitOperation>[0] = {
        workspaceId: source.admission.run.workspaceId,
        threadId: source.admission.run.threadId,
        runId: source.admission.run.id,
        turnId: source.admission.turn.id,
        runAttemptId: source.admission.runAttemptId,
        artifactId: source.artifactId,
        paths,
        message: request.message,
        author: request.author,
      };
      const committed = await (deadlineNs === undefined
        ? this.options.git.commit(command)
        : this.options.git.commit(command, deadlineNs));
      // A grant change after an irreversible commit must not discard its actual
      // receipt. This adapter never manufactures a terminal event or retries Git.
      const result = CommitTurnArtifactResponseSchema.safeParse({
        turnId: request.turnId,
        artifactId: source.artifactId,
        commitSha: committed.commitSha,
        branchName: committed.branchName,
        ...(request.includeCleanupStatus && committed.cleanupStatus
          ? { cleanupStatus: committed.cleanupStatus }
          : {}),
      });
      if (!result.success) throw indeterminate();
      return result.data;
    } catch (error) {
      throw transportFailure(error);
    }
  }

  private readSource(turnId: CommitTurnArtifactRequest["turnId"], deadlineNs?: bigint) {
    const original = this.options.reads.getTurnDiffArtifact({ turnId });
    if (deadlineNs === undefined) return original;
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(preparationTimedOut()), savedCommitWaitMs(deadlineNs));
    });
    return Promise.race([original, timeout]).finally(() => clearTimeout(timer));
  }
}

function preparationTimedOut(): AppServerOperationError {
  return new AppServerOperationError(
    503,
    "server_unavailable",
    "Saved artifact commit preparation exceeded its deadline",
    "git_commit_preparation_timeout",
    false,
  );
}

function transportFailure(error: unknown): AppServerOperationError {
  if (error instanceof LocalGitOperationError) {
    const messages: Record<LocalGitOperationError["code"], string> = {
      workspace_unavailable: "The workspace grant is unavailable",
      artifact_unavailable: "The saved artifact is unavailable",
      identity_mismatch: "Saved artifact identity could not be verified",
      artifact_conflict: "The saved artifact conflicts with the repository",
      commit_identity_required: "A commit author is required",
    };
    const invalid = error.code === "commit_identity_required";
    const unavailable = error.code === "identity_mismatch";
    return new AppServerOperationError(
      invalid ? 400 : unavailable ? 503 : 409,
      invalid
        ? "invalid_request"
        : unavailable
          ? "server_unavailable"
          : "conflict",
      messages[error.code],
      error.code,
      false,
    );
  }
  if (error instanceof GitServiceError) {
    if (error.code === "git_commit_indeterminate") return indeterminate();
    const conflict = ["git_artifact_conflict"].includes(error.code);
    const invalid = ["invalid_branch_ref", "invalid_git_input"].includes(
      error.code,
    );
    return new AppServerOperationError(
      conflict ? 409 : invalid ? 400 : 503,
      conflict
        ? "conflict"
        : invalid
          ? "invalid_request"
          : "server_unavailable",
      "The saved artifact commit could not be completed",
      error.code,
      false,
    );
  }
  // The commit owner was invoked. An untyped exception is not proof that HEAD
  // stayed unchanged, including failures while reading or validating its receipt.
  return indeterminate();
}

function indeterminate(): AppServerOperationError {
  return new AppServerOperationError(
    503,
    "server_unavailable",
    "Saved artifact commit outcome is unknown; do not retry automatically",
    "git_commit_indeterminate",
    false,
  );
}
