import type { NativeFilesystemExecution, NativeGitMetadataLayout } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import type { BorrowedNativeWriterDirectory } from "@legioncode/execution-engine/runtime/desktop/NativeWriterFence";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import type { MacGitAuthority } from "./local-mac-git-execution.js";

export type CommonGitDirectoryIdentity = Readonly<{
  device: bigint;
  inode: bigint;
  birthtimeNs?: bigint;
}>;

type CommonGitDirectoryAuthority = Readonly<{
  directoryFd: number;
  nativeDirectory: BorrowedNativeWriterDirectory;
  identity: CommonGitDirectoryIdentity;
  signal: AbortSignal;
  settlementSignal: AbortSignal;
  assertCurrent(): void;
  assertAssociationCurrent(): Promise<void>;
  assertAssociationSettlementCurrent(): Promise<void>;
}>;

type CommonGitDirectoryOperation<T> = (authority: CommonGitDirectoryAuthority) => Promise<{
  result: T;
  resourcesClosed: boolean;
}>;

export type CommonGitClosure<T> = Readonly<{ result: T; cleanupStatus: "closed" | "retained" }>;

/** The common-directory borrower was never invoked and preparation has no retained resources. */
export class CommonGitPreparationClosedError extends Error {
  constructor(cause: unknown) {
    super("Common Git directory preparation closed before borrowing", { cause });
  }
}

type CommonGitSettlement = Readonly<{
  signal: AbortSignal;
  assertCurrent(): Promise<void>;
  observeExecution(execution: NativeFilesystemExecution): void | Promise<void>;
}>;

export type WithCommonGitDirectory = <T>(
  settlement: CommonGitSettlement,
  operation: CommonGitDirectoryOperation<T>,
  signal: AbortSignal,
) => Promise<CommonGitClosure<T>>;

function commonGitDirectoryIdentity(layout: NativeGitMetadataLayout): CommonGitDirectoryIdentity {
  // The validated v1 receipt ends with the ordinary .git directory, and v2
  // ends with the linked worktree's common directory. Both use the same tuple.
  const [device, inode, seconds, nanoseconds] = layout.identity.split(":").slice(-4);
  if (!device || !inode || !seconds || !nanoseconds) throw new Error("Invalid common Git directory identity");
  const birthtimeNs = BigInt(`0x${seconds}`) * 1_000_000_000n + BigInt(`0x${nanoseconds}`);
  return Object.freeze({
    device: BigInt(`0x${device}`),
    inode: BigInt(`0x${inode}`),
    ...(birthtimeNs !== 0n ? { birthtimeNs } : {}),
  });
}

function matchesCommonGitDirectory(stat: BigIntStats, identity: CommonGitDirectoryIdentity): boolean {
  return stat.isDirectory() && stat.dev === identity.device && stat.ino === identity.inode &&
    (identity.birthtimeNs === undefined || stat.birthtimeNs === identity.birthtimeNs);
}

/** One grant-owner descriptor loan. Rejection is not proof of process closure. */
export class LocalWorkspaceRootPin {
  private state: "open" | "closing" | "closed" | "quarantined" = "open";
  private readonly loans = new Set<Promise<unknown>>();
  private closing: Promise<void> | undefined;

  constructor(
    readonly path: string,
    readonly rootDirectory: FileHandle,
    readonly signal: AbortSignal,
    private readonly identity: BigIntStats,
    private readonly assertOwner: () => void,
    private readonly retainQuarantined: (pin: LocalWorkspaceRootPin) => void,
  ) {}

  get quarantined(): boolean { return this.state === "quarantined"; }

  assertCurrent(): void {
    this.assertOwner();
    this.signal.throwIfAborted();
    if (this.state !== "open" || this.rootDirectory.fd < 0) {
      throw new Error("Workspace root pin is not available");
    }
  }

  /** Same admitted root only; does not restore authority for new tools or prove a writer fence. */
  assertSettlementCurrent(): void {
    if (this.state !== "open" || this.rootDirectory.fd < 0) {
      throw new Error("Retained workspace settlement descriptor is unavailable");
    }
  }

  assertPathCurrent(): Promise<void> {
    return this.assertPathIdentity(() => this.assertCurrent());
  }

  private async assertPathIdentity(assertCurrent: () => void): Promise<void> {
    assertCurrent();
    const pathIdentity = await lstat(this.path, { bigint: true });
    const heldIdentity = await this.rootDirectory.stat({ bigint: true });
    const canonicalPath = await realpath(this.path);
    assertCurrent();
    if (!pathIdentity.isDirectory() || pathIdentity.isSymbolicLink() ||
        pathIdentity.dev !== this.identity.dev || pathIdentity.ino !== this.identity.ino ||
        heldIdentity.dev !== this.identity.dev || heldIdentity.ino !== this.identity.ino ||
        canonicalPath !== this.path) {
      throw new Error("Workspace root changed during the operation");
    }
  }

  /** Retain the descriptor until the real native helper and pipes close. */
  readonly observeNativeExecution = (
    execution: NativeFilesystemExecution,
  ): void => {
    this.assertCurrent();
    const loan = execution.closed
      .then(() => {
        if (!execution.quiescent)
          throw new Error("Native metadata helper did not prove closure");
      })
      .catch((error: unknown) => {
        this.state = "quarantined";
        this.retainQuarantined(this);
        throw error;
      });
    this.loans.add(loan);
    void loan.finally(() => this.loans.delete(loan)).catch(() => undefined);
  };

  readonly withRootAuthority = async <T>(
    cwd: string,
    operation: (authority: MacGitAuthority) => Promise<T>,
    turnSignal?: AbortSignal,
  ): Promise<T> => {
    this.assertCurrent();
    if (cwd !== this.path) throw new Error("Repository probe requested a different root");
    const signal = turnSignal ? AbortSignal.any([this.signal, turnSignal]) : this.signal;
    signal.throwIfAborted();
    const loan = this.borrow(operation, signal);
    this.loans.add(loan);
    try { return await loan; } finally { this.loans.delete(loan); }
  };

  private async borrow<T>(operation: (authority: MacGitAuthority) => Promise<T>, signal: AbortSignal): Promise<T> {
    let result: T;
    try {
      result = await operation({
        cwdFd: this.rootDirectory.fd,
        signal,
        sandbox: { scope: "single_executable_nofork", filesystemRoot: this.path },
      });
      if (typeof result !== "object" || result === null ||
          !("quiescent" in result) || result.quiescent !== true ||
          !("outputClosed" in result) || result.outputClosed !== false) {
        throw new Error("Repository probe did not prove physical closure");
      }
    } catch (error) {
      this.state = "quarantined";
      this.retainQuarantined(this);
      throw error;
    }
    // Revoke after a positive closure receipt invalidates the result, not the pin's closure proof.
    this.assertOwner();
    signal.throwIfAborted();
    return result;
  }

  /** Keep the common FD under the original grant owner through release checks and close. */
  async withCommonGitDirectory<T>(
    inspectActive: (signal: AbortSignal) => Promise<NativeGitMetadataLayout>,
    inspectSettlement: (signal: AbortSignal) => Promise<NativeGitMetadataLayout>,
    settlement: CommonGitSettlement,
    retainDirectory: (directory: FileHandle) => void,
    operation: CommonGitDirectoryOperation<T>,
    operationSignal: AbortSignal,
  ): Promise<CommonGitClosure<T>> {
    const signal = AbortSignal.any([this.signal, operationSignal]);
    try {
      this.assertCurrent();
      signal.throwIfAborted();
    } catch (error) {
      if (this.quarantined) throw error;
      throw new CommonGitPreparationClosedError(error);
    }
    const loan = this.borrowCommonGitDirectory(inspectActive, inspectSettlement, settlement, retainDirectory, operation, signal);
    this.loans.add(loan);
    try { return await loan; } finally { this.loans.delete(loan); }
  }

  private async borrowCommonGitDirectory<T>(
    inspectActive: (signal: AbortSignal) => Promise<NativeGitMetadataLayout>,
    inspectSettlement: (signal: AbortSignal) => Promise<NativeGitMetadataLayout>,
    settlement: CommonGitSettlement,
    retainDirectory: (directory: FileHandle) => void,
    operation: CommonGitDirectoryOperation<T>,
    signal: AbortSignal,
  ): Promise<CommonGitClosure<T>> {
    const assertCurrent = () => {
      this.assertCurrent();
      signal.throwIfAborted();
    };
    let original: NativeGitMetadataLayout;
    let identity: CommonGitDirectoryIdentity;
    let directory: FileHandle;
    try {
      await this.assertPathCurrent();
      original = await inspectActive(signal);
      identity = commonGitDirectoryIdentity(original);
      assertCurrent();
      directory = await open(original.commonDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (error) {
      if (this.quarantined) throw error;
      throw new CommonGitPreparationClosedError(error);
    }
    const commonPath = original.commonDirectory;
    const quarantine = () => {
      this.state = "quarantined";
      retainDirectory(directory);
      this.retainQuarantined(this);
    };
    let borrowerActive = false;
    const assertSettlementCurrent = () => {
      this.assertSettlementCurrent();
      settlement.signal.throwIfAborted();
    };
    const assertAssociation = async (settling: boolean) => {
      const checkPin = settling ? assertSettlementCurrent : assertCurrent;
      checkPin();
      if (settling) await settlement.assertCurrent();
      const current = settling ? await inspectSettlement(settlement.signal) : await inspectActive(signal);
      if (current.kind !== original.kind || current.identity !== original.identity ||
          current.gitDirectory !== original.gitDirectory || current.commonDirectory !== commonPath ||
          current.backlinkPath !== original.backlinkPath) {
        throw new Error("Common Git directory association changed");
      }
      const pathStat = await lstat(commonPath, { bigint: true });
      const heldStat = await directory.stat({ bigint: true });
      const canonicalPath = await realpath(commonPath);
      await this.assertPathIdentity(checkPin);
      if (settling) await settlement.assertCurrent();
      checkPin();
      if (!matchesCommonGitDirectory(pathStat, identity) || !matchesCommonGitDirectory(heldStat, identity) ||
          canonicalPath !== commonPath) {
        throw new Error("Common Git directory changed during the operation");
      }
    };
    let receipt: Awaited<ReturnType<CommonGitDirectoryOperation<T>>>;
    let exposed = false;
    try {
      await assertAssociation(false);
      assertCurrent();
      borrowerActive = true;
      exposed = true;
      const assertBorrower = () => {
        if (!borrowerActive) throw new Error("Common Git directory loan has ended");
      };
      const assertBorrowerCurrent = () => {
        assertBorrower();
        assertCurrent();
      };
      receipt = await operation(Object.freeze({
        directoryFd: directory.fd,
        nativeDirectory: Object.freeze({
          get fd() { assertBorrowerCurrent(); return directory.fd; },
          stat() { assertBorrowerCurrent(); return directory.stat(); },
        }),
        identity,
        signal,
        settlementSignal: settlement.signal,
        assertCurrent: assertBorrowerCurrent,
        assertAssociationCurrent: async () => {
          assertBorrowerCurrent();
          await assertAssociation(false);
          assertBorrowerCurrent();
        },
        assertAssociationSettlementCurrent: async () => {
          assertBorrower();
          await assertAssociation(true);
          assertBorrower();
        },
      }));
    } catch (error) {
      if (!exposed && !this.quarantined) {
        try { await directory.close(); } catch (closeError) {
          quarantine();
          throw closeError;
        }
        if (!this.quarantined) throw new CommonGitPreparationClosedError(error);
      }
      quarantine();
      throw error;
    } finally {
      borrowerActive = false;
    }
    try {
      if (receipt.resourcesClosed !== true || this.quarantined)
        throw new Error("Common Git directory borrower did not prove physical closure");
      await assertAssociation(true);
      await directory.close();
      return { result: receipt.result, cleanupStatus: "closed" };
    } catch {
      quarantine();
      return { result: receipt.result, cleanupStatus: "retained" };
    }
  }

  close(): Promise<void> {
    this.closing ??= this.closeAfterLoans();
    return this.closing;
  }

  private async closeAfterLoans(): Promise<void> {
    if (this.quarantined) throw new Error("Workspace root pin is quarantined until host restart");
    this.state = "closing";
    await Promise.allSettled([...this.loans]);
    if (this.quarantined) throw new Error("Workspace root pin is quarantined until host restart");
    try {
      await this.rootDirectory.close();
      this.state = "closed";
    } catch (error) {
      this.state = "quarantined";
      this.retainQuarantined(this);
      throw error;
    }
  }
}
