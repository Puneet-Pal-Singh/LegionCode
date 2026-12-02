import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { TurnAdmission, WorkspaceId } from "@repo/platform-protocol";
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
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import type { CommonGitDirectoryIdentity } from "./local-workspace-root-pin.js";

export interface LocalWorkspaceWriterAuthority extends LocalMutationLease {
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
  /** Register the original resource.closed promise before broker preparation. */
  trackHostResource(resource: MacHostCommandResource): void;
  /** Required when construction may have spawned a child without returning its execution. */
  markUnknown(): void;
}

export interface LocalWorkspaceWriterLease extends LocalWorkspaceWriterAuthority {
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

type CommonGitWriterFence = Readonly<{
  directoryFd: number;
  directoryIdentity: CommonGitDirectoryIdentity;
  writerLeaseFd: number;
  signal: AbortSignal;
  assertCurrent(): Promise<void>;
}>;

type CommonGitWriterResult<T> = Readonly<{
  result: T;
  quiescent: true;
  outputClosed: false;
}>;

type Resource = {
  readonly execution: SingleProcessMacExecution | NativeFilesystemExecution | MacHostCommandResource;
  readonly closed: Promise<boolean>;
  readonly onPhysicalWriterReleased?: (receipt: LocalWorkspaceWriterReleaseReceipt) => Promise<void>;
};
type Entry = {
  readonly key: string;
  readonly binding: LocalWorkspaceExecutionBinding;
  readonly attempt: LocalTurnAttemptIdentity;
  readonly rootIdentity: BigIntStats;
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
      if (
        entry.attempt.workspaceId === attempt.workspaceId &&
        entry.attempt.threadId === attempt.threadId &&
        entry.attempt.runId === attempt.runId &&
        entry.attempt.turnId === attempt.turnId &&
        entry.attempt.runAttemptId === attempt.runAttemptId
      ) {
        const released = await this.release(entry, proof);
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
    const { binding } = input;
    binding.assertCurrent();
    binding.signal.throwIfAborted();
    if (input.attempt.workspaceId !== binding.workspace.workspaceId) {
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
    const identity = await binding.rootDirectory.stat({ bigint: true });
    binding.assertCurrent();
    if (!identity.isDirectory() || this.namespaceLost) {
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
    const key = `${identity.dev.toString(16)}-${identity.ino.toString(16)}`;
    if (this.entries.has(key)) throw knownBusyAcquisition(input.attempt);
    const entry: Entry = {
      key,
      binding,
      attempt: Object.freeze({ ...input.attempt }),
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
      return this.authority(entry);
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
        if (busy && closed) throw knownBusyAcquisition(entry.attempt);
      }
      throw error instanceof LocalWorkspaceWriterLeaseError
        ? error
        : new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    }
  }

  /**
   * Private fence producer for callers sharing one Git common directory. Existing
   * root-only writers must join this fence before a registrar can use it.
   * Acquire any necessary workspace-root authority before taking this fence.
   */
  async withCommonGitWriterFence<T>(input: {
    readonly binding: LocalWorkspaceExecutionBinding;
    readonly signal?: AbortSignal;
    readonly use: (fence: CommonGitWriterFence) => Promise<CommonGitWriterResult<T>>;
  }): Promise<T> {
    const withDirectory = input.binding.withCommonGitDirectory;
    if (!withDirectory || this.quarantinedCommonFences.size !== 0)
      throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
    const outcome = await withDirectory(async (common) => {
      const path = join(this.options.trustedFenceDirectory,
        `git-common-${common.identity.device.toString(16)}-${common.identity.inode.toString(16)}.lease`);
      type Outcome = { ok: true; value: T } | { ok: false; error: unknown };
      let outcome: Outcome;
      let lease: FileHandle | undefined;
      let retain = false;
      try {
        await this.assertDirectory();
        const namespace = await this.directory!;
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
        let active = true;
        const assertCurrent = async () => {
          common.assertCurrent();
          if (!active || this.quarantinedCommonFences.size !== 0)
            throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
          await this.assertDirectory();
          const [held, named] = await Promise.all([heldLease.stat({ bigint: true }), lstat(path, { bigint: true })]);
          if ((await this.directory!).handle !== namespace.handle ||
              !privateFile(held) || !privateFile(named) ||
              !sameIdentity(held, identity) || !sameIdentity(named, held) ||
              !active || this.quarantinedCommonFences.size !== 0)
            throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
          common.assertCurrent();
        };
        await assertCurrent();
        retain = true;
        const acquired = await acquireNativeWriterFence({
          helperPath: this.options.helperPath,
          leaseFile: heldLease,
          rootDirectory: common.nativeDirectory,
          fenceDirectory: namespace.handle,
          initializeEmpty,
          signal: common.signal,
        });
        retain = false;
        if (acquired === "busy") throw new LocalWorkspaceWriterLeaseError("workspace_writer_busy");
        await namespace.handle.sync();
        await common.assertAssociationCurrent();
        await assertCurrent();
        retain = true;
        try {
          const receipt = await input.use(Object.freeze({
            directoryFd: common.directoryFd,
            directoryIdentity: common.identity,
            writerLeaseFd: heldLease.fd,
            signal: common.signal,
            assertCurrent: async () => {
              await common.assertAssociationCurrent();
              await assertCurrent();
            },
          }));
          if (receipt?.quiescent !== true || receipt.outputClosed !== false)
            throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
          await common.assertAssociationCurrent();
          await assertCurrent();
          outcome = { ok: true, value: receipt.result };
          retain = false;
        } finally {
          active = false;
        }
      } catch (error) {
        if (retain && lease) {
          this.quarantinedCommonFences.add(lease);
          throw error;
        }
        outcome = { ok: false, error };
      }
      try {
        await lease?.close();
      } catch (error) {
        if (lease) this.quarantinedCommonFences.add(lease);
        throw error;
      }
      // Known pre-dispatch refusal still closes the directory loan normally.
      return { result: outcome, quiescent: true as const, outputClosed: false as const };
    }, input.signal);
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  private authority(entry: Entry): LocalWorkspaceWriterLease {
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
    const authority: LocalWorkspaceWriterAuthority = Object.freeze({
      attempt: entry.attempt,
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
      trackHostResource: (resource: MacHostCommandResource) => {
        // Observe the original promise and keep exposure sticky even when a
        // caller registers late. No broker preparation may follow a seal.
        track(resource, resource.closed, (receipt) => resource.onPhysicalWriterReleased(receipt));
        if (entry.unknown || entry.executionSealed) {
          markUnknown();
          throw new LocalWorkspaceWriterLeaseError("workspace_writer_unavailable");
        }
      },
      markUnknown,
    });
    const borrow = <T>(
      settlement: boolean,
      operation: (value: LocalWorkspaceWriterAuthority) => Promise<T>,
    ): Promise<T> => {
      if (entry.unknown || entry.releasing || entry.released || (!settlement && entry.executionSealed)) {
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
        if (!settlement) mutationLoans += 1;
        try { return await operation(authority); }
        finally { if (!settlement) mutationLoans -= 1; }
      })();
      entry.loans.add(loan);
      return loan.finally(() => {
        entry.loans.delete(loan);
      });
    };
    return Object.freeze({
      ...authority,
      proveUnusedPreparation: async () => {
        const unused = () => !entry.physicalExposure && !entry.unknown && !entry.released &&
          entry.loans.size === 0 && entry.resources.size === 0;
        if (!unused()) return false;
        await this.assertEntry(entry, true);
        return unused();
      },
      withPredecessorVerification: <T>(operation: (identity: LocalWorkspaceWriterReleaseReceipt) => Promise<T>) => {
        if (entry.unknown || entry.executionSealed || entry.releasing || entry.released) {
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
        if (workspaceId !== entry.attempt.workspaceId)
          throw new LocalWorkspaceWriterLeaseError(
            "workspace_writer_unavailable",
          );
        return borrow(false, operation);
      },
      withSettlementAuthority: <T>(
        operation: (value: LocalWorkspaceWriterAuthority) => Promise<T>,
      ) => borrow(true, operation),
      release: (proof: LocalTurnExecutor["awaitResourceRelease"]) =>
        this.release(entry, proof),
      releaseUnadmitted: (readCanonicalAdmission: () => Promise<TurnAdmission | null>) => {
        entry.release ??= this.releaseUnadmitted(entry, readCanonicalAdmission);
        return entry.release;
      },
      releaseBeforeExposure: (proof: LocalTurnExecutor["awaitResourceRelease"]) => this.releaseBeforeExposure(entry, proof),
    });
  }

  private releaseBeforeExposure(entry: Entry, proof: LocalTurnExecutor["awaitResourceRelease"]): Promise<boolean> {
    // A refused early path must never poison the original runtime's release.
    if (entry.physicalExposure || entry.unknown || entry.releasing || entry.released ||
        entry.release || this.entries.get(entry.key) !== entry) return Promise.resolve(false);
    if (entry.beforeExposureRelease) return entry.beforeExposureRelease;
    entry.executionSealed = true;
    entry.active.abort("Unused preparation is sealing active execution");
    entry.beforeExposureRelease = Promise.resolve().then(async () => {
      await Promise.allSettled([...entry.loans]);
      if (entry.physicalExposure || entry.unknown || entry.resources.size || entry.loans.size || entry.release ||
          !(await proof(entry.attempt.turnId))) return false;
      // Existing settlement work may have begun during the canonical CAS/read.
      // A begun preparation still belongs to its normal runtime cleanup owner.
      if (entry.physicalExposure || entry.unknown || entry.resources.size || entry.loans.size ||
          entry.release || entry.releasing || entry.released || this.entries.get(entry.key) !== entry) return false;
      entry.releasing = true;
      entry.release = Promise.resolve().then(async () => {
        try {
          if (!(await proof(entry.attempt.turnId))) throw new Error("Preparation settlement proof changed");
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
    proof: LocalTurnExecutor["awaitResourceRelease"],
  ): Promise<boolean> {
    entry.release ??= this.releaseAfterProof(entry, proof);
    return entry.release;
  }

  private async releaseAfterProof(
    entry: Entry,
    proof: LocalTurnExecutor["awaitResourceRelease"],
  ): Promise<boolean> {
    try {
      if (entry.released) return true;
      if (
        entry.unknown ||
        entry.releasing ||
        this.entries.get(entry.key) !== entry
      )
        return false;
      if (!(await proof(entry.attempt.turnId))) {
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
        !(await proof(entry.attempt.turnId))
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

function knownBusyAcquisition(
  attempt: LocalTurnAttemptIdentity,
): LocalWorkspaceWriterLeaseError {
  const captured = Object.freeze({ ...attempt });
  const error = new LocalWorkspaceWriterLeaseError("workspace_writer_busy");
  Object.defineProperty(error, "awaitAcquisitionQuiescence", {
    value: async (candidate: LocalTurnAttemptIdentity): Promise<boolean> =>
      candidate.workspaceId === captured.workspaceId &&
      candidate.threadId === captured.threadId &&
      candidate.runId === captured.runId &&
      candidate.turnId === captured.turnId &&
      candidate.runAttemptId === captured.runAttemptId,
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
