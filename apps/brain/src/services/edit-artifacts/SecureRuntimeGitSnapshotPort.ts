import type {
  RuntimeGitSnapshotPort,
  RuntimeGitWorkspaceSnapshot,
} from "@repo/runtime-kernel";
import type { ResumeWorkspaceSnapshotRef } from "@repo/platform-protocol";
import { SecureGitArtifactClient } from "./SecureGitArtifactClient";
import { ResumeWorkspaceSnapshotStore } from "../../runtime/task-workspaces/ResumeWorkspaceSnapshotStore";
import type { R2Bucket } from "@cloudflare/workers-types";
import type { NativeCheckoutSnapshotClient } from "../secure-execution/SecureExecutionSessionClient";

export interface ResumeWorkspaceSnapshotCaptureScope {
  readonly bucket: R2Bucket;
  readonly userId: string;
  readonly workspaceId: string;
  readonly threadId: string;
  readonly sourceRunId: string;
  readonly sourceTurnId: string;
  readonly sourceRunAttemptId: string;
  readonly baseSnapshotId: string;
  readonly baseCommitSha: string;
}

/**
 * Canonical runtime snapshot adapter for the secure cloud checkout.
 *
 * The runtime kernel owns turn boundaries and diff settlement. This adapter
 * only translates the secure Git service into that narrow runtime port.
 */
export class SecureRuntimeGitSnapshotPort implements RuntimeGitSnapshotPort {
  constructor(
    private readonly client: SecureGitArtifactClient,
    private readonly resumeCapture?: ResumeWorkspaceSnapshotCaptureScope,
    private readonly onStart?: (treeId: string) => void,
    private readonly clonedBase?: () => Pick<RuntimeGitWorkspaceSnapshot, "headSha" | "treeId"> | undefined,
  ) {}

  async captureStartSnapshot(input: SnapshotInput): Promise<RuntimeGitWorkspaceSnapshot> {
    // A pristine clone already has an authorized tree. Restored workspaces
    // and terminal snapshots always need the actual worktree contents.
    const base = this.clonedBase?.();
    const snapshot = base ? { ...input.workspace, ...base } : await this.captureSnapshot(input);
    this.onStart?.(snapshot.treeId);
    return snapshot;
  }

  async captureSnapshot(
    input: Parameters<RuntimeGitSnapshotPort["captureSnapshot"]>[0],
  ): Promise<RuntimeGitWorkspaceSnapshot> {
    const { treeSha: treeId, headSha } =
      await this.client.captureWorktreeSnapshot();
    return {
      runId: input.workspace.runId,
      filesystemRoot: input.workspace.filesystemRoot,
      headSha,
      treeId,
    };
  }

  async captureResumeSnapshot(input: {
    readonly workspace: {
      readonly runId: string;
      readonly filesystemRoot: string;
    };
    readonly terminal: RuntimeGitWorkspaceSnapshot;
  }): Promise<ResumeWorkspaceSnapshotRef> {
    const scope = this.resumeCapture;
    if (!scope || scope.sourceRunId !== input.workspace.runId) {
      throw new Error(
        "Interrupted workspace snapshot capture is not configured",
      );
    }
    const exported = await this.client.exportWorktreeSnapshotPatch({
      baseCommitSha: scope.baseCommitSha,
      terminalTreeSha: input.terminal.treeId,
    });
    return await new ResumeWorkspaceSnapshotStore(scope.bucket).write({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      threadId: scope.threadId,
      sourceRunId: scope.sourceRunId,
      sourceTurnId: scope.sourceTurnId,
      sourceRunAttemptId: scope.sourceRunAttemptId,
      baseSnapshotId: scope.baseSnapshotId,
      baseCommitSha: exported.baseCommitSha,
      terminalTreeSha: exported.terminalTreeSha,
      patch: exported.patch,
    });
  }

  async getSnapshotDiff(
    input: Parameters<RuntimeGitSnapshotPort["getSnapshotDiff"]>[0],
  ): Promise<Awaited<ReturnType<RuntimeGitSnapshotPort["getSnapshotDiff"]>>> {
    return await this.client.diffWorktreeSnapshots({
      startTree: input.start.treeId,
      terminalTree: input.terminal.treeId,
    });
  }
}

type SnapshotInput = Parameters<RuntimeGitSnapshotPort["captureSnapshot"]>[0];
type DiffInput = Parameters<RuntimeGitSnapshotPort["getSnapshotDiff"]>[0];
type SnapshotDiff = Awaited<ReturnType<RuntimeGitSnapshotPort["getSnapshotDiff"]>>;
type NativeSnapshotOperation = Exclude<Parameters<NativeCheckoutSnapshotClient>[0], { kind: "stop" }>;
type NativeSnapshotReceipt = Extract<Awaited<ReturnType<NativeCheckoutSnapshotClient>>, { kind: "capture" }>["receipt"];

/** One original Native checkout and admission. The kernel owns phase order;
 * this adapter owns the exact issued receipts passed back for the diff. */
export class SecureNativeRuntimeGitSnapshotPort implements RuntimeGitSnapshotPort {
  private original?: Promise<NativeCheckoutSnapshotClient>;
  private start?: Promise<NativeSnapshotReceipt>;
  private terminal?: Promise<NativeSnapshotReceipt>;
  private diff?: Promise<SnapshotDiff>;

  constructor(
    private readonly scope: {
      readonly runId: RuntimeGitWorkspaceSnapshot["runId"];
      readonly turnId: string;
      readonly filesystemRoot: string;
    },
    private readonly bindOriginal: () => Promise<NativeCheckoutSnapshotClient>,
    private readonly signal?: AbortSignal,
  ) {}

  async captureStartSnapshot(input: SnapshotInput): Promise<RuntimeGitWorkspaceSnapshot> {
    this.assertCaptureScope(input);
    this.start ??= this.capture("start");
    return this.project(await this.start);
  }

  async captureSnapshot(input: SnapshotInput): Promise<RuntimeGitWorkspaceSnapshot> {
    this.assertCaptureScope(input);
    if (!this.start) throw new Error("NATIVE_SNAPSHOT_START_REQUIRED");
    await this.start;
    this.terminal ??= this.capture("terminal");
    return this.project(await this.terminal);
  }

  async getSnapshotDiff(input: DiffInput): Promise<SnapshotDiff> {
    this.assertWorkspace(input.workspace);
    if (!this.start || !this.terminal) throw new Error("NATIVE_SNAPSHOT_RECEIPTS_REQUIRED");
    const [start, terminal] = await Promise.all([this.start, this.terminal]);
    this.assertReceiptMatches(input.start, start);
    this.assertReceiptMatches(input.terminal, terminal);
    this.diff ??= this.readDiff();
    return await this.diff;
  }

  private async capture(phase: NativeSnapshotReceipt["phase"]) {
    const result = await this.run({ kind: "capture", dispatch: { operationId: crypto.randomUUID(), phase } });
    if (result.kind !== "capture") throw new Error("NATIVE_SNAPSHOT_RECEIPT_MISMATCH");
    return result.receipt;
  }

  private async readDiff(): Promise<SnapshotDiff> {
    const result = await this.run({ kind: "diff", operationId: crypto.randomUUID() });
    if (result.kind !== "diff") throw new Error("NATIVE_SNAPSHOT_DIFF_UNAVAILABLE");
    return result.diff;
  }

  private async run(operation: NativeSnapshotOperation) {
    const { signal } = this;
    signal?.throwIfAborted();
    this.original ??= this.bindOriginal();
    const original = await this.original;
    signal?.throwIfAborted();
    const operationId = operation.kind === "capture" ? operation.dispatch.operationId : operation.operationId;
    let stop: Promise<unknown> | undefined;
    const requestStop = () => {
      stop ??= original({ kind: "stop", operationId }).catch(() => undefined);
    };
    const response = original(operation);
    signal?.addEventListener("abort", requestStop, { once: true });
    if (signal?.aborted) requestStop();
    try {
      const result = await response;
      signal?.throwIfAborted();
      return result;
    } finally {
      signal?.removeEventListener("abort", requestStop);
      // A Stop response does not settle the original capture or diff.
      await stop;
    }
  }

  private assertCaptureScope(input: SnapshotInput): void {
    this.assertWorkspace(input.workspace);
    if (input.snapshotKey !== this.scope.turnId) throw new Error("NATIVE_SNAPSHOT_SCOPE_MISMATCH");
  }

  private assertWorkspace(workspace: SnapshotInput["workspace"]): void {
    if (workspace.runId !== this.scope.runId || workspace.filesystemRoot !== this.scope.filesystemRoot)
      throw new Error("NATIVE_SNAPSHOT_SCOPE_MISMATCH");
  }

  private assertReceiptMatches(snapshot: RuntimeGitWorkspaceSnapshot, receipt: NativeSnapshotReceipt): void {
    this.assertWorkspace(snapshot);
    if (snapshot.headSha !== receipt.headSha || snapshot.treeId !== receipt.treeSha)
      throw new Error("NATIVE_SNAPSHOT_RECEIPT_MISMATCH");
  }

  private project(receipt: NativeSnapshotReceipt): RuntimeGitWorkspaceSnapshot {
    return { runId: this.scope.runId, filesystemRoot: this.scope.filesystemRoot,
      headSha: receipt.headSha, treeId: receipt.treeSha };
  }
}
