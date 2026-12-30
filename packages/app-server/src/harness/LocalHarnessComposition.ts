import { isDeepStrictEqual } from "node:util";
import { localContinuation } from "./LocalHarnessContext.js";
import { restoreClaudeTranscript } from "./LocalClaudeContinuation.js";
import { attemptDirectory, restoreCodexRollout } from "./LocalCodexContinuation.js";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionProfileIdSchema, WorkerIdSchema } from "@repo/platform-protocol";
import { LocalAgentCatalog, type LocalAgentSource } from "./LocalAgentCatalog.js";
import { codexRuntimePin } from "@repo/harness-codex/server";
import { selectedClaudeEnvironment } from "@repo/harness-claude/server";
import { codexApiKeyIdentityFingerprint } from "@repo/harness-codex/server";
import {
  discoverOpenCodeFreeModels, createOpenCodeServerPassword, openCodeServerEnvironment, OPENCODE_TRANSPORT, OPENCODE_VERSION, pinOpenCodeExecutable,
} from "@repo/harness-opencode/server";
import { localAgentDrivers as createAgentDrivers } from "./LocalAgentDrivers.js";
import type { LocalAgentInput } from "./LocalAgentKey.js";
import { localClaude } from "./LocalAgentClaude.js";
import { localCodex } from "./LocalAgentCodex.js";
import { publicZenConnection, publicZenGeneration, publicZenModels, publicZenProvider } from "./LocalAgentZen.js";
import { localOpenCode } from "./LocalAgentOpenCode.js";
import { CLAUDE_AGENT_SDK_VERSION, CLAUDE_CODE_VERSION } from "@repo/harness-claude/settings";
import { PatchReviewError, resolveInstanceDirectory, pinHarnessExecutable, createHarnessHost, fingerprintHarnessCommand, HarnessExecutionPort, HarnessRegistry, HarnessSessionManager, type HarnessOpeningAuthority, type HarnessDriver, type HarnessInstance, type HarnessInstanceScope, type HarnessHost } from "@repo/harness-core/server";
import { CodexDriver, codexRuntime, runCodexReview, runCodexSynthesis } from "@repo/harness-codex/server";
import { ClaudeDriver, runClaudeReview, type ClaudeDriverOptions } from "@repo/harness-claude/server";
import { OpenCodeV2Driver, runOpenCodeReview, openCodeReviewPermissions } from "@repo/harness-opencode/server";
import { RuntimeKernel, type RuntimeKernelDependencies, type DelegatedExecutionDependencies } from "@repo/runtime-kernel";
import type { LocalPersistence } from "@repo/event-store/local";
import { HarnessSelectionSchema, type HarnessSelection, type ThreadId } from "@repo/platform-protocol";
import { AppServerOperationError } from "../server.js";
import { LocalHarnessOperations } from "./LocalHarnessOperations.js";
import { LocalWorkspaceLease } from "./LocalWorkspaceLease.js";
import { LocalGitSnapshots } from "./LocalGitSnapshots.js";
import { LocalTurnArtifacts } from "./LocalTurnArtifacts.js";
import { LocalTurnService, type LocalHarnessRuntimeServices, type LocalHarnessRuntimeBinding } from "./LocalTurnService.js";
import { prepareHarnessWorkspace, type HarnessGitOptions } from "./LocalHarnessWorkspace.js";
import { LocalHarnessExecution } from "./LocalHarnessExecution.js";
import { settleLocalHarnessAttachment } from "./LocalHarnessSettlement.js";

import type { LocalThreadService } from "../local-threads.js";
import { LocalWorkspaceService } from "../local-workspace.js";

export { PatchReviewError };
import { HarnessHostError, ProcessSupervisor, type HarnessLaunchPolicy } from "@repo/harness-core/server";
import { OPENCODE_SERVER_ARGUMENTS } from "@repo/harness-opencode/server";
import { bindSingleProcessHost } from "./LocalSingleProcessHost.js";
import { openProviderEgress } from "./LocalSingleProcessEgress.js";
import { sandboxArguments, type LocalScope } from "./LocalSingleProcessPolicy.js";

async function protectReadOnlyCodex({ cwd, home, executable }: { cwd: string; home: string; executable: string }) {
  const egress = await openProviderEgress("codex");
  try {
    const args = sandboxArguments({
      harness: "codex", workspaceRoot: cwd, instanceDirectory: home, journalDirectory: home, writable: false,
    }, executable, (condition): asserts condition => {
      if (!condition) throw new HarnessHostError("invalid_launch");
    }, egress.port);
    return { args, url: egress.url, close: egress.close };
  } catch (error) {
    await egress.close();
    throw error;
  }
}

async function createLocalSingleProcessHost(input: LocalScope) {
  const host = await bindSingleProcessHost(input, new ProcessSupervisor(1), {
    requireLaunch(condition): asserts condition {
      if (!condition) throw new HarnessHostError("invalid_launch");
    },
    HarnessHostError,
    resolveInstanceDirectory,
    pinHarnessExecutable,
    codexPin: codexRuntimePin("darwin", "arm64"),
    openCodeArguments: OPENCODE_SERVER_ARGUMENTS,
    openCodeServerEnvironment,
    selectedClaudeEnvironment,
  });
  const launchPolicy: HarnessLaunchPolicy = host.launchPolicy;
  return { ...host, launchPolicy };
}

type ExecutionGrant = Awaited<ReturnType<LocalWorkspaceService["requireExecutionGrant"]>>;
type HostConfiguration = Omit<Parameters<typeof createHarnessHost>[0], "workspaceRoot">;
type LocalStartCommand = Parameters<HarnessInstance["createHost"]>[0];
type ConfigureHost = (command: LocalStartCommand) => Promise<HostConfiguration>;

type DriverBinding = LocalHarnessRuntimeBinding & {
  readonly codexExecutable?: string;
  readonly codexOptions?: NonNullable<ConstructorParameters<typeof CodexDriver>[1]>;
  readonly claudeOptions?: ClaudeDriverOptions;
  readonly openCodeOptions?: ConstructorParameters<typeof OpenCodeV2Driver>[0];
};
type PreparationOptions = {
  readonly git: HarnessGitOptions;
  /** The host must reject revoked accounts and stale generation or policy bindings. */
  readonly assertAccountActive: (selection: HarnessSelection) => Promise<void>;
};
type DriverServices = LocalHarnessRuntimeServices<DriverBinding>;

/** Private Node bootstrap, constructed after the one local SQLite writer and
 * grant/lease owners exist. This callback never crosses HTTP or renderer IPC.
 */
export type LocalHarnessBootstrap = (context: {
  readonly persistence: LocalPersistence;
  readonly environmentId: string;
  readonly workspaceService: LocalWorkspaceService;
  readonly threadService: LocalThreadService;
  readonly leases: LocalWorkspaceLease;
  readonly createPrepare: (options: PreparationOptions) => LocalHarnessRuntimeBinding["prepare"];
  readonly fenceConnection: (origin: Pick<HarnessInstanceScope, "connectionId" | "authOwnerGeneration">) => void;
}) => DriverServices;

/** Node-only local composition. Persistence remains the process's single SQLite writer. */
export class LocalHarnessComposition {
  readonly environmentId: string;
  readonly workspaceService: LocalWorkspaceService;
  readonly threadService: LocalThreadService;
  readonly harnessOperations: LocalHarnessOperations;
  readonly turnService: LocalTurnService<DriverBinding>;
  readonly leases: LocalWorkspaceLease;
  readonly artifacts: LocalTurnArtifacts;
  private readonly storageDirectory: string;
  private runtimeServices: DriverServices | undefined;
  private readonly registrations = new Map<string, {
    readonly selection: HarnessSelection;
    readonly assertActive: DelegatedExecutionDependencies["assertActive"];
  }>();
  private readonly registry = new HarnessRegistry();
  private readonly sessions = new HarnessSessionManager(this.registry);
  readonly harnessExecution = new HarnessExecutionPort(this.sessions);

  constructor(
    private readonly persistence: LocalPersistence,
    owners: {
      workspaceService: LocalWorkspaceService;
      threadService: LocalThreadService;
      harnessOperations: LocalHarnessOperations;
      storageDirectory: string;
      worktreeSource?: import("../local-worktree-source-observation.js").LocalWorktreeSourceObservation;
      managedWorktreeRoot?: string;
      writerOwner?: import("../local-workspace-writer-lease.js").LocalWorkspaceWriterLeaseOwner;
    },
  ) {
    this.environmentId = persistence.environmentId;
    this.workspaceService = owners.workspaceService;
    this.threadService = owners.threadService;
    this.harnessOperations = owners.harnessOperations;
    this.leases = new LocalWorkspaceLease(persistence, this.workspaceService,
      (turnId) => this.turnService.hasExecutionOwner(turnId), owners.writerOwner);
    this.storageDirectory = owners.storageDirectory;
    this.artifacts = new LocalTurnArtifacts(persistence, owners.storageDirectory);
    this.turnService = new LocalTurnService<DriverBinding>({
      persistence, threads: this.threadService, workspace: this.workspaceService, leases: this.leases,
      harnessOperations: this.harnessOperations,
      writerHost: owners.worktreeSource && owners.managedWorktreeRoot
        ? { worktreeSource: owners.worktreeSource, directory: owners.managedWorktreeRoot } : undefined,
      settleExecution: async (admission, selection) => {
        await settleLocalHarnessAttachment({
          admission, persistence: this.persistence, leases: this.leases,
          releaseAfterCanonicalSettlement: (session) => this.harnessExecution.releaseAfterCanonicalSettlement(session),
        });
        await this.leases.releaseWriter(admission);
        // Never reuse a prior attempt’s host, policy or credential callbacks.
        if (this.registrations.get(selection.instanceId)?.selection === selection) {
          this.registry.unregister(selection.instanceId);
          this.registrations.delete(selection.instanceId);
        }
      },
      readDiff: async (turnId) => {
        return this.artifacts.readDiff(turnId);
      },
      resolveBinding: async (input) => {
        if (input.selection.harness === "codex") {
          await this.harnessOperations.requireCodexEligibility(input.thread.workspaceId, input.selection, codexRuntime);
        }
        if (!this.runtimeServices || !owners.writerOwner) throw new AppServerOperationError(503, "server_unavailable",
          "The selected local harness execution is unavailable", "local_harness_execution_unavailable", false);
        const binding = await this.runtimeServices.resolveBinding(input);
        if (binding.scope.harness === "claude" && (binding.providerId !== "anthropic" ||
            binding.billingSource !== "api_key" || !ClaudeDriver.supportsBinding(binding.claudeOptions))) {
          throw new AppServerOperationError(503, "server_unavailable",
            "Claude Code requires a verified Anthropic key and protected host", "LOCAL_CLAUDE_ACCOUNT_UNVERIFIED", false);
        }
        if (binding.scope.harness === "codex" && (binding.providerId !== "openai" ||
            !CodexDriver.supportsBinding({ ...binding.scope, billingSource: binding.billingSource },
              binding.codexExecutable, binding.codexOptions))) {
          throw new AppServerOperationError(503, "server_unavailable", "The selected Codex account identity is not verifiable for this authentication route", "LOCAL_CODEX_ACCOUNT_UNVERIFIED", false);
        }
        return binding;
      },
      recoverExecution: (runtime, input) => this.harnessExecution.reconcilePriorGeneration({
        ...input,
        // Never accept a bootstrap-supplied certification callback. The runtime
        // restores canonical replay and confirms failed/interrupted settlement;
        // core separately requires the full physical fence and journal ACK drain.
        resolveObservationIntegrity: (origin) => runtime.resolveObservationIntegrity(origin),
      }),
      composeRuntime: (binding, prepared, selection) => {
        this.registerSelectedDriver(binding);
        this.registrations.set(selection.instanceId, { selection, assertActive: prepared.execution.assertActive });
        return this.createRuntime(prepared.dependencies, prepared.execution, selection);
      },
    });
  }

  /** Existing private utility-process bootstrap installs canonical local adapters. */
  bindRuntimeServices(services: DriverServices): void {
    if (this.runtimeServices) throw new Error("Local runtime services are already bound");
    this.harnessOperations.bindServices(services.operations);
    this.runtimeServices = services;
  }

  bootstrap(factory: LocalHarnessBootstrap): void {
    this.bindRuntimeServices(factory({
      persistence: this.persistence, environmentId: this.environmentId,
      workspaceService: this.workspaceService, threadService: this.threadService, leases: this.leases,
      createPrepare: (options) => this.createPrepare(options),
      fenceConnection: this.fenceConnection.bind(this),
    }));
  }

  private createPrepare(options: PreparationOptions): LocalHarnessRuntimeBinding["prepare"] {
    return async (input) => {
      const { admission, selection, physical: { root, writer }, grant, leaseId, signal } = input;
      signal.throwIfAborted();
      const { run, turn, runAttemptId } = admission;
      const attempt = writer.attempt;
      if (grant.version !== 2 || grant.path !== root.filesystemRoot ||
          grant.gitMetadataIdentity !== root.metadataIdentity || grant.grant.grantedAt !== root.workspace.grantedAt ||
          grant.grant.workspaceId !== run.workspaceId || root.workspace.workspaceId !== run.workspaceId ||
          writer.rootDirectory !== root.rootDirectory || writer.filesystemRoot !== root.filesystemRoot ||
          attempt.workspaceId !== run.workspaceId || attempt.threadId !== run.threadId ||
          attempt.runId !== run.id || attempt.turnId !== turn.id || attempt.runAttemptId !== runAttemptId ||
          selection.runAttemptId !== runAttemptId || selection.turnId !== turn.id ||
          selection.environmentId !== this.environmentId || leaseId !== this.leases.leaseId(admission)) {
        throw new Error("Harness preparation requires the admitted workspace writer and grant");
      }
      const active = { selection, leaseId, filesystemRoot: root.filesystemRoot };
      const { frozen } = await this.assertFrozenExecution(active);
      if (frozen.attachment) throw new Error("Attached harness execution requires recovery");
      await this.leases.assertActive(active);
      const assertActive = async () => {
        signal.throwIfAborted();
        await options.assertAccountActive(selection);
        await writer.assertCurrent();
        root.assertCurrent();
        signal.throwIfAborted();
      };
      await assertActive();
      const workspace = await prepareHarnessWorkspace(input, options.git, this.storageDirectory);
      await assertActive();
      return {
        leaseId,
        dependencies: { ...workspace, producerId: run.workerId, artifactCapture: "required" },
        execution: { assertActive },
      };
    };
  }

  private registerSelectedDriver(binding: DriverBinding): void {
    if (binding.scope.harness === "codex") {
      if (!binding.codexExecutable) throw new Error("Selected Codex installation is unavailable");
      this.registerCodexInstance({ ...binding.scope, harness: "codex" }, binding.codexExecutable, binding.configureHost, {
        ...binding.codexOptions, reviews: binding.reviews, policy: { id: binding.permissionProfileId, revision: binding.policyRevision },
      });
    } else if (binding.scope.harness === "claude") {
      if (!binding.claudeOptions) throw new Error("Missing Claude Code launch authority");
      this.registerInstance(binding.scope, new ClaudeDriver({ ...binding.claudeOptions, reviews: binding.reviews }), binding.configureHost);
    } else if (binding.scope.harness === "opencode") {
      if (!binding.openCodeOptions) throw new Error("OpenCode requires configured native policy and quiescence authorities");
      const options = binding.openCodeOptions;
      const zen = binding.scope.connectionId === publicZenConnection;
      if (zen && (binding.providerId !== publicZenProvider || binding.billingSource !== "external" ||
          binding.scope.authOwnerGeneration !== publicZenGeneration || binding.mode !== "review"))
        throw new Error("Invalid OpenCode Zen review binding");
      const providerId = zen ? "opencode" : binding.providerId;
      this.registerInstance(binding.scope, new OpenCodeV2Driver({
        executable: options.executable,
        protocolVersion: options.protocolVersion,
        continuation: options.continuation,
        reviews: binding.reviews,
        acquireSelectedApiKey: options.acquireSelectedApiKey.bind(options),
        resolvePolicy: options.resolvePolicy.bind(options),
        assertEffectivePolicy: options.assertEffectivePolicy.bind(options),
        proveQuiescence: options.proveQuiescence.bind(options),
        resolveConfiguration: async (command) => {
          const configuration = await options.resolveConfiguration(command);
          if (configuration.model.providerID !== providerId)
            throw new Error("OpenCode provider does not match the admitted local provider");
          return configuration;
        },
      }), binding.configureHost);
    } else {
      throw new Error("No local driver is configured for this harness");
    }
  }

  /** The canonical kernel exclusively selects delegated versus native execution.
   * Observation recovery/commit/reply claims and lease/auth fencing must come from
   * the same local persistence and custody authorities; none has an in-memory default.
   */
  createRuntime(
    dependencies: Omit<RuntimeKernelDependencies, "lifecycleEvents" | "delegated">,
    execution: Omit<DelegatedExecutionDependencies, "harness" | "observations">,
    selection: HarnessSelection,
  ): RuntimeKernel {
    if (!dependencies.gitSnapshots) throw new Error("Local protected Git snapshot service is unavailable");
    return new RuntimeKernel({
      ...dependencies,
      gitSnapshots: new LocalGitSnapshots(dependencies.gitSnapshots, this.persistence, this.workspaceService, this.threadService),
      turnArtifacts: this.artifacts,
      lifecycleEvents: this.persistence.lifecycleEvents,
      delegated: {
        ...execution,
        harness: new LocalHarnessExecution(this.persistence, this.harnessExecution),
        observations: this.persistence.createHarnessObservationCommitPort({
          userId: selection.userId, sessionId: selection.threadId, runId: selection.runId,
          workspaceId: selection.workspaceId, threadId: selection.threadId, turnId: selection.turnId,
          runAttemptId: selection.runAttemptId, selectionJson: JSON.stringify(selection),
        }),
        assertActive: async (input) => {
          await this.assertLocalExecution(input);
          await this.leases.assertActive(input);
          await execution.assertActive(input);
        },
      },
    });
  }

  /** Uses the final driver package unchanged. Its pinned platform/auth gates remain authoritative. */
  private registerCodexInstance(
    scope: HarnessInstanceScope & { readonly harness: "codex" },
    executable: string,
    configureHost: ConfigureHost,
    options: NonNullable<ConstructorParameters<typeof CodexDriver>[1]>,
  ): void {
    if (!options.policy || !options.accountBinding || options.accountBinding.instanceId !== scope.instanceId ||
        options.accountBinding.connectionId !== scope.connectionId || options.accountBinding.authOwnerGeneration !== scope.authOwnerGeneration) {
      throw new Error("Codex requires trusted configured policy and preverified selected-account binding");
    }
    this.registerInstance(scope, new CodexDriver(executable, options), configureHost);
  }

  /** Trusted local setup only. Runtime must durably admit/claim before opening this port. */
  private registerInstance(
    scope: HarnessInstanceScope,
    driver: HarnessDriver,
    configureHost: ConfigureHost,
  ): void {
    if (scope.environmentId !== this.environmentId) {
      throw new Error("A local harness instance cannot bind a different environment");
    }
    if (!this.runtimeServices) throw new Error("Local harness opening authority is unavailable");
    this.registry.register({
      openingAuthority: { reserve: this.reserveOpening },
      scope,
      driver,
      createHost: async (command) => {
        const { thread, grant } = await this.assertLocalExecution(command);
        await this.leases.assertActive(command);
        await this.authorizeContinuation(command);
        // Resolve the selected instance's protected environment only after local scope checks.
        const { selection, leaseId, filesystemRoot } = command;
        return this.createGrantedHost(thread.id, grant, await configureHost(command), { selection, leaseId, filesystemRoot });
      },
    });
  }

  private async authorizeContinuation(command: LocalStartCommand) {
    if (!command.resumeSession) return;
    const admission = await this.persistence.turnAdmissions.getByTurn(command.selection.turnId);
    const prior = admission && await localContinuation(this.persistence, admission, command.selection, AbortSignal.timeout(15_000));
    if (!prior || !isDeepStrictEqual(command.resumeSession, prior.session))
      throw new Error("Native session does not match the last verified writer");
    return prior;
  }

  private readonly reserveOpening: HarnessOpeningAuthority["reserve"] = async ({ command, host }) => {
    const { frozen } = await this.assertLocalExecution(command);
    await this.leases.assertActive(command);
    if (host.workspaceRoot !== command.filesystemRoot || host.mutationsFenced)
      throw new Error("Local harness host is no longer authorized");

    const { selection, leaseId } = command;
    const authorizedResume = await this.authorizeContinuation(command);
    const bindings = this.persistence.harnessBindings;
    const intent = {
      openingRef: `${selection.runAttemptId}:${host.processGeneration}`,
      commandId: command.commandId,
      commandFingerprint: await fingerprintHarnessCommand(command),
      runAttemptId: selection.runAttemptId,
      instanceId: selection.instanceId,
      processGeneration: host.processGeneration,
      authOwnerGeneration: selection.authOwnerGeneration,
      workspaceGrantId: selection.workspaceGrantId,
      checkoutLeaseId: leaseId,
      startSnapshotId: command.startSnapshot.snapshotKey,
      executionLease: { kind: "local" as const, leaseId },
    };
    const opening = { selection: frozen.selection, intent };
    const reservation = await bindings.reserveOpening({ ...opening, command });
    if (reservation.status !== "reserved") throw new Error("Local harness opening cannot be replayed");
    return {
      ...(authorizedResume ? { authorizedResume } : {}),
      beginDispatch: async () => {
        await this.assertDispatchActive(command);
        if (host.mutationsFenced) throw new Error("Local harness dispatch is fenced");
        await bindings.beginOpeningDispatch(opening);
      },
      cancelBeforeDispatch: async () => {
        if (await bindings.cancelReservedOpening(opening) !== "cancelled_before_dispatch")
          throw new Error("Local harness dispatch requires physical reconciliation");
      },
      acknowledge: async (session) => {
        if (session.runAttemptId !== selection.runAttemptId) throw new Error("Local harness attempt changed");
        await bindings.acknowledgeOpening({ ...opening, origin: {
          instanceId: session.instanceId, externalSessionId: session.externalSessionId,
          processGeneration: session.processGeneration, authOwnerGeneration: selection.authOwnerGeneration,
        } });
      },
    };
  };

  /** Private main/vault notification after durable revocation. Fence exactly the
   * originating generation; a late notification cannot revoke a newer connection.
   * Runtime still owns quiescence, terminal/artifact settlement and lease release.
   */
  fenceConnection(origin: Pick<HarnessInstanceScope, "connectionId" | "authOwnerGeneration">): void {
    for (const [instanceId, { selection }] of this.registrations) {
      if (selection.connectionId === origin.connectionId && selection.authOwnerGeneration === origin.authOwnerGeneration) {
        this.sessions.fenceInstance(instanceId);
        this.registrations.delete(instanceId);
      }
    }
  }

  private async assertLocalExecution(input: Parameters<DelegatedExecutionDependencies["assertActive"]>[0]) {
    this.requireRegistration(input.selection);
    return this.assertFrozenExecution(input);
  }

  private requireRegistration(selection: HarnessSelection) {
    const registered = this.registrations.get(selection.instanceId);
    if (!registered || JSON.stringify(registered.selection) !== JSON.stringify(HarnessSelectionSchema.parse(selection)))
      throw new Error("Local harness registration belongs to a different attempt or account");
    return registered;
  }

  /** Host setup and opening persistence can outlive the kernel's last account check. */
  private async assertDispatchActive(command: Parameters<DelegatedExecutionDependencies["assertActive"]>[0]) {
    const registered = this.requireRegistration(command.selection);
    await this.leases.assertActive(command);
    await registered.assertActive(command);
    if (this.registrations.get(command.selection.instanceId) !== registered)
      throw new Error("Local harness registration was fenced before dispatch");
  }

  private async assertFrozenExecution(input: Parameters<DelegatedExecutionDependencies["assertActive"]>[0]) {
    const { selection } = input;
    const admission = await this.persistence.turnAdmissions.getByTurn(selection.turnId);
    if (!admission || admission.run.id !== selection.runId ||
        admission.run.threadId !== selection.threadId || admission.run.userId !== selection.userId ||
        admission.run.workspaceId !== selection.workspaceId || admission.run.modelId !== selection.modelId ||
        admission.run.permissionProfileId !== selection.policyId || admission.run.executionCapability !== "repository" ||
        admission.runAttemptId !== selection.runAttemptId || admission.turn.id !== selection.turnId) {
      throw new Error("Harness execution does not match a canonical local Turn admission");
    }
    const frozen = await this.persistence.harnessBindings.read({ userId: selection.userId,
      turnId: selection.turnId, runAttemptId: selection.runAttemptId });
    if (!frozen || JSON.stringify(HarnessSelectionSchema.parse(JSON.parse(frozen.selection.selectionJson) as unknown)) !==
        JSON.stringify(HarnessSelectionSchema.parse(selection))) {
      throw new Error("Local harness selection is not durably frozen for this attempt");
    }
    const thread = await this.threadService.get(selection.threadId);
    if (thread.status !== "active" || thread.userId !== selection.userId || thread.workspaceId !== selection.workspaceId) {
      throw new Error("Harness selection does not match the authorized local thread");
    }
    const grant = await this.workspaceService.requireExecutionGrant(thread.workspaceId);
    if (grant.path !== input.filesystemRoot) {
      throw new Error("Harness execution root does not match the local workspace grant");
    }
    return { thread, grant, frozen };
  }

  /** Host setup is private plumbing, not admission or permission to start a Turn.
   * The delegated runtime must first freeze/claim selection, lease and start evidence.
   * The caller supplies the selected credential environment and an enforcing OS policy;
   * there is deliberately no unrestricted process-launch default here.
   */
  async createHost(threadId: ThreadId, configuration: HostConfiguration): Promise<HarnessHost> {
    const thread = await this.threadService.get(threadId);
    const grant = await this.workspaceService.requireExecutionGrant(thread.workspaceId);
    return this.createGrantedHost(threadId, grant, configuration);
  }

  private async createGrantedHost(
    threadId: ThreadId,
    grant: ExecutionGrant,
    configuration: HostConfiguration,
    command?: Pick<LocalStartCommand, "selection" | "leaseId" | "filesystemRoot">,
  ): Promise<HarnessHost> {
    const launchPolicy = configuration.launchPolicy;
    const settle = launchPolicy.settleProtectedProcess?.bind(launchPolicy);
    // Reject probe-only policies before CORE reserves or dispatches an opening.
    if (command?.selection.harness === "codex" && !settle) {
      throw new Error("Codex protected settlement authority unavailable");
    }
    const host: HarnessHost = await createHarnessHost({
      ...configuration,
      workspaceRoot: grant.path,
      launchPolicy: {
        // Cleanup belongs to the original launch owner even after grant revocation.
        settleProtectedProcess: settle && ((request) => {
          if (command && (request.leaseId !== command.leaseId ||
              request.session.runAttemptId !== command.selection.runAttemptId ||
              request.session.instanceId !== command.selection.instanceId)) {
            throw new Error("Protected settlement does not match the local harness opening");
          }
          return settle(request);
        }),
        assertEnforced: async (boundary) => {
          if (boundary.workspaceRoot !== grant.path) {
            throw new Error("Harness policy root does not match the authorized local workspace");
          }
          await this.assertCurrentGrant(threadId, grant);
          // CORE repeats this check before dispatch, outside the ambiguous launch boundary.
          if (command) await this.leases.assertActive(command);
          return launchPolicy.assertEnforced(boundary);
        },
        launch: async (request) => {
          // A host may be prepared before its process starts. A later revoke,
          // workspace switch or grant replacement must fence that launch too.
          await this.assertCurrentGrant(threadId, grant);
          if (command) await this.assertDispatchActive(command);
          // Stop or connection revocation can fence CORE during the grant lookup.
          if (host.mutationsFenced) throw new Error("Local harness launch is fenced");
          return launchPolicy.launch(request);
        },
      },
    });
    return host;
  }

  private async assertCurrentGrant(threadId: ThreadId, expected: ExecutionGrant): Promise<void> {
    const thread = await this.threadService.get(threadId);
    const current = await this.workspaceService.requireExecutionGrant(thread.workspaceId);
    if (thread.status !== "active" || current.path !== expected.path ||
        current.gitMetadataIdentity !== expected.gitMetadataIdentity ||
        current.grant.workspaceId !== expected.grant.workspaceId ||
        current.grant.grantedAt !== expected.grant.grantedAt) {
      throw new Error("The local workspace grant changed before process launch");
    }
  }
}


async function verifyBinary(harness: keyof typeof versions, executable: string) {
  const signal = new AbortController().signal;
  const path = await realpath(executable);
  if (harness === "codex") {
    const pin = codexRuntimePin(process.platform, process.arch);
    return pinHarnessExecutable(path, { size: pin.binarySize, sha256: pin.binarySha256 }, signal);
  }
  if (harness === "opencode") return pinOpenCodeExecutable(path, signal);
  // Native binary from @anthropic-ai/claude-agent-sdk-darwin-arm64 0.3.318.
  return pinHarnessExecutable(path, {
    size: 319598464, sha256: "677a2ea7bf576cedd20e191d973914ed8a41796f53a63b1923381ddc4d5b5e7d",
  }, signal);
}

const versions = {
  codex: { runtimeVersion: codexRuntime.version, protocolVersion: codexRuntime.schemaSha256, transport: "codex_app_server_stdio" },
  opencode: { runtimeVersion: OPENCODE_VERSION, protocolVersion: OPENCODE_VERSION, transport: "opencode_v2" },
  claude: { runtimeVersion: CLAUDE_CODE_VERSION, protocolVersion: CLAUDE_AGENT_SDK_VERSION, transport: "claude_agent_sdk" },
} as const;

type Launch = Awaited<ReturnType<typeof createLocalSingleProcessHost>>;
type Host = LocalAgentSource & { storageDirectory: string; git: HarnessGitOptions };

/** The caller owns the vault and the private installation. No paths, environment or
 * key material can be selected by a chat, repository, model, or renderer. */
export function localAgentRuntime(host: Host): LocalHarnessBootstrap {
  return context => {
    const catalog = new LocalAgentCatalog(context, host, verifyBinary, versions, discoverOpenCodeFreeModels);
    return {
      operations: catalog,
      async resolveBinding({ selection, thread, grant, isolatedParent }) {
        const { instanceId, connectionId, modelId } = selection;
        const { environmentId } = context;
        const { workspaceId, userId } = thread;
        const agent = await catalog.resolve({ instanceId, connectionId, workspaceId, environmentId })
          .catch(() => { throw new AppServerOperationError(503, "server_unavailable",
            connectionId === publicZenConnection ? "Check the OpenCode runtime and public Zen prices."
              : "Check the selected agent runtime and API key.", "local_harness_execution_unavailable", false); });
        const { reference, binary, harness, transport, runtimeVersion, protocolVersion, providerId } = agent;
        if (grant.version !== 2 || grant.grant.workspaceId !== workspaceId || harness !== selection.harness ||
            !agent.models.some(model => model.id === modelId)) {
          throw new AppServerOperationError(409, "conflict", "Refresh the selected agent, model and workspace.",
            "local_harness_selection_changed", false);
        }
        const billingSource = reference ? "api_key" : "external";
        const writable = harness === "codex";
        const permissionProfileId = PermissionProfileIdSchema.parse(writable ? "perm_localagentedit" : "perm_localagentreview");
        const policyRevision = writable ? "local-codex-rollout-v2" : "local-review-session-v2";
        const scope: HarnessInstanceScope = {
          userId, workspaceId, environmentId, instanceId, connectionId, harness, transport,
          runtimeVersion, protocolVersion, authOwnerGeneration: reference ? reference.ownerGeneration : publicZenGeneration,
          workspaceGrantId: createHash("sha256").update(JSON.stringify([
            workspaceId, grant.grant.grantedAt, grant.gitMetadataIdentity,
          ])).digest("hex"),
        };
        const assertAccountActive = async (actual: HarnessSelection) => {
          if (actual.policyId !== permissionProfileId || actual.policyRevision !== policyRevision ||
              actual.modelId !== modelId || actual.billingSource !== billingSource ||
              actual.threadId !== thread.id || Object.entries(scope).some(([key, value]) =>
                actual[key as keyof HarnessInstanceScope] !== value)) throw new Error("Agent selection changed");
          await agent.assertCurrent();
        };

        let boundary: Launch | undefined;
        const drivers = await localAgentDrivers({
          scope, policy: { id: permissionProfileId, revision: policyRevision }, executable: binary.path,
          ...(reference ? { reference, acquire: (signal?: AbortSignal) => host.acquire(reference, signal) }
            : { reference: null, modelId }),
          assertCurrent: agent.assertCurrent,
          assertProcess: async (pid, generation) => {
            if (!boundary) throw new Error("No agent process has been reserved");
            await boundary.assertProcess(pid, generation);
          },
          close: async (generation, timeoutMs) => boundary ? boundary.close(generation, timeoutMs) : false,
        });
        const { environment, ...options } = drivers;
        const identity = options.codexOptions?.accountBinding?.identityFingerprint;
        const readOnlyCodex = reference && identity && harness === "codex"
          ? (prompt: string, signal: AbortSignal, onStarted?: (session: string, turn: string) => Promise<void>) =>
              runCodexSynthesis({
                executable: binary.path, modelId, prompt, signal, reference, identityFingerprint: identity,
                acquireKey: active => host.acquire(reference, active), assertCurrent: agent.assertCurrent,
                protect: protectReadOnlyCodex, purpose: onStarted ? "review" : "synthesis", onStarted,
              })
          : undefined;
        return {
          ...options, scope, providerId, permissionProfileId, policyRevision,
          // Capture the selected account at admission. An isolated reviewer
          // never acquires a second checkout lease or changes the lead picker.
          assertAccountActive,
          assertReviewerCurrent: agent.assertCurrent,
          summarizeReviews: readOnlyCodex,
          reviewPatch: readOnlyCodex ?? (async (prompt, signal, started) => {
            signal.throwIfAborted();
            await agent.assertCurrent();
            await binary.assertCurrent();
            if (harness === "opencode" && connectionId === publicZenConnection && !reference)
              return runOpenCodePatchReview(binary.path, {}, "opencode/" + modelId, prompt, signal, started);
            if (harness !== "claude" || !reference) throw new Error("Unsupported review destination");
            const key = await host.acquire(reference, signal);
            await agent.assertCurrent();
            signal.throwIfAborted();
            return runClaudePatchReview(binary.path, key, modelId, prompt, signal, started);
          }),
          ...(options.claudeOptions ? { claudeOptions: { ...options.claudeOptions, executable: binary.path } } : {}),
          workerId: WorkerIdSchema.parse("worker_localdesktop"),
          mode: writable ? "ask" : "review", billingSource,
          prepare: context.createPrepare({ git: host.git, assertAccountActive }),
          async configureHost(command) {
            if (boundary || command.filesystemRoot !== grant.path) throw new Error("Invalid agent opening");
            await assertAccountActive(command.selection);
            await binary.assertCurrent();
            const storage = await resolveInstanceDirectory(grant.path, await realpath(host.storageDirectory));
            const directory = attemptDirectory(storage, command.selection.runAttemptId);
            await mkdir(directory, { mode: 0o700 });
            const instanceDirectory = join(directory, "profile");
            const journalDirectory = join(directory, "journal");
            await mkdir(instanceDirectory, { mode: 0o700 });
            await mkdir(journalDirectory, { mode: 0o700 });
            const env = await environment(instanceDirectory);
            if (command.resumeSession) {
              if (harness === "codex")
                await restoreCodexRollout(storage, instanceDirectory, command.resumeSession, grant.path, command.selection.runtimeVersion);
              else if (harness === "claude")
                await restoreClaudeTranscript(storage, instanceDirectory, command.resumeSession, grant.path);
              else if (harness !== "opencode" || !options.openCodeOptions?.continuation)
                throw new Error("Unsupported native continuation");
            }
            await agent.assertCurrent();
            boundary = await createLocalSingleProcessHost({
              harness, workspaceRoot: grant.path, instanceDirectory, journalDirectory,
              ...(harness === "claude" && command.resumeSession ? { claudeResumeId: command.resumeSession.externalSessionId } : {}),
              writable: writable && !isolatedParent, executable: binary.path, publicZen: connectionId === publicZenConnection,
            });
            return { ...env, instanceDirectory, journalDirectory, launchPolicy: boundary.launchPolicy };
          },
        };
      },
    };
  };
}

type LocalDrivers = Pick<DriverBinding, "codexExecutable" | "codexOptions" | "openCodeOptions" | "claudeOptions"> & {
  environment: (instanceDirectory: string) => Promise<{
    selectedEnvironment: Readonly<Record<string, string>>;
    inheritedEnvironment: Readonly<Record<string, string>>;
  }>;
};

function localAgentDrivers(input: LocalAgentInput): Promise<LocalDrivers> {
  return createAgentDrivers(input, async key => {
    const { scope } = key;
    switch (scope.harness) {
      case "codex": {
        if (scope.transport !== "codex_app_server_stdio" || scope.runtimeVersion !== codexRuntime.version ||
            scope.protocolVersion !== codexRuntime.schemaSha256)
          throw new Error("Unsupported local Codex runtime");
        const driver = await localCodex(key, codexApiKeyIdentityFingerprint);
        if (!CodexDriver.supportsBinding({ ...scope, billingSource: "api_key" }, driver.codexExecutable, driver.codexOptions))
          throw new Error("Invalid local Codex binding");
        return driver;
      }
      case "opencode":
        if (scope.transport !== OPENCODE_TRANSPORT || scope.runtimeVersion !== OPENCODE_VERSION ||
            scope.protocolVersion !== OPENCODE_VERSION)
          throw new Error("Unsupported local OpenCode runtime");
        return localOpenCode(key, isolated => openCodeServerEnvironment(isolated, createOpenCodeServerPassword()), openCodeReviewPermissions);
      case "claude":
        return localClaude(key, selectedClaudeEnvironment);
      default:
        throw new Error("Unsupported local agent");
    }
  });
}

export async function runClaudePatchReview(
  executable: string, apiKey: string, modelId: string, prompt: string, signal: AbortSignal,
  onStarted?: (sessionId: string, turnId: string) => Promise<void>,
): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), "legion-review-"));
  try {
    const binary = await verifyBinary("claude", executable);
    const answer = await runClaudeReview(binary.path, scratch, apiKey, modelId, prompt, signal, onStarted);
    await binary.assertCurrent();
    return answer;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function verifiedCodexCatalog<T>(executable: string, read: (path: string) => Promise<T>) {
  const binary = await verifyBinary("codex", executable);
  const catalog = await read(binary.path);
  await binary.assertCurrent();
  return catalog;
}

export async function codexPatchReview(
  executable: string, env: NodeJS.ProcessEnv, modelId: string, prompt: string, signal: AbortSignal,
  expectedAccount: string | null,
  onStarted?: (sessionId: string, turnId: string) => Promise<void>,
): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), "legion-review-"));
  try {
    const binary = await verifyBinary("codex", executable);
    const answer = await runCodexReview(binary.path, scratch, env, modelId, prompt, signal, expectedAccount, onStarted);
    await binary.assertCurrent();
    return answer;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** BYOK reviews use this same verified public inventory, independent of CLI setup. */
export async function bundledFreeReviewModels(executable: string, signal?: AbortSignal) {
  try {
    const binary = await verifyBinary("opencode", executable);
    const models = await publicZenModels(binary, path => discoverOpenCodeFreeModels(path, signal), signal);
    await binary.assertCurrent();
    return models.map(model => ({ id: "opencode/" + model.id, name: model.label }));
  } catch {
    signal?.throwIfAborted();
    throw new PatchReviewError("free_catalog");
  }
}

export async function runOpenCodePatchReview(
  executable: string, env: NodeJS.ProcessEnv,
  modelId: string, prompt: string, signal: AbortSignal,
  onStarted?: (sessionId: string, turnId: string) => Promise<void>,
): Promise<string> {
  signal.throwIfAborted();
  const models = await bundledFreeReviewModels(executable, signal);
  signal.throwIfAborted();
  if (!models.some(model => model.id === modelId)) throw new PatchReviewError("model");
  const scratch = await mkdtemp(join(tmpdir(), "legion-review-"));
  try {
    return await runOpenCodeReview(executable, scratch, env, modelId, prompt, signal, onStarted);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
