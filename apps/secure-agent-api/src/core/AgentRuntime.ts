import { savedPlanLeaseId, SavedPlanReceiptSchema, type SavedPlanReceipt } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { type PreparedEnvironment, WorkspaceRestoreSchema, SavedPlanRequestSchema, validateSavedPlan, type SavedPlanRequest } from "../schemas/http-api";
import { prepareSavedPlan, publishedSandbox, restoreOperation } from "../plugins/git/SavedPlan";
import { BuildReviewBindingSchema, type BuildReviewBinding, type PlanAccess } from "../runtime/Sandbox";
import { isEmergencyModeActive } from "../services/LaunchSafetyService";
import { createRuntimeEventClient, PlanProducerDenied, publishTaskEvent } from "../services/runtime-events/InternalRuntimeEventClient";
import { resolveScopedWorkspaceRoot } from "../plugins/security/WorkspaceScope";
import { OriginalCheckoutRequestSchema, OriginalCheckoutReadySchema, verifyOriginalRestore,
  type OriginalCheckoutRequest, type OriginalCheckoutScope } from "../schemas/http-api";
import { type OriginalRestore, type RestoreCommand } from "../schemas/original-restore";
import type { RestoreOperation } from "../plugins/git/OriginalRestore";
import { HostedReceiptLookupSchema, ReviewedGitRequestSchema } from "@repo/shared-types";
import { SandboxGitCommandExecutor } from "../plugins/git/SandboxGitCommandExecutor";
import { lookupHostedReceipt, reviewedCommit } from "./ReviewedCommit";
import { buildTipKey, observeBuildTip, type BuildTip } from "./BuildTip";
import { snapshotNativeSandboxPhysicalBinding, type NativeSandboxPhysicalBinding } from "@repo/worker-protocol/private/native-sandbox-binding";
import { selectNativeSandboxBinding, resolveNativeSandbox } from "./OriginalSandboxResolver";
import { CloudflareArtifactStoreAdapter } from "../adapters/CloudflareArtifactStoreAdapter";
import { NativeCheckoutBootstrapIntentSchema, parseNativeCheckoutReadyEvidence, parseNativeCheckoutGitIdentity, freezeBootstrap,
  NativeArtifactGitAuthorizationSchema, NativeArtifactGitDispatchSchema, NativeArtifactGitStepResultSchema,
  NativeArtifactGitPreRefClosureSchema, NativeArtifactGitReceiptSchema, nativeArtifactGitAuthorizationBytes,
  NativeRetainedArtifactReadAuthorizationSchema, nativeRetainedArtifactReadAuthorizationBytes,
  NativeCheckoutGitSnapshotReceiptSchema, NativeCheckoutSnapshotOperationSchema, NativeCheckoutSnapshotResultSchema,
  type NativeArtifactGitDispatch, type NativeArtifactGitLookupResult, type NativeArtifactGitPreRefClosure,
  type NativeArtifactGitProofPurpose,
  type NativeArtifactGitReceipt, type NativeCheckoutBootstrapIntent,
  type NativeRetainedArtifactLookupResult, type NativeCheckoutSnapshotOperation, type NativeCheckoutSnapshotResult } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { NativeCommandBindingSchema, NativeWorkspaceStateSchema, sameNativeBinding } from "../toolbox/contracts/OwnedSandboxCommand";
import { readRetainedNativeReviewedGitPack } from "./NativeReviewedGitPack";
// apps/secure-agent-api/src/core/AgentRuntime.ts
// RECONSTRUCTABILITY: Execution sessions and logs exist only in DO storage.
// Chat history is dual-written to DO (runtime cache) and Postgres
// (via agent/brain -> PostgresTranscriptRepository). If DO storage is
// lost, active execution sessions fail (expected), but historical chat
// messages can be reloaded from Postgres. Execution logs are ephemeral
// debugging state with no Postgres equivalent.
import { DurableObject } from "cloudflare:workers";
import type { Sandbox } from "../ports/Sandbox";
import type { Sandbox as PhysicalSandbox } from "../runtime/Sandbox";
import { IPlugin, Message } from "../interfaces/types";
import { StreamHandler } from "./StreamHandler";
import { StorageService } from "../services/StorageService";
import { PythonPlugin } from "../plugins/PythonPlugin";
import { RedisPlugin } from "../plugins/RedisPlugin";
import { FileSystemPlugin, type OriginalCheckoutSearch } from "../plugins/FileSystemPlugin";
import { borrowedFilesystemRead, type OriginalSearch } from "../schemas/filesystem";
import { GitPlugin } from "../plugins/GitPlugin";
import { GitHubPlugin } from "../plugins/GitHubPlugin";
import { GitHubCliPlugin } from "../plugins/GitHubCliPlugin";
import { developmentWorkspace } from "../runtime/WorkspaceCheck";
import { BashPlugin } from "../plugins/BashPlugin";
import { NodePlugin } from "../plugins/NodePlugin";
import { RustPlugin } from "../plugins/RustPlugin";
import { Env } from "../index";
import {
  composeRuntime,
  type ComposedRuntime,
  type ComposeRuntimeInput,
} from "../factories/RuntimeCompositionFactory";
import {
  unconfirmedOriginalOperation,
  type TaskExecutionHooks,
  type TaskExecutionInput,
  type TaskExecutionResult,
} from "../ports/SandboxExecutionPort";
import {
  workspaceLeaseKey,
  createSandboxId, createSandboxLease,
  sameSandboxExecutionLease,
  sameWorkspaceScope,
  type SandboxExecutionLease,
  type WorkspaceScope,
} from "../ports/SandboxExecutionLease";
import type { DurableObjectState as LegacyDurableObjectState } from "@cloudflare/workers-types";
import { OwnedNativeCommandSession, hasUnsettledNativeCommand, nativeClosureEvidence, nativeCommandScope, sameExecutionLease, type NativeSessionFields } from "./OwnedNativeCommandSession";
import { readNativeCheckoutDeployment, readNativeContainerDeploymentEvidence, type NativeContainerDeploymentEvidence } from "./NativeContainerDeploymentReader";
import type { NativeBootstrapObservation, OwnedNativeSandboxPort } from "../toolbox/contracts/OwnedSandboxCommand";
import { assertExecutionDomainAdmission, isRetiredExecutionSession, retiredExecutionBinding, validExecutionDomain, hasExecutionDomain,
  type ExecutionDomainSessionFields, type RetiredExecutionSessionRecord } from "./ExecutionSessionDomain";
import { parseNativeCommandClosure } from "@repo/shared-types/native-command-closure";
import { executionDomainDigest, sameExecutionDomain, snapshotExecutionDomain, type ServerExecutionDomainBinding } from "@repo/worker-protocol/private/execution-domain";

import { NativeBoundaryQualificationOwner } from "../qualification/NativeBoundaryQualificationOwner";
import { isQualificationEnvironment, type QualificationAuthorization } from "../qualification/NativeBoundaryQualificationAuth";
import { isQualificationRecord, type QualificationRecord, type QualificationCommand, type ResourceSetupBinding, type QualificationRawAction } from "../qualification/contracts";

function matchesNativeDeployment(
  original: NativeContainerDeploymentEvidence | undefined,
  current: NativeContainerDeploymentEvidence,
): boolean {
  if (!original) return false;
  const fields = Object.keys(current) as Array<keyof NativeContainerDeploymentEvidence>;
  return fields.every((field) => field === "issuedAt" || field === "expiresAt" || original[field] === current[field]);
}

// One outstanding finish per serialized checkout. This record survives session
// retirement and confers no authority to access either the session or sandbox.
const ORIGINAL_FINISH_PREFIX = "checkout:finish:";
type OriginalFinish = {
  sessionId: string;
  runId: string;
  taskId: string;
  action: "filesystem.execute" | "git.execute";
  retryable: boolean;
  status: TaskExecutionResult["status"];
  repeatStart: boolean;
  retryAt: number;
  delay: number;
};

type OriginalObligation = OriginalFinish | (Omit<OriginalFinish, "status"> & {
  status: "executing";
  sequence: number;
});

function originalTaskKey(sessionId: string, taskId: string) {
  return "checkout:task:" + JSON.stringify([sessionId, taskId]);
}

type VerifiedPlan = {
  state: "verified";
  requestId: string;
  custody: string;
  generation: string;
  createdAt: number;
  lease: SandboxExecutionLease;
  planAccess: PlanAccess;
  receipt: SavedPlanReceipt;
};

type PlanClaim = VerifiedPlan | { requestId: string; custody: string; generation?: string } & (
  { state: "preparing" | "rejected" | "stopped" | "quarantined" } | { state: "published"; receipt: SavedPlanReceipt }
);

interface RuntimeSessionRecord extends NativeSessionFields, ExecutionDomainSessionFields {
  planAccess?: PlanAccess;
  buildReview?: BuildReviewBinding;
  originalCheckout?: {
    scope: OriginalCheckoutScope;
    restoration?: OriginalRestore;
    restoreSequence?: number;
    objectId: string;
    state: "issued" | "starting" | "ready";
    reservationId?: string;
    activeTask?: string;
    publishing?: "starting" | "cancelled";
    sequence: number;
    setup: "fresh" | "cloning" | "cloned" | "branching" | "complete" | "failed";
  };
  nativeCheckoutIntent?: NativeCheckoutBootstrapIntent;
  runId: string;
  taskId: string;
  repoPath: string;
  expiresAt: number;
  token: string;
  createdAt: number;
  workspaceScope: {
    runId: string;
    threadId: string;
    turnId: string;
    runAttemptId: string;
    workspaceId: string;
    root: string;
  };
  lease: SandboxExecutionLease;
  cleanupAttempts?: number;
  cleanupFailureCode?: "SANDBOX_CLEANUP_FAILED" | "ORIGINAL_COMMAND_CLOSURE_UNKNOWN";
  cleanupRetryAt?: number;
  recoveryExhausted?: boolean;
  cleanupInProgress?: boolean;
}

type PhysicalExecutionSessionRecord = RuntimeSessionRecord | RetiredExecutionSessionRecord | QualificationRecord;

interface OriginalSavedArtifactReference {
  readonly executionDomain: ServerExecutionDomainBinding;
  readonly nativeSandboxBinding: NativeSandboxPhysicalBinding;
  readonly workspaceScope: WorkspaceScope;
  readonly lease: Pick<SandboxExecutionLease, "leaseId" | "sandboxId" | "generation">;
}

type NativeArtifactReadBinding = Parameters<typeof nativeArtifactGitAuthorizationBytes>[0];
type NativeRetainedArtifactReadPurpose = Parameters<typeof nativeRetainedArtifactReadAuthorizationBytes>[3];

interface WorkspaceRuntimeEntry {
  readonly reviewAccessId?: string;
  transport?: { taskId: string; sequence: number; signal: AbortSignal; pending: Promise<unknown>[]; commands: number;
    restore?: Awaited<ReturnType<typeof verifyOriginalRestore>>; restoreDeadline?: number };
  readonly lease: SandboxExecutionLease;
  readonly composed: ComposedRuntime;
  readonly sandbox: Sandbox;
  readonly nativeSandboxBinding?: NativeSandboxPhysicalBinding;
  readonly plugins: Map<string, IPlugin>;
  pluginsBooted: boolean;
  pluginBootPromise?: Promise<void>;
}

interface RuntimeSessionLogEntry {
  taskId?: string;
  timestamp: number;
  level: "info" | "warn" | "error" | "debug";
  message: string;
  source?: "stdout" | "stderr";
}

const EXECUTION_SESSION_KEY_PREFIX = "execution:session:";
type NativeSnapshotOperation = Exclude<NativeCheckoutSnapshotOperation, { kind: "stop" }>;
function snapshotOperationId(operation: NativeSnapshotOperation): string {
  return operation.kind === "capture" ? operation.dispatch.operationId : operation.operationId;
}
function nativeSnapshotUnavailable(): Error {
  return new Error("NATIVE_CHECKOUT_SNAPSHOT_ORIGINAL_UNAVAILABLE");
}
const EXECUTION_LOG_KEY_PREFIX = "execution:logs:";
const ORIGINAL_CLEANUP_LIMIT = 5;
const CLEANUP_RETRY_BASE_MS = 15_000;
const CLEANUP_RETRY_MAX_MS = 5 * 60_000;
const SANDBOX_DESTROY_TIMEOUT_MS = 15_000;

export class AgentRuntime extends DurableObject<Env> {
  private qualificationAuthority?: NativeBoundaryQualificationOwner;
  private readonly nativeCommands = new Map<string, OwnedNativeCommandSession>();
  private readonly nativeSnapshotOperations = new Map<string, Promise<NativeCheckoutSnapshotResult>>();
  private readonly workspaceRuntimes = new Map<string, WorkspaceRuntimeEntry>();
  private readonly workspaceRuntimePromises = new Map<string, Promise<WorkspaceRuntimeEntry>>();
  private stream = new StreamHandler();
  private storageService: StorageService;
  private readonly artifactBucket: ComposeRuntimeInput["r2Bucket"];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.artifactBucket = env.ARTIFACTS as unknown as ComposeRuntimeInput["r2Bucket"];
    this.storageService = new StorageService(env.ARTIFACTS);
  }

  private assertProductPlane(): void {
    if (isQualificationEnvironment(this.env)) throw new Error("QUALIFICATION_PLANE_ONLY");
  }
  private qualificationOwner(): NativeBoundaryQualificationOwner {
    if (!isQualificationEnvironment(this.env)) throw new Error("NATIVE_QUALIFICATION_UNAVAILABLE");
    return this.qualificationAuthority ??= new NativeBoundaryQualificationOwner(this.ctx, this.env);
  }
  async qualificationControl(auth: QualificationAuthorization, command: QualificationCommand): Promise<unknown> {
    return this.qualificationOwner().control(auth, command);
  }
  async qualificationAdmitRaw(auth: QualificationAuthorization, binding: ResourceSetupBinding, sandboxObjectId: string,
    action: QualificationRawAction): Promise<boolean> {
    return this.qualificationOwner().admitRaw(auth, binding, sandboxObjectId, action);
  }

  async qualificationContinueRaw(auth: QualificationAuthorization, binding: ResourceSetupBinding, sandboxObjectId: string,
    action: Exclude<QualificationRawAction, "retire">): Promise<boolean> {
    return this.qualificationOwner().continueRaw(auth, binding, sandboxObjectId, action);
  }

  async qualificationAuthorizeNamespaceControl(auth: QualificationAuthorization, binding: ResourceSetupBinding, nonce: string,
    token: string, identity: unknown, action: "status" | "start" | "stop" | "ack", sandboxObjectId: string): Promise<boolean> {
    return this.qualificationOwner().authorizeNamespaceControl(auth, binding, nonce, token, identity, action, sandboxObjectId);
  }

  private createPluginRegistry(search?: OriginalCheckoutSearch, restore?: () => RestoreOperation): Map<string, IPlugin> {
    const plugins = [
      new PythonPlugin(),
      new RedisPlugin(),
      new FileSystemPlugin(search),
      new GitPlugin(restore),
      new GitHubPlugin(),
      new GitHubCliPlugin(),
      new BashPlugin(),
      new NodePlugin(),
      new RustPlugin(),
    ];
    return new Map(plugins.map((plugin) => [plugin.name, plugin]));
  }

  private async ensureWorkspaceRuntime(
    lease: SandboxExecutionLease,
    initializePlugins: boolean,
    reviewAccessId?: string,
  ): Promise<WorkspaceRuntimeEntry> {
    const original = await this.#loadSession(lease.owner, reviewAccessId);
    if (!original || !sameExecutionLease(original.lease, lease)) throw new Error("ORIGINAL_SESSION_UNAVAILABLE");
    const native = original.executionDomain?.domain === "legioncode_native";
    if (hasExecutionDomain(original) && !native) throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    const physical = native ? snapshotNativeSandboxPhysicalBinding(original.nativeSandboxBinding) : undefined;
    const workspaceKey = workspaceLeaseKey(lease);
    let entry = this.workspaceRuntimes.get(workspaceKey);
    if (!entry) {
      const pending = this.workspaceRuntimePromises.get(workspaceKey);
      if (pending) {
        entry = await pending;
      } else {
        const creation = this.composeWorkspaceRuntime(lease, reviewAccessId);
        this.workspaceRuntimePromises.set(workspaceKey, creation);
        try {
          entry = await creation;
          this.workspaceRuntimes.set(workspaceKey, entry);
        } finally {
          if (this.workspaceRuntimePromises.get(workspaceKey) === creation) {
            this.workspaceRuntimePromises.delete(workspaceKey);
          }
        }
      }
    }

    if (entry.reviewAccessId !== reviewAccessId || (reviewAccessId &&
        (initializePlugins || !sameSandboxExecutionLease(entry.lease, lease))))
      throw new Error("Build review runtime mismatch");
    // Marked cache entries retain their exact original after shared awaits.
    // Unmarked legacy callers retain their existing multi-lease behavior.
    if (
      (entry.lease.executionDomainDigest !== undefined ||
        lease.executionDomainDigest !== undefined) &&
      !sameSandboxExecutionLease(entry.lease, lease)
    )
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    if (lease.executionDomainDigest !== undefined) {
      const original = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(lease.owner));
      if (!original || isQualificationRecord(original) || isRetiredExecutionSession(original) || original.cleanupInProgress || !this.matchesLease(original.lease, lease)) {
        await entry.composed.executionPort.cleanup(lease.leaseId);
        throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
      }
    }
    if (JSON.stringify(entry.nativeSandboxBinding) !== JSON.stringify(physical)) throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
    entry.composed.executionPort.registerLease(lease);
    if (initializePlugins && !native) await this.ensurePluginsBooted(workspaceKey, entry);
    return entry;
  }

  private async composeWorkspaceRuntime(
    lease: SandboxExecutionLease,
    reviewAccessId?: string,
  ): Promise<WorkspaceRuntimeEntry> {
    const original = await this.#loadSession(lease.owner, reviewAccessId);
    if (!original || !sameExecutionLease(original.lease, lease)) throw new Error("ORIGINAL_SESSION_UNAVAILABLE");
    if (hasExecutionDomain(original) && original.executionDomain?.domain !== "legioncode_native")
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    const nativeSandboxBinding = original.executionDomain?.domain === "legioncode_native"
      ? snapshotNativeSandboxPhysicalBinding(original.nativeSandboxBinding) : undefined;
    // SDK composition types its RPC stub as the concrete Sandbox class. This
    // transport-only adaptation follows exact resolver validation, not proof.
    const checkout = original.originalCheckout ? this.originalExecutionPort(original) : undefined;
    const deny = async () => { throw new Error("Build review requires the original commit hook"); };
    const sandbox: Sandbox = reviewAccessId
      ? { exec: deny, execIfRunning: deny, readFile: deny, writeFile: deny, destroy: deny }
      : checkout?.sandbox ?? (nativeSandboxBinding
      ? await resolveNativeSandbox(this.env.NativeSandbox, lease, nativeSandboxBinding) as unknown as Sandbox
      : original.planAccess ? publishedSandbox(this.env.Sandbox.getByName(lease.sandboxId), original.planAccess)
      : this.env.Sandbox.getByName(lease.sandboxId));
    const plugins = this.createPluginRegistry(checkout?.search, checkout?.restore);
    const composed = composeRuntime({
      durableObjectState: this.ctx as unknown as LegacyDurableObjectState,
      sandbox,
      plugins,
      r2Bucket: this.artifactBucket,
      executionLease: lease,
    });
    return { composed, sandbox, plugins, lease, nativeSandboxBinding, reviewAccessId, pluginsBooted: false };
  }

  private async ensurePluginsBooted(
    workspaceKey: string,
    entry: WorkspaceRuntimeEntry,
  ): Promise<void> {
    if (entry.pluginsBooted) return;
    if (entry.pluginBootPromise) return await entry.pluginBootPromise;

    const boot = this.bootPlugins(entry.sandbox, entry.plugins).then(() => {
      entry.pluginsBooted = true;
    });
    entry.pluginBootPromise = boot;
    try {
      await boot;
    } finally {
      if (entry.pluginBootPromise === boot) {
        entry.pluginBootPromise = undefined;
      }
    }
  }

  private async bootPlugins(sandbox: Sandbox, plugins: Map<string, IPlugin>) {
    console.log("[AgentRuntime] Booting plugins for scoped sandbox lease...");

    const promises = Array.from(plugins.values()).map(async (plugin) => {
      if (plugin.setup) {
        await plugin.setup(sandbox);
      }
    });
    await Promise.all(promises);
    this.stream.broadcast("system", "Environment Optimized & Ready");
  }

  // 3. SRP: Pure Protocol Handling (WebSocket Upgrade)
  async fetch(request: Request) {
    this.assertProductPlane();
    const url = new URL(request.url);

    if (
      url.pathname === "/connect" &&
      request.headers.get("Upgrade") === "websocket"
    ) {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.stream.add(server as unknown as WebSocket);
      (server as unknown as WebSocket).accept();
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  async bootstrapNativeCheckout(sessionId: string, lease: SandboxExecutionLease, gitToken?: string) {
    this.assertProductPlane();
    const { deployment, placementReader } = await readNativeCheckoutDeployment(this.env);
    const runtime = await this.ctx.blockConcurrencyWhile(async () => {
      const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(sessionId));
      if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) || row.cleanupInProgress ||
        !sameExecutionLease(row.lease, lease) || row.nativeCheckout?.phase !== "reserved" || hasUnsettledNativeCommand(row) ||
        (await validExecutionDomain(row))?.domain !== "legioncode_native") throw new Error("NATIVE_BOOTSTRAP_UNAVAILABLE");
      return this.ensureWorkspaceRuntime(lease, false);
    });
    const taskId = `bootstrap-${sessionId}`;
    const key = `${lease.leaseId}:${taskId}`;
    if (this.nativeCommands.has(key)) throw new Error("NATIVE_BOOTSTRAP_ALREADY_OWNED");
    const original = new OwnedNativeCommandSession({ state: this.ctx, sessionId, lease, taskId,
      sandbox: runtime.sandbox as unknown as OwnedNativeSandboxPort, artifacts: runtime.composed.artifactPort });
    this.nativeCommands.set(key, original);
    try {
      // This existing Git owner alone interprets its private credential. No
      // provider credential or arbitrary environment enters the bootstrap port.
      const git = runtime.plugins.get("git");
      if (!(git instanceof GitPlugin)) throw new Error("NATIVE_BOOTSTRAP_GIT_OWNER_REQUIRED");
      const receipt = await original.materializeCheckout(git.nativeBootstrapAuthEnvironment(gitToken), deployment);
      const settlement = original.bootstrapTransportSettlement();
      if (!settlement || settlement.receipt !== receipt) throw new Error("NATIVE_BOOTSTRAP_TRANSPORT_UNKNOWN");
      await original.produceNativeRuntimeObservation();
      await original.observeNativeContainerPlacement(placementReader);
      const currentDeployment = await readNativeContainerDeploymentEvidence(this.env);
      if (!matchesNativeDeployment(deployment, currentDeployment)) throw new Error("NATIVE_DEPLOYMENT_RECEIPT_UNAVAILABLE");
      const ready = await original.qualifyNativeRuntime(deployment);
      if (this.nativeCommands.get(key) !== original) throw new Error("NATIVE_BOOTSTRAP_ORIGINAL_UNKNOWN");
      this.nativeCommands.delete(key);
      return ready.bootstrap;
    } catch {
      try {
        if (await original.stop() && await original.awaitClosure() && this.nativeCommands.get(key) === original)
          this.nativeCommands.delete(key);
      } catch { /* Preserve custody for recovery when closure cannot be confirmed. */ }
      throw new Error("NATIVE_BOOTSTRAP_ORIGINAL_UNKNOWN");
    }
  }

  async authorizeNativeBootstrap(value: unknown, sandboxObjectId: string, intentValue: unknown): Promise<boolean> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const binding = NativeCommandBindingSchema.parse(value), key = this.getExecutionSessionKey(binding.sessionId);
      const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) || row.nativeCheckout?.rawStarted ||
        !await this.nativeBootstrapMatches(row, binding, sandboxObjectId, intentValue)) return false;
      await this.ctx.storage.put(key, { ...row, nativeCheckout: { ...row.nativeCheckout!, rawStarted: true } });
      return true;
    });
  }
  async continueNativeBootstrap(value: unknown, sandboxObjectId: string, intentValue: unknown, readOnly: NativeBootstrapObservation = false): Promise<{ expiresAt: number } | null> {
    if (readOnly !== false && readOnly !== true && readOnly !== "candidate") return null;
    return this.ctx.blockConcurrencyWhile(async () => {
      const binding = NativeCommandBindingSchema.parse(value);
      const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(binding.sessionId));
      if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) || row.nativeCheckout?.rawStarted !== true ||
        (readOnly === true && row.nativeCheckout.snapshotGit?.active) ||
        !await this.nativeBootstrapMatches(row, binding, sandboxObjectId, intentValue, readOnly)) return null;
      return { expiresAt: Math.min(row.expiresAt, row.lease.expiresAt) };
    });
  }

  async continueNativeArtifactGit(bindingValue: unknown, sandboxObjectId: string, intentValue: unknown,
    dispatchValue: unknown, begin: boolean): Promise<{ expiresAt: number } | null> {
    this.assertProductPlane();
    const binding = NativeCommandBindingSchema.parse(bindingValue);
    const dispatch = NativeArtifactGitDispatchSchema.parse(dispatchValue);
    return await this.ctx.blockConcurrencyWhile(async () => {
      const key = this.getExecutionSessionKey(binding.sessionId);
      const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row)) return null;
      const checkout = row.nativeCheckout;
      const operation = checkout?.artifactGit;
      if (!checkout || !operation || operation.phase !== "active" ||
          JSON.stringify(NativeArtifactGitDispatchSchema.parse(operation.dispatch)) !== JSON.stringify(dispatch) ||
          begin === (operation.rawStarted === true) ||
          !await this.nativeBootstrapMatches(row, binding, sandboxObjectId, intentValue, true)) return null;
      const expiresAt = Math.min(operation.permitExpiresAt, row.expiresAt, row.lease.expiresAt);
      if (expiresAt <= Date.now()) return null;
      if (begin) await this.ctx.storage.put(key, {
        ...row, nativeCheckout: { ...checkout, artifactGit: { ...operation, rawStarted: true } },
      });
      return { expiresAt };
    });
  }

  async continueNativeCheckoutSnapshot(bindingValue: unknown, sandboxObjectId: string, intentValue: unknown,
    operationValue: unknown, begin: boolean): Promise<{ expiresAt: number } | null> {
    this.assertProductPlane();
    const binding = NativeCommandBindingSchema.parse(bindingValue);
    const operation = NativeCheckoutSnapshotOperationSchema.parse(operationValue);
    if (operation.kind === "stop") return null;
    return await this.ctx.blockConcurrencyWhile(async () => {
      const key = this.getExecutionSessionKey(binding.sessionId);
      const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row)) return null;
      const checkout = row.nativeCheckout;
      const snapshots = checkout?.snapshotGit;
      const active = snapshots?.active;
      if (!checkout || !snapshots || !active || snapshots.stopped ||
          active.phase !== (begin ? "reserved" : "running") ||
          JSON.stringify(active.operation) !== JSON.stringify(operation) ||
          !await this.nativeBootstrapMatches(row, binding, sandboxObjectId, intentValue, true)) return null;
      const expiresAt = Math.min(active.expiresAt, row.expiresAt, row.lease.expiresAt);
      if (expiresAt <= Date.now()) return null;
      if (begin) await this.ctx.storage.put(key, {
        ...row, nativeCheckout: { ...checkout, snapshotGit: { ...snapshots, active: { ...active, phase: "running" } } },
      });
      return { expiresAt };
    });
  }

  /** Private Brain capture, scoped to the checkout that already owns this turn. */
  async executeNativeCheckoutSnapshot(sessionId: string, lease: SandboxExecutionLease,
    operationValue: unknown): Promise<NativeCheckoutSnapshotResult> {
    this.assertProductPlane();
    const operation = NativeCheckoutSnapshotOperationSchema.parse(operationValue);
    if (operation.kind === "stop") return await this.stopNativeCheckoutSnapshot(sessionId, lease, operation.operationId);
    const key = this.getExecutionSessionKey(sessionId);
    const original = await this.readNativeSnapshotOwner(sessionId, lease);
    const existing = original.nativeCheckout.snapshotGit;
    if (existing?.stopped || existing?.active) throw nativeSnapshotUnavailable();
    if (operation.kind === "capture") {
      const prior = existing?.[operation.dispatch.phase];
      if (prior) {
        const receipt = NativeCheckoutGitSnapshotReceiptSchema.parse(prior);
        if (receipt.operationId !== operation.dispatch.operationId) throw nativeSnapshotUnavailable();
        return { kind: "capture", receipt };
      }
      if (operation.dispatch.phase === "terminal" &&
          (!existing?.start || existing.start.operationId === operation.dispatch.operationId))
        throw nativeSnapshotUnavailable();
    } else if (!existing?.start || !existing.terminal || existing.completedDiff) {
      throw nativeSnapshotUnavailable();
    } else if (operation.operationId === existing.start.operationId || operation.operationId === existing.terminal.operationId) {
      throw nativeSnapshotUnavailable();
    }
    const { evidence: { runtime }, deploymentExpiresAt } = await this.observeNativeCheckoutOriginal(sessionId, lease);
    const sandbox = this.workspaceRuntimes.get(workspaceLeaseKey(lease))?.sandbox as unknown as OwnedNativeSandboxPort | undefined;
    if (typeof sandbox?.executeNativeCheckoutSnapshot !== "function") throw nativeSnapshotUnavailable();
    await this.ctx.blockConcurrencyWhile(async () => {
      const row = await this.readNativeSnapshotOwner(sessionId, lease);
      const expiresAt = Math.min(Date.now() + 30_000, row.expiresAt, row.lease.expiresAt, deploymentExpiresAt);
      if (JSON.stringify(row) !== JSON.stringify(original) || expiresAt <= Date.now() || row.cleanupInProgress)
        throw nativeSnapshotUnavailable();
      const sessions = await this.ctx.storage.list<PhysicalExecutionSessionRecord>({ prefix: EXECUTION_SESSION_KEY_PREFIX });
      if ([...sessions.values()].some((session) =>
        !isQualificationRecord(session) && !isRetiredExecutionSession(session) &&
        session.lease.sandboxId === lease.sandboxId && (hasUnsettledNativeCommand(session) ||
          [...this.nativeCommands.keys()].some(command => command.startsWith(`${session.lease.leaseId}:`)))))
        throw nativeSnapshotUnavailable();
      await this.ctx.storage.put(key, { ...row, nativeCheckout: { ...row.nativeCheckout, snapshotGit: {
        ...row.nativeCheckout.snapshotGit, active: { operation, phase: "reserved", expiresAt },
      } } });
    });

    const work = (async (): Promise<NativeCheckoutSnapshotResult> => {
      let result: NativeCheckoutSnapshotResult | undefined;
      let closed = false;
      try {
        const originals = operation.kind === "diff" && existing?.start && existing.terminal
          ? { start: existing.start, terminal: existing.terminal } : undefined;
        if (typeof sandbox.executeNativeCheckoutSnapshot !== "function") throw nativeSnapshotUnavailable();
        const raw = await sandbox.executeNativeCheckoutSnapshot(runtime.commandBinding, operation, originals);
        if (raw.kind === "failed") {
          closed = raw.originalTransportSettled === true;
        } else {
          const parsed = NativeCheckoutSnapshotResultSchema.parse(raw);
          if (parsed.kind !== operation.kind) throw nativeSnapshotUnavailable();
          if (parsed.kind === "capture" && operation.kind === "capture" &&
              (parsed.receipt.operationId !== operation.dispatch.operationId || parsed.receipt.phase !== operation.dispatch.phase ||
              !sameNativeBinding(parsed.receipt.binding, runtime.commandBinding) ||
              parsed.receipt.checkoutId !== original.nativeCheckout.intent.checkoutId ||
              parsed.receipt.headSha !== original.nativeCheckout.intent.authorizedCommitId ||
              (parsed.receipt.phase === "start" && parsed.receipt.treeSha !== original.nativeCheckout.intent.authorizedTreeId)))
            throw nativeSnapshotUnavailable();
          // Only the exact validated physical return retires the writer fence.
          closed = true;
          result = parsed;
        }
      } catch { /* A lost original keeps its durable writer fence. */ }
      const accepted = await this.ctx.blockConcurrencyWhile(async () => {
        const row = await this.readNativeSnapshotOwner(sessionId, lease);
        const { nativeCheckout: checkout } = row;
        const snapshots = checkout.snapshotGit;
        const active = snapshots?.active;
        if (!snapshots || !active || JSON.stringify(active.operation) !== JSON.stringify(operation))
          throw nativeSnapshotUnavailable();
        if (active.phase === "unknown") throw nativeSnapshotUnavailable();
        if (!closed && active.phase !== "reserved") {
          await this.ctx.storage.put(key, { ...row, nativeCheckout: { ...checkout, snapshotGit: {
            ...snapshots, active: { ...active, phase: "unknown" },
          } } });
          return false;
        }
        const next = { ...snapshots };
        delete next.active;
        const current = active.phase === "running" && !snapshots.stopped && !row.cleanupInProgress &&
          Math.min(active.expiresAt, row.expiresAt, row.lease.expiresAt) > Date.now();
        if (current && result?.kind === "capture") next[result.receipt.phase] = result.receipt;
        if (current && result?.kind === "diff") next.completedDiff = snapshotOperationId(operation);
        await this.ctx.storage.put(key, { ...row, nativeCheckout: { ...checkout, snapshotGit: next } });
        return current;
      });
      if (!result || !accepted) throw nativeSnapshotUnavailable();
      return result;
    })();
    this.nativeSnapshotOperations.set(sessionId, work);
    try { return await work; }
    finally { if (this.nativeSnapshotOperations.get(sessionId) === work) this.nativeSnapshotOperations.delete(sessionId); }
  }

  private async stopNativeCheckoutSnapshot(sessionId: string, lease: SandboxExecutionLease,
    operationId: string): Promise<NativeCheckoutSnapshotResult> {
    const resume = await this.ctx.blockConcurrencyWhile(async () => {
      const row = await this.readNativeSnapshotOwner(sessionId, lease);
      const { nativeCheckout: checkout } = row;
      const snapshots = checkout.snapshotGit;
      const active = snapshots?.active;
      const activeMatches = active && snapshotOperationId(active.operation) === operationId;
      if (!activeMatches && (snapshots?.start?.operationId === operationId || snapshots?.terminal?.operationId === operationId ||
          snapshots?.completedDiff === operationId)) return false;
      if ((snapshots?.stopped && snapshots.stopped !== operationId) ||
          (active && !activeMatches)) throw nativeSnapshotUnavailable();
      if (!snapshots?.stopped) {
        const next = { ...snapshots, stopped: operationId };
        // A reserved operation never passed the physical owner's begin barrier.
        if (active?.phase === "reserved") delete next.active;
        await this.ctx.storage.put(this.getExecutionSessionKey(sessionId), {
          ...row, nativeCheckout: { ...checkout, snapshotGit: next },
        });
      }
      return active !== undefined && active.phase !== "reserved";
    });
    if (!resume) return { kind: "stop", state: "closed" };
    // Do not wait under the storage lock: the original needs it to prove closure.
    await this.nativeSnapshotOperations.get(sessionId)?.catch(() => undefined);
    const current = await this.readNativeSnapshotOwner(sessionId, lease);
    return { kind: "stop", state: current.nativeCheckout.snapshotGit?.active ? "pending" : "closed" };
  }

  private async readNativeSnapshotOwner(sessionId: string, lease: SandboxExecutionLease) {
    const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(sessionId));
    if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) || !row.nativeCheckout ||
        row.lease.owner !== sessionId || !sameExecutionLease(row.lease, lease) ||
        (await validExecutionDomain(row))?.domain !== "legioncode_native") throw nativeSnapshotUnavailable();
    return { ...row, nativeCheckout: row.nativeCheckout };
  }

  private async hasNativeSnapshotWriter(sandboxId: string): Promise<boolean> {
    const sessions = await this.ctx.storage.list<PhysicalExecutionSessionRecord>({ prefix: EXECUTION_SESSION_KEY_PREFIX });
    return [...sessions.values()].some((session) =>
      !isQualificationRecord(session) && !isRetiredExecutionSession(session) &&
      session.lease.sandboxId === sandboxId && Boolean(session.nativeCheckout?.snapshotGit?.active));
  }

  /** Private service contract. The canonical Brain artifact owner signs only a
   * verified, explicitly approved saved turn. No public route calls this RPC. */
  async publishNativeCheckoutArtifact(sessionId: string, lease: SandboxExecutionLease,
    authorization: unknown): Promise<NativeArtifactGitReceipt> {
    this.assertProductPlane();
    if (lease.owner !== sessionId || !lease.executionDomainDigest)
      throw new Error("NATIVE_ARTIFACT_GIT_AUTHORIZATION_REQUIRED");
    const binding = {
      sessionId, leaseId: lease.leaseId, sandboxId: lease.sandboxId,
      generation: lease.generation, executionDomainDigest: lease.executionDomainDigest,
    };
    const { plan, expiresAt, operationId } = await this.verifyNativeArtifactGitProof(binding, authorization, "commit");
    const key = this.getExecutionSessionKey(sessionId);
    const readOriginal = async () => {
      const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!row || isQualificationRecord(row) || !sameExecutionLease(row.lease, lease) ||
          (await validExecutionDomain(row))?.domain !== "legioncode_native")
        throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");
      return row;
    };
    const existing = await readOriginal();
    if (isRetiredExecutionSession(existing)) {
      const receipt = NativeArtifactGitReceiptSchema.parse(existing.nativeArtifactGitReceipt);
      if (receipt.operationId !== operationId) throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");
      return freezeBootstrap(receipt);
    }
    const prior = existing.nativeCheckout?.artifactGit;
    if (prior) {
      if (prior.dispatch.operationId !== operationId || prior.phase !== "settled" || hasUnsettledNativeCommand(existing))
        throw new Error("NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED");
      return freezeBootstrap(NativeArtifactGitReceiptSchema.parse(prior.receipt));
    }

    const { evidence, gitIdentity } = await this.getNativeCheckoutQualifiedGitIdentity(sessionId, lease);
    if (evidence.bootstrap.intent.authorizedTreeId !== plan.startTree ||
        evidence.bootstrap.intent.authorizedCommitId !== plan.expectedOld || gitIdentity.tipSha !== plan.expectedOld)
      throw new Error("NATIVE_ARTIFACT_GIT_BASELINE_CHANGED");
    const owner = this.workspaceRuntimes.get(workspaceLeaseKey(lease))?.sandbox as unknown as OwnedNativeSandboxPort | undefined;
    if (!owner?.executeNativeArtifactGitStep) throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");
    const candidate: NativeArtifactGitDispatch = { operationId, plan, phase: "candidate" };
    await this.ctx.blockConcurrencyWhile(async () => {
      const row = await readOriginal();
      if (isRetiredExecutionSession(row) || JSON.stringify(row) !== JSON.stringify(existing) ||
          !row.nativeCheckout || row.nativeCheckout.artifactGit || row.cleanupInProgress ||
          Math.min(expiresAt, row.expiresAt, row.lease.expiresAt) <= Date.now() || hasUnsettledNativeCommand(row) ||
          await this.hasNativeSnapshotWriter(lease.sandboxId))
        throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");
      await this.ctx.storage.put(key, { ...row,
        nativeCheckout: { ...row.nativeCheckout, artifactGit: { phase: "active", dispatch: candidate, permitExpiresAt: expiresAt } },
      });
    });

    type ArtifactGitOperation = NonNullable<NonNullable<RuntimeSessionRecord["nativeCheckout"]>["artifactGit"]>;
    const update = async (
      expected: NativeArtifactGitDispatch,
      change: (row: RuntimeSessionRecord, operation: ArtifactGitOperation) => ArtifactGitOperation,
    ) => await this.ctx.blockConcurrencyWhile(async () => {
      const row = await readOriginal();
      if (isRetiredExecutionSession(row) || !row.nativeCheckout?.artifactGit ||
          row.nativeCheckout.artifactGit.phase !== "active" ||
          JSON.stringify(row.nativeCheckout.artifactGit.dispatch) !== JSON.stringify(expected))
        throw new Error("NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED");
      await this.ctx.storage.put(key, { ...row, nativeCheckout: { ...row.nativeCheckout,
        artifactGit: change(row, row.nativeCheckout.artifactGit) } });
    });
    let current: NativeArtifactGitDispatch = candidate;
    let preRefClosure: NativeArtifactGitPreRefClosure | undefined;
    try {
      const prepared = NativeArtifactGitStepResultSchema.parse(await owner.executeNativeArtifactGitStep(evidence.runtime.commandBinding, candidate));
      if (prepared.phase === "closed_before_ref" && prepared.operationId === operationId) preRefClosure = prepared;
      if (prepared.phase === "candidate")
        preRefClosure = { phase: "closed_before_ref", operationId, originalTransportSettled: true };
      if (prepared.phase !== "candidate" || prepared.candidateSha.length !== plan.expectedOld.length ||
          prepared.candidateSha === plan.expectedOld) throw new Error("NATIVE_ARTIFACT_GIT_CANDIDATE_UNAVAILABLE");
      const ref: NativeArtifactGitDispatch = {
        operationId, plan, phase: "ref", candidateSha: prepared.candidateSha,
        ...(prepared.reviewedPack ? { reviewedPack: prepared.reviewedPack } : {}),
      };
      await update(candidate, (row, operation) => {
        if (!operation.rawStarted || row.cleanupInProgress || Math.min(expiresAt, row.expiresAt, row.lease.expiresAt) <= Date.now())
          throw new Error("NATIVE_ARTIFACT_GIT_ORIGINAL_UNAVAILABLE");
        return { phase: "active", dispatch: ref, permitExpiresAt: expiresAt };
      });
      current = ref;
      preRefClosure = undefined;
      const result = NativeArtifactGitStepResultSchema.parse(await owner.executeNativeArtifactGitStep(evidence.runtime.commandBinding, ref));
      if (result.phase === "closed_before_ref" && result.operationId === operationId) preRefClosure = result;
      if (result.phase !== "ref") throw new Error("NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED");
      const receipt = freezeBootstrap(NativeArtifactGitReceiptSchema.parse({
        version: 1, operationId, artifactId: plan.artifactId, artifactSha256: plan.artifactSha256,
        expectedOld: plan.expectedOld, terminalTree: plan.terminalTree, candidateSha: ref.candidateSha,
        outcome: result.outcome, identity: parseNativeCheckoutGitIdentity(result.identity, evidence),
        originalTransportSettled: true,
        ...(result.outcome === "committed" && ref.reviewedPack ? { reviewedPack: ref.reviewedPack } : {}),
      }));
      await update(ref, (_row, operation) => {
        if (!operation.rawStarted) throw new Error("NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED");
        return { ...operation, phase: "settled", receipt };
      });
      return receipt;
    } catch {
      try {
        await update(current, (_row, operation) => preRefClosure
          ? { ...operation, phase: "closed_before_ref", preRefClosure }
          : { ...operation, phase: "unknown" });
      }
      catch { /* The original durable intent stays held even if reconciliation storage is unavailable. */ }
      throw new Error("NATIVE_ARTIFACT_GIT_RECONCILIATION_REQUIRED");
    }
  }

  /** An exact, signed read of the original durable row. This path cannot
   * acquire, resume, inspect, execute in, or release the physical checkout. */
  async lookupNativeArtifactGitResult(
    sessionId: string,
    original: OriginalSavedArtifactReference,
    authorization: unknown,
  ): Promise<NativeArtifactGitLookupResult> {
    return await this.#readNativeArtifactGitResult(sessionId, original, authorization, "lookup");
  }

  async readNativeReviewedPack(
    sessionId: string,
    original: OriginalSavedArtifactReference,
    authorization: unknown,
    commitSha: string,
  ) {
    const purpose = { readPackFor: commitSha };
    return await this.#readNativeReviewedPack(commitSha, () =>
      this.#readNativeArtifactGitResult(sessionId, original, authorization, purpose));
  }

  async lookupNativeRetainedArtifactReceipt(
    sessionId: string,
    original: OriginalSavedArtifactReference,
    authorization: unknown,
  ): Promise<NativeRetainedArtifactLookupResult> {
    return await this.#readNativeRetainedArtifactReceipt(sessionId, original, authorization, "receipt");
  }

  async readNativeRetainedArtifactPack(
    sessionId: string,
    original: OriginalSavedArtifactReference,
    authorization: unknown,
    operationId: string,
    commitSha: string,
  ) {
    return await this.#readNativeReviewedPack(commitSha, () =>
      this.#readNativeRetainedArtifactReceipt(sessionId, original, authorization, { operationId, commitSha }));
  }

  async #readNativeReviewedPack(
    commitSha: string,
    readOriginal: () => Promise<NativeArtifactGitLookupResult>,
  ) {
    const result = await readOriginal();
    if (result.state !== "settled" || result.receipt.outcome !== "committed" ||
        result.receipt.candidateSha !== commitSha || !result.receipt.reviewedPack) return null;
    const receipt = result.receipt;
    const pack = await readRetainedNativeReviewedGitPack(this.env.ARTIFACTS, receipt);
    if (!pack) return null;
    const current = await readOriginal();
    if (current.state !== "settled" || JSON.stringify(current.receipt) !== JSON.stringify(receipt)) return null;
    return { pack, receipt };
  }

  /** Read only a positively settled commit on this original execution row. */
  async #readNativeRetainedArtifactReceipt(
    sessionId: string,
    original: OriginalSavedArtifactReference,
    authorization: unknown,
    purpose: NativeRetainedArtifactReadPurpose,
  ): Promise<NativeRetainedArtifactLookupResult> {
    this.assertProductPlane();
    const domain = snapshotExecutionDomain(original.executionDomain);
    if (domain.domain !== "legioncode_native") return { state: "unavailable" };
    const physical = snapshotNativeSandboxPhysicalBinding(original.nativeSandboxBinding);
    const workspaceScope = { ...original.workspaceScope };
    const lease = { ...original.lease };
    const binding = { sessionId, ...lease, executionDomainDigest: await executionDomainDigest(domain) };
    const { selector, expiresAt, proof } = freezeBootstrap(NativeRetainedArtifactReadAuthorizationSchema.parse(authorization));
    await this.#verifyNativeArtifactProof(expiresAt, proof,
      () => nativeRetainedArtifactReadAuthorizationBytes(binding, selector, expiresAt, purpose));
    const row = await this.#readNativeArtifactOriginalRow(binding, domain, workspaceScope, physical, expiresAt);
    if (!row) return { state: "unavailable" };

    const retired = isRetiredExecutionSession(row);
    const operation = retired ? undefined : row.nativeCheckout?.artifactGit;
    const parsed = NativeArtifactGitReceiptSchema.safeParse(retired ? row.nativeArtifactGitReceipt : operation?.receipt);
    if (!parsed.success) return { state: "unavailable" };
    const receipt = parsed.data;
    if (retired) {
      if (row.nativeArtifactGitPreRefClosure !== undefined) return { state: "unavailable" };
    } else {
      if (operation?.phase !== "settled" || operation.rawStarted !== true ||
          operation.preRefClosure !== undefined || operation.dispatch?.phase !== "ref" ||
          operation.dispatch.operationId !== receipt.operationId || operation.dispatch.candidateSha !== receipt.candidateSha ||
          hasUnsettledNativeCommand(row)) return { state: "unavailable" };
    }
    if (receipt.outcome !== "committed" || receipt.artifactId !== selector.artifactId ||
        receipt.artifactSha256 !== selector.artifactSha256 || receipt.expectedOld !== selector.expectedOld ||
        receipt.terminalTree !== selector.terminalTree || receipt.identity.branch !== selector.workingBranch ||
        !this.#matchesNativeArtifactReceiptBinding(receipt, binding, workspaceScope) ||
        (purpose !== "receipt" && (receipt.operationId !== purpose.operationId || receipt.candidateSha !== purpose.commitSha)))
      return { state: "unavailable" };
    return { state: "settled", receipt: freezeBootstrap(receipt) };
  }

  async #readNativeArtifactGitResult(
    sessionId: string,
    original: OriginalSavedArtifactReference,
    authorization: unknown,
    purpose: "lookup" | { readonly readPackFor: string },
  ): Promise<NativeArtifactGitLookupResult> {
    this.assertProductPlane();
    const domain = snapshotExecutionDomain(original.executionDomain);
    if (domain.domain !== "legioncode_native") return { state: "unavailable" };
    const physical = snapshotNativeSandboxPhysicalBinding(original.nativeSandboxBinding);
    const workspaceScope = { ...original.workspaceScope };
    const lease = { ...original.lease };
    const digest = await executionDomainDigest(domain);
    const binding = {
      sessionId, leaseId: lease.leaseId, sandboxId: lease.sandboxId, generation: lease.generation,
      executionDomainDigest: digest,
    };
    const { plan, expiresAt, operationId } = await this.verifyNativeArtifactGitProof(binding, authorization, purpose);
    const row = await this.#readNativeArtifactOriginalRow(binding, domain, workspaceScope, physical, expiresAt);
    if (!row) return { state: "unavailable" };

    if (!isRetiredExecutionSession(row)) {
      const operation = row.nativeCheckout?.artifactGit;
      if (!operation || operation.dispatch.operationId !== operationId) return { state: "unavailable" };
      if (operation.phase === "active" && !row.cleanupInProgress &&
          Math.min(operation.permitExpiresAt, row.lease.expiresAt, row.expiresAt) > Date.now()) return { state: "pending" };
      if (hasUnsettledNativeCommand(row)) return { state: "reconciliation_required" };
    }
    const operation = isRetiredExecutionSession(row) ? undefined : row.nativeCheckout?.artifactGit;
    const closure = isRetiredExecutionSession(row) ? row.nativeArtifactGitPreRefClosure : operation?.preRefClosure;
    const storedReceipt = isRetiredExecutionSession(row) ? row.nativeArtifactGitReceipt : operation?.receipt;
    if (closure !== undefined) {
      const parsed = NativeArtifactGitPreRefClosureSchema.safeParse(closure);
      return storedReceipt === undefined && parsed.success && parsed.data.operationId === operationId
        ? { state: "closed_before_ref" }
        : { state: "unavailable" };
    }
    const parsed = NativeArtifactGitReceiptSchema.safeParse(storedReceipt);
    if (!parsed.success) return { state: "unavailable" };
    const receipt = parsed.data;
    if (typeof purpose === "object" && (purpose.readPackFor.length !== plan.expectedOld.length ||
        /^0+$/u.test(purpose.readPackFor) || purpose.readPackFor === plan.expectedOld || receipt.candidateSha !== purpose.readPackFor))
      return { state: "unavailable" };
    if (receipt.operationId !== operationId || receipt.artifactId !== plan.artifactId ||
        receipt.artifactSha256 !== plan.artifactSha256 || receipt.expectedOld !== plan.expectedOld ||
        receipt.terminalTree !== plan.terminalTree ||
        !this.#matchesNativeArtifactReceiptBinding(receipt, binding, workspaceScope)) return { state: "unavailable" };
    return { state: "settled", receipt: freezeBootstrap(receipt) };
  }

  async #readNativeArtifactOriginalRow(
    binding: NativeArtifactReadBinding,
    domain: ServerExecutionDomainBinding,
    workspaceScope: WorkspaceScope,
    physical: NativeSandboxPhysicalBinding,
    expiresAt: number,
  ) {
    const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(binding.sessionId));
    if (!row || isQualificationRecord(row) || row.lease.owner !== binding.sessionId ||
        row.lease.leaseId !== binding.leaseId || row.lease.sandboxId !== binding.sandboxId ||
        row.lease.generation !== binding.generation || row.lease.executionDomainDigest !== binding.executionDomainDigest ||
        !sameWorkspaceScope(row.workspaceScope, workspaceScope) ||
        JSON.stringify(row.nativeSandboxBinding) !== JSON.stringify(physical)) return;
    const actualDomain = await validExecutionDomain(row);
    if (!actualDomain || !sameExecutionDomain(actualDomain, domain) || expiresAt <= Date.now()) return;
    return row;
  }

  #matchesNativeArtifactReceiptBinding(
    receipt: NativeArtifactGitReceipt,
    binding: NativeArtifactReadBinding,
    workspaceScope: WorkspaceScope,
  ) {
    const observed = receipt.identity.binding;
    return observed.sessionId === binding.sessionId && observed.leaseId === binding.leaseId &&
      observed.sandboxId === binding.sandboxId && observed.generation === binding.generation &&
      observed.executionDomainDigest === binding.executionDomainDigest &&
      observed.workspaceId === workspaceScope.workspaceId && observed.threadId === workspaceScope.threadId &&
      observed.runId === workspaceScope.runId && observed.turnId === workspaceScope.turnId &&
      observed.runAttemptId === workspaceScope.runAttemptId;
  }

  private async verifyNativeArtifactGitProof(
    binding: NativeArtifactReadBinding,
    authorization: unknown,
    purpose: NativeArtifactGitProofPurpose,
  ) {
    const { plan, expiresAt, proof } = freezeBootstrap(NativeArtifactGitAuthorizationSchema.parse(authorization));
    await this.#verifyNativeArtifactProof(expiresAt, proof,
      () => nativeArtifactGitAuthorizationBytes(binding, plan, expiresAt, purpose));
    // Proof renewal or a read-only lookup must address the same operation.
    const digest = await crypto.subtle.digest("SHA-256", nativeArtifactGitAuthorizationBytes(binding, plan, 0));
    const operationId = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return { plan, expiresAt, operationId };
  }

  async #verifyNativeArtifactProof(
    expiresAt: number,
    proof: string,
    authorizationBytes: () => Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
    const now = Date.now();
    if (!secret || expiresAt <= now || expiresAt > now + 300_000)
      throw new Error("NATIVE_ARTIFACT_GIT_AUTHORIZATION_REQUIRED");
    const bytes = authorizationBytes();
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const signature = Uint8Array.from(proof.match(/../gu)!, (pair) => Number.parseInt(pair, 16));
    if (!await crypto.subtle.verify("HMAC", key, signature, bytes))
      throw new Error("NATIVE_ARTIFACT_GIT_AUTHORIZATION_REQUIRED");
  }

  private async nativeBootstrapMatches(row: RuntimeSessionRecord, binding: Parameters<typeof sameNativeBinding>[0], sandboxObjectId: string, intentValue: unknown, readOnly: NativeBootstrapObservation = false) {
    const intent = NativeCheckoutBootstrapIntentSchema.parse(intentValue);
    if ((await validExecutionDomain(row))?.domain !== "legioncode_native") return false;
    const fresh = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(binding.sessionId));
    if (!fresh || JSON.stringify(fresh) !== JSON.stringify(row)) return false;
    const continuation = readOnly === "candidate"
      ? this.hasActiveNativeBootstrap(row.lease) && row.nativeCheckout?.phase === "materialized" && !row.nativeCheckout.runtime &&
        row.nativeCheckout.runtimeQualificationNonce === binding.nonce &&
        !!row.nativeCheckout.placementObservation && !!row.nativeCheckout.runtimeObservation &&
        row.nativeCommand?.phase === "settled" && row.nativeCommand.originalTransportSettled === true &&
        sameNativeBinding(row.nativeCommand.binding, binding) &&
        sameNativeBinding(row.nativeCheckout.runtimeObservation.evidence.commandBinding, binding)
      : readOnly === true
      ? !this.hasActiveNativeBootstrap(row.lease) && row.nativeCheckout?.phase === "materialized" && !!row.nativeCheckout.runtime &&
        sameNativeBinding(row.nativeCheckout.runtime.commandBinding, binding)
      : !!row.nativeCommand && sameNativeBinding(row.nativeCommand.binding, binding) &&
        (row.nativeCheckout?.phase === "dispatching" || (row.nativeCheckout?.phase === "materialized" && !row.nativeCheckout.runtime &&
          row.nativeCommand.kind === "command" && row.nativeCommand.request?.argv.length === 2 &&
          row.nativeCommand.request.argv[0] === "/usr/local/libexec/legioncode-command-supervisor" && row.nativeCommand.request.argv[1] === "--native-runtime-payload"));
    return JSON.stringify(row.nativeCheckout?.intent) === JSON.stringify(intent) && !row.cleanupInProgress && row.expiresAt > Date.now() && row.lease.expiresAt > Date.now() &&
      continuation && !!row.nativeCommand && !row.nativeCommand.stopRequested &&
      row.lease.owner === binding.sessionId && row.lease.leaseId === binding.leaseId && row.lease.sandboxId === binding.sandboxId &&
      row.lease.generation === binding.generation && row.lease.executionDomainDigest === binding.executionDomainDigest &&
      !!this.env.NativeSandbox && snapshotNativeSandboxPhysicalBinding(row.nativeSandboxBinding).sandboxObjectId === sandboxObjectId &&
      this.env.NativeSandbox.idFromName(binding.sandboxId).toString() === sandboxObjectId;
  }

  async getNativeCheckoutReadyEvidence(sessionId: string, lease: SandboxExecutionLease) {
    return (await this.observeNativeCheckoutOriginal(sessionId, lease)).evidence;
  }

  async getNativeCheckoutQualifiedGitIdentity(sessionId: string, lease: SandboxExecutionLease) {
    const { evidence, gitIdentity } = await this.observeNativeCheckoutOriginal(sessionId, lease, true);
    if (!gitIdentity) throw new Error("NATIVE_GIT_IDENTITY_UNAVAILABLE");
    return { evidence, gitIdentity };
  }

  private async observeNativeCheckoutOriginal(sessionId: string, lease: SandboxExecutionLease, readGit?: true) {
    this.assertProductPlane();
    const row = await this.getExecutionSession(sessionId);
    if (!row || !sameExecutionLease(row.lease, lease) || row.cleanupInProgress || this.hasActiveNativeBootstrap(lease) ||
      row.nativeCheckout?.phase !== "materialized" || hasUnsettledNativeCommand(row) || row.expiresAt <= Date.now() ||
      row.lease.expiresAt <= Date.now() || (await validExecutionDomain(row))?.domain !== "legioncode_native") throw new Error("NATIVE_BOOTSTRAP_UNAVAILABLE");
    // Ready requires actual same-session image/resource/namespace evidence;
    // materialization or expected deployment pins alone cannot satisfy it.
    const evidence = parseNativeCheckoutReadyEvidence({ bootstrap: row.nativeCheckout.receipt,
      artifact: row.nativeCheckout.artifact, runtime: row.nativeCheckout.runtime });
    if (row.nativeCommand?.stopRequested && sameNativeBinding(row.nativeCommand.binding, evidence.runtime.commandBinding))
      throw new Error("NATIVE_RUNTIME_ORIGINAL_UNAVAILABLE");
    const deployment = await readNativeContainerDeploymentEvidence(this.env);
    if (!matchesNativeDeployment(row.nativeCheckout.deploymentEvidence, deployment) ||
      evidence.runtime.imageDigest !== deployment.imageDigest || evidence.runtime.helperSha256 !== deployment.helperSha256 ||
      evidence.runtime.policySha256 !== deployment.policySha256) throw new Error("NATIVE_DEPLOYMENT_RECEIPT_UNAVAILABLE");
    const binding = evidence.bootstrap.observation.binding;
    if (JSON.stringify(snapshotNativeSandboxPhysicalBinding(row.nativeSandboxBinding)) !== JSON.stringify(evidence.bootstrap.physicalBinding))
      throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
    const workspace = NativeWorkspaceStateSchema.parse(row.nativeWorkspace);
    if (workspace.root.device !== evidence.bootstrap.observation.root.device || workspace.root.inode !== evidence.bootstrap.observation.root.inode ||
      workspace.sandboxBootId !== evidence.bootstrap.observation.sandboxBootId || workspace.metadata.identity !== evidence.bootstrap.metadataIdentity ||
      workspace.metadata.paths.workspaceRoot !== lease.workspaceScope.root) throw new Error("NATIVE_BOOTSTRAP_WORKSPACE_MISMATCH");
    if (binding.sessionId !== sessionId || binding.leaseId !== lease.leaseId || binding.sandboxId !== lease.sandboxId ||
      binding.generation !== lease.generation || binding.executionDomainDigest !== lease.executionDomainDigest ||
      binding.workspaceId !== lease.workspaceScope.workspaceId || binding.runAttemptId !== lease.workspaceScope.runAttemptId ||
      binding.runId !== lease.workspaceScope.runId || binding.threadId !== lease.workspaceScope.threadId || binding.turnId !== lease.workspaceScope.turnId ||
      evidence.bootstrap.intent.root !== lease.workspaceScope.root) throw new Error("NATIVE_BOOTSTRAP_SCOPE_MISMATCH");
    const artifacts = new CloudflareArtifactStoreAdapter(this.env.ARTIFACTS as unknown as ConstructorParameters<typeof CloudflareArtifactStoreAdapter>[0]);
    const verifyArtifact = async (id: string, sha256: string, expected: unknown, size?: number) => {
      const metadata = await artifacts.getMetadata(id, sessionId);
      if (!metadata || metadata.size <= 0 || metadata.size > 128 * 1024 || (size !== undefined && metadata.size !== size))
        throw new Error("NATIVE_BOOTSTRAP_ARTIFACT_UNAVAILABLE");
      const bytes = await artifacts.download(id, sessionId);
      if (!bytes || bytes.byteLength !== metadata.size) throw new Error("NATIVE_BOOTSTRAP_ARTIFACT_UNAVAILABLE");
      const actual = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      const canonical = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(canonical);
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, canonical(child)]));
        return value;
      };
      if (actual !== sha256 || JSON.stringify(canonical(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)))) !== JSON.stringify(canonical(expected)))
        throw new Error("NATIVE_BOOTSTRAP_ARTIFACT_MISMATCH");
    };
    await verifyArtifact(evidence.artifact.id, evidence.artifact.sha256, evidence.bootstrap, evidence.artifact.size);
    const { receiptArtifactId, receiptSha256, ...runtimeProof } = evidence.runtime;
    await verifyArtifact(receiptArtifactId, receiptSha256, runtimeProof);
    await verifyArtifact(evidence.runtime.resourceArtifactId, evidence.runtime.resourceSha256, row.nativeCheckout.runtimePreparation);
    await verifyArtifact(evidence.runtime.commandArtifactId, evidence.runtime.commandSha256, row.nativeCheckout.runtimeCommandReceipt);
    const runtime = this.workspaceRuntimes.get(workspaceLeaseKey(lease));
    const physical = runtime?.sandbox as unknown as OwnedNativeSandboxPort | undefined;
    let gitIdentity;
    if (readGit) {
      if (!physical?.observeNativeCheckoutGitIdentity) throw new Error("NATIVE_RUNTIME_ORIGINAL_UNAVAILABLE");
      const observed = await physical.observeNativeCheckoutGitIdentity(evidence.runtime.commandBinding, row.nativeCheckout.runtimePreparation);
      gitIdentity = parseNativeCheckoutGitIdentity(observed, evidence);
    } else {
      if (!physical?.verifyNativeRuntimeOriginal) throw new Error("NATIVE_RUNTIME_ORIGINAL_UNAVAILABLE");
      await physical.verifyNativeRuntimeOriginal(evidence.runtime.commandBinding, row.nativeCheckout.runtimePreparation);
    }
    // Artifact/physical I/O is not a lasting Ready grant. Recheck the same row
    // after it, with no lifecycle mutation or restart on this read-only path.
    const fresh = await this.getExecutionSession(sessionId);
    if (!fresh || JSON.stringify(fresh) !== JSON.stringify(row) || fresh.cleanupInProgress || this.hasActiveNativeBootstrap(lease) || deployment.expiresAt <= Date.now() ||
      fresh.expiresAt <= Date.now() || fresh.lease.expiresAt <= Date.now()) throw new Error("NATIVE_RUNTIME_ORIGINAL_UNAVAILABLE");
    return { evidence, gitIdentity, deploymentExpiresAt: deployment.expiresAt };
  }

  // Expected refusals must leave other live operations on this actor intact.
  private async underSessionLock<T>(work: () => Promise<T>): Promise<T> {
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try { return { value: await work() }; }
      catch (error) { return { error }; }
    });
    if ("error" in result) throw result.error;
    return result.value;
  }

  private originalBox(row: RuntimeSessionRecord) {
    const owner = row.originalCheckout;
    const { lease } = row;
    const id = this.env.Sandbox.idFromName(lease.sandboxId);
    if (!owner || owner.objectId !== id.toString() || row.cleanupInProgress ||
        !row.token || row.expiresAt <= Date.now() || lease.expiresAt <= Date.now() ||
        lease.generation !== 0 || lease.mutationMode !== "serialized" || hasExecutionDomain(row) ||
        !sameWorkspaceScope(row.workspaceScope, lease.workspaceScope) ||
        !sameWorkspaceScope(row.workspaceScope, { ...owner.scope.workspaceScope,
          root: "/home/sandbox/checkouts/" + owner.scope.checkoutId }))
      throw new Error("Original checkout unavailable");
    return this.env.Sandbox.get(id);
  }

  private originalExecutionPort(row: RuntimeSessionRecord): {
    sandbox: Sandbox; search: OriginalCheckoutSearch; restore: () => RestoreOperation;
  } {
    const box = this.originalBox(row);
    const reservation = row.originalCheckout?.reservationId;
    if (!reservation) throw new Error("Original reservation unavailable");
    const deny = async () => { throw new Error("Original checkout requires a bound operation"); };
    const dispatch = (input: string[] | OriginalSearch | RestoreCommand, options: Parameters<Sandbox["execIfRunning"]>[1]) => {
      const { lease } = row;
      const transport = this.workspaceRuntimes.get(workspaceLeaseKey(lease))?.transport;
      if (!transport) return deny();
      // Toolbox delivery can finish before the physical RPC. Register it
      // synchronously and never treat a missing reply as a confirmed exit.
      const confirm = async () => {
        const current = await this.getExecutionSession(lease.owner);
        if (!current || !this.matchesLease(current.lease, lease) ||
            current.originalCheckout?.activeTask !== transport.taskId ||
            current.originalCheckout.reservationId !== reservation || transport.signal.aborted ||
            lease.expiresAt <= Date.now()) throw new Error("Original dispatch unavailable");
        if (current.originalCheckout.sequence !== transport.sequence)
          throw new Error("Original operation changed");
        if (transport.restore) {
          this.originalBox(current);
          if (current.originalCheckout.restoreSequence !== transport.sequence ||
              current.originalCheckout.setup !== "complete") throw new Error("Original restoration revoked");
        }
      };
      const operation = confirm().then(() => {
        if (transport.signal.aborted) return deny();
        const restore = !Array.isArray(input) && input.action === "restore";
        if (restore && !transport.restore) return deny();
        return box.execOriginal(lease.leaseId, reservation, transport.taskId, transport.sequence,
          ++transport.commands, input, options, restore ? confirm : undefined, transport.restoreDeadline);
      });
      transport.pending.push(operation);
      return operation;
    };
    return {
      sandbox: { exec: deny, readFile: deny, writeFile: deny, destroy: deny, execIfRunning: dispatch },
      search: input => dispatch(input, { borrowedLease: true }),
      restore: () => {
        const transport = this.workspaceRuntimes.get(workspaceLeaseKey(row.lease))?.transport;
        const claim = transport?.restore;
        if (!claim) throw new Error("Original restoration unavailable");
        return restoreOperation(claim.evidence, claim.patch, (input, options) => {
          if (this.workspaceRuntimes.get(workspaceLeaseKey(row.lease))?.transport !== transport)
            throw new Error("Original restoration changed");
          return dispatch(input, options);
        });
      },
    };
  }

  // A live producer owns the entire plugin, including gaps between commands.
  // A recreated actor can proceed only from the exact sealed physical receipt.
  private readonly originalProducers = new Set<string>();
  private readonly originalDeliveries = new Set<string>();

  private async reconcileOriginal(row: RuntimeSessionRecord) {
    const current = row.originalCheckout;
    if (!current?.activeTask) return row;
    const { activeTask, publishing, ...owner } = current;
    const key = this.getExecutionSessionKey(row.lease.owner);
    if (!owner.reservationId || this.originalProducers.has(key))
      throw new Error("Original operation pending");
    // Dispatch requires a durable transition out of publication. If its
    // producer disappeared first, no command was authorized for this slot.
    const box = this.originalBox(row);
    if (publishing)
      await box.settleOriginal(row.lease.leaseId, owner.reservationId, activeTask, owner.sequence, 0, false);
    const outcome = await box.reconcileOriginal(row.lease.leaseId,
      owner.reservationId, activeTask, owner.sequence);
    if (outcome !== "success" && outcome !== "failure") {
      await this.markSandboxCleanupInProgress([[key, row]]);
      await this.scheduleExecutionSessionAlarm();
      // A sealed post-apply failure can settle even though its checkout can
      // never be returned to a borrower. Preserve any earlier terminal event.
      if (outcome === "quarantined") {
        await this.#resolveExecution(row, "failure");
        return null;
      }
      throw new Error("Original operation quarantined");
    }
    if (owner.setup === "cloning" || owner.setup === "branching") {
      if (publishing) owner.setup = owner.setup === "cloning" ? "fresh" : "cloned";
      else owner.setup = outcome === "failure" ? "failed" : owner.setup === "cloning" ? "cloned" : "complete";
    }
    const settled = { ...row, originalCheckout: owner };
    await this.#resolveExecution(row, outcome, { [key]: settled });
    return settled;
  }

  // Called under the session lock with a physical receipt or confirmed stop.
  // An early timeout/cancellation already owns its terminal key, even if the
  // underlying plugin only now reached quiescence.
  async #resolveExecution(row: RuntimeSessionRecord, outcome: "success" | "failure",
    records?: Record<string, unknown>) {
    const pending = await this.ctx.storage.get<OriginalObligation>(ORIGINAL_FINISH_PREFIX + row.lease.owner);
    if (pending?.status !== "executing") {
      if (records) await this.ctx.storage.put(records);
      return;
    }
    const { sequence, ...event } = pending;
    if (row.originalCheckout?.activeTask !== event.taskId || row.originalCheckout.sequence !== sequence ||
        event.sessionId !== row.lease.owner || event.runId !== row.runId)
      throw new Error("Original task evidence mismatch");
    await this.#storeFinish({ ...event, status: outcome, retryAt: Date.now() }, records);
  }

  async #reserveOriginal(sessionId: string, input: TaskExecutionInput) {
    const key = this.getExecutionSessionKey(sessionId);
    const { taskId, lease } = input;
    const spent = originalTaskKey(sessionId, taskId);
    return this.underSessionLock(async () => {
      const stored = await this.getExecutionSession(sessionId);
      if (!stored || !this.matchesLease(stored.lease, lease) || lease.owner !== sessionId ||
          this.originalProducers.has(key)) return null;
      const row = await this.reconcileOriginal(stored);
      if (!row) return null;
      const owner = row.originalCheckout;
      if (owner?.state !== "ready" || !owner.reservationId || !input.borrowedLease ||
          !/^[A-Za-z0-9_.:-]{1,256}$/.test(taskId) || input.params.runId !== row.runId) return null;
      const box = this.originalBox(row);
      const pending = ORIGINAL_FINISH_PREFIX + sessionId;
      if (await this.ctx.storage.get(spent) || await this.ctx.storage.get(pending)) return null;
      const physical = await box.observeOriginal(lease.leaseId);
      if (physical.generation !== owner.reservationId || physical.root !== row.workspaceScope.root ||
          physical.leaseId !== lease.leaseId || lease.expiresAt <= Date.now()) throw new Error("Original checkout changed");
      const action = input.params.action;
      const repo = owner.scope.repository;
      if (!repo || owner.setup === "failed" || owner.setup === "cloning" || owner.setup === "branching")
        return null;
      const clone = action === "git_clone" && owner.setup === "fresh" &&
        input.params.url === "https://github.com/" + repo.owner + "/" + repo.name + ".git" &&
        input.params.startPoint === repo.authorizedCommitId;
      const branch = action === "git_branch_create" && owner.setup === "cloned" &&
        input.params.branch === "task/" + owner.scope.checkoutId &&
        input.params.startPoint === repo.authorizedCommitId;
      const operation = input.action;
      if (operation !== "git.execute" && operation !== "filesystem.execute") return null;
      const restore = operation === "git.execute" && action === "git_restore_progress" &&
        owner.setup === "complete" && owner.restoreSequence === undefined && !input.retryable &&
        (input.timeout ?? 30_000) <= 90_000
        ? await verifyOriginalRestore(input.params, owner.reservationId, owner.restoration) : null;
      if (restore && !sameWorkspaceScope(restore.workspaceScope, row.workspaceScope)) return null;
      const allowed = operation === "filesystem.execute"
        ? borrowedFilesystemRead(input.params, owner.scope.version === 2 && owner.setup === "complete")
        : typeof action === "string" && (
          ["git_status", "git_diff", "git_worktree_snapshot", "git_snapshot_diff", "git_snapshot_export",
            "git_patch_capture"].includes(action) || clone || branch || !!restore);
      if (!allowed) return null;
      const runtime = await this.ensureWorkspaceRuntime(lease, false);
      if (!this.matchesLease(runtime.lease, lease) || lease.expiresAt <= Date.now())
        throw new Error("Original runtime unavailable");
      const sequence = owner.sequence + 1;
      // Until the dispatch transition, actor loss proves zero commands. A
      // missing start acknowledgement requires both keys in original order.
      const finish: OriginalFinish = {
        sessionId, runId: row.runId, taskId, action: operation, retryable: input.retryable ?? false,
        status: "failure", repeatStart: true, retryAt: Date.now() + CLEANUP_RETRY_BASE_MS,
        delay: CLEANUP_RETRY_BASE_MS,
      };
      await this.#storeFinish(finish, {
        [key]: { ...row, originalCheckout: { ...owner, activeTask: taskId, sequence, publishing: "starting",
          // Spend the destination in the same transaction as the task and
          // signed start obligation. Failure, Stop and eviction never refund it.
          ...(restore ? { restoration: undefined, restoreSequence: sequence } : {}),
          setup: clone ? "cloning" : branch ? "branching" : owner.setup } },
        [spent]: true,
      });
      this.originalProducers.add(key);
      return { key, entry: runtime, sequence, box, generation: owner.reservationId, finish, restore };
    });
  }

  async #storeFinish(finish: OriginalObligation, records: Record<string, unknown> = {}) {
    await this.ctx.storage.transaction(async tx => {
      await tx.put({ ...records, [ORIGINAL_FINISH_PREFIX + finish.sessionId]: finish });
      const alarm = await tx.getAlarm();
      if (alarm === null || alarm > finish.retryAt) await tx.setAlarm(finish.retryAt);
    });
  }

  async #sendPending(finish: OriginalFinish) {
    if (this.originalDeliveries.has(finish.sessionId)) return;
    this.originalDeliveries.add(finish.sessionId);
    try {
      await this.#deliverFinish(finish);
    } finally {
      this.originalDeliveries.delete(finish.sessionId);
    }
  }

  #originalPublisher() {
    const brain = this.env.BRAIN;
    return createRuntimeEventClient({
      INTERNAL_RUNTIME_EVENT_SECRET: this.env.INTERNAL_RUNTIME_EVENT_SECRET,
      BRAIN: brain && { fetch: (url, init) => brain.fetch(url, { ...init, signal: AbortSignal.timeout(5_000) }) },
    });
  }

  async #deliverFinish(finish: OriginalFinish) {
    const pending = ORIGINAL_FINISH_PREFIX + finish.sessionId;
    const event = { session: { runId: finish.runId }, sessionId: finish.sessionId, request: finish };
    try {
      const publisher = this.#originalPublisher();
      if (finish.repeatStart)
        await publishTaskEvent(publisher, { ...event, eventType: "runtime.task.started" });
      await publishTaskEvent(publisher, { ...event, eventType: "runtime.task.finished", result: { status: finish.status } });
    } catch {
      console.warn("[runtime-event] Original task delivery pending");
      const delay = Math.min(finish.delay * 2, CLEANUP_RETRY_MAX_MS);
      await this.#storeFinish({ ...finish, retryAt: Date.now() + finish.delay, delay });
      return;
    }
    await this.ctx.storage.delete(pending);
  }

  async executeOriginalTask(sessionId: string, input: TaskExecutionInput): Promise<TaskExecutionResult | null> {
    this.assertProductPlane();
    if (!sessionId.startsWith("sess_oc_")) return null;
    const admission = await this.#reserveOriginal(sessionId, input);
    if (!admission) return null;
    const { key, entry, sequence, box, generation, finish, restore } = admission;
    if (restore) input = { ...input, params: { action: "git_restore_progress", runId: finish.runId } };
    const { taskId, lease } = input;
    const pending = ORIGINAL_FINISH_PREFIX + sessionId;
    let publication: Promise<void> | undefined;
    const remember = async (status: TaskExecutionResult["status"]) => {
      const terminal = { ...finish, status, repeatStart: false, retryAt: Date.now() + CLEANUP_RETRY_BASE_MS };
      await this.#storeFinish(terminal);
      publication = this.#sendPending(terminal);
      this.ctx.waitUntil(publication);
    };

    let settlement: Promise<void> | undefined;
    const launch = () => {
      let success = false;
      const delivery = entry.composed.executionPort.executeTask(lease.leaseId, input, {
        retainOriginal: (quiescence, signal) => {
          const transport = { taskId, sequence, signal, restore, pending: [] as Promise<unknown>[], commands: 0,
            restoreDeadline: restore ? Date.now() + (input.timeout ?? 30_000) : undefined };
          entry.transport = transport;
          settlement = quiescence.then(async () => {
            entry.transport = undefined;
            await Promise.allSettled(transport.pending);
            success = (await delivery).status === "success";
            // A lost seal reply is reconciled from durable state, never by resending.
            try {
              await box.settleOriginal(lease.leaseId, generation, taskId, sequence, transport.commands, success);
            } catch {
              // Only the mandatory physical readback below can resolve this RPC.
              // Keep the live owner through readback even on a missing reply.
            }
          }).finally(() => this.underSessionLock(async () => {
            this.originalProducers.delete(key);
            const row = await this.getExecutionSession(sessionId);
            if (!row || row.originalCheckout?.activeTask !== taskId ||
                row.originalCheckout.sequence !== sequence || !this.matchesLease(row.lease, lease))
              throw new Error("Original settlement unavailable");
            await this.reconcileOriginal(row);
            if (success) {
              const confirmed = await this.ctx.storage.get<OriginalObligation>(pending);
              if (confirmed?.taskId !== taskId || confirmed.status !== "success")
                throw new Error("Original success unconfirmed");
              publication = this.#sendPending(confirmed);
              this.ctx.waitUntil(publication);
            }
          }));
          this.ctx.waitUntil(settlement);
        },
      }).then(async result => {
        if (result.taskId !== taskId || result.leaseId !== lease.leaseId ||
            result.correlationId !== lease.correlationId) throw new Error("Original result mismatch");
        if (restore && (result.status === "cancelled" || result.status === "timeout")) {
          const fence = await box.revokeOriginalRestore(lease.leaseId, generation, taskId, sequence)
            .catch(() => "unknown");
          if (fence !== "revoked") result = unconfirmedOriginalOperation(input);
        }
        // Only physical reconciliation can commit success. Preserve early
        // delivery without overwriting an interruption already proven by stop.
        if (result.status !== "success") await this.underSessionLock(async () => {
          const current = await this.ctx.storage.get<OriginalObligation>(pending);
          if (current?.status !== "executing" || current.taskId !== taskId || current.sequence !== sequence)
            throw new Error("Original delivery superseded");
          await remember(result.status);
        });
        return result;
      });
      return { delivery };
    };

    let launched: ReturnType<typeof launch> | null;
    // Never hold the session lock over publication. The durable task and
    // live producer already exclude competing requests and reconciliation.
    try {
      await publishTaskEvent(this.#originalPublisher(), {
        eventType: "runtime.task.started", session: { runId: finish.runId }, sessionId, request: finish,
      });
      launched = await this.underSessionLock(async () => {
        const row = await this.getExecutionSession(sessionId);
        const owner = row?.originalCheckout;
        if (!row || !owner?.publishing || owner.activeTask !== taskId || owner.sequence !== sequence ||
            owner.reservationId !== generation || !this.matchesLease(row.lease, lease))
          throw new Error("Original publication ownership changed");
        this.originalBox(row);
        if (owner.publishing === "cancelled") {
          await remember("cancelled");
          this.originalProducers.delete(key);
          await this.reconcileOriginal(row);
          return null;
        }
        const { publishing: _publishing, ...dispatch } = owner;
        await this.#storeFinish({ ...finish, repeatStart: false, status: "executing", sequence }, {
          [key]: { ...row, originalCheckout: dispatch },
        });
        // Register with the adapter before unlocking, without awaiting its work.
        return launch();
      });
    } catch (error) {
      await this.underSessionLock(async () => {
        this.originalProducers.delete(key);
        const row = await this.getExecutionSession(sessionId);
        if (row?.originalCheckout?.activeTask === taskId && row.originalCheckout.sequence === sequence &&
            row.originalCheckout.publishing && this.matchesLease(row.lease, lease))
          await this.reconcileOriginal(row);
      });
      throw error;
    }
    if (!launched) {
      await publication;
      return { taskId, leaseId: lease.leaseId, correlationId: lease.correlationId,
        status: "cancelled", retryable: false };
    }
    const { delivery } = launched;
    try {
      const result = await delivery.finally(() => {
        if (!settlement) this.originalProducers.delete(key);
      });
      if (!settlement) throw new Error("Original operation settlement unavailable");
      if (result.status !== "timeout" && result.status !== "cancelled" &&
          result.error?.code !== "ORIGINAL_OPERATION_UNCONFIRMED") await settlement;
      await publication;
      if (result.status === "success") {
        // Release can revoke access while the signed finish is in flight.
        const current = await this.getExecutionSession(sessionId);
        if (current?.originalCheckout?.reservationId !== generation || !this.matchesLease(current.lease, lease))
          throw new Error("Original delivery revoked");
        this.originalBox(current);
      }
      return { ...result, retryable: false };
    } catch {
      return unconfirmedOriginalOperation(input);
    }
  }

  async originalCheckout(value: unknown, bearer: string) {
    this.assertProductPlane();
    const request = OriginalCheckoutRequestSchema.parse(value);
    if (request.action === "issue") throw new Error("Original session required");
    const key = this.getExecutionSessionKey(request.sessionId);
    const load = async () => {
      const row = await this.getExecutionSession(request.sessionId);
      const owner = row?.originalCheckout;
      if (!row || !owner || row.token !== bearer ||
          row.lease.owner !== request.sessionId || row.lease.leaseId !== request.leaseId ||
          row.lease.sandboxId !== request.sandboxId || row.lease.generation !== request.generation ||
          owner.scope.userId !== request.userId || owner.scope.brainSessionId !== request.brainSessionId ||
          owner.scope.checkoutId !== request.checkoutId ||
          owner.scope.repository.owner !== request.repository.owner ||
          owner.scope.repository.name !== request.repository.name ||
          owner.scope.repository.authorizedCommitId !== request.repository.authorizedCommitId ||
          !sameWorkspaceScope(row.workspaceScope, { ...request.workspaceScope, root: row.workspaceScope.root }))
        throw new Error("Original binding changed");
      const settled = await this.reconcileOriginal(row);
      if (!settled) throw new Error("Original checkout quarantined");
      return { row: settled, owner: settled.originalCheckout!, box: this.originalBox(settled) };
    };
    // Consume before the first RPC. A lost reply can only be reconciled by
    // inspecting the durable completion on this exact physical object.
    if (request.action === "start") {
      const box = await this.underSessionLock(async () => {
        const { row, owner, box } = await load();
        if (owner.state !== "issued") return null;
        await this.ctx.storage.put(key, { ...row, originalCheckout: { ...owner, state: "starting" } });
        return box;
      });
      if (!box) throw new Error("Original start already consumed");
      await box.startOriginal(request.leaseId);
    }
    return this.underSessionLock(async () => {
      const { row, owner, box } = await load();
      if (owner.state === "issued") throw new Error("Original checkout has not started");
      const observed = await box.observeOriginal(request.leaseId);
      if (observed.leaseId !== request.leaseId || observed.root !== row.workspaceScope.root ||
          (owner.state === "ready" && owner.reservationId !== observed.generation))
        throw new Error("Original reservation changed");
      const ready = OriginalCheckoutReadySchema.parse({
        ...owner.scope, setup: owner.setup, state: "ready", sessionId: request.sessionId, leaseId: observed.leaseId,
        sandboxId: row.lease.sandboxId, generation: row.lease.generation, reservationId: observed.generation,
      });
      if (owner.state === "starting") await this.ctx.storage.put(key, {
        ...row, originalCheckout: { ...owner, state: "ready", reservationId: ready.reservationId },
      });
      this.originalBox(row);
      return ready;
    });
  }

  #buildReviewBinding(row: RuntimeSessionRecord) {
    const { lease } = row;
    const binding = BuildReviewBindingSchema.parse(row.buildReview);
    const { intent, access } = binding;
    if (row.planAccess || row.originalCheckout || hasExecutionDomain(row) || row.nativeSandboxBinding ||
        row.nativeCheckoutIntent || lease.generation !== 0 || lease.mutationMode !== "serialized" ||
        lease.owner !== access.sessionId || lease.sandboxId !== access.sandboxId || lease.leaseId !== access.leaseId ||
        row.expiresAt !== lease.expiresAt || lease.expiresAt !== access.receipt.expiresAt ||
        !sameWorkspaceScope(lease.workspaceScope, intent.workspaceScope) ||
        !sameWorkspaceScope(row.workspaceScope, intent.workspaceScope) ||
        this.env.AGENT_RUNTIME.idFromName(intent.brainSessionId).toString() !== this.ctx.id.toString())
      throw new Error("Invalid Build review session");
    return binding;
  }

  async reviewGit(value: unknown, authorization: string | null) {
    const request = ReviewedGitRequestSchema.or(HostedReceiptLookupSchema).parse(value);
    const { sessionId, scope } = request;
    const original = async (tx: DurableObjectTransaction) => {
      const row = await tx.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(sessionId));
      if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) || row.cleanupInProgress ||
          row.originalCheckout || hasExecutionDomain(row) || row.lease.mutationMode !== "serialized" ||
          !row.token || authorization !== "Bearer " + row.token || row.lease.owner !== sessionId ||
          row.lease.leaseId !== request.leaseId || row.lease.generation !== request.generation ||
          row.lease.sandboxId !== request.sandboxId || row.runId !== scope.runId ||
          (Object.keys(scope) as (keyof typeof scope)[]).some(key =>
            row.workspaceScope[key] !== scope[key] || row.lease.workspaceScope[key] !== scope[key]) ||
          Math.min(row.expiresAt, row.lease.expiresAt) <= Date.now())
        throw new Error("Original execution session unavailable");
      resolveScopedWorkspaceRoot({ workspaceScope: row.workspaceScope }, row.runId);
      return row;
    };
    const resolved = await this.ctx.storage.transaction(async tx => {
      const session = await original(tx);
      if (!("intent" in request) && session.buildReview === undefined)
        return { kind: "lookup" as const, result: await lookupHostedReceipt(tx, request) };
      return { kind: "session" as const, session };
    });
    if (resolved.kind === "lookup") return resolved.result;
    const { session } = resolved;
    const { lease, buildReview } = session;
    const binding = buildReview === undefined ? undefined : this.#buildReviewBinding(session);
    const verify = async (tx: DurableObjectTransaction) => {
      const row = await original(tx);
      if (!sameSandboxExecutionLease(row.lease, lease) ||
          JSON.stringify(row.buildReview) !== JSON.stringify(buildReview))
        throw new Error("Original lease changed");
      if (binding) {
        if (row.recoveryExhausted || isEmergencyModeActive(this.env)) throw new Error("Build review unavailable");
        this.#buildReviewBinding(row);
      }
      return Math.min(row.expiresAt, row.lease.expiresAt);
    };
    const onBuild = async (bound: BuildReviewBinding, signal?: AbortSignal) => {
      this.assertProductPlane();
      const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
      if (!secret) throw new Error("Build review unavailable");
      const confirm = async () => {
        signal?.throwIfAborted();
        await this.ctx.storage.transaction(verify);
        signal?.throwIfAborted();
      };
      await confirm();
      const result = await this.env.Sandbox.getByName(lease.sandboxId).reviewBuildGit(secret, bound, request, confirm);
      await confirm();
      return result;
    };
    if (!("intent" in request)) {
      if (!binding) throw new Error("Build receipt binding unavailable");
      return onBuild(binding);
    }
    const runtime = await this.ensureWorkspaceRuntime(lease, false, binding?.access.accessId);
    if (!sameSandboxExecutionLease(runtime.lease, lease)) throw new Error("Original checkout unavailable");
    const tip = binding ? undefined : this.ctx.storage.kv.get<BuildTip>(buildTipKey(sessionId));
    const reservation = async () => {
      if (!tip) return;
      const current = await this.#buildReservation(sessionId, lease, session.token, session.expiresAt);
      if (current.proof !== tip.proof || tip.branch !== "task/" + request.checkoutId)
        throw new Error("Build review reservation changed");
      return current.generation;
    };
    if (request.action.kind === "prepare") await reservation();
    const execute = (signal?: AbortSignal) => binding ? onBuild(binding, signal) :
      reviewedCommit(this.ctx.storage, startDispatch => {
        const deny = async () => { throw new Error("Reviewed Git only"); };
        const sandbox: Sandbox = startDispatch ? {
          exec: deny, readFile: deny, writeFile: deny, destroy: deny,
          execIfRunning: async (argv, options) => {
            const generation = await reservation();
            await this.ctx.storage.transaction(verify);
            startDispatch();
            if (generation) return this.env.Sandbox.getByName(lease.sandboxId)
              .execIfRunning(argv, options, undefined, { sandboxId: lease.sandboxId, generation });
            return runtime.sandbox.execIfRunning(argv, options);
          },
        } : runtime.sandbox;
        return new SandboxGitCommandExecutor(sandbox,
          { runId: scope.runId, callId: request.toolCallId, borrowedLease: true }, "git.commit");
      }, request, verify, signal, undefined, tip);
    if (request.action.kind === "receipt" || request.action.kind === "cancel") return execute();
    let originalOperation: ReturnType<typeof execute> | undefined;
    const outcome = await runtime.composed.executionPort.executeTask(lease.leaseId, {
      taskId: request.toolCallId, lease, action: "git_commit", borrowedLease: true,
      params: { runId: scope.runId, action: "git_commit" },
    }, {
      reviewedCommit: async signal => {
        originalOperation = execute(signal);
        await originalOperation;
      },
    });
    // A task timeout only ends adapter delivery. A claimed publication may
    // already have advanced the ref. Retain the original through receipt I/O.
    if (!originalOperation || (request.action.kind === "prepare" && outcome.status !== "success"))
      throw new Error("Commit operation unconfirmed");
    return originalOperation;
  }

  /** No runtime composition, lease acquisition or commands on this read path. */
  async observeBuildReservation(sessionId: string, lease: SandboxExecutionLease,
    token: string, expiresAt: number, prepared?: PreparedEnvironment): Promise<string> {
    return (await this.#buildReservation(sessionId, lease, token, expiresAt, prepared)).proof;
  }

  async restoreWorkspace(sessionId: string, lease: SandboxExecutionLease, token: string,
    expiresAt: number, expected: string, params: unknown) {
    this.assertProductPlane();
    const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
    if (!secret || isEmergencyModeActive(this.env)) throw new Error("Workspace restore unavailable");
    const input = await WorkspaceRestoreSchema.parseAsync(params);
    const { proof, generation, assertOwner } = await this.#buildReservation(sessionId, lease, token, expiresAt, input.prepared);
    if (proof !== expected || !sameWorkspaceScope(input.workspaceScope, lease.workspaceScope))
      throw new Error("Workspace restore binding changed");
    await assertOwner();
    await this.env.Sandbox.getByName(lease.sandboxId).restoreWorkspace(secret, lease.sandboxId,
      generation, proof, lease.workspaceScope.runId, input.restoration, input.patch,
      Math.min(lease.expiresAt, expiresAt), assertOwner, input.prepared, input.inspectOnly);
    await assertOwner();
    return input.restoration.snapshot.terminalTreeSha;
  }

  async stopWorkspaceRestore(sessionId: string, lease: SandboxExecutionLease, token: string,
    expiresAt: number, proof: string) {
    this.assertProductPlane();
    if (!/^[a-f0-9]{64}$/.test(proof)) throw new Error("Invalid restore proof");
    const row = await this.getExecutionSession(sessionId);
    if (!row || row.token !== token || row.expiresAt !== expiresAt || !sameSandboxExecutionLease(row.lease, lease))
      throw new Error("Workspace restore session changed");
    const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
    if (!secret) throw new Error("Workspace restore Stop unavailable");
    await this.env.Sandbox.getByName(lease.sandboxId).stopWorkspaceRestore(secret, proof);
  }

  async #buildReservation(sessionId: string, lease: SandboxExecutionLease, token: string, expiresAt: number,
    prepared?: PreparedEnvironment) {
    this.assertProductPlane();
    const scope = lease.workspaceScope;
    const unavailable = () => new Error("Build reservation unavailable");
    const assertOwner = async () => {
      const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(sessionId));
      if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) ||
          row.cleanupInProgress || row.recoveryExhausted || row.originalCheckout || row.planAccess ||
          hasExecutionDomain(row) || row.nativeSandboxBinding || row.nativeCheckoutIntent ||
          row.nativeWorkspace || row.nativeCommand || row.nativeCheckout ||
          !token || token !== row.token || expiresAt !== row.expiresAt || !(expiresAt > Date.now()) ||
          !(lease.expiresAt > Date.now()) || lease.owner !== sessionId || lease.mutationMode !== "serialized" ||
          row.runId !== scope.runId || !sameWorkspaceScope(row.workspaceScope, scope) ||
          !sameSandboxExecutionLease(row.lease, lease)) throw unavailable();
    };
    if (![sessionId, lease.leaseId, lease.correlationId, scope.runId, scope.workspaceId,
          scope.threadId, scope.turnId, scope.runAttemptId, scope.root].every(value => typeof value === "string" && value.trim()) ||
        !Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(lease.expiresAt)) throw unavailable();
    if (!Number.isSafeInteger(lease.generation) || lease.generation < 0 ||
        lease.sandboxId !== await createSandboxId(scope.workspaceId, scope.runAttemptId, lease.generation))
      throw unavailable();
    await assertOwner();
    const box = this.env.Sandbox.getByName(lease.sandboxId);
    const generation = await box.observeBuildReservation(lease.sandboxId, prepared);
    if (!generation) throw unavailable();
    // Keep the physical nonce private and prevent transfer across credentials or attempts.
    const bytes = new TextEncoder().encode(JSON.stringify([prepared ? ["prepared-build-v1", prepared] : "build-v1", generation, sessionId, token, expiresAt,
      lease.leaseId, lease.sandboxId, lease.generation, lease.correlationId, lease.expiresAt,
      scope.runId, scope.workspaceId, scope.threadId, scope.turnId, scope.runAttemptId, scope.root]));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    if (generation !== await box.observeBuildReservation(lease.sandboxId, prepared)) throw unavailable();
    await assertOwner();
    const proof = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return { proof, generation, assertOwner };
  }

  async executeTask(
    sessionId: string,
    input: TaskExecutionInput,
    hooks?: TaskExecutionHooks,
    buildObservation?: { proof: string; token: string; expiresAt: number },
  ): Promise<TaskExecutionResult> {
    this.assertProductPlane();
    if (!input.lease) {
      return {
        taskId: input.taskId,
        leaseId: "",
        correlationId: "",
        status: "failure",
        retryable: false,
        error: {
          code: "LEASE_REQUIRED",
          message: "A scoped sandbox execution lease is required",
        },
      };
    }
    const key = this.getExecutionSessionKey(sessionId);
    const before = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
    if (before && !isQualificationRecord(before) && !isRetiredExecutionSession(before) && before.originalCheckout) {
      throw new Error("Original checkout requires audited admission");
    }
    let qualifiedRow: string | undefined;
    if (before && !isQualificationRecord(before) && !isRetiredExecutionSession(before) &&
      before.executionDomain?.domain === "legioncode_native" && !input.borrowedLease && this.matchesLease(before.lease, input.lease)) {
      // The original Sandbox observation calls back into this actor. Verify it
      // before taking the storage lock, then compare the exact row under lock.
      try {
        await this.getNativeCheckoutReadyEvidence(sessionId, input.lease);
        qualifiedRow = JSON.stringify(before);
      } catch { /* A missing current proof leaves this lease unavailable. */ }
    }
    const execution = await this.ctx.blockConcurrencyWhile(async () => {
      const persisted = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (
        !persisted ||
        isQualificationRecord(persisted) ||
        isRetiredExecutionSession(persisted) ||
        persisted.originalCheckout ||
        persisted.cleanupInProgress ||
        hasUnsettledNativeCommand(persisted) ||
        persisted.nativeCommand?.binding.taskId === input.taskId ||
        persisted.lease.owner !== sessionId ||
        !this.matchesLease(persisted.lease, input.lease)
      ) {
        return null;
      }
      const nativeDomain = hasExecutionDomain(persisted);
      if (nativeDomain && qualifiedRow !== JSON.stringify(persisted)) return null;
      if (persisted.executionDomain?.domain === "legioncode_native" && await this.hasNativeSnapshotWriter(input.lease.sandboxId))
        return null;
      const runtime = await this.ensureWorkspaceRuntime(input.lease, !input.borrowedLease);
      return { runtime, nativeDomain };
    });
    if (!execution) {
      return {
        taskId: input.taskId,
        leaseId: input.lease.leaseId,
        correlationId: input.lease.correlationId,
        status: "sandbox_unavailable",
        retryable: true,
        error: {
          code: "SANDBOX_CLEANUP_IN_PROGRESS",
          message: "The persisted sandbox lease is unavailable for execution",
        },
      };
    }
    if (buildObservation) {
      // The legacy runtime cache is keyed only by workspace and attempt.
      if (!input.borrowedLease || input.action !== "git.execute" || input.params.action !== "git_status" ||
          !sameSandboxExecutionLease(execution.runtime.lease, input.lease) ||
          buildObservation.proof !== await this.observeBuildReservation(sessionId, input.lease,
            buildObservation.token, buildObservation.expiresAt))
        throw new Error("Build status reservation changed");
    }
    const { runtime, nativeDomain } = execution;
    const commandKey = `${input.lease.leaseId}:${input.taskId}`;
    if (nativeDomain && !input.borrowedLease && this.nativeCommands.has(commandKey)) {
      throw new Error("Native command execution already has an owner");
    }
    const nativeCommands = nativeDomain && !input.borrowedLease ? new OwnedNativeCommandSession({
      state: this.ctx, sessionId, lease: input.lease, taskId: input.taskId,
      sandbox: runtime.sandbox as unknown as OwnedNativeSandboxPort,
      artifacts: runtime.composed.artifactPort,
    }) : undefined;
    if (nativeCommands) this.nativeCommands.set(commandKey, nativeCommands);
    const expectedNativeScope = nativeCommands ? nativeCommandScope(sessionId, input.lease, input.taskId) : undefined;
    // Only the original serialized dev workspace grants file operations.
    // Never infer a grant from the tool payload or retry a marked checkout here.
    const lease = input.lease;
    const originalWorkspace = async () => {
      const current = await this.getExecutionSession(sessionId);
      if (!current || hasExecutionDomain(current) || current.cleanupInProgress ||
          current.expiresAt <= Date.now() || lease.expiresAt <= Date.now() ||
          current.lease.owner !== sessionId || !sameSandboxExecutionLease(current.lease, lease))
        throw new Error("Original Cloud workspace unavailable");
      return { box: this.env.Sandbox.getByName(lease.sandboxId), planAccess: current.planAccess };
    };
    const cloudFiles: TaskExecutionInput["cloudFiles"] = this.env.ENVIRONMENT === "development" &&
      !nativeDomain && !input.borrowedLease && lease.mutationMode === "serialized" &&
      sameSandboxExecutionLease(runtime.lease, lease)
      ? async request => {
          const { box, planAccess } = await originalWorkspace();
          return box.checkoutFile(lease.sandboxId, lease.workspaceScope.root, request, planAccess);
        }
      : undefined;
    const workspaceCheck: TaskExecutionInput["workspaceCheck"] = cloudFiles && developmentWorkspace(this.env) &&
      input.action === "bash.execute" && !lease.executionDomainDigest
      ? async (command, cwd, signal) => {
          const { box: original, planAccess } = await originalWorkspace();
          if (planAccess) throw new Error("Private Plan checkout");
          signal.throwIfAborted();
          const deadline = Math.min(lease.expiresAt, Date.now() + Math.min(input.timeout ?? 30000, 110000));
          const name = "check-" + crypto.randomUUID();
          const runner = this.env.Sandbox.getByName(name);
          const stop = () => { this.ctx.waitUntil(this.env.Sandbox.getByName(name).destroy()); };
          signal.addEventListener("abort", stop, { once: true });
          let phase = "copy";
          try {
            await original.copyForCheck(lease.sandboxId, lease.workspaceScope.root, name, deadline);
            await originalWorkspace();
            signal.throwIfAborted();
            phase = "execute";
            const result = await runner.executeCheck(command, cwd, deadline);
            phase = "confirm";
            await originalWorkspace();
            signal.throwIfAborted();
            return result;
          } catch (error) {
            // The toolbox intentionally withholds transport errors from the model.
            // Keep diagnostics independent of the command, paths and RPC payload.
            const cause = signal.aborted ? "cancelled" : Date.now() >= deadline ? "timeout" : "failed";
            console.warn(`[workspace-check] phase=${phase} status=${cause}`);
            throw error;
          } finally {
            signal.removeEventListener("abort", stop);
            await this.env.Sandbox.getByName(name).destroy();
          }
        } : undefined;
    const result = await runtime.composed.executionPort.executeTask(
      input.lease.leaseId,
      { ...input, nativeCommands, cloudFiles, workspaceCheck },
      hooks,
    );
    if (nativeCommands) {
      if (result.status === "cancelled" || result.status === "timeout") await nativeCommands.stop();
      await nativeCommands.drainOriginalOperations();
    }
    // Prefer the immutable exact-task result captured before the queue tail
    // released. A later task's current session slot cannot revise this proof.
    const nativeCommandClosure = nativeCommands && expectedNativeScope
      ? parseNativeCommandClosure(result.nativeCommandClosure ?? await nativeCommands.closureEvidence(), expectedNativeScope) ?? undefined
      : undefined;
    if (nativeCommands && (!await nativeCommands.awaitClosure() || nativeCommandClosure?.state !== "settled")) {
      await this.ctx.blockConcurrencyWhile(async () => {
        const key = this.getExecutionSessionKey(sessionId);
        const session = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
        if (session && !isQualificationRecord(session) && !isRetiredExecutionSession(session) && this.matchesLease(session.lease, input.lease)) {
          await this.markSandboxCleanupInProgress([[key, session]]);
          await this.persistSandboxCleanupRetry([[key, session]], Date.now(), "ORIGINAL_COMMAND_CLOSURE_UNKNOWN");
          await this.scheduleExecutionSessionAlarm();
        }
      });
      return { taskId: input.taskId, leaseId: input.lease.leaseId, correlationId: input.lease.correlationId,
        status: "sandbox_unavailable", retryable: false,
        ...(nativeCommandClosure ? { nativeCommandClosure } : {}),
        error: { code: "NATIVE_COMMAND_CLOSURE_UNKNOWN", message: "The original command remains owned; recovery must reconcile it without rerunning." } };
    }
    if (nativeCommands) this.nativeCommands.delete(commandKey);
    if (result.status === "sandbox_unavailable" && !input.borrowedLease) {
      await this.releaseLease(input.lease.leaseId);
    }
    if (buildObservation && result.status === "success") {
      if (!result.output || result.error || result.taskId !== input.taskId ||
          result.leaseId !== lease.leaseId || result.correlationId !== lease.correlationId ||
          buildObservation.proof !== await this.observeBuildReservation(sessionId, lease,
            buildObservation.token, buildObservation.expiresAt))
        throw new Error("Build observation changed");
      return { ...result, output: observeBuildTip(this.ctx.storage, sessionId, buildObservation.proof,
        lease.workspaceScope.root, input.params.baseCommitSha, result.output) };
    }
    return { ...result, ...(nativeCommandClosure ? { nativeCommandClosure } : {}) };
  }

  async getNativeCommandClosure(sessionId: string, lease: SandboxExecutionLease, taskId: string) {
    this.assertProductPlane();
    const session = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(sessionId));
    if (!session || isQualificationRecord(session) || isRetiredExecutionSession(session) || !this.matchesLease(session.lease, lease) || (await validExecutionDomain(session))?.domain !== "legioncode_native") return undefined;
    await resolveNativeSandbox(this.env.NativeSandbox, lease, session.nativeSandboxBinding);
    const runtime = this.workspaceRuntimes.get(workspaceLeaseKey(lease));
    const captured = await runtime?.composed.executionPort.getNativeCommandClosure?.(sessionId, lease, taskId);
    if (captured) return captured;
    return nativeClosureEvidence(sessionId, lease, taskId, session);
  }

  async cancelTask(leaseId: string, taskId: string): Promise<boolean> {
    this.assertProductPlane();
    const nativeCommands = this.nativeCommands.get(`${leaseId}:${taskId}`);
    if (nativeCommands && !await nativeCommands.stop()) return false;
    const owned = (await this.listExecutionSessions()).filter(
      ([, session]) => session.lease.leaseId === leaseId,
    );
    const original = owned.find(([, row]) => row.originalCheckout?.activeTask === taskId);
    // A delayed Stop must not reach the generic adapter after a different
    // original task has acquired the slot.
    if (!original && owned.some(([, row]) => row.originalCheckout)) return false;
    const checkout = original?.[1].originalCheckout;
    if (original && checkout && (checkout.publishing || checkout.restoreSequence === checkout.sequence)) {
      const [key, previous] = original;
      const restoring = checkout.restoreSequence === checkout.sequence;
      const stopped = await this.underSessionLock(async () => {
        const row = await this.getExecutionSession(previous.lease.owner);
        const owner = row?.originalCheckout;
        if (!row || !owner?.reservationId || owner.reservationId !== checkout.reservationId ||
            owner.activeTask !== taskId || owner.sequence !== checkout.sequence ||
            owner.restoreSequence !== checkout.restoreSequence || !this.matchesLease(row.lease, previous.lease)) return false;
        const pending = ORIGINAL_FINISH_PREFIX + row.lease.owner;
        const finish = await this.ctx.storage.get<OriginalObligation>(pending);
        if (!finish || finish.taskId !== taskId || finish.sessionId !== row.lease.owner) return false;
        if (owner.publishing) {
          if (!finish.repeatStart || !this.originalProducers.has(key)) return false;
        } else if (!restoring || finish.status !== "executing" || finish.sequence !== owner.sequence) {
          return false;
        }
        if (restoring) {
          const fence = await this.originalBox(row)
            .revokeOriginalRestore(leaseId, owner.reservationId, taskId, owner.sequence)
            .catch(() => "unknown");
          if (fence !== "revoked") return false;
        }
        if (owner.publishing) {
          await this.ctx.storage.put({
            [key]: { ...row, originalCheckout: { ...owner, publishing: "cancelled" } },
            [pending]: { ...finish, status: "cancelled" },
          });
        } else {
          const runtime = this.workspaceRuntimes.get(workspaceLeaseKey(row.lease));
          if (!runtime || !this.matchesLease(runtime.lease, row.lease) ||
              runtime.transport?.taskId !== taskId || runtime.transport.sequence !== owner.sequence) return false;
          // Delivery observes the same durable fence. Quiescence may still
          // depend on a callback into this actor, so never wait here.
          this.ctx.waitUntil(runtime.composed.executionPort.cancelTask(leaseId, taskId));
        }
        return true;
      });
      if (stopped || restoring) return stopped;
    }
    for (const [, session] of owned) {
      if (hasExecutionDomain(session)) {
        const domain = await validExecutionDomain(session);
        if (!domain) return false;
      }
    }
    for (const [workspaceKey, runtime] of this.workspaceRuntimes) {
      if (
        runtime.lease.leaseId === leaseId &&
        runtime.lease.executionDomainDigest !== undefined &&
        !owned.some(([, session]) =>
          this.matchesLease(session.lease, runtime.lease),
        )
      )
        return false;
      const cancelled = await runtime.composed.executionPort.cancelTask(
        leaseId,
        taskId,
      );
      if (cancelled) {
        return true;
      }
      if (workspaceKey.includes(leaseId)) {
        return false;
      }
    }
    return false;
  }

  async releaseLease(leaseId: string): Promise<void> {
    this.assertProductPlane();
    await this.underSessionLock(() =>
      this.releaseLeaseInLock(leaseId),
    );
  }

  private async releaseLeaseInLock(leaseId: string): Promise<void> {
    const records = await this.listExecutionSessions();
    const owned = records.filter(
      ([, session]) => session.lease.leaseId === leaseId,
    );
    if (owned.length === 0) throw new Error("ORIGINAL_EXECUTION_SESSION_UNAVAILABLE");
    // Revoke bearer/capability before any awaited drain. Existing operations
    // may finish their original proof, but no fresh creator can use this row.
    await this.markSandboxCleanupInProgress(owned);
    if (owned.some(([, session]) => hasUnsettledNativeCommand(session))) {
      await this.scheduleExecutionSessionAlarm();
      throw new Error("Native command closure must settle before lease release");
    }

    const now = Date.now();
    const ownedIds = new Set(owned.map(([key]) => key));
    const sandboxIds = new Set(
      owned.map(([, session]) => session.lease.sandboxId),
    );
    for (const sandboxId of sandboxIds) {
      const group = records.filter(
        ([, session]) => session.lease.sandboxId === sandboxId,
      );
      if (group.some(([, session]) => hasExecutionDomain(session) && (session.executionDomain?.domain !== "legioncode_native" || !this.hasPositiveNativeClosure(session)))) {
        await this.markSandboxCleanupInProgress(group);
        await this.persistSandboxCleanupRetry(group, now);
        await this.scheduleExecutionSessionAlarm();
        throw new Error("MARKED_EXECUTION_CLEANUP_UNAVAILABLE");
      }
      const hasOtherLiveReference = group.some(
        ([key, session]) =>
          !ownedIds.has(key) &&
          (hasUnsettledNativeCommand(session) ||
            (!session.cleanupInProgress && session.lease.expiresAt > now)),
      );

      if (hasOtherLiveReference) {
        await this.releaseLoadedLease(leaseId);
        continue;
      }

      await this.markSandboxCleanupInProgress(group);
      try {
        if (!group.some(([, session]) => session.originalCheckout?.activeTask))
          await this.releaseLoadedLease(leaseId);
      } catch {
        await this.persistSandboxCleanupRetry(group, now);
        await this.scheduleExecutionSessionAlarm();
        throw new Error(
          "Sandbox lease release failed; cleanup will be retried",
        );
      }

      const cleaned = await this.cleanupSandbox(sandboxId, group, now);
      if (!cleaned) {
        await this.scheduleExecutionSessionAlarm();
        throw new Error("Sandbox cleanup failed; cleanup will be retried");
      }
    }
    await this.scheduleExecutionSessionAlarm();
  }

  async deleteExecutionSession(
    sessionId: string,
    expectedLease: SandboxExecutionLease,
  ): Promise<void> {
    this.assertProductPlane();
    await this.underSessionLock(async () => {
      const key = this.getExecutionSessionKey(sessionId);
      const existing = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!existing || isQualificationRecord(existing) || isRetiredExecutionSession(existing) || !this.matchesLease(existing.lease, expectedLease)) {
        return;
      }

      await this.releaseLeaseInLock(expectedLease.leaseId);

      const current = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!current || isQualificationRecord(current) || isRetiredExecutionSession(current) || !this.matchesLease(current.lease, expectedLease)) {
        return;
      }
      if (current.cleanupInProgress) {
        throw new Error("Sandbox cleanup is pending for this session");
      }
      await this.retireExecutionSessionRecord(sessionId, current);
      await this.scheduleExecutionSessionAlarm();
    });
  }

  private matchesLease(actual: SandboxExecutionLease, expected: SandboxExecutionLease): boolean {
    return sameSandboxExecutionLease(actual, expected);
  }

  private async releaseLoadedLease(leaseId: string): Promise<void> {
    for (const [workspaceKey, runtime] of this.workspaceRuntimes) {
      let closingOriginal: SandboxExecutionLease | undefined;
      if (runtime.lease.sandboxId.startsWith("oc-")) {
        if (runtime.lease.leaseId !== leaseId) continue;
        const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(
          this.getExecutionSessionKey(runtime.lease.owner),
        );
        if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) ||
            !row.cleanupInProgress || row.token || !row.originalCheckout || row.originalCheckout.activeTask ||
            !this.matchesLease(row.lease, runtime.lease)) throw new Error("Original release unavailable");
        closingOriginal = row.lease;
      }
      const release = await runtime.composed.executionPort.releaseLease(
        leaseId,
        {
          destroySandbox: false,
          closingOriginal,
        },
      );
      if (release.sandboxReleased) {
        this.workspaceRuntimes.delete(workspaceKey);
      }
      if (release.released) return;
    }
  }

  getManifest() {
    this.assertProductPlane();
    return Array.from(this.createPluginRegistry().values()).flatMap(
      (plugin) => plugin.tools,
    );
  }

  // Session rows and Plan claims are separate durable owners. Check both directions
  // under the same session lock, including retired bindings and spent attempts.
  async #assertPlanUnbound(lease: SandboxExecutionLease) {
    const bindings = await this.ctx.storage.list<PhysicalExecutionSessionRecord>({ prefix: EXECUTION_SESSION_KEY_PREFIX });
    const attempt = workspaceLeaseKey(lease);
    for (const [key, row] of bindings) {
      if (isQualificationRecord(row) || key === this.getExecutionSessionKey(lease.owner) ||
          row.lease.owner === lease.owner || workspaceLeaseKey(row.lease) === attempt ||
          workspaceLeaseKey(row) === attempt)
        throw new Error("Plan attempt already bound");
    }
  }

  #assertPlanLaunch() {
    if (isEmergencyModeActive(this.env)) throw new Error("Plan launch suspended");
  }

  async savedPlan(secret: string, raw: SavedPlanRequest, sessionId = "", token = "") {
    this.assertProductPlane();
    const request = SavedPlanRequestSchema.parse(raw);
    const { intent } = request;
    const { workspaceScope, brainSessionId, checkoutId } = intent;
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() ||
        this.env.AGENT_RUNTIME.idFromName(brainSessionId).toString() !== this.ctx.id.toString())
      throw new Error("Private Plan authority unavailable");
    const { requestId, restoration } = await validateSavedPlan(request);
    const { workspaceId, runAttemptId, runId } = workspaceScope;
    const sandboxId = await createSandboxId(workspaceId, runAttemptId);
    const box = this.env.Sandbox.getByName(sandboxId);
    const key = "checkout:plan:" + sandboxId;
    const read = () => this.ctx.storage.get<PlanClaim>(key);
    const custody = crypto.randomUUID();
    const createdAt = Date.now();
    const draft = await createSandboxLease({ owner: sessionId, workspaceScope, now: createdAt,
      correlationId: "secure-api:" + sessionId });
    const { expiresAt } = draft;
    const claim = await this.underSessionLock(async () => {
      const prior = await read();
      if (prior && prior.requestId !== requestId) throw new Error("Plan identity changed");
      if (request.action === "lookup") {
        if (!prior) return { absent: true, requestId };
        if (prior.state === "verified") {
          if (!token) return { requiresLaunch: true };
          this.#assertPlanLaunch();
          return { verified: prior };
        }
        if (prior.state !== "published") throw new Error("No published Plan");
        const row = await this.getExecutionSession(prior.receipt.sessionId);
        if (!row?.planAccess || row.lease.expiresAt <= Date.now() ||
            !sameWorkspaceScope(row.workspaceScope, workspaceScope)) throw new Error("Plan receipt expired");
        await this.ctx.storage.transaction(tx => this.#ensurePlanAlarm(tx, row.lease.expiresAt));
        return prior.receipt;
      }
      if (request.action === "stop") {
        if (prior) await this.#closePlan(sandboxId, prior);
        else {
          await this.#assertPlanUnbound(draft);
          await this.ctx.storage.put(key, { requestId, custody, state: "stopped" } satisfies PlanClaim);
          await this.ctx.storage.sync();
        }
        return null;
      }
      if (prior || !token || !/^sess_[0-9]+_[a-f0-9]{16}$/.test(sessionId))
        throw new Error("Plan attempt already used");
      await this.#assertPlanUnbound(draft);
      this.#assertPlanLaunch();
      // Neither credentials nor patch bytes belong in the durable claim.
      const preparing = { requestId, custody, state: "preparing" } satisfies PlanClaim;
      await this.ctx.storage.put(key, preparing);
      await this.ctx.storage.sync();
      try {
        const admission = await box.claimPlan(secret, sandboxId, custody, checkoutId, expiresAt, {
          requestId, preparation: intent.snapshot.byteLength === 0 ? "verify" : "apply",
        });
        if (admission !== "claimed") throw new Error("Plan admission unconfirmed");
      } catch (error) {
        await this.#closePlan(sandboxId, preparing);
        throw error;
      }
      return undefined;
    });
    if (claim !== undefined) {
      if (claim && "verified" in claim && claim.verified)
        return this.#publishPlan(intent, claim.verified, token, true);
      return claim;
    }
    if (request.action !== "acquire") throw new Error("Plan acquisition required");
    let verified: VerifiedPlan;
    try {
      const publisher = this.#originalPublisher();
      await publisher.confirmPlan(runId, requestId);
      const { generation, root } = await box.startOriginal(custody);
      const confirm = async () => {
        const current = await read();
        if (current?.state !== "preparing" || current.custody !== custody || current.requestId !== requestId ||
            current.generation !== generation || expiresAt <= Date.now()) throw new Error("Plan acquisition revoked");
      };
      await this.underSessionLock(async () => {
        const current = await read();
        if (current?.state !== "preparing" || current.custody !== custody || root !== workspaceScope.root)
          throw new Error("Plan startup revoked");
        await this.ctx.storage.put(key, { ...current, generation });
      });
      await prepareSavedPlan(box, { intent, restoration, patch: request.patch, gitToken: request.gitToken,
        custody, generation, requestId, deadline: Math.min(expiresAt, Date.now() + 90_000), confirm,
        confirmMutation: async () => {
          await publisher.confirmPlan(runId, requestId);
          await confirm();
        } });
      await confirm();
      const leaseId = savedPlanLeaseId(generation);
      const lease = { ...draft, leaseId };
      const receipt = SavedPlanReceiptSchema.parse({ sessionId, requestId, leaseId, sandboxId, expiresAt,
        generation: lease.generation, reservationId: generation, headSha: intent.repository.authorizedCommitId,
        treeSha: intent.snapshot.terminalTreeSha });
      verified = { state: "verified", requestId, custody, generation, createdAt, lease, receipt,
        planAccess: { generation, leaseId, accessId: crypto.randomUUID() } };
      await this.underSessionLock(async () => {
        await confirm();
        await this.ctx.storage.put(key, verified);
        await this.ctx.storage.sync();
      });
    } catch (error) {
      await this.underSessionLock(async () => {
        const current = await read();
        if (current?.state === "preparing" && current.requestId === requestId && current.custody === custody)
          await this.#closePlan(sandboxId, current);
      });
      throw error;
    }
    return this.#publishPlan(intent, verified, token, false);
  }

  // Called under the session lock. Keep the attempt spent even when termination loses its reply.
  async #closePlan(sandboxId: string, claim: PlanClaim) {
    if (claim.state === "stopped" || claim.state === "rejected") return;
    const { requestId, custody, generation } = claim;
    const key = "checkout:plan:" + sandboxId;
    const identity = { requestId, custody, generation };
    await this.ctx.storage.put(key, { ...identity, state: "quarantined" } satisfies PlanClaim);
    await this.ctx.storage.sync();
    const box = this.env.Sandbox.getByName(sandboxId);
    if (generation === undefined) {
      const admission = await box.inspectPlanAdmission(
        this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() ?? "", sandboxId, custody, requestId);
      if (admission === "rejected") {
        await this.ctx.storage.put(key, { ...identity, state: "rejected" } satisfies PlanClaim);
        await this.ctx.storage.sync();
        return;
      }
      if (admission !== "owned") throw new Error("Plan admission unconfirmed");
    }
    const result = await box.terminateOriginal(custody, generation);
    if (result.stopped !== true || result.leaseId !== custody || (generation && result.generation !== generation))
      throw new Error("Plan termination unconfirmed");
    await this.ctx.storage.put(key, { ...identity, state: "stopped" } satisfies PlanClaim);
    await this.ctx.storage.sync();
  }

  async #ensurePlanAlarm(tx: DurableObjectTransaction, expiresAt: number) {
    const earlier = await tx.getAlarm();
    if (earlier === null || earlier > expiresAt) await tx.setAlarm(expiresAt);
  }

  async #publishPlan(intent: SavedPlanRequest["intent"], verified: VerifiedPlan, token: string, lookup: boolean) {
    const { requestId, custody, generation, createdAt, lease, receipt, planAccess } = verified;
    const { sessionId, expiresAt, sandboxId } = receipt;
    const { workspaceScope, brainSessionId, checkoutId } = intent;
    const { runId } = workspaceScope;
    const key = "checkout:plan:" + sandboxId;
    const box = this.env.Sandbox.getByName(sandboxId);
    if (!token || expiresAt <= Date.now() || receipt.requestId !== requestId ||
        receipt.headSha !== intent.repository.authorizedCommitId || receipt.treeSha !== intent.snapshot.terminalTreeSha ||
        receipt.reservationId !== generation || planAccess.generation !== generation ||
        receipt.leaseId !== planAccess.leaseId || receipt.leaseId !== lease.leaseId ||
        lease.sandboxId !== sandboxId || lease.owner !== sessionId || lease.generation !== receipt.generation ||
        lease.expiresAt !== expiresAt || !sameWorkspaceScope(lease.workspaceScope, workspaceScope))
      throw new Error("Plan settlement mismatch");
    const publisher = this.#originalPublisher();
    const event = { source: "secure-agent-api" as const, eventType: "runtime.plan.prepared",
      idempotencyKey: "plan:" + requestId + ":" + generation, payloadSchemaVersion: 1,
      payload: { ...receipt, runId, checkoutId, artifactId: intent.snapshot.artifactId,
        patchSha256: intent.snapshot.patchSha256, byteLength: intent.snapshot.byteLength, baseTreeSha: intent.baseTreeSha } };
    if (lookup) await publisher.lookupPlan(event);
    else await publisher.publish(event);
    return this.underSessionLock(async () => {
      const current = await this.ctx.storage.get<PlanClaim>(key);
      if (current?.state !== "verified" || current.custody !== custody || current.requestId !== requestId ||
          current.generation !== generation || current.planAccess.accessId !== planAccess.accessId)
        throw new Error("Plan publication revoked");
      await this.#assertPlanUnbound(lease);
      this.#assertPlanLaunch();
      await box.publishPlan(custody, planAccess);
      try {
        await publisher.confirmPlan(runId, requestId);
        if (expiresAt <= Date.now()) throw new Error("Plan expired");
      } catch (error) {
        if (error instanceof PlanProducerDenied || expiresAt <= Date.now()) await this.#closePlan(sandboxId, current);
        throw error;
      }
      try {
        await this.ctx.storage.transaction(async tx => {
          await this.#ensurePlanAlarm(tx, expiresAt);
          this.#assertPlanLaunch();
          await tx.put({
            [key]: { requestId, custody, generation, state: "published", receipt } satisfies PlanClaim,
            [this.getExecutionSessionKey(sessionId)]: { runId, taskId: "brain-session-" + brainSessionId,
              repoPath: ".", workspaceScope, createdAt, expiresAt, token, lease, planAccess } satisfies RuntimeSessionRecord,
          });
        });
        await this.ctx.storage.sync();
      } catch {
        // The actor can retain optimistic writes after an unsuccessful flush.
        await this.ctx.storage.put(key, { requestId, custody, generation, state: "quarantined" } satisfies PlanClaim);
        await this.ctx.storage.sync();
        throw new Error("Private Plan publication unconfirmed");
      }
      return receipt;
    });
  }

  async storeExecutionSession(
    sessionId: string,
    session: RuntimeSessionRecord,
  ): Promise<void> {
    return this.persistSession(sessionId, session);
  }

  async issueOriginalCheckout(sessionId: string, session: RuntimeSessionRecord,
    issuance: Extract<OriginalCheckoutRequest, { action: "issue" }>) {
    const request = OriginalCheckoutRequestSchema.parse(issuance);
    if (request.action !== "issue") throw new Error("Original issuance required");
    const { action: _action, restoration, ...scope } = request;
    return this.persistSession(sessionId, session, scope, restoration);
  }

  private async persistSession(
    sessionId: string,
    session: RuntimeSessionRecord,
    issuance?: OriginalCheckoutScope,
    restoration?: OriginalRestore,
  ): Promise<void> {
    this.assertProductPlane();
    const scope = issuance;
    if (session.buildReview !== undefined || session.planAccess || session.originalCheckout || sessionId.startsWith("sess_oc_") !== !!scope ||
        session.lease.sandboxId.startsWith("oc-") !== !!scope)
      throw new Error("Invalid original issuance");
    const incomingDomain = session.executionDomain ? snapshotExecutionDomain(session.executionDomain) : undefined;
    const incomingPhysical = session.nativeSandboxBinding ? snapshotNativeSandboxPhysicalBinding(session.nativeSandboxBinding) : undefined;
    session = { ...session, ...(incomingPhysical ? { nativeSandboxBinding: incomingPhysical } : {}), workspaceScope: Object.freeze({ ...session.workspaceScope }),
      lease: Object.freeze({ ...session.lease, workspaceScope: Object.freeze({ ...session.lease.workspaceScope }) }),
      ...(incomingDomain ? { executionDomain: incomingDomain } : {}) };
    if (incomingDomain && (session.lease.owner !== sessionId || session.runId !== incomingDomain.scope.runId))
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    await this.underSessionLock(async () => {
      const { workspaceId, runAttemptId } = session.workspaceScope;
      const first = await createSandboxId(workspaceId, runAttemptId);
      if (await this.ctx.storage.get<PlanClaim>("checkout:plan:" + first))
        throw new Error("Checkout attempt reserved for saved Plan");
      const bindings = await this.ctx.storage.list<PhysicalExecutionSessionRecord>({ prefix: EXECUTION_SESSION_KEY_PREFIX });
      if ([...bindings.values()].some(isQualificationRecord)) throw new Error("QUALIFICATION_PLANE_ONLY");
      for (const record of bindings.values()) {
        if (isQualificationRecord(record)) continue;
        if ((scope || record.lease.sandboxId.startsWith("oc-")) &&
            (record.lease.owner === sessionId || (record.workspaceScope.workspaceId === session.workspaceScope.workspaceId &&
             record.workspaceScope.runAttemptId === session.workspaceScope.runAttemptId)))
          throw new Error("Checkout attempt already issued");
      }
      await assertExecutionDomainAdmission(
        [...bindings].filter((entry): entry is [string, RuntimeSessionRecord | RetiredExecutionSessionRecord] => !isQualificationRecord(entry[1])),
        this.getExecutionSessionKey(sessionId), session,
      );
      const sessions = await this.listExecutionSessions();
      const sessionKey = this.getExecutionSessionKey(sessionId);
      if (
        sessions.some(
          ([key, existing]) =>
            (existing.cleanupInProgress || hasUnsettledNativeCommand(existing)) &&
            (key === sessionKey ||
              existing.lease.sandboxId === session.lease.sandboxId),
        )
      ) {
        throw new Error("Sandbox cleanup is in progress for this lease");
      }
      const existing = sessions.find(([key]) => key === sessionKey)?.[1];
      if (scope) {
        const { lease } = session;
        const expected = await createSandboxId(scope.workspaceScope.workspaceId, scope.workspaceScope.runAttemptId);
        if (existing || lease.sandboxId !== "oc-" + expected.slice(3) || lease.owner !== sessionId ||
            session.runId !== scope.workspaceScope.runId || incomingPhysical || session.nativeCheckoutIntent ||
            this.env.AGENT_RUNTIME.idFromName(scope.brainSessionId).toString() !== this.ctx.id.toString())
          throw new Error("Original checkout scope mismatch");
        session.originalCheckout = { scope, restoration, state: "issued", setup: "fresh", sequence: 0,
          objectId: this.env.Sandbox.idFromName(lease.sandboxId).toString() };
        await this.originalBox(session).issueOriginal(lease.sandboxId, lease.leaseId, scope.checkoutId,
          Math.min(session.expiresAt, lease.expiresAt));
      }
      if (existing?.buildReview !== undefined) throw new Error("Build review lease is immutable");
      if (existing?.planAccess) throw new Error("Private Plan lease is immutable");
      if (!scope && !incomingDomain) {
        if (!sameWorkspaceScope(session.workspaceScope, session.lease.workspaceScope) ||
            session.lease.sandboxId !== await createSandboxId(workspaceId, runAttemptId, session.lease.generation))
          throw new Error("Invalid workspace lease");
        await this.env.Sandbox.getByName(first).registerOrdinary();
      }
      // Session API updates cannot supply or transplant physical command proof.
      const { nativeWorkspace: _workspace, nativeCommand: _command, nativeCheckout: _checkout,
        nativeCheckoutIntent: requestedIntent, nativeSandboxBinding: suppliedPhysical, ...incoming } = session;
      const nativeDomain = incomingDomain?.domain === "legioncode_native";
      const nativeSandboxBinding = nativeDomain
        ? existing ? snapshotNativeSandboxPhysicalBinding(existing.nativeSandboxBinding)
          : await selectNativeSandboxBinding(this.env.NativeSandbox, session.lease)
        : undefined;
      if (suppliedPhysical && JSON.stringify(snapshotNativeSandboxPhysicalBinding(suppliedPhysical)) !== JSON.stringify(nativeSandboxBinding))
        throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
      if (nativeDomain && (!this.env.NativeSandbox || this.env.NativeSandbox.idFromName(session.lease.sandboxId).toString() !== nativeSandboxBinding?.sandboxObjectId))
        throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
      const intent = requestedIntent ? freezeBootstrap(NativeCheckoutBootstrapIntentSchema.parse(requestedIntent)) : undefined;
      if (intent && (incomingDomain?.domain !== "legioncode_native" || intent.root !== session.workspaceScope.root)) throw new Error("NATIVE_BOOTSTRAP_SCOPE_MISMATCH");
      if (existing && intent && JSON.stringify(existing.nativeCheckout?.intent) !== JSON.stringify(intent)) throw new Error("NATIVE_BOOTSTRAP_INTENT_IMMUTABLE");
      const native = existing && this.matchesLease(existing.lease, session.lease)
        ? { nativeWorkspace: existing.nativeWorkspace, nativeCommand: existing.nativeCommand, nativeCheckout: existing.nativeCheckout }
        : intent ? { nativeCheckout: { intent, phase: "reserved" as const } } : {};
      await this.ctx.storage.put(
        this.getExecutionSessionKey(sessionId),
        { ...incoming, ...native, ...(nativeSandboxBinding ? { nativeSandboxBinding } : {}) },
      );
      await this.scheduleExecutionSessionAlarm();
    });
  }

  async #resolveStopped(row: RuntimeSessionRecord, stopped: ReturnType<PhysicalSandbox["originalTermination"]>) {
    const owner = row.originalCheckout;
    if (!owner || stopped.stopped !== true || stopped.leaseId !== row.lease.leaseId ||
        (owner.reservationId && stopped.generation !== owner.reservationId))
      throw new Error("Original termination unconfirmed");
    if (!owner.activeTask) return;
    const seal = stopped.sealed;
    const success = seal?.taskId === owner.activeTask && seal.sequence === owner.sequence && seal.outcome === "success";
    await this.#resolveExecution(row, success ? "success" : "failure");
  }

  async #recoverExecution(pending: OriginalObligation & { status: "executing" }) {
    const key = this.getExecutionSessionKey(pending.sessionId);
    const row = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
    if (!row || isQualificationRecord(row) || isRetiredExecutionSession(row) ||
        row.originalCheckout?.activeTask !== pending.taskId || row.originalCheckout.sequence !== pending.sequence ||
        row.lease.owner !== pending.sessionId || row.runId !== pending.runId)
      throw new Error("Original execution binding unavailable");
    if (row.cleanupInProgress) {
      if ((row.cleanupAttempts ?? 0) < ORIGINAL_CLEANUP_LIMIT) return;
      // Never restart destructive retries. The sandbox has its own expiry
      // alarm and can attest permanent closure after a lost cleanup reply.
      const id = this.env.Sandbox.idFromName(row.lease.sandboxId);
      if (id.toString() !== row.originalCheckout.objectId || !row.originalCheckout.reservationId)
        throw new Error("Original cleanup binding unavailable");
      const stopped = await this.env.Sandbox.get(id).originalTermination(row.lease.leaseId, row.originalCheckout.reservationId);
      await this.#resolveStopped(row, stopped);
      return;
    }
    if (this.originalProducers.has(key) || row.lease.expiresAt <= Date.now()) return;
    try {
      await this.reconcileOriginal(row);
    } catch {
      // No usable readback. Fence the session before attempting termination.
      await this.markSandboxCleanupInProgress([[key, row]]);
    }
  }

  async alarm(): Promise<void> {
    if (isQualificationEnvironment(this.env)) return; // No qualification wake/start/recreate path.
    let publication: Promise<void> | undefined;
    await this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const pending = await this.ctx.storage.list<OriginalObligation>({ prefix: ORIGINAL_FINISH_PREFIX });
      for (const finish of pending.values()) {
        if (finish.retryAt > now) continue;
        // Reserve a future wake before any network I/O, including actor loss.
        const retry = { ...finish, retryAt: now + finish.delay };
        await this.#storeFinish(retry);
        const key = this.getExecutionSessionKey(finish.sessionId);
        if (retry.status === "executing") {
          try {
            await this.#recoverExecution(retry);
          } catch {
            console.warn("[runtime-event] Original physical settlement pending");
            await this.#storeFinish({ ...retry, delay: Math.min(retry.delay * 2, CLEANUP_RETRY_MAX_MS) });
          }
        } else if (!finish.repeatStart || !this.originalProducers.has(key)) {
          publication = this.#sendPending(retry);
        }
        break;
      }
      const records = await this.listExecutionSessions();
      const bySandbox = new Map<
        string,
        Array<[string, RuntimeSessionRecord]>
      >();
      for (const entry of records) {
        const group = bySandbox.get(entry[1].lease.sandboxId) ?? [];
        group.push(entry);
        bySandbox.set(entry[1].lease.sandboxId, group);
      }

      for (const [sandboxId, group] of bySandbox) {
        const cleanupCandidates = group.filter(
          ([, session]) =>
            session.cleanupInProgress || session.lease.expiresAt <= now,
        );
        const due = cleanupCandidates.filter(
          ([, session]) =>
            !(session.originalCheckout && (session.cleanupAttempts ?? 0) >= ORIGINAL_CLEANUP_LIMIT) &&
            (session.cleanupRetryAt === undefined || session.cleanupRetryAt <= now),
        );
        if (due.length === 0) continue;

        const hasLiveReference = group.some(
          ([, session]) =>
            !session.cleanupInProgress && session.lease.expiresAt > now,
        );
        if (hasLiveReference) continue;

        await this.markSandboxCleanupInProgress(cleanupCandidates);
        if (group.some(([, session]) => hasUnsettledNativeCommand(session))) continue;
        await this.cleanupSandbox(sandboxId, cleanupCandidates, now);
        // A Durable Object alarm has a bounded callback lifetime. Keep each
        // callback to one physical destroy; scheduling below immediately
        // continues with any other eligible sandbox groups.
        break;
      }

      await this.scheduleExecutionSessionAlarm();
    });
    if (publication) {
      await publication;
      await this.underSessionLock(() => this.scheduleExecutionSessionAlarm());
    }
  }

  async getExecutionSession(sessionId: string): Promise<RuntimeSessionRecord | null> {
    return this.#loadSession(sessionId);
  }

  async #loadSession(sessionId: string, reviewAccessId?: string): Promise<RuntimeSessionRecord | null> {
    this.assertProductPlane();
    const session = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(
      this.getExecutionSessionKey(sessionId),
    );
    if (!session || isQualificationRecord(session) || isRetiredExecutionSession(session) || session.cleanupInProgress) return null;
    if (session.buildReview !== undefined || reviewAccessId !== undefined) {
      if (!reviewAccessId || this.#buildReviewBinding(session).access.accessId !== reviewAccessId) return null;
    }
    if (session.planAccess) {
      const { lease, planAccess } = session;
      const claim = await this.ctx.storage.get<PlanClaim>("checkout:plan:" + lease.sandboxId);
      if (claim?.state !== "published" || claim.receipt.sessionId !== sessionId || lease.owner !== sessionId ||
          claim.receipt.leaseId !== lease.leaseId || planAccess.leaseId !== lease.leaseId ||
          claim.receipt.sandboxId !== lease.sandboxId || claim.receipt.generation !== lease.generation ||
          claim.receipt.reservationId !== planAccess.generation || claim.receipt.expiresAt !== lease.expiresAt ||
          !sameWorkspaceScope(lease.workspaceScope, session.workspaceScope) ||
          !await this.env.Sandbox.getByName(lease.sandboxId).verifyPlan(planAccess))
        throw new Error("Private Plan generation unavailable");
    }
    const domain = await validExecutionDomain(session);
    if ((session.executionDomain || session.lease.executionDomainDigest) && !domain) return null;
    if (domain?.domain === "legioncode_native") await resolveNativeSandbox(this.env.NativeSandbox, session.lease, session.nativeSandboxBinding);
    else if (session.nativeSandboxBinding) throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
    return session;
  }

  async appendExecutionLog(
    sessionId: string,
    entry: RuntimeSessionLogEntry,
  ): Promise<void> {
    this.assertProductPlane();
    await this.ctx.blockConcurrencyWhile(async () => {
      const key = this.getExecutionLogKey(sessionId, entry.timestamp);
      await this.ctx.storage.put(key, entry);
    });
  }

  async getExecutionLogs(
    sessionId: string,
    since?: number,
    taskId?: string,
  ): Promise<RuntimeSessionLogEntry[]> {
    this.assertProductPlane();
    const list = await this.ctx.storage.list<RuntimeSessionLogEntry>({
      prefix: this.getExecutionLogPrefix(sessionId),
    });
    const entries = Array.from(list.values()).sort(
      (left, right) => left.timestamp - right.timestamp,
    );
    return entries.filter((entry) => {
      const matchesSince = since === undefined || entry.timestamp > since;
      const matchesTask = taskId === undefined || entry.taskId === taskId;
      return matchesSince && matchesTask;
    });
  }

  private async listExecutionSessions(): Promise<
    Array<[string, RuntimeSessionRecord]>
  > {
    const sessions = await this.ctx.storage.list<PhysicalExecutionSessionRecord>({
      prefix: EXECUTION_SESSION_KEY_PREFIX,
    });
    if ([...sessions.values()].some(isQualificationRecord)) throw new Error("QUALIFICATION_PLANE_ONLY");
    return Array.from(sessions.entries()).filter((entry): entry is [string, RuntimeSessionRecord] => !isQualificationRecord(entry[1]) && !isRetiredExecutionSession(entry[1]));
  }

  private async scheduleExecutionSessionAlarm(): Promise<void> {
    const sessions = await this.listExecutionSessions();
    const now = Date.now();
    let nextAlarm = Number.POSITIVE_INFINITY;
    const pending = await this.ctx.storage.list<OriginalObligation>({ prefix: ORIGINAL_FINISH_PREFIX });
    for (const finish of pending.values())
      nextAlarm = Math.min(nextAlarm, Math.max(finish.retryAt, now + 1));
    const bySandbox = new Map<string, RuntimeSessionRecord[]>();
    for (const [, session] of sessions) {
      const group = bySandbox.get(session.lease.sandboxId) ?? [];
      group.push(session);
      bySandbox.set(session.lease.sandboxId, group);
    }

    for (const group of bySandbox.values()) {
      // Keep a failed original revoked after bounded retries. Its physical
      // owner also enforces expiry independently of this actor.
      if (group.every(row => row.originalCheckout && (row.cleanupAttempts ?? 0) >= ORIGINAL_CLEANUP_LIMIT)) continue;
      if (group.some(row => hasUnsettledNativeCommand(row))) {
        nextAlarm = Math.min(nextAlarm, now + CLEANUP_RETRY_BASE_MS);
        continue;
      }
      const liveExpirations = group
        .filter(
          (session) =>
            !session.cleanupInProgress && session.lease.expiresAt > now,
        )
        .map((session) => session.lease.expiresAt);
      if (liveExpirations.length > 0) {
        // Protected cleanup waits until the earliest live reference can be
        // reconsidered, without retrying every millisecond while it remains.
        const earliestLiveExpiry = liveExpirations.reduce(
          (earliest, expiresAt) => Math.min(earliest, expiresAt),
          Number.POSITIVE_INFINITY,
        );
        nextAlarm = Math.min(nextAlarm, earliestLiveExpiry);
        continue;
      }

      const cleanupCandidates = group.filter(
        (session) =>
          session.cleanupInProgress || session.lease.expiresAt <= now,
      );
      if (cleanupCandidates.length > 0) {
        const nextAttempt = cleanupCandidates.reduce(
          (earliest, session) =>
            Math.min(earliest, session.cleanupRetryAt ?? now),
          Number.POSITIVE_INFINITY,
        );
        nextAlarm = Math.min(nextAlarm, Math.max(nextAttempt, now + 1));
        continue;
      }

      const earliestExpiry = group.reduce(
        (earliest, session) => Math.min(earliest, session.lease.expiresAt),
        Number.POSITIVE_INFINITY,
      );
      nextAlarm = Math.min(nextAlarm, earliestExpiry);
    }
    if (Number.isFinite(nextAlarm)) await this.ctx.storage.setAlarm(nextAlarm);
    else await this.ctx.storage.deleteAlarm();
  }

  private async markSandboxCleanupInProgress(
    group: Array<[string, RuntimeSessionRecord]>,
  ): Promise<void> {
    // Invoke existing marked fences synchronously before the first closing
    // await. Cancellation observers never become release/closure evidence.
    const fences = group.filter(([, session]) => hasExecutionDomain(session)).flatMap(([, session]) =>
      [...this.workspaceRuntimes.values()].map(runtime => runtime.composed.executionPort.cleanup(session.lease.leaseId)));
    const fenced = Promise.allSettled(fences);
    for (const [key] of group) {
      const session = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!session || isQualificationRecord(session) || isRetiredExecutionSession(session)) continue;
      await this.ctx.storage.put(key, { ...session, token: "", cleanupInProgress: true });
    }
    if ((await fenced).some(result => result.status === "rejected")) throw new Error("MARKED_EXECUTION_CLEANUP_UNAVAILABLE");
  }

  private async persistSandboxCleanupRetry(
    group: Array<[string, RuntimeSessionRecord]>,
    now: number,
    code: RuntimeSessionRecord["cleanupFailureCode"] = "SANDBOX_CLEANUP_FAILED",
  ): Promise<void> {
    for (const [key] of group) {
      const session = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (!session || isQualificationRecord(session) || isRetiredExecutionSession(session)) continue;
      const attempts = (session.cleanupAttempts ?? 0) + 1;
      const delay = Math.min(
        CLEANUP_RETRY_BASE_MS * 2 ** (attempts - 1),
        CLEANUP_RETRY_MAX_MS,
      );
      await this.ctx.storage.put(key, {
        ...session,
        cleanupInProgress: true,
        cleanupAttempts: attempts,
        cleanupFailureCode: code,
        cleanupRetryAt: now + delay,
      });
    }
  }

  private async cleanupSandbox(
    sandboxId: string,
    group: Array<[string, RuntimeSessionRecord]>,
    now: number,
  ): Promise<boolean> {
    try {
      if (group.some(([, session]) => hasExecutionDomain(session) && session.executionDomain?.domain !== "legioncode_native")) {
        await this.markSandboxCleanupInProgress(group);
        throw new Error("MARKED_EXECUTION_CLEANUP_UNAVAILABLE");
      }
      for (const [, session] of group) {
        const domain = await validExecutionDomain(session);
        if ((session.executionDomain || session.lease.executionDomainDigest) && !domain) throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
        if (session.nativeSandboxBinding && domain?.domain !== "legioncode_native") throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
      }
      // Resolve only the stored original class/namespace for Native cleanup.
      const original = group[0]?.[1];
      if (!original) throw new Error("ORIGINAL_SESSION_UNAVAILABLE");
      const native = original.executionDomain?.domain === "legioncode_native";
      if (group.some(([, session]) => (session.executionDomain?.domain === "legioncode_native") !== native ||
        (native && JSON.stringify(session.nativeSandboxBinding) !== JSON.stringify(original.nativeSandboxBinding))))
        throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
      const sandbox = native ? await resolveNativeSandbox(this.env.NativeSandbox, original.lease, original.nativeSandboxBinding) as unknown as Sandbox
        : this.env.Sandbox.getByName(sandboxId);
      for (const [, session] of group) {
        if (session.executionDomain?.domain === "legioncode_native" && !this.hasPositiveNativeClosure(session)) throw new Error("Original physical closure remains unknown");
        if (!session.originalCheckout?.activeTask) await this.releaseLoadedLease(session.lease.leaseId);
      }
      if (group.some(([, row]) => row.buildReview !== undefined)) {
        const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
        if (!secret || group.length !== 1 || original.lease.sandboxId !== sandboxId)
          throw new Error("Build cleanup unavailable");
        const { intent, access } = this.#buildReviewBinding(original);
        const result = await this.env.Sandbox.getByName(sandboxId).savedBuild(secret, { action: "stop", intent, access });
        if (result.state !== "stopped" || result.requestId !== access.receipt.requestId)
          throw new Error("Build cleanup unconfirmed");
      } else if (original.originalCheckout) {
        const id = this.env.Sandbox.idFromName(sandboxId);
        if (group.length !== 1 || id.toString() !== original.originalCheckout.objectId)
          throw new Error("Original cleanup binding unavailable");
        // Revocation already fenced the runtime. A hung plugin cannot attest
        // closure. Only confirmed termination of this reservation can retire it.
        const owner = original.originalCheckout;
        if (owner.activeTask && !owner.reservationId) throw new Error("Original reservation missing");
        const stopped = await this.env.Sandbox.get(id).terminateOriginal(original.lease.leaseId, owner.reservationId);
        await this.#resolveStopped(original, stopped);
      } else if (original.planAccess) {
        await this.env.Sandbox.getByName(sandboxId).closePlan(original.planAccess);
      } else await destroySandboxWithTimeout(sandbox, SANDBOX_DESTROY_TIMEOUT_MS);
      for (const [, session] of group) {
        this.workspaceRuntimes.delete(workspaceLeaseKey(session.lease));
      }
      for (const [key, session] of group) {
        const sessionId = key.slice(EXECUTION_SESSION_KEY_PREFIX.length);
        await this.retireExecutionSessionRecord(sessionId, session);
      }
      return true;
    } catch {
      await this.persistSandboxCleanupRetry(group, now);
      return false;
    }
  }

  private hasPositiveNativeClosure(session: RuntimeSessionRecord): boolean {
    const taskId = session.nativeCommand?.binding.taskId;
    return !this.hasActiveNativeBootstrap(session.lease) && !hasUnsettledNativeCommand(session) && !!taskId &&
      nativeClosureEvidence(session.lease.owner, session.lease, taskId, session)?.state === "settled";
  }

  private hasActiveNativeBootstrap(lease: SandboxExecutionLease): boolean {
    return this.nativeCommands.has(`${lease.leaseId}:bootstrap-${lease.owner}`);
  }

  private async retireExecutionSessionRecord(sessionId: string, session: RuntimeSessionRecord): Promise<void> {
    if (hasExecutionDomain(session) && (session.executionDomain?.domain !== "legioncode_native" || !this.hasPositiveNativeClosure(session)))
      throw new Error("MARKED_EXECUTION_CLEANUP_UNAVAILABLE");
    // Same original row is permanent deny/reconciliation history; no TTL or sweep.
    // Physical termination is required even when a plugin never settled.
    // Unknown rows remain closing and count as active.
    await this.ctx.storage.put(this.getExecutionSessionKey(sessionId),
      retiredExecutionBinding(session, session.nativeCheckout?.artifactGit?.receipt,
        session.nativeCheckout?.artifactGit?.preRefClosure));
    const logs = await this.ctx.storage.list({
      prefix: this.getExecutionLogPrefix(sessionId),
    });
    const logKeys = Array.from(logs.keys());
    const keysToDelete = logKeys;
    for (let i = 0; i < keysToDelete.length; i += 128) {
      await this.ctx.storage.delete(keysToDelete.slice(i, i + 128));
    }
  }

  private getExecutionSessionKey(sessionId: string): string {
    return `${EXECUTION_SESSION_KEY_PREFIX}${sessionId}`;
  }

  private getExecutionLogPrefix(sessionId: string): string {
    return `${EXECUTION_LOG_KEY_PREFIX}${sessionId}:`;
  }

  private getExecutionLogKey(sessionId: string, timestamp: number): string {
    const paddedTimestamp = timestamp.toString().padStart(15, "0");
    const suffix = Math.random().toString(36).slice(2, 8);
    return `${this.getExecutionLogPrefix(sessionId)}${paddedTimestamp}-${suffix}`;
  }

  // 5. SRP: History Management
  async getHistory(
    runId: string,
    cursor?: string,
    limit: number = 50,
  ): Promise<{ messages: Message[]; nextCursor?: string }> {
    this.assertProductPlane();
    const listOptions: { prefix: string; limit: number; start?: string } = {
      prefix: `chat:${runId}:`,
      limit: limit + 1,
    };

    if (cursor) {
      listOptions.start = cursor;
    }

    const list = await this.ctx.storage.list<Message>(listOptions);
    const entries = Array.from(list.entries());

    let nextCursor: string | undefined;
    if (entries.length > limit) {
      const lastEntry = entries.pop();
      if (lastEntry) {
        nextCursor = lastEntry[0];
      }
    }

    // Ensure all messages have unique IDs for React rendering
    const messages = entries.map(([_, msg], index) => ({
      ...msg,
      id: msg.id || `${runId}-${index}-${Date.now()}`,
    }));

    return { messages, nextCursor };
  }

  async appendMessage(
    runId: string,
    message: Message,
    idempotencyKey?: string,
  ): Promise<void> {
    this.assertProductPlane();
    await this.ctx.blockConcurrencyWhile(async () => {
      const sessionId = this.ctx.id.toString();

      // Check idempotency
      if (idempotencyKey) {
        const existingKey = `idempotency:${runId}:${idempotencyKey}`;
        const exists = await this.ctx.storage.get<string>(existingKey);
        if (exists) {
          console.log(
            `[AgentRuntime] Duplicate message ignored for idempotency key: ${idempotencyKey}`,
          );
          return;
        }
      }

      // Ensure message has an ID
      const messageWithId: Message = {
        role: message.role,
        content: message.content,
        tool_calls: message.tool_calls,
        tool_call_id: message.tool_call_id,
        id:
          message.id ||
          `${runId}-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
      };

      const processedMessage = await this.storageService.processMessage(
        runId,
        sessionId,
        messageWithId,
      );

      const existing = await this.ctx.storage.list<Message>({
        prefix: `chat:${runId}:`,
        reverse: true,
        limit: 1,
      });

      const lastEntry = Array.from(existing.entries())[0];
      const isPartial =
        message.role === "assistant" &&
        typeof message.content === "string" &&
        message.content.includes("▌");

      if (lastEntry && isPartial) {
        const [lastKey, lastMsg] = lastEntry;
        if (
          lastMsg.role === "assistant" &&
          typeof lastMsg.content === "string" &&
          lastMsg.content.includes("▌")
        ) {
          await this.ctx.storage.put(lastKey, processedMessage);
          return;
        }
      }

      const timestamp = Date.now().toString().padStart(15, "0");
      const disambiguator = Math.random().toString(36).substring(2, 7);
      const key = `chat:${runId}:${timestamp}-${disambiguator}`;
      await this.ctx.storage.put(key, processedMessage);

      // Store idempotency key
      if (idempotencyKey) {
        const existingKey = `idempotency:${runId}:${idempotencyKey}`;
        await this.ctx.storage.put(existingKey, key);
      }
    });
  }

  async saveHistory(
    runId: string,
    messages: Message[],
    idempotencyKey?: string,
  ): Promise<void> {
    this.assertProductPlane();
    await this.ctx.blockConcurrencyWhile(async () => {
      const sessionId = this.ctx.id.toString();

      // Check idempotency
      if (idempotencyKey) {
        const existingKey = `idempotency:${runId}:batch:${idempotencyKey}`;
        const exists = await this.ctx.storage.get<string>(existingKey);
        if (exists) {
          console.log(
            `[AgentRuntime] Duplicate batch ignored for idempotency key: ${idempotencyKey}`,
          );
          return;
        }
      }

      const existing = await this.ctx.storage.list({
        prefix: `chat:${runId}:`,
      });
      const chatKeys = Array.from(existing.keys());

      const idempotency = await this.ctx.storage.list({
        prefix: `idempotency:${runId}:`,
      });
      const idempotencyKeys = Array.from(idempotency.keys());

      const allKeysToDelete = [...chatKeys, ...idempotencyKeys];
      if (allKeysToDelete.length > 0) {
        // Durable Object storage.delete() has a limit of 128 keys per call
        for (let i = 0; i < allKeysToDelete.length; i += 128) {
          const chunk = allKeysToDelete.slice(i, i + 128);
          await this.ctx.storage.delete(chunk);
        }
      }

      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (!msg) continue;

        // Ensure message has an ID
        const msgWithId: Message = {
          role: msg.role,
          content: msg.content,
          tool_calls: msg.tool_calls,
          tool_call_id: msg.tool_call_id,
          id: msg.id || `${runId}-msg-${i}-${Date.now()}`,
        };
        const processedMessage = await this.storageService.processMessage(
          runId,
          sessionId,
          msgWithId,
        );
        const timestamp = Date.now().toString().padStart(15, "0");
        const key = `chat:${runId}:${timestamp}-${i.toString().padStart(3, "0")}`;
        await this.ctx.storage.put(key, processedMessage);
      }

      // Store idempotency key
      if (idempotencyKey) {
        const existingKey = `idempotency:${runId}:batch:${idempotencyKey}`;
        await this.ctx.storage.put(existingKey, "saved");
      }
    });

  }
}

async function destroySandboxWithTimeout(
  sandbox: Sandbox,
  timeoutMs: number,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      sandbox.destroy(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Sandbox cleanup timed out")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
