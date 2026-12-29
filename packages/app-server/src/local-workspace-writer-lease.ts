import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ArtifactId, RunId, TurnAdmission, WorkspaceId } from "@repo/platform-protocol";
import type { LocalNativeFileIdentity, LocalNativeReleasedFence } from "@repo/event-store";
import { acquireNativeWriterFence } from "@legioncode/execution-engine/runtime/desktop/NativeWriterFence";
import type { SingleProcessMacExecution } from "@legioncode/execution-engine/runtime/desktop/SingleExecutableProcess";
import type { NativeFilesystemExecution, NativeGitMetadataLayout } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import type { MacHostCommandResource } from "@legioncode/execution-engine/runtime/desktop/MacHostBrokerClient";
import type { LocalMutationLease } from "@legioncode/execution-engine/runtime/desktop/LocalTurnExecutionCapability";
import type {
  LocalTurnAttemptIdentity,
  LocalTurnExecutor,
} from "@legioncode/execution-engine/runtime/desktop/LocalReadOnlyTurnExecutor";
import { validateDelegatedWorktree, type DelegatedWorktree } from "./local-worktree-provenance.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { CommonGitPreparationClosedError, type CommonGitClosure, type CommonGitDirectoryIdentity } from "./local-workspace-root-pin.js";

export interface LocalPhysicalWriterAuthority {
  readonly signal: AbortSignal;
  assertCurrent(): Promise<void>;
  assertSettlementCurrent(): Promise<void>;
  /** Canonical metadata inspector; available only inside an active mutation loan. */
  readMetadataLayout(input: { readonly signal: AbortSignal; readonly purpose: "mutation" }): Promise<NativeGitMetadataLayout>;
  readonly rootDirectory: FileHandle;
  readonly writerLease: FileHandle;
  /** Original host-owned namespace handle, borrowed only with this authority. */
  readonly namespaceDirectory: FileHandle;
  readonly filesystemRoot: string;
  /** Final capture/publication only; never substitutes for active tool authority. */
  readonly settlementSignal: AbortSignal;
  trackProcess(execution: SingleProcessMacExecution): void;
  trackFilesystem(execution: NativeFilesystemExecution): void | Promise<void>;
  /** Required when construction may have spawned a child without returning its execution. */
  markUnknown(): void;
}

export interface LocalWorkspaceWriterAuthority extends LocalPhysicalWriterAuthority, Pick<LocalMutationLease, "attempt"> {
  /** Register the original resource.closed promise before broker preparation. */
  trackHostResource(resource: MacHostCommandResource): void;
}

export interface LocalWorkspaceWriterLease extends LocalWorkspaceWriterAuthority {
  /** Host-only provenance for this exact fenced checkout. */
  readonly delegation?: DelegatedWorktree;
  /** Prove that this original acquisition never loaned effect-capable authority. */
  proveUnusedPreparation(): Promise<boolean>;
  /** Metadata-only loan: never exposes FileHandles or execution authority. */
  withPredecessorVerification<T>(operation: (identity: LocalWorkspaceWriterReleaseReceipt) => Promise<T>): Promise<T>;
  withMutationAuthority<T>(
    workspaceId: WorkspaceId,
    operation: (authority: LocalWorkspaceWriterAuthority) => Promise<T>,
  ): Promise<T>;
  withSettlementAuthority<T>(
    operation: (authority: LocalWorkspaceWriterAuthority) => Promise<T>,
  ): Promise<T>;
  /** One common fence admitted while active, through this transaction's settlement. */
  withCommonGitWriterFence?<T>(
    use: (fence: CommonGitWriterFence, authority: LocalWorkspaceWriterAuthority) => Promise<CommonGitWriterResult<T>>,
  ): Promise<CommonGitClosure<T>>;
  /** Supply the factory's combined resource proof, including manifest Git;
   * raw kernel proof alone is insufficient. False retains both original pins.
   */
  release(
    awaitResourceRelease: LocalTurnExecutor["awaitResourceRelease"],
  ): Promise<boolean>;
  /** Caller must fence and await its original publication before this canonical
   * read. Any admission, tracked physical resource or unknown result retains. */
  releaseUnadmitted(readCanonicalAdmission: () => Promise<TurnAdmission | null>): Promise<boolean>;
  /** One-shot active-work seal. Refuses ever-exposed leases without consuming
   * normal settlement/release; proof must certify the same cancelled preparation. */
  releaseBeforeExposure(proof: LocalTurnExecutor["awaitResourceRelease"]): Promise<boolean>;
}

export interface LocalWorkspaceWriterReleaseReceipt {
  readonly root: LocalNativeFileIdentity;
  readonly gitMetadataIdentity: string;
  readonly writerFence: LocalNativeReleasedFence;
}

export type LocalReviewedGitOperationIdentity = Readonly<{
  workspaceId: WorkspaceId;
  operationId: string;
  artifactId: ArtifactId;
  /** Provenance for Git request checks. It does not own this lease. */
  sourceRunId: RunId;
}>;

export interface LocalReviewedGitWriterLease {
  readonly operation: LocalReviewedGitOperationIdentity;
  withMutationAuthority<T>(
    operation: (authority: LocalPhysicalWriterAuthority) => Promise<T>,
  ): Promise<T>;
  withCommonGitWriterFence<T>(
    use: (fence: CommonGitWriterFence, authority: LocalPhysicalWriterAuthority) => Promise<CommonGitWriterResult<T>>,
  ): Promise<CommonGitClosure<T>>;
  release(proof: (operation: LocalReviewedGitOperationIdentity) => Promise<boolean>): Promise<boolean>;
}

export type LocalManagedWorktreeOperationIdentity = Readonly<{
  workspaceId: WorkspaceId;
  operationId: string;
  repositoryIdentity: string;
  grantedAt: string;
  grantGeneration: number;
  baseCommitSha: string;
}>;

/** Dedicated once to the original source and common store. No Turn authority. */
export interface LocalManagedWorktreeWriterLease {
  readonly trustedFenceDirectory: string;
  readonly operation: LocalManagedWorktreeOperationIdentity;
  withCommonGitWriterFence<T>(
    use: (fence: CommonGitWriterFence, authority: LocalPhysicalWriterAuthority) => Promise<CommonGitWriterResult<T>>,
  ): Promise<CommonGitClosure<T>>;
  release(proof: (operation: LocalManagedWorktreeOperationIdentity) => Promise<boolean>): Promise<boolean>;
}

export type CommonGitWriterFence = Readonly<{
  directoryFd: number;
  directoryIdentity: CommonGitDirectoryIdentity;
  writerLeaseFd: number;
  /** Lifetime of already dispatched active helpers. Admission is checked separately. */
  activeLifetimeSignal: AbortSignal;
  settlementSignal: AbortSignal;
  assertCurrent(): Promise<void>;
  /** Recheck the selected phase synchronously after the final await before dispatch. */
  assertActiveAdmission(): void;
  assertSettlementAdmission(): void;
  /** Arm settlement for the same transaction before its irreversible boundary. */
  beginSettlement(): Promise<void>;
  assertSettlementCurrent(): Promise<void>;
}>;

type CommonGitWriterResult<T> = Readonly<{
  result: T;
  resourcesClosed: boolean;
}>;

type Resource = {
  readonly execution: SingleProcessMacExecution | NativeFilesystemExecution | MacHostCommandResource;
  readonly closed: Promise<boolean>;
  readonly onPhysicalWriterReleased?: (receipt: LocalWorkspaceWriterReleaseReceipt) => Promise<void>;
};
type WriterOwner =
  | Readonly<{ kind: "turn"; attempt: LocalTurnAttemptIdentity }>
  | Readonly<{ kind: "reviewed_git"; operation: LocalReviewedGitOperationIdentity }>
  | Readonly<{ kind: "managed_worktree"; operation: LocalManagedWorktreeOperationIdentity }>;

type Entry = {
  readonly key: string;
  readonly binding: LocalWorkspaceExecutionBinding;
  readonly owner: WriterOwner;
  readonly rootIdentity: BigIntStats;
  delegation?: DelegatedWorktree;
  readonly active: AbortController;
  readonly retained: AbortController;
  readonly loans: Set<Promise<unknown>>;
  readonly resources: Set<Resource>;
  physicalExposure: boolean;
  executionSealed: boolean;
  beforeExposureRelease?: Promise<boolean>;
  file?: FileHandle;
  fileIdentity?: BigIntStats;
  namespaceIdentity?: BigIntStats;
  namespaceDirectory?: FileHandle;
  unknown: boolean;
  releasing: boolean;
  released: boolean;
  release?: Promise<boolean>;
};

export class LocalWorkspaceWriterLeaseError extends Error {
  /** Positive proof only for resources created by this acquisition, not the
   * borrowed root binding or canonical terminal settlement. */
  readonly awaitAcquisitionQuiescence?: (
    attempt: LocalTurnAttemptIdentity,
  ) => Promise<boolean>;
  readonly awaitReviewedGitAcquisitionQuiescence?: (
    operation: LocalReviewedGitOperationIdentity,
  ) => Promise<boolean>;
  readonly awaitManagedWorktreeAcquisitionQuiescence?: (
    operation: LocalManagedWorktreeOperationIdentity,
  ) => Promise<boolean>;

  constructor(
    readonly code: "workspace_writer_busy" | "workspace_writer_unavailable",
  ) {
    super(
      code === "workspace_writer_busy"
        ? "Workspace writer is busy"
        : "Workspace writer authority is unavailable",
    );
    this.name = "LocalWorkspaceWriterLeaseError";
  }
}

/**
 * One host-owned lease registry. The trusted host creates the private 0700 fence
 * directory beneath its existing storage and NEVER replaces/unlinks that namespace
 * or its lease files. ALL hosts/profiles granting the same physical root must
 * supply the SAME namespace; profile-local directories cannot fence each other.
 * Same-user external namespace modification is not contained.
 * Keep this owner alive for the host lifetime. It consumes an already-owned root
 * binding, never opens another grant/root, and never closes that borrowed binding.
 */
export class LocalWorkspaceWriterLeaseOwner {
  private readonly entries = new Map<string, Entry>();
  // Keep the original open descriptions if acquisition, use or close is uncertain.
  private readonly quarantinedCommonFences = new Set<FileHandle>();
  private directory?: Promise<{ handle: FileHandle; identity: BigIntStats }>;
  private namespaceLost = false;

  constructor(
    private readonly options: {
      readonly trustedFenceDirectory: string;
      readonly helperPath: string;
    },
  ) {
    if (
      !isAbsolute(options.trustedFenceDirectory) ||
      options.trustedFenceDirectory.includes("\0")
    ) {
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
  }

  /** Release only the exact retained attempt, without a second cleanup registry. */
  async releaseAttempt(
    attempt: LocalTurnAttemptIdentity,
    proof: LocalTurnExecutor["awaitResourceRelease"],
    onReleased?: (receipt: LocalWorkspaceWriterReleaseReceipt) => void,
  ): Promise<boolean> {
    for (const entry of this.entries.values()) {
      if (entry.owner.kind !== "turn") continue;
      const original = entry.owner.attempt;
      if (
        original.workspaceId === attempt.workspaceId &&
        original.threadId === attempt.threadId &&
        original.runId === attempt.runId &&
        original.turnId === attempt.turnId &&
        original.runAttemptId === attempt.runAttemptId
      ) {
        const released = await this.release(entry, () => proof(original.turnId));
        if (released && onReleased) onReleased(physicalIdentity(entry));
        return released;
      }
    }
    // Absence is never proof. The factory's combined callback must prove the
    // same terminal attempt and its preparation receipt or released resources.
    try {
      return (await proof(attempt.turnId)) === true;
    } catch {
      return false;
    }
  }

  async acquire(input: {
    readonly binding: LocalWorkspaceExecutionBinding;
    readonly attempt: LocalTurnAttemptIdentity;
  }): Promise<LocalWorkspaceWriterLease> {
    const attempt = Object.freeze({ ...input.attempt });
    const entry = await this.acquireEntry(input.binding, { kind: "turn", attempt });
    return this.turnLease(entry, attempt);
  }

  async acquireReviewedGitOperation(input: {
    readonly binding: LocalWorkspaceExecutionBinding;
    readonly operation: LocalReviewedGitOperationIdentity;
  }): Promise<LocalReviewedGitWriterLease> {
    const operation = Object.freeze({ ...input.operation });
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operation.operationId))
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    const entry = await this.acquireEntry(input.binding, { kind: "reviewed_git", operation });
    const { borrow, withCommonGitWriterFence } = this.loanAuthority(entry, (authority) => authority);
    return Object.freeze({
      operation,
      withMutationAuthority: <T>(use: (authority: LocalPhysicalWriterAuthority) => Promise<T>) => borrow(false, use),
      withCommonGitWriterFence,
      release: (proof: (identity: LocalReviewedGitOperationIdentity) => Promise<boolean>) =>
        this.release(entry, () => proof(operation)),
    });
  }

  async acquireManagedWorktreeOperation(input: {
    readonly binding: LocalWorkspaceExecutionBinding;
    readonly operation: LocalManagedWorktreeOperationIdentity;
  }): Promise<LocalManagedWorktreeWriterLease> {
    const { binding } = input;
    const operation = Object.freeze({ ...input.operation });
    const owner = { kind: "managed_worktree", operation } as const;
    if (!/^[0-9a-f]{32}$/u.test(operation.operationId) || /^0+$/u.test(operation.operationId) ||
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(operation.baseCommitSha) || /^0+$/u.test(operation.baseCommitSha) ||
        !operation.repositoryIdentity || operation.repositoryIdentity !== binding.workspace.repositoryIdentity ||
        operation.grantedAt !== binding.workspace.grantedAt || operation.grantGeneration !== binding.generation)
      throw knownUnusedAcquisition(owner, "workspace_writer_unavailable");
    const entry = await this.acquireEntry(binding, owner);
    const { withCommonGitWriterFence } = this.loanAuthority(entry, (authority) => authority);
    return Object.freeze({
      operation,
      trustedFenceDirectory: this.options.trustedFenceDirectory,
      withCommonGitWriterFence,
      release: (proof: (identity: LocalManagedWorktreeOperationIdentity) => Promise<boolean>) =>
        this.release(entry, () => proof(operation)),
    });
  }

  private async acquireEntry(binding: LocalWorkspaceExecutionBinding, owner: WriterOwner): Promise<Entry> {
    let identity: BigIntStats;
    try {
      binding.assertCurrent();
      binding.signal.throwIfAborted();
      const workspaceId = owner.kind === "turn" ? owner.attempt.workspaceId : owner.operation.workspaceId;
      if (workspaceId !== binding.workspace.workspaceId) {
        throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
      }
      identity = await binding.rootDirectory.stat({ bigint: true });
      binding.assertCurrent();
      if (!identity.isDirectory() || this.namespaceLost) {
        throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
      }
    } catch (error) {
      if (owner.kind === "managed_worktree") throw knownUnusedAcquisition(owner, "workspace_writer_unavailable");
      throw error;
    }
    const key = `${identity.dev.toString(16)}-${identity.ino.toString(16)}`;
    if (this.entries.has(key)) throw knownUnusedAcquisition(owner, "workspace_writer_busy");
    const entry: Entry = {
      key,
      binding,
      owner,
      rootIdentity: identity,
      active: new AbortController(),
      retained: new AbortController(),
      loans: new Set(),
      resources: new Set(),
      physicalExposure: false,
      executionSealed: false,
      unknown: false,
      releasing: false,
      released: false,
    };
    this.entries.set(key, entry);
    let attempted = false;
    let busy = false;
    try {
      await this.assertDirectory();
      const namespace = await this.directory!;
      entry.namespaceIdentity = namespace.identity;
      entry.namespaceDirectory = namespace.handle;
      binding.assertCurrent();
      let initializeEmpty = false;
      try {
        entry.file = await open(this.filePath(entry),
          constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        initializeEmpty = true;
      } catch (error) {
        if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "EEXIST") throw error;
        entry.file = await open(this.filePath(entry), constants.O_RDWR | constants.O_NOFOLLOW);
      }
      entry.fileIdentity = await entry.file.stat({ bigint: true });
      await this.assertEntry(entry, false);
      attempted = true;
      const acquired = await acquireNativeWriterFence({
        helperPath: this.options.helperPath,
        leaseFile: entry.file,
        rootDirectory: binding.rootDirectory,
        fenceDirectory: entry.namespaceDirectory,
        initializeEmpty,
        signal: AbortSignal.any([binding.signal, entry.active.signal]),
      });
      if (acquired === "busy") {
        attempted = false;
        busy = true;
        throw new LocalWorkspaceWriterLeaseError("workspace_writer_busy");
      }
      await this.assertEntry(entry, false);
      // Acquisition is confirmed. A refused admission can close this unused
      // physical writer without quarantining it as an unknown acquisition.
      attempted = false;
      entry.delegation = await validateDelegatedWorktree(binding, this.options.trustedFenceDirectory);
      attempted = true;
      await this.assertEntry(entry, false);
      return entry;
    } catch (error) {
      if (attempted) {
        // Missing receipt can follow successful acquisition. Keep the actual
        // FileHandle AND original binding, not merely a cached descriptor number.
        this.markUnknown(entry);
      } else {
        let closed = false;
        try {
          await entry.file?.close();
          this.entries.delete(key);
          closed = true;
        } catch {
          this.markUnknown(entry);
        }
        if (closed && owner.kind === "turn")
          throw knownUnusedAcquisition(owner, busy ? "workspace_writer_busy" : "workspace_writer_unavailable");
        if (busy && closed) throw knownUnusedAcquisition(owner, "workspace_writer_busy");
        // A rejected managed acquisition can close its original grant once the
        // local descriptor is gone and no native writer acquisition began.
        if (closed && owner.kind === "managed_worktree") {
          throw knownUnusedAcquisition(owner, "workspace_writer_unavailable");
        }
      }
      throw error instanceof LocalWorkspaceWriterLeaseError
        ? error
        : new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
  }

  private async withCommonGitWriterFence<T, Authority extends LocalPhysicalWriterAuthority>(
    entry: Entry,
    authority: Authority,
    use: (fence: CommonGitWriterFence, authority: Authority) => Promise<CommonGitWriterResult<T>>,
  ): Promise<CommonGitClosure<T>> {
    const withDirectory = entry.binding.withCommonGitDirectory;
    if (!withDirectory || this.quarantinedCommonFences.size !== 0)
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    type Outcome = { ok: true; value: T } | { ok: false; error: unknown };
    let lease: FileHandle | undefined;
    let verifyFence: (() => Promise<void>) | undefined;
    const retain = () => {
      if (lease) this.quarantinedCommonFences.add(lease);
      authority.markUnknown();
    };
    const assertRetainedPin = () => {
      if (entry.unknown || entry.releasing || entry.released || this.entries.get(entry.key) !== entry)
        throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
      authority.settlementSignal.throwIfAborted();
      entry.binding.assertSettlementCurrent();
    };
    const outcome = await withDirectory<Outcome>({
      signal: authority.settlementSignal,
      assertCurrent: authority.assertSettlementCurrent,
      observeExecution: authority.trackFilesystem,
    }, async (common) => {
      const path = join(this.options.trustedFenceDirectory,
        `git-common-${common.identity.device.toString(16)}-${common.identity.inode.toString(16)}.lease`);
      let acquisitionUnknown = false;
      try {
        await this.assertDirectory();
        const namespace = await this.directory!;
        await authority.assertCurrent();
        common.assertCurrent();
        let initializeEmpty = false;
        try {
          lease = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          initializeEmpty = true;
        } catch (error) {
          if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "EEXIST") throw error;
          lease = await open(path, constants.O_RDWR | constants.O_NOFOLLOW);
        }
        const heldLease = lease;
        const identity = await heldLease.stat({ bigint: true });
        verifyFence = async () => {
          await authority.assertSettlementCurrent();
          await this.assertDirectory();
          const [held, named] = await Promise.all([heldLease.stat({ bigint: true }), lstat(path, { bigint: true })]);
          if ((await this.directory!).handle !== namespace.handle ||
              !privateFile(held) || !privateFile(named) ||
              !sameIdentity(held, identity) || !sameIdentity(named, held) ||
              this.quarantinedCommonFences.size !== 0)
            throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
          assertRetainedPin();
        };
        await verifyFence();
        await authority.assertCurrent();
        common.assertCurrent();
        acquisitionUnknown = true;
        const acquired = await acquireNativeWriterFence({
          helperPath: this.options.helperPath,
          leaseFile: heldLease,
          rootDirectory: common.nativeDirectory,
          fenceDirectory: namespace.handle,
          purpose: "git-common",
          initializeEmpty,
          signal: common.signal,
        });
        acquisitionUnknown = false;
        if (acquired === "busy") throw new LocalWorkspaceWriterLeaseError("workspace_writer_busy");
        await namespace.handle.sync();
        await common.assertAssociationCurrent();
        await verifyFence();
        await authority.assertCurrent();
        common.assertCurrent();
      } catch (error) {
        if (acquisitionUnknown) throw error;
        return { result: { ok: false, error }, resourcesClosed: true };
      }
      let using = true;
      let settlementAdmitted = false;
      const assertBorrow = () => {
        if (!using) throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
      };
      const assertActiveAdmission = () => {
        assertBorrow();
        if (settlementAdmitted)
          throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
        assertRetainedPin();
        common.assertCurrent();
      };
      const assertSettling = () => {
        assertBorrow();
        if (!settlementAdmitted)
          throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
        assertRetainedPin();
      };
      const assertCurrent = async () => {
        assertActiveAdmission();
        await common.assertAssociationCurrent();
        await verifyFence!();
        await authority.assertCurrent();
        assertActiveAdmission();
      };
      const assertSettlementCurrent = async () => {
        assertSettling();
        await common.assertAssociationSettlementCurrent();
        await verifyFence!();
        assertSettling();
      };
      const transactionAuthority = Object.freeze({
        ...authority,
        assertCurrent,
        assertSettlementCurrent,
        readMetadataLayout: async (request: Parameters<LocalPhysicalWriterAuthority["readMetadataLayout"]>[0]) => {
          await assertCurrent();
          const layout = await authority.readMetadataLayout(request);
          assertActiveAdmission();
          return layout;
        },
      });
      let receipt: CommonGitWriterResult<T>;
      try {
        receipt = await use(Object.freeze({
          directoryFd: common.directoryFd,
          directoryIdentity: common.identity,
          writerLeaseFd: lease!.fd,
          activeLifetimeSignal: common.signal,
          settlementSignal: common.settlementSignal,
          assertCurrent,
          assertActiveAdmission,
          assertSettlementAdmission: assertSettling,
          beginSettlement: async () => {
            await assertCurrent();
            assertActiveAdmission();
            // Close admission without stopping helpers already owned by this
            // transaction. The irreversible continuation uses settlementSignal.
            settlementAdmitted = true;
          },
          assertSettlementCurrent,
        }), transactionAuthority);
      } finally {
        using = false;
      }
      const resources = [...entry.resources];
      const resourcesClosed = receipt.resourcesClosed === true &&
        (await Promise.allSettled(resources.map((resource) => resource.closed)))
          .every((closed) => closed.status === "fulfilled" && closed.value) &&
        !entry.unknown && resources.length === entry.resources.size;
      return { result: { ok: true, value: receipt.result }, resourcesClosed };
    }, authority.signal).catch((error: unknown) => {
      if (error instanceof CommonGitPreparationClosedError && !lease && !entry.unknown)
        throw error.cause;
      retain();
      throw error;
    });
    let cleanupStatus = outcome.cleanupStatus;
    if (cleanupStatus === "closed") {
      try {
        await verifyFence?.();
        await lease?.close();
      } catch {
        cleanupStatus = "retained";
      }
    }
    if (cleanupStatus === "retained") retain();
    if (!outcome.result.ok) throw outcome.result.error;
    return { result: outcome.result.value, cleanupStatus };
  }

  private loanAuthority<Authority extends LocalPhysicalWriterAuthority>(
    entry: Entry,
    project: (
      physical: LocalPhysicalWriterAuthority,
      trackHostResource: LocalWorkspaceWriterAuthority["trackHostResource"],
    ) => Authority,
  ) {
    const writerLease = entry.file!;
    const namespaceDirectory = entry.namespaceDirectory!;
    const markUnknown = () => this.markUnknown(entry);
    let mutationLoans = 0;
    const track = (
      execution: Resource["execution"],
      proof: Promise<unknown>,
      onPhysicalWriterReleased?: Resource["onPhysicalWriterReleased"],
    ) => {
      entry.physicalExposure = true;
      const closed = proof
        .then(
          (confirmed) => confirmed !== false && execution.quiescent === true,
          () => false,
        )
        .then((known) => {
          if (!known) markUnknown();
          return known;
        });
      entry.resources.add({ execution, closed, onPhysicalWriterReleased });
      if (entry.releasing || entry.released) {
        markUnknown();
        throw new LocalWorkspaceWriterLeaseError(
          "workspace_writer_unavailable",
        );
      }
      return closed;
    };
    const physical: LocalPhysicalWriterAuthority = {
      rootDirectory: entry.binding.rootDirectory,
      writerLease,
      namespaceDirectory,
      filesystemRoot: entry.binding.filesystemRoot,
      signal: AbortSignal.any([entry.binding.signal, entry.active.signal]),
      settlementSignal: entry.retained.signal,
      assertCurrent: () => this.assertEntry(entry, false),
      assertSettlementCurrent: () => this.assertEntry(entry, true),
      readMetadataLayout: async (input: { readonly signal: AbortSignal; readonly purpose: "mutation" }) => {
        const signal = AbortSignal.any([input.signal, entry.binding.signal, entry.active.signal]);
        const assertLoan = () => {
          signal.throwIfAborted();
          if (input.purpose !== "mutation" || mutationLoans === 0 || entry.unknown ||
              entry.executionSealed || entry.releasing || entry.released) {
            throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
          }
        };
        assertLoan();
        await this.assertEntry(entry, false);
        assertLoan();
        const layout = await entry.binding.inspectMetadataLayout({
          signal, purpose: "mutation",
          observeExecution: (execution: NativeFilesystemExecution) => {
            // Register the ORIGINAL helper lifetime immediately, even if a late
            // callback has already crossed a seal/release boundary.
            track(execution, execution.closed);
            if (entry.unknown || entry.executionSealed || mutationLoans === 0) {
              markUnknown();
              throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
            }
          },
        });
        await this.assertEntry(entry, false);
        assertLoan();
        return layout;
      },
      trackProcess: (execution: SingleProcessMacExecution) => {
        track(execution, execution.result);
      },
      trackFilesystem: (execution: NativeFilesystemExecution) => {
        const { mutationCleanup } = execution;
        const tracked = track(execution, mutationCleanup ?? execution.closed);
        // The bridge awaits this acknowledgement for M before returning or throwing.
        if (mutationCleanup) return tracked.then(() => undefined);
      },
      markUnknown,
    };
    const authority = Object.freeze(project(physical, (resource) => {
      // Observe the original promise and keep exposure sticky even when a
      // caller registers late. No broker preparation may follow a seal.
      track(resource, resource.closed, (receipt) => resource.onPhysicalWriterReleased(receipt));
      if (entry.unknown || entry.executionSealed) {
        markUnknown();
        throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
      }
    }));
    let commonFenceBorrowed = false;
    const assertOrdinaryAdmission = () => {
      if (commonFenceBorrowed)
        throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    };
    const borrow = <T>(
      settlement: boolean,
      operation: (value: Authority) => Promise<T>,
      dedicatedCommon = false,
    ): Promise<T> => {
      if (entry.unknown || entry.releasing || entry.released || (!settlement && entry.executionSealed) ||
          (commonFenceBorrowed && !dedicatedCommon)) {
        return Promise.reject(new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable"));
      }
      // Sticky: even a completed loan may have authorized physical execution.
      entry.physicalExposure = true;
      const loan = (async () => {
        if (entry.releasing)
          throw new LocalWorkspaceWriterLeaseError(
            "workspace_writer_unavailable",
          );
        await this.assertEntry(entry, settlement);
        if (!settlement && entry.delegation) {
          await validateDelegatedWorktree(entry.binding, this.options.trustedFenceDirectory, entry.delegation);
          await this.assertEntry(entry, false);
        }
        if (!settlement) mutationLoans += 1;
        try { return await operation(authority); }
        finally { if (!settlement) mutationLoans -= 1; }
      })();
      entry.loans.add(loan);
      return loan.finally(() => {
        entry.loans.delete(loan);
      });
    };
    return {
      authority,
      assertOrdinaryAdmission,
      ordinaryAdmissionOpen: () => !commonFenceBorrowed,
      borrow,
      withCommonGitWriterFence: <T>(
        use: (fence: CommonGitWriterFence, authority: Authority) => Promise<CommonGitWriterResult<T>>,
      ) => {
        if (commonFenceBorrowed || entry.physicalExposure || entry.loans.size !== 0 || entry.resources.size !== 0)
          return Promise.reject(new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable"));
        // A fresh same-root lease is dedicated one time, before any generic
        // loan can dispatch. Its release still observes the original resources.
        commonFenceBorrowed = true;
        return borrow(false, (authority) => this.withCommonGitWriterFence(entry, authority, use), true);
      },
    };
  }

  private turnLease(entry: Entry, attempt: LocalTurnAttemptIdentity): LocalWorkspaceWriterLease {
    const { authority, assertOrdinaryAdmission, ordinaryAdmissionOpen, borrow, withCommonGitWriterFence } = this.loanAuthority(
      entry, (physical, trackHostResource) => ({ ...physical, attempt, trackHostResource }),
    );
    return Object.freeze({
      ...authority,
      delegation: entry.delegation,
      assertCurrent: async () => {
        assertOrdinaryAdmission();
        await authority.assertCurrent();
        assertOrdinaryAdmission();
      },
      assertSettlementCurrent: async () => {
        assertOrdinaryAdmission();
        await authority.assertSettlementCurrent();
        assertOrdinaryAdmission();
      },
      readMetadataLayout: async (request: Parameters<LocalWorkspaceWriterAuthority["readMetadataLayout"]>[0]) => {
        assertOrdinaryAdmission();
        const layout = await authority.readMetadataLayout(request);
        assertOrdinaryAdmission();
        return layout;
      },
      proveUnusedPreparation: async () => {
        const unused = () => !entry.physicalExposure && !entry.unknown && !entry.released &&
          entry.loans.size === 0 && entry.resources.size === 0;
        if (!unused()) return false;
        await this.assertEntry(entry, true);
        return unused();
      },
      withPredecessorVerification: <T>(operation: (identity: LocalWorkspaceWriterReleaseReceipt) => Promise<T>) => {
        if (entry.unknown || entry.executionSealed || entry.releasing || entry.released || !ordinaryAdmissionOpen()) {
          return Promise.reject(new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable"));
        }
        const loan = Promise.resolve().then(async () => {
          if (entry.releasing || entry.released) throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
          await this.assertEntry(entry, false);
          const result = await operation(physicalIdentity(entry));
          await this.assertEntry(entry, false);
          return result;
        });
        entry.loans.add(loan);
        return loan.finally(() => { entry.loans.delete(loan); });
      },
      withMutationAuthority: <T>(
        workspaceId: WorkspaceId,
        operation: (value: LocalWorkspaceWriterAuthority) => Promise<T>,
      ) => {
        if (workspaceId !== attempt.workspaceId)
          throw new LocalWorkspaceWriterLeaseError(
            "workspace_writer_unavailable",
          );
        return borrow(false, operation);
      },
      withSettlementAuthority: <T>(
        operation: (value: LocalWorkspaceWriterAuthority) => Promise<T>,
      ) => borrow(true, operation),
      withCommonGitWriterFence,
      release: (proof: LocalTurnExecutor["awaitResourceRelease"]) =>
        this.release(entry, () => proof(attempt.turnId)),
      releaseUnadmitted: (readCanonicalAdmission: () => Promise<TurnAdmission | null>) => {
        entry.release ??= this.releaseUnadmitted(entry, readCanonicalAdmission);
        return entry.release;
      },
      releaseBeforeExposure: (proof: LocalTurnExecutor["awaitResourceRelease"]) =>
        this.releaseBeforeExposure(entry, () => proof(attempt.turnId)),
    });
  }

  private releaseBeforeExposure(entry: Entry, proof: () => Promise<boolean>): Promise<boolean> {
    // A refused early path must never poison the original runtime's release.
    if (entry.physicalExposure || entry.unknown || entry.releasing || entry.released ||
        entry.release || this.entries.get(entry.key) !== entry) return Promise.resolve(false);
    if (entry.beforeExposureRelease) return entry.beforeExposureRelease;
    entry.executionSealed = true;
    entry.active.abort("Unused preparation is sealing active execution");
    entry.beforeExposureRelease = Promise.resolve().then(async () => {
      await Promise.allSettled([...entry.loans]);
      if (entry.physicalExposure || entry.unknown || entry.resources.size || entry.loans.size || entry.release ||
          !(await proof())) return false;
      // Existing settlement work may have begun during the canonical CAS/read.
      // A begun preparation still belongs to its normal runtime cleanup owner.
      if (entry.physicalExposure || entry.unknown || entry.resources.size || entry.loans.size ||
          entry.release || entry.releasing || entry.released || this.entries.get(entry.key) !== entry) return false;
      entry.releasing = true;
      entry.release = Promise.resolve().then(async () => {
        try {
          if (!(await proof())) throw new Error("Preparation settlement proof changed");
          await this.assertEntry(entry, true);
          if (entry.physicalExposure || entry.unknown || entry.resources.size || entry.loans.size) {
            throw new Error("Preparation acquired physical work after sealing");
          }
          await entry.file!.close();
          entry.released = true;
          entry.retained.abort("Unused preparation released");
          this.entries.delete(entry.key);
          return true;
        } catch {
          this.markUnknown(entry);
          return false;
        }
      });
      return entry.release;
    }).catch(() => false);
    return entry.beforeExposureRelease;
  }

  private release(
    entry: Entry,
    proof: () => Promise<boolean>,
  ): Promise<boolean> {
    entry.release ??= this.releaseAfterProof(entry, proof);
    return entry.release;
  }

  private async releaseAfterProof(
    entry: Entry,
    proof: () => Promise<boolean>,
  ): Promise<boolean> {
    try {
      if (entry.released) return true;
      if (
        entry.unknown ||
        entry.releasing ||
        this.entries.get(entry.key) !== entry
      )
        return false;
      if (!(await proof())) {
        this.markUnknown(entry);
        return false;
      }
      entry.releasing = true;
      entry.active.abort("Writer settlement is releasing");
      await Promise.allSettled([...entry.loans]);
      if (
        !(
          await Promise.all(
            [...entry.resources].map((resource) => resource.closed),
          )
        ).every(Boolean) ||
        entry.unknown ||
        !(await proof())
      ) {
        this.markUnknown(entry);
        return false;
      }
      await this.assertEntry(entry, true);
      const receipt = physicalIdentity(entry);
      await entry.file!.close();
      // The broker cannot retire its UID slot until this ORIGINAL physical
      // writer closed. Keep the same release promise/entry through all original
      // metadata confirmations, including their bridge and stdio closure.
      const confirmations = [...entry.resources].flatMap((resource) =>
        resource.onPhysicalWriterReleased
          ? [Promise.resolve().then(() => resource.onPhysicalWriterReleased!(receipt))]
          : [],
      );
      const confirmed = await Promise.allSettled(confirmations);
      if (entry.unknown || confirmed.some((result) => result.status === "rejected")) {
        this.markUnknown(entry);
        return false;
      }
      entry.released = true;
      entry.retained.abort("Writer settlement released");
      this.entries.delete(entry.key);
      return true;
    } catch {
      this.markUnknown(entry);
      return false;
    }
  }

  private async releaseUnadmitted(entry: Entry, readCanonicalAdmission: () => Promise<TurnAdmission | null>): Promise<boolean> {
    try {
      if (entry.unknown || entry.releasing || entry.released || this.entries.get(entry.key) !== entry) return false;
      entry.releasing = true;
      entry.active.abort("Unused writer acquisition is closing");
      await Promise.allSettled([...entry.loans]);
      if (entry.unknown || entry.physicalExposure || entry.loans.size || entry.resources.size || await readCanonicalAdmission() !== null) {
        this.markUnknown(entry);
        return false;
      }
      await this.assertEntry(entry, true);
      await entry.file!.close();
      entry.released = true;
      entry.retained.abort("Unused writer acquisition released");
      this.entries.delete(entry.key);
      return true;
    } catch {
      this.markUnknown(entry);
      return false;
    }
  }

  private async assertEntry(entry: Entry, settlement: boolean): Promise<void> {
    if (
      entry.unknown ||
      this.namespaceLost ||
      this.entries.get(entry.key) !== entry ||
      !entry.file ||
      !entry.fileIdentity
    ) {
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
    const check = () => {
      if (settlement) {
        entry.retained.signal.throwIfAborted();
        entry.binding.assertSettlementCurrent();
      } else {
        entry.active.signal.throwIfAborted();
        entry.binding.signal.throwIfAborted();
        entry.binding.assertCurrent();
      }
    };
    check();
    await this.assertDirectory();
    if ((await this.directory!).handle !== entry.namespaceDirectory) {
      this.markUnknown(entry);
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
    const [root, file, named] = await Promise.all([
      entry.binding.rootDirectory.stat({ bigint: true }),
      entry.file.stat({ bigint: true }),
      lstat(this.filePath(entry), { bigint: true }),
    ]);
    if (
      !root.isDirectory() ||
      !sameIdentity(root, entry.rootIdentity) ||
      !privateFile(file) ||
      !privateFile(named) ||
      !sameIdentity(file, entry.fileIdentity) ||
      !sameIdentity(named, file)
    ) {
      this.markUnknown(entry);
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
    check();
  }

  private filePath(entry: Entry): string {
    return join(this.options.trustedFenceDirectory, `${entry.key}.lease`);
  }

  private markUnknown(entry: Entry): void {
    entry.unknown = true;
    entry.active.abort("Writer authority is quarantined");
    entry.retained.abort("Writer settlement authority is quarantined");
  }

  private async assertDirectory(): Promise<void> {
    try {
      if (this.namespaceLost) throw new Error("Fence namespace changed");
      this.directory ??= this.pinDirectory();
      const pin = await this.directory;
      const [held, named, canonical] = await Promise.all([
        pin.handle.stat({ bigint: true }),
        lstat(this.options.trustedFenceDirectory, { bigint: true }),
        realpath(this.options.trustedFenceDirectory),
      ]);
      if (
        !privateDirectory(held) ||
        !privateDirectory(named) ||
        canonical !== this.options.trustedFenceDirectory ||
        !sameIdentity(held, pin.identity) ||
        !sameIdentity(named, held)
      )
        throw new Error("Fence namespace changed");
    } catch {
      this.namespaceLost = true;
      for (const entry of this.entries.values()) this.markUnknown(entry);
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
  }

  private async pinDirectory(): Promise<{
    handle: FileHandle;
    identity: BigIntStats;
  }> {
    const path = this.options.trustedFenceDirectory;
    const named = await lstat(path, { bigint: true });
    if (!privateDirectory(named) || (await realpath(path)) !== path)
      throw new Error("Invalid fence namespace");
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      const identity = await handle.stat({ bigint: true });
      if (!privateDirectory(identity) || !sameIdentity(identity, named))
        throw new Error("Fence namespace changed");
      return { handle, identity };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
}

function knownUnusedAcquisition(
  owner: WriterOwner,
  code: LocalWorkspaceWriterLeaseError["code"],
): LocalWorkspaceWriterLeaseError {
  const error = new LocalWorkspaceWriterLeaseError(code);
  if (owner.kind === "managed_worktree") {
    const original = owner.operation;
    Object.defineProperty(error, "awaitManagedWorktreeAcquisitionQuiescence", {
      value: async (candidate: LocalManagedWorktreeOperationIdentity): Promise<boolean> =>
        candidate.workspaceId === original.workspaceId && candidate.operationId === original.operationId &&
        candidate.repositoryIdentity === original.repositoryIdentity && candidate.grantedAt === original.grantedAt &&
        candidate.grantGeneration === original.grantGeneration && candidate.baseCommitSha === original.baseCommitSha,
    });
    return error;
  }
  if (owner.kind === "reviewed_git") {
    const original = owner.operation;
    Object.defineProperty(error, "awaitReviewedGitAcquisitionQuiescence", {
      value: async (candidate: LocalReviewedGitOperationIdentity): Promise<boolean> =>
        candidate.workspaceId === original.workspaceId &&
        candidate.operationId === original.operationId &&
        candidate.artifactId === original.artifactId &&
        candidate.sourceRunId === original.sourceRunId,
    });
    return error;
  }
  const original = owner.attempt;
  Object.defineProperty(error, "awaitAcquisitionQuiescence", {
    value: async (candidate: LocalTurnAttemptIdentity): Promise<boolean> =>
      candidate.workspaceId === original.workspaceId &&
      candidate.threadId === original.threadId &&
      candidate.runId === original.runId &&
      candidate.turnId === original.turnId &&
      candidate.runAttemptId === original.runAttemptId,
  });
  return error;
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}
function physicalIdentity(entry: Entry): LocalWorkspaceWriterReleaseReceipt {
  if (!entry.fileIdentity || !entry.namespaceIdentity) throw new Error("Writer physical identity is unavailable");
  const identity = (value: BigIntStats): LocalNativeFileIdentity => Object.freeze({
    device: value.dev.toString(16), inode: value.ino.toString(16),
  });
  return Object.freeze({
    root: identity(entry.rootIdentity),
    gitMetadataIdentity: entry.binding.metadataIdentity,
    writerFence: Object.freeze({ namespace: identity(entry.namespaceIdentity), lease: identity(entry.fileIdentity) }),
  });
}
function privateDirectory(value: BigIntStats): boolean {
  return (
    value.isDirectory() &&
    !value.isSymbolicLink() &&
    value.uid === BigInt(process.geteuid!()) &&
    (value.mode & 0o777n) === 0o700n
  );
}
function privateFile(value: BigIntStats): boolean {
  return (
    value.isFile() &&
    !value.isSymbolicLink() &&
    value.nlink === 1n &&
    value.uid === BigInt(process.geteuid!()) &&
    (value.mode & 0o777n) === 0o600n
  );
}
