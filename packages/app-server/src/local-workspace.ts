import {
  parseNativeGitMetadataIdentity,
  type NativeFilesystemBridge,
  type NativeFilesystemExecution,
  type NativeGitMetadataIdentity,
  type NativeGitMetadataLayout,
} from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import type {
  LocalPersistence,
  LocalFilesystemWorkspaceIdentity,
  LocalFolderAnchor,
  StoredLocalWorkspaceGrant,
} from "@repo/event-store/local";
import {
  GrantLocalWorkspaceRequestSchema,
  LocalWorkspaceGrantSchema,
  LocalWorkspaceReadinessSchema,
  WorkspaceIdSchema,
  workspaceIdFromExternalId,
  type LocalWorkspaceGrant,
  type LocalWorkspaceProject,
  type WorkspaceId,
} from "@repo/platform-protocol";
import type { DefaultGitService, GitRepositoryProbeResult } from "@repo/git-service";
import type { DelegatedWorktree } from "./local-worktree-provenance.js";
import type { VerifiedMacGitOptions } from "./local-mac-git-execution.js";
import { LocalWorkspaceRootPin, type WithCommonGitDirectory } from "./local-workspace-root-pin.js";
import { isRemountedGitIdentity, LocalWorkspaceMetadataResolver } from "./local-workspace-metadata-resolver.js";
import { assertFilesystemWorkspaceIdentity, buildFilesystemWorkspaceGrant, readFilesystemWorkspaceIdentity } from "./local-filesystem-workspace.js";
import { onProfileVolume, remountCandidate } from "./local-workspace-remount.js";
import { workspaceGrantFailure, type LocalWorkspaceGrantStage } from "./local-workspace-grant-error.js";

export type LocalWorkspaceServiceOptions = {
  profileAnchor?: LocalFilesystemWorkspaceIdentity;
  workerCheckout?: Readonly<{ storageDirectory: string; helperPath: string }>;
  workspaceGrants: LocalPersistence["workspaceGrants"];
  /** Trusted host storage/app/helper locations; never workspace request fields. */
  protectedHostRoots?: readonly string[];
  reservedStorageRoots?: readonly string[];
  gitService?: Pick<DefaultGitService, "probeRepository">;
  createMetadataInspector?: (
    rootDirectory: FileHandle,
    observeExecution: (execution: NativeFilesystemExecution) => void,
  ) => Pick<NativeFilesystemBridge, "inspectGitMetadataLayout"> & Partial<Pick<NativeFilesystemBridge, "hasGitMetadataEntry">>;
  createProbeService?: (
    authority: Pick<VerifiedMacGitOptions, "probeRoot" | "withRootAuthority">,
  ) => Promise<Pick<DefaultGitService, "probeRepository">>;
};

/** Trusted runtime handle. This physical root is never returned by App Server. */
export interface LocalWorkspaceExecutionBinding {
  readonly workspace: LocalWorkspaceGrant;
  readonly filesystemRoot: string;
  readonly rootDirectory: FileHandle;
  /** Original held-root observer; file-browsing bindings require this port. */
  readonly observeNativeExecution?: LocalWorkspaceRootPin["observeNativeExecution"];
  /** Host composition only. Never accept a destination or helper from a tool. */
  readonly workerCheckout?: NonNullable<LocalWorkspaceServiceOptions["workerCheckout"]> & {
    readonly anchor: LocalFilesystemWorkspaceIdentity;
  };
  readonly metadataIdentity: NativeGitMetadataIdentity;
  /** Same original pin, private layout only. Call inside its writer lease loan.
   * Settlement supplies its retained signal and actual native-resource observer. */
  readonly inspectMetadataLayout: (input: {
    readonly signal: AbortSignal;
    readonly observeExecution: (execution: NativeFilesystemExecution) => void;
    readonly purpose?: "association" | "mutation";
  }) => Promise<NativeGitMetadataLayout>;
  /** Same held-pin loan; pass the Turn signal as its third argument. */
  readonly withRootAuthority: LocalWorkspaceRootPin["withRootAuthority"];
  /** Private loan admitted under the active grant, settled by its same original writer. */
  readonly withCommonGitDirectory?: WithCommonGitDirectory;
  /** Call only after all execution/capture children and pipes have quiesced. */
  close(): Promise<void>;
  readonly generation: number;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  assertReadCurrent(): Promise<void>;
  /** Fresh Git observation bracketed by the original retained grant and metadata. */
  readonly inspectWorktree?: () => Promise<GitRepositoryProbeResult>;
  readonly assertDelegationSource?: (receipt: DelegatedWorktree) => Promise<void>;
  /** Retained authority only for authorized final settlement of the same admitted scope. */
  assertSettlementCurrent(): void;
}

/** File browsing borrows the same pinned root without inventing Git authority. */
export type LocalWorkspaceFilesystemBinding = Pick<LocalWorkspaceExecutionBinding,
  "workspace" | "filesystemRoot" | "rootDirectory" | "generation" | "signal" | "close" | "assertCurrent"
> & Pick<LocalWorkspaceRootPin, "observeNativeExecution">;

class WorkspaceIdentityChanged extends Error {}

/** A missing grant or one already confirmed to require explicit regrant. */
export class LocalWorkspaceGrantUnavailableError extends Error {}

export type LocalWorkspaceFolderPlanBinding = LocalWorkspaceFilesystemBinding & {
  readonly folderAnchor: LocalFolderAnchor;
  assertSettlementCurrent(): void;
};

export type LocalWorkspaceNativeTurnBinding = LocalWorkspaceExecutionBinding | LocalWorkspaceFolderPlanBinding;

type WorkspaceGeneration = {
  readonly value: number;
  readonly controller: AbortController;
  current: boolean;
  remount?: Promise<StoredLocalWorkspaceGrant | null>;
  checkedLegacyMismatch?: boolean;
};

export class LocalWorkspaceService {
  private readonly generations = new Map<WorkspaceId, WorkspaceGeneration>();
  private mutationSequence = 0;
  private readonly revokedAt = new Map<WorkspaceId, number>();
  private acquisition: WorkspaceGeneration = { value: 0, controller: new AbortController(), current: true };
  private readonly profileAnchor?: LocalFilesystemWorkspaceIdentity;
  private readonly workerCheckout: LocalWorkspaceExecutionBinding["workerCheckout"];
  private readonly metadataResolver: LocalWorkspaceMetadataResolver;
  private readonly workspaceGrants: LocalWorkspaceServiceOptions["workspaceGrants"];
  private readonly gitService: LocalWorkspaceServiceOptions["gitService"];
  private readonly createProbeService: LocalWorkspaceServiceOptions["createProbeService"];
  // Strong references are intentional: unknown physical closure must not let GC close/reuse an FD.
  private readonly quarantinedPins = new Set<LocalWorkspaceRootPin>();
  private readonly quarantinedHandles = new Set<FileHandle>();

  /** Physical ownership only: a failed close never becomes release evidence. */
  get hasUnsettledResources(): boolean {
    return this.quarantinedPins.size > 0 || this.quarantinedHandles.size > 0;
  }

  constructor(options: LocalWorkspaceServiceOptions) {
    this.workspaceGrants = options.workspaceGrants;
    this.profileAnchor = options.profileAnchor;
    if (options.workerCheckout && options.profileAnchor)
      this.workerCheckout = Object.freeze({ ...options.workerCheckout, anchor: options.profileAnchor });
    this.metadataResolver = new LocalWorkspaceMetadataResolver({
      protectedHostRoots: options.protectedHostRoots ?? [],
      reservedStorageRoots: options.reservedStorageRoots,
      createInspector: options.createMetadataInspector,
    });
    if (options.gitService && options.createProbeService)
      throw new Error("Repository probe owner must be explicit");
    this.gitService = options.gitService;
    this.createProbeService = options.createProbeService;
  }

  async getCurrent(): Promise<LocalWorkspaceGrant | null> {
    return this.getCurrentGrant("git");
  }

  /** Fresh physical authorization for Thread metadata, not a Git readiness projection. */
  async getAuthorizedCurrent(): Promise<LocalWorkspaceGrant | null> {
    return this.getCurrentGrant("physical");
  }

  async getAuthorized(workspaceId: WorkspaceId): Promise<LocalWorkspaceGrant | null> {
    return this.getGrant(WorkspaceIdSchema.parse(workspaceId), "physical");
  }

  /** Private request-scoped physical grant check for Local subagent reads. */
  async openSubagentReadGrant(workspaceId: WorkspaceId) {
    const id = WorkspaceIdSchema.parse(workspaceId);
    const generation = this.generationFor(id);
    const signal = generation.controller.signal;
    const isCurrent = () => this.generations.get(id) === generation && generation.current && !signal.aborted;
    const read = async () => {
      if (!isCurrent()) return null;
      try {
        const grant = await this.getAuthorized(id);
        return isCurrent() && grant?.workspaceId === id && grant.readiness === "ready" ? grant : null;
      } catch (error) {
        // An invalidation can reject from getGrant after its final storage await.
        if (!isCurrent() && ((signal.aborted && error === signal.reason) ||
            (!generation.current && error instanceof Error &&
              error.message === "Local workspace grant changed during the operation"))) return null;
        throw error;
      }
    };
    const grant = await read();
    if (!grant || !isCurrent()) return null;
    const { repositoryIdentity, grantedAt } = grant;
    return {
      isCurrent,
      recheck: async () => {
        const current = await read();
        return isCurrent() && current !== null &&
          current.repositoryIdentity === repositoryIdentity && current.grantedAt === grantedAt;
      },
    };
  }

  async list(): Promise<readonly LocalWorkspaceGrant[]> {
    return (await this.listRetained()).map((stored) => stored.version !== 1
      ? stored.grant
      : invalidGrant(stored.grant, "Explicit workspace regrant is required"));
  }

  // Handoff needs the saved association before a user selects a chat. Probe
  // only old mismatches, once per generation, with at most one probe at a time.
  private async listRetained() {
    const retained = await this.workspaceGrants.list();
    if (!this.profileAnchor) return retained;
    let refresh = false;
    for (const stored of retained) {
      if (!this.workspaceGrants.isLegacyGitMismatch(stored)) continue;
      const id = stored.grant.workspaceId;
      const generation = this.generationFor(id);
      if (generation.checkedLegacyMismatch && !generation.remount) continue;
      generation.checkedLegacyMismatch = true;
      refresh = true;
      try {
        await this.readForAccess(id, generation);
      } catch {
        // Listing is navigation-only. Keep unavailable grants missing and let
        // explicit selection retry transient failures with its usual errors.
        if (generation.current) console.warn("Could not verify a saved folder during project listing");
      }
    }
    return refresh ? this.workspaceGrants.list() : retained;
  }

  async select(workspaceId: WorkspaceId): Promise<LocalWorkspaceGrant> {
    const id = WorkspaceIdSchema.parse(workspaceId);
    const generation = this.generationFor(id);
    const grant = await this.getGrant(id, "git");
    this.assertGeneration(generation);
    if (!grant || grant.readiness !== "ready") throw new Error("Workspace requires explicit regrant");
    await this.workspaceGrants.select(id);
    this.assertGeneration(generation);
    generation.controller.signal.throwIfAborted();
    return grant;
  }

  private async getCurrentGrant(projection: "physical" | "git"): Promise<LocalWorkspaceGrant | null> {
    const stored = await this.workspaceGrants.read();
    return stored ? this.getGrant(stored.grant.workspaceId, projection) : null;
  }

  private async getGrant(workspaceId: WorkspaceId, projection: "physical" | "git"): Promise<LocalWorkspaceGrant | null> {
    const generation = this.generationFor(workspaceId);
    const signal = generation.controller.signal;
    const stored = await this.readForAccess(workspaceId, generation);
    if (!stored || !generation.current) return null;
    if (stored.grant.workspaceId !== workspaceId) throw new Error("Workspace grant scope changed");
    if (stored.version === 1 || stored.grant.readiness !== "ready") {
      generation.controller.abort("Explicit workspace regrant is required");
      return invalidGrant(stored.grant, "Explicit workspace regrant is required");
    }
    this.assertProbingAvailable();
    const grant = await this.verifyStoredGrant(stored, generation, signal, undefined, projection);
    if (!generation.current) return null;
    this.assertProbingAvailable();
    if (grant.readiness !== "ready") return grant;
    signal.throwIfAborted();
    await this.workspaceGrants.rememberValidatedCurrent({ ...stored, grant });
    this.assertGeneration(generation);
    signal.throwIfAborted();
    return grant;
  }

  /** Path-free navigation records never authorize execution. */
  async listProjects(legacyWorkspaceIds: readonly WorkspaceId[]): Promise<{
    projects: LocalWorkspaceProject[]; selectedWorkspaceId: WorkspaceId | null;
  }> {
    const current = await this.workspaceGrants.read();
    const retained = await this.listRetained();
    await this.workspaceGrants.rememberUnlinked([...legacyWorkspaceIds, ...retained.map((value) => value.grant.workspaceId)]);
    return { projects: await this.workspaceGrants.listProjects(), selectedWorkspaceId: current?.grant.workspaceId ?? null };
  }

  /** Forget navigation after revoking only this project's physical authority. */
  async forgetProject(workspaceId: WorkspaceId): Promise<void> {
    const id = WorkspaceIdSchema.parse(workspaceId);
    await this.revoke(id);
    await this.workspaceGrants.hideProject(id);
  }

  grant(input: unknown): Promise<LocalWorkspaceGrant> {
    return this.acquireGrant(input);
  }

  /** Only the host's managed creation path may retain an unselected writer grant. */
  grantDelegatedWorktree(path: string, operationId: string, source: LocalWorkspaceGrant, assertCurrent: () => Promise<void>) {
    return this.acquireGrant({ path }, { operationId, source, assertCurrent });
  }

  private async acquireGrant(input: unknown, delegated?: {
    operationId: string; source: LocalWorkspaceGrant; assertCurrent: () => Promise<void>;
  }): Promise<LocalWorkspaceGrant> {
    let stage: LocalWorkspaceGrantStage = "validation";
    try {
      this.assertProbingAvailable();
      const { path } = GrantLocalWorkspaceRequestSchema.parse(input);
      const startedAt = this.mutationSequence;
      const generation = this.invalidateAcquisition();
      const signal = generation.controller.signal;
      let pin: LocalWorkspaceRootPin | undefined;
      try {
        const canonicalPath = await validateSelectedDirectory(path);
        stage = "protected_roots";
        await this.assertOutsideProtectedRoots(canonicalPath);
        stage = "root_pin";
        pin = await this.openRootPin(canonicalPath, generation, signal);
        // Identity inspection is native metadata I/O, and precedes even Git readiness execution.
        stage = "metadata";
        const filesystemOnly = await this.metadataResolver.isFilesystemOnly({
          rootDirectory: pin.rootDirectory, signal, observeExecution: pin.observeNativeExecution,
        });
        await pin.assertPathCurrent();
        let stored: Extract<StoredLocalWorkspaceGrant, { version: 2 | 3 }>;
        let remounted: Extract<StoredLocalWorkspaceGrant, { version: 2 }> | undefined;
        if (filesystemOnly) {
          if (delegated) throw new Error("Delegation requires a managed Git worktree");
          const filesystemIdentity = await readFilesystemWorkspaceIdentity(pin);
          const previous = (await this.workspaceGrants.list()).find((value) => value.version === 3 &&
            value.filesystemIdentity.device === filesystemIdentity.device && value.filesystemIdentity.inode === filesystemIdentity.inode &&
            value.filesystemIdentity.birthtimeNs === filesystemIdentity.birthtimeNs);
          this.assertGeneration(generation);
          const knownWorkspaceId = await this.workspaceGrants.findKnownWorkspaceId(filesystemIdentity);
          this.assertGeneration(generation);
          const workspaceId = previous?.grant.workspaceId ?? knownWorkspaceId ?? WorkspaceIdSchema.parse(workspaceIdFromExternalId(`local-${randomUUID()}`));
          stored = { version: 3, path: canonicalPath, grant: buildFilesystemWorkspaceGrant(canonicalPath, workspaceId), filesystemIdentity };
        } else {
          const gitMetadataIdentity = await this.inspectIdentity(pin);
          stage = "git_probe";
          const { repoRoot, probe } = await this.readRepository(canonicalPath, generation, signal, pin);
          if (repoRoot !== canonicalPath) throw new Error("Workspace selection must be the repository root");
          stage = "identity";
          await this.assertIdentity(pin, gitMetadataIdentity);
          const retained = await this.workspaceGrants.list();
          const previous = retained.find((value) =>
            value.version === 2 && value.gitMetadataIdentity === gitMetadataIdentity);
          this.assertGeneration(generation);
          const knownWorkspaceId = await this.workspaceGrants.findKnownWorkspaceId(gitMetadataIdentity);
          this.assertGeneration(generation);
          if (!previous && !knownWorkspaceId) {
            const candidates = retained.filter((value) => value.version === 2 && value.path === repoRoot &&
              isRemountedGitIdentity(value.gitMetadataIdentity, gitMetadataIdentity));
            if (candidates.length > 1) throw new Error("Multiple saved projects match the selected repository");
            if (candidates[0]?.version === 2) remounted = candidates[0];
          }
          const workspaceId = previous?.grant.workspaceId ?? knownWorkspaceId ?? remounted?.grant.workspaceId ??
            WorkspaceIdSchema.parse(workspaceIdFromExternalId(`local-${randomUUID()}`));
          if (delegated) {
            const { operationId, source } = delegated;
            if (!/^[0-9a-f]{32}$/.test(operationId) || repoRoot !== path ||
                basename(path) !== "legioncode-delegate-" + operationId || previous || knownWorkspaceId || remounted ||
                !source.repositoryIdentity || source.repositoryIdentity !== probe.repositoryIdentity ||
                workspaceId === source.workspaceId || probe.branch !== "legioncode/worktree-" + operationId ||
                !probe.headSha || probe.isDirty) throw new Error("Managed worktree identity changed");
            await delegated.assertCurrent();
            await this.assertIdentity(pin, gitMetadataIdentity);
          }
          stored = { version: 2, path: repoRoot, grant: buildGrant(repoRoot, probe, workspaceId), gitMetadataIdentity };
        }
        if (this.profileAnchor && onProfileVolume(stored, this.profileAnchor.device))
          stored = { ...stored, profileAnchor: this.profileAnchor };
        const { grant } = stored, workspaceId = grant.workspaceId;
        stage = "persistence";
        this.assertGeneration(generation);
        this.assertProbingAvailable();
        signal.throwIfAborted();
        if ((this.revokedAt.get(workspaceId) ?? 0) > startedAt)
          throw new Error("Workspace was revoked during grant acquisition");
        this.invalidateExecutionBindings(workspaceId);
        const publishedGeneration = this.generationFor(workspaceId);
        await this.workspaceGrants.write(stored, !delegated, remounted);
        stage = "final_validation";
        if (stored.version === 3) await assertFilesystemWorkspaceIdentity(pin, stored);
        else await pin.assertPathCurrent();
        this.assertGeneration(publishedGeneration);
        publishedGeneration.controller.signal.throwIfAborted();
        this.assertGeneration(generation);
        this.assertProbingAvailable();
        signal.throwIfAborted();
        return grant;
      } finally {
        try {
          if (pin && !pin.quarantined) await pin.close();
        } catch (error) {
          throw workspaceGrantFailure(error, "cleanup");
        }
      }
    } catch (error) {
      throw workspaceGrantFailure(error, stage);
    }
  }

  async revoke(workspaceId?: WorkspaceId): Promise<void> {
    if (workspaceId !== undefined) {
      const id = WorkspaceIdSchema.parse(workspaceId);
      this.revokedAt.set(id, ++this.mutationSequence);
      this.invalidateExecutionBindings(id);
      await this.workspaceGrants.clear(id);
      return;
    }
    const stored = await this.workspaceGrants.read();
    if (!stored) return;
    this.revokedAt.set(stored.grant.workspaceId, ++this.mutationSequence);
    this.invalidateExecutionBindings(stored.grant.workspaceId);
    await this.workspaceGrants.clear(stored.grant.workspaceId);
  }

  async bindForExecution(
    workspaceId: WorkspaceId,
  ): Promise<LocalWorkspaceExecutionBinding> {
    workspaceId = WorkspaceIdSchema.parse(workspaceId);
    this.assertProbingAvailable();
    const generation = this.generationFor(workspaceId);
    const signal = generation.controller.signal;
    const stored = await this.readForAccess(workspaceId, generation);
    this.assertGeneration(generation);
    this.assertProbingAvailable();
    if (!stored) {
      throw new LocalWorkspaceGrantUnavailableError("Workspace is not granted for local execution");
    }
    if (stored.grant.workspaceId !== workspaceId) {
      throw new Error("Workspace is not granted for local execution");
    }
    if (stored.version === 3) {
      throw new Error("Native execution and Git operations are unavailable for filesystem-only folders");
    }
    if (stored.version !== 2 || stored.grant.readiness !== "ready") {
      generation.controller.abort("Explicit workspace regrant is required");
      if (stored.version === 2) {
        throw new LocalWorkspaceGrantUnavailableError("Explicit workspace regrant is required");
      }
      throw new Error("Explicit workspace regrant is required");
    }
    let pin: LocalWorkspaceRootPin;
    try {
      const path = await this.validateStoredRoot(stored.path, generation, signal);
      await this.assertOutsideProtectedRoots(path);
      pin = await this.openRootPin(path, generation, signal);
    } catch (error) {
      if (error instanceof WorkspaceIdentityChanged) {
        await this.requireRegrant(stored, generation, error.message);
        this.assertProbingAvailable();
        throw new LocalWorkspaceGrantUnavailableError(error.message);
      }
      throw error;
    }
    try {
      const workspace = await this.verifyStoredGrant(
        stored,
        generation,
        signal,
        pin,
      );
      // Positive regrant invalidates the generation, so check it before calling the pin.
      if (workspace.readiness !== "ready") {
        throw new LocalWorkspaceGrantUnavailableError(
          workspace.reason ?? "Workspace is not ready for local execution; regrant may be required",
        );
      }
      await pin.assertPathCurrent();
      await this.assertStoredGrantCurrent(stored, generation, signal);
      const metadataIdentity = parseNativeGitMetadataIdentity(stored.gitMetadataIdentity);
      const inspectMetadataLayout: LocalWorkspaceExecutionBinding["inspectMetadataLayout"] = async (input) => {
        pin.assertSettlementCurrent();
        const layout = await this.metadataResolver.inspect({
          rootDirectory: pin.rootDirectory,
          signal: input.signal,
          observeExecution: input.observeExecution,
          purpose: input.purpose,
        });
        pin.assertSettlementCurrent();
        if (layout.identity !== metadataIdentity)
          throw new Error("Retained Git metadata identity changed");
        return layout;
      };
      const withCommonGitDirectory: WithCommonGitDirectory = (settlement, operation, operationSignal) => pin.withCommonGitDirectory(
        async (loanSignal) => {
          await this.assertStoredGrantCurrent(stored, generation, loanSignal);
          const layout = await inspectMetadataLayout({
            signal: loanSignal,
            observeExecution: pin.observeNativeExecution,
            purpose: "association",
          });
          await this.assertStoredGrantCurrent(stored, generation, loanSignal);
          return layout;
        },
        (settlementSignal) => inspectMetadataLayout({
          signal: settlementSignal,
          observeExecution: settlement.observeExecution,
          purpose: "association",
        }),
        settlement,
        (directory) => this.quarantinedHandles.add(directory),
        operation,
        operationSignal,
      );
      return Object.freeze({
        workspace,
        filesystemRoot: stored.path,
        rootDirectory: pin.rootDirectory,
        observeNativeExecution: pin.observeNativeExecution,
        metadataIdentity,
        workerCheckout: this.workerCheckout,
        inspectMetadataLayout,
        assertDelegationSource: async (receipt: DelegatedWorktree) => {
          // Resolve in this profile's grant store. Generation numbers are local
          // to one process, so compare durable grant and physical identity here.
          if (receipt.workspaceId === workspaceId) throw new Error("Delegation requires a separate grant");
          const source = await this.bindForExecution(receipt.workspaceId);
          try {
            if (source.workspace.grantedAt !== receipt.grantedAt || source.metadataIdentity !== receipt.sourceMetadata ||
                source.workspace.repositoryIdentity !== workspace.repositoryIdentity ||
                source.workspace.branch !== receipt.sourceBranch)
              throw new Error("Delegation source grant changed");
            const state = await source.inspectWorktree?.();
            if (!state || state.isDirty || state.headSha !== receipt.baseCommitSha)
              throw new Error("Delegation source is dirty or has moved");
            await source.assertReadCurrent();
          } finally {
            await source.close();
          }
        },
        inspectWorktree: async () => {
          await this.assertStoredGrantCurrent(stored, generation, signal);
          await this.assertIdentity(pin, metadataIdentity);
          const { repoRoot, probe } = await this.readRepository(stored.path, generation, signal, pin);
          await this.assertIdentity(pin, metadataIdentity);
          await this.assertStoredGrantCurrent(stored, generation, signal);
          if (repoRoot !== stored.path || probe.repositoryIdentity !== workspace.repositoryIdentity ||
              probe.branch !== workspace.branch) throw new Error("Worktree grant changed");
          return probe;
        },
        withRootAuthority: pin.withRootAuthority,
        ...(process.platform === "darwin" ? { withCommonGitDirectory } : {}),
        generation: generation.value,
        signal,
        close: () => pin.close(),
        assertSettlementCurrent: () => pin.assertSettlementCurrent(),
        assertReadCurrent: async () => {
          await pin.assertPathCurrent();
          await this.assertStoredGrantCurrent(stored, generation, signal);
          pin.assertCurrent();
        },
        assertCurrent: () => {
          pin.assertCurrent();
          this.assertGeneration(generation);
        },
      });
    } catch (error) {
      if (!pin.quarantined) await pin.close();
      if (error instanceof LocalWorkspaceGrantUnavailableError) {
        this.assertProbingAvailable();
        this.assertGeneration(generation);
      }
      throw error;
    }
  }

  /** Native file readers only: Git-backed roots keep their complete existing
   * metadata verification; filesystem-only roots require their exact held inode.
   */
  async bindForNativeTurn(workspaceId: WorkspaceId, allowFolder: boolean): Promise<LocalWorkspaceNativeTurnBinding> {
    const stored = await this.workspaceGrants.read(workspaceId);
    if (stored?.version !== 3) return this.bindForExecution(workspaceId);
    if (!allowFolder) throw new Error("Filesystem-only workspaces support direct Native Plan only");
    const binding = await this.bindForFilesystem(workspaceId, true);
    return binding;
  }

  async bindForFilesystem(workspaceId: WorkspaceId, folderOnly: true): Promise<LocalWorkspaceFolderPlanBinding>;
  async bindForFilesystem(workspaceId: WorkspaceId): Promise<LocalWorkspaceFilesystemBinding>;
  async bindForFilesystem(workspaceId: WorkspaceId, folderOnly = false): Promise<LocalWorkspaceFilesystemBinding | LocalWorkspaceFolderPlanBinding> {
    this.assertProbingAvailable();
    workspaceId = WorkspaceIdSchema.parse(workspaceId);
    const generation = this.generationFor(workspaceId), signal = generation.controller.signal;
    const stored = await this.readForAccess(workspaceId, generation);
    this.assertGeneration(generation);
    if (!stored || stored.grant.workspaceId !== workspaceId) throw new Error("Workspace is not granted for file browsing");
    if (stored.version !== 3) {
      if (folderOnly) throw new Error("Original filesystem grant is unavailable");
      const binding = await this.bindForExecution(workspaceId);
      if (!binding.observeNativeExecution) {
        await binding.close();
        throw new Error("The original file-browsing lifetime observer is unavailable");
      }
      return Object.freeze({
        workspace: binding.workspace, filesystemRoot: binding.filesystemRoot, rootDirectory: binding.rootDirectory,
        generation: binding.generation, signal: binding.signal, close: binding.close, assertCurrent: binding.assertCurrent,
        observeNativeExecution: binding.observeNativeExecution,
      });
    }
    if (stored.grant.readiness !== "ready") throw new Error("Filesystem workspace requires explicit regrant");
    let pin: LocalWorkspaceRootPin | undefined;
    try {
      const path = await this.validateStoredRoot(stored.path, generation, signal);
      await this.assertOutsideProtectedRoots(path);
      pin = await this.openRootPin(path, generation, signal);
      const workspace = await this.verifyStoredGrant(stored, generation, signal, pin, "physical");
      if (workspace.readiness !== "ready") throw new Error("Filesystem workspace requires explicit regrant");
      await this.assertStoredGrantCurrent(stored, generation, signal);
      const bound = pin;
      Object.freeze(workspace.capabilities);
      Object.freeze(workspace);
      return Object.freeze({
        workspace, filesystemRoot: stored.path, rootDirectory: bound.rootDirectory,
        observeNativeExecution: bound.observeNativeExecution,
        ...(folderOnly ? {
          folderAnchor: Object.freeze({
            version: 1 as const, identity: Object.freeze({ ...stored.filesystemIdentity }), grantedAt: stored.grant.grantedAt,
          }),
          assertSettlementCurrent: () => bound.assertSettlementCurrent(),
        } : {}),
        generation: generation.value, signal, close: () => bound.close(),
        assertCurrent: () => { bound.assertCurrent(); this.assertGeneration(generation); },
      });
    } catch (error) {
      if (pin && !pin.quarantined) await pin.close();
      if (error instanceof WorkspaceIdentityChanged && stored.version === 3)
        await this.requireRegrant(stored, generation, error.message);
      throw error;
    }
  }

  /** Host-only verified record: preserve private identity; never return this record through HTTP. */
  async requireExecutionGrant(
    workspaceId: WorkspaceId,
  ): Promise<Extract<StoredLocalWorkspaceGrant, { version: 2 }>> {
    workspaceId = WorkspaceIdSchema.parse(workspaceId);
    const generation = this.generationFor(workspaceId);
    const signal = generation.controller.signal;
    const stored = await this.readForAccess(workspaceId, generation);
    this.assertGeneration(generation);
    if (stored?.version === 3) throw new Error("Git execution grants are unavailable for filesystem-only folders");
    if (
      !stored ||
      stored.version !== 2 ||
      stored.grant.workspaceId !== workspaceId
    ) {
      if (stored?.version === 1)
        generation.controller.abort(
          "Explicit workspace regrant is required",
        );
      throw new Error("The local workspace requires explicit regrant");
    }
    const binding = await this.bindForExecution(workspaceId);
    try {
      await this.assertStoredGrantCurrent(stored, generation, signal);
      binding.assertCurrent();
      return { ...stored, grant: binding.workspace };
    } finally {
      await binding.close();
    }
  }

  private async readForAccess(workspaceId: WorkspaceId, generation: WorkspaceGeneration) {
    if (generation.remount) return generation.remount;
    const pending = this.readRemountedGrant(workspaceId, generation);
    generation.remount = pending;
    try {
      return await pending;
    } finally {
      delete generation.remount;
    }
  }

  private async readRemountedGrant(workspaceId: WorkspaceId, generation: WorkspaceGeneration) {
    const stored = await this.workspaceGrants.read(workspaceId);
    if (!stored || stored.version === 1 || !this.profileAnchor) return stored;
    const legacyMismatch = this.workspaceGrants.isLegacyGitMismatch(stored);
    let expected = await remountCandidate(stored, this.profileAnchor, legacyMismatch);
    if (!expected) return stored;
    if (stored.version === 2 && !stored.profileAnchor &&
        await this.workspaceGrants.findKnownWorkspaceId(stored.gitMetadataIdentity) !== workspaceId) return stored;
    const signal = generation.controller.signal;
    try {
      const path = await this.validateStoredRoot(stored.path, generation, signal);
      await this.assertOutsideProtectedRoots(path);
      const pin = await this.openRootPin(path, generation, signal);
      try {
        if (expected.version === 2) {
          const identity = parseNativeGitMetadataIdentity(expected.gitMetadataIdentity);
          await this.assertIdentity(pin, identity);
          if (legacyMismatch) {
            const { repoRoot, probe } = await this.readRepository(path, generation, signal, pin);
            if (repoRoot !== path) return stored;
            await this.assertIdentity(pin, identity);
            expected = { ...expected, grant: buildGrant(repoRoot, probe, workspaceId, stored.grant) };
          }
        } else {
          const identity = await readFilesystemWorkspaceIdentity(pin);
          if (identity.device !== expected.filesystemIdentity.device || identity.inode !== expected.filesystemIdentity.inode ||
              identity.birthtimeNs !== expected.filesystemIdentity.birthtimeNs) return stored;
        }
      } finally {
        if (!pin.quarantined) await pin.close();
      }
    } catch (error) {
      // The ordinary grant check owns invalidation and its user-facing reason.
      if (error instanceof WorkspaceIdentityChanged) return stored;
      throw error;
    }
    this.assertGeneration(generation);
    this.assertProbingAvailable();
    signal.throwIfAborted();
    await this.workspaceGrants.write(expected, false, stored);
    return expected;
  }

  private async assertStoredGrantCurrent(
    stored: Extract<StoredLocalWorkspaceGrant, { version: 2 | 3 }>,
    generation: WorkspaceGeneration,
    signal: AbortSignal,
  ): Promise<void> {
    const current = await this.workspaceGrants.read(stored.grant.workspaceId);
    this.assertGeneration(generation);
    this.assertProbingAvailable();
    signal.throwIfAborted();
    const sameIdentity = current?.version === 2 && stored.version === 2
      ? current.gitMetadataIdentity === stored.gitMetadataIdentity
      : current?.version === 3 && stored.version === 3 &&
        current.filesystemIdentity.device === stored.filesystemIdentity.device && current.filesystemIdentity.inode === stored.filesystemIdentity.inode &&
        current.filesystemIdentity.birthtimeNs === stored.filesystemIdentity.birthtimeNs;
    if (
      !current ||
      !sameIdentity ||
      current.path !== stored.path ||
      current.grant.readiness !== "ready" ||
      current.grant.workspaceId !== stored.grant.workspaceId ||
      current.grant.grantedAt !== stored.grant.grantedAt
    ) {
      throw new Error("The local workspace grant changed during authorization");
    }
  }

  private generationFor(workspaceId: WorkspaceId): WorkspaceGeneration {
    let generation = this.generations.get(workspaceId);
    if (!generation) {
      generation = { value: 0, controller: new AbortController(), current: true };
      this.generations.set(workspaceId, generation);
    }
    return generation;
  }

  private invalidateExecutionBindings(workspaceId: WorkspaceId): void {
    const previous = this.generationFor(workspaceId);
    previous.current = false;
    previous.controller.abort("Local workspace grant changed");
    this.generations.set(workspaceId, { value: previous.value + 1, controller: new AbortController(), current: true });
  }

  private invalidateAcquisition(): WorkspaceGeneration {
    this.acquisition.current = false;
    this.acquisition.controller.abort("Local workspace acquisition changed");
    return this.acquisition = { value: this.acquisition.value + 1, controller: new AbortController(), current: true };
  }

  private abortAllBindings(reason: string): void {
    this.acquisition.controller.abort(reason);
    for (const generation of this.generations.values()) generation.controller.abort(reason);
  }

  private assertGeneration(generation: WorkspaceGeneration): void {
    if (!generation.current) throw new Error("Local workspace grant changed during the operation");
  }

  private async verifyStoredGrant(
    stored: StoredLocalWorkspaceGrant,
    generation: WorkspaceGeneration,
    signal: AbortSignal,
    pin?: LocalWorkspaceRootPin,
    projection: "physical" | "git" = "git",
  ): Promise<LocalWorkspaceGrant> {
    if (stored.version === 1 || stored.grant.readiness !== "ready") {
      if (generation.current)
        generation.controller.abort(
          "Explicit workspace regrant is required",
        );
      return invalidGrant(
        stored.grant,
        "Explicit workspace regrant is required",
      );
    }
    let ownedPin: LocalWorkspaceRootPin | undefined;
    try {
      const canonicalPath = await this.validateStoredRoot(stored.path, generation, signal);
      await this.assertOutsideProtectedRoots(canonicalPath);
      const currentPin =
        pin ??
        (ownedPin = await this.openRootPin(canonicalPath, generation, signal));
      if (stored.version === 3) {
        const current = await readFilesystemWorkspaceIdentity(currentPin);
        if (current.device !== stored.filesystemIdentity.device || current.inode !== stored.filesystemIdentity.inode ||
            current.birthtimeNs !== stored.filesystemIdentity.birthtimeNs)
          throw new WorkspaceIdentityChanged("Filesystem workspace identity changed; explicit regrant is required");
        await this.assertStoredGrantCurrent(stored, generation, signal);
        return stored.grant;
      }
      // Only a positively returned native identity can prove replacement.
      const expected = parseNativeGitMetadataIdentity(stored.gitMetadataIdentity);
      // Git must be bracketed by identity checks. Physical-only reads have
      // no intervening Git operation, so use the fresh check below once.
      let grant = stored.grant;
      if (projection === "git") {
        await this.assertIdentity(currentPin, expected);
        const { repoRoot, probe } = await this.readRepository(
          canonicalPath, generation, signal, currentPin,
        );
        if (repoRoot !== stored.path) {
          throw new WorkspaceIdentityChanged("Authorized repository path changed; explicit regrant is required");
        }
        grant = buildGrant(repoRoot, probe, stored.grant.workspaceId, stored.grant);
      }
      await this.assertIdentity(currentPin, expected);
      await this.assertStoredGrantCurrent(stored, generation, signal);
      return grant;
    } catch (error) {
      if (error instanceof WorkspaceIdentityChanged)
        return await this.requireRegrant(stored, generation, error.message);
      // Aborts, helper unavailability, protected-path checks, probe I/O and
      // unproved observer results refuse this request without rewriting custody.
      throw error;
    } finally {
      if (ownedPin && !ownedPin.quarantined) await ownedPin.close();
    }
  }

  private async inspectIdentity(
    pin: LocalWorkspaceRootPin,
  ): Promise<NativeGitMetadataIdentity> {
    pin.assertCurrent();
    const layout = await this.metadataResolver.inspect({
      rootDirectory: pin.rootDirectory,
      signal: pin.signal,
      observeExecution: pin.observeNativeExecution,
    });
    const identity = layout.identity;
    await pin.assertPathCurrent();
    return identity;
  }

  private async assertIdentity(
    pin: LocalWorkspaceRootPin,
    expected: NativeGitMetadataIdentity,
  ): Promise<void> {
    if ((await this.inspectIdentity(pin)) !== expected)
      throw new WorkspaceIdentityChanged(this.workspaceGrants.gitIdentityChangedReason);
  }

  private async requireRegrant(
    stored: Extract<StoredLocalWorkspaceGrant, { version: 2 | 3 }>,
    generation: WorkspaceGeneration,
    reason: string,
  ): Promise<LocalWorkspaceGrant> {
    await this.assertStoredGrantCurrent(stored, generation, generation.controller.signal);
    this.assertGeneration(generation);
    this.assertProbingAvailable();
    generation.controller.signal.throwIfAborted();
    const invalid = invalidGrant(stored.grant, reason);
    // No await between the final generation check, fencing, and invoking the
    // existing synchronous SQLite writer. Old observers cannot overwrite regrant.
    generation.controller.abort(reason);
    await this.workspaceGrants.write({ ...stored, grant: invalid }, false);
    this.assertGeneration(generation);
    return invalid;
  }

  private async validateStoredRoot(path: string, generation: WorkspaceGeneration, signal: AbortSignal): Promise<string> {
    if (!isAbsolute(path) || path.includes("\0")) throw new Error("Workspace path must be absolute");
    const assertCurrent = () => {
      this.assertGeneration(generation);
      this.assertProbingAvailable();
      signal.throwIfAborted();
    };
    assertCurrent();
    const stats = await lstat(path).catch((error: unknown) => {
      assertCurrent();
      // Only this direct inspection of the original project path proves absence.
      // ENOENT from protected-root realpath or helper spawning proves nothing here.
      if (error instanceof Error && "code" in error && error.code === "ENOENT" &&
          "syscall" in error && error.syscall === "lstat" && "path" in error && error.path === path)
        throw new WorkspaceIdentityChanged("Original workspace root is missing; explicit regrant is required");
      throw error;
    });
    assertCurrent();
    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new WorkspaceIdentityChanged("Workspace root changed; explicit regrant is required");
    const canonical = await realpath(path);
    assertCurrent();
    if (canonical !== path)
      throw new WorkspaceIdentityChanged("Workspace root path changed; explicit regrant is required");
    return canonical;
  }

  private async assertOutsideProtectedRoots(workspaceRoot: string): Promise<void> {
    await this.metadataResolver.assertOutsideProtectedRoots(workspaceRoot);
  }

  private assertProbingAvailable(): void {
    if (this.hasUnsettledResources) throw new Error("Repository probing is quarantined until host restart");
  }

  private async openRootPin(path: string, generation: WorkspaceGeneration, signal: AbortSignal): Promise<LocalWorkspaceRootPin> {
    this.assertProbingAvailable();
    this.assertGeneration(generation);
    signal.throwIfAborted();
    const before = await lstat(path, { bigint: true });
    if (!before.isDirectory() || before.isSymbolicLink()) throw new Error("Workspace root is not a real directory");
    const rootDirectory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    let pin: LocalWorkspaceRootPin | undefined;
    try {
      const opened = await rootDirectory.stat({ bigint: true });
      if (!opened.isDirectory() || opened.dev !== before.dev || opened.ino !== before.ino) {
        throw new Error("Workspace root changed during binding");
      }
      pin = new LocalWorkspaceRootPin(path, rootDirectory, signal, opened,
        () => { this.assertProbingAvailable(); this.assertGeneration(generation); },
        (unknownPin) => {
          this.quarantinedPins.add(unknownPin);
          this.abortAllBindings("Repository probe closure was not proved");
        });
      await pin.assertPathCurrent();
      return pin;
    } catch (error) {
      if (pin) {
        if (!pin.quarantined) await pin.close();
      } else {
        try { await rootDirectory.close(); }
        catch (closeError) {
          this.quarantinedHandles.add(rootDirectory);
          this.abortAllBindings("Workspace descriptor closure was not proved");
          throw closeError;
        }
      }
      throw error;
    }
  }

  private async readRepository(path: string, generation: WorkspaceGeneration, signal: AbortSignal, suppliedPin?: LocalWorkspaceRootPin) {
    const pin = suppliedPin ?? await this.openRootPin(path, generation, signal);
    try {
      pin.assertCurrent();
      const service = this.createProbeService
        ? await this.createProbeService({ probeRoot: path, withRootAuthority: pin.withRootAuthority })
        : this.gitService;
      if (!service) throw new Error("Canonical repository probing is unavailable");
      pin.assertCurrent();
      const probe = await service.probeRepository({ workspaceRoot: path });
      await pin.assertPathCurrent();
      const repoRoot = await realpath(probe.repositoryRoot);
      pin.assertCurrent();
      return { repoRoot, probe };
    } finally {
      if (!suppliedPin && !pin.quarantined) await pin.close();
    }
  }
}

function buildGrant(
  repoRoot: string,
  probe: Awaited<ReturnType<DefaultGitService["probeRepository"]>>,
  workspaceId: WorkspaceId,
  previous: LocalWorkspaceGrant | null = null,
): LocalWorkspaceGrant {
  return LocalWorkspaceGrantSchema.parse({
    workspaceId,
    displayName: basename(repoRoot),
    repositoryIdentity: probe.repositoryIdentity,
    githubRepository: probe.githubRepository ?? null,
    branch: probe.branch,
    readiness: LocalWorkspaceReadinessSchema.enum.ready,
    capabilities: ["filesystem", "git"],
    reason: null,
    grantedAt: previous?.grantedAt ?? new Date().toISOString(),
  });
}

function invalidGrant(grant: LocalWorkspaceGrant, reason: string): LocalWorkspaceGrant {
  return LocalWorkspaceGrantSchema.parse({
    ...grant,
    readiness: "missing",
    capabilities: [],
    branch: null,
    repositoryIdentity: null,
    githubRepository: null,
    reason: reason.slice(0, 500),
  });
}

async function validateSelectedDirectory(path: string): Promise<string> {
  if (!isAbsolute(path) || path.includes("\0")) {
    throw new Error("Workspace path must be absolute");
  }
  const stats = await lstat(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error("Workspace selection must be a real directory");
  }
  return await realpath(path);
}
