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
import { IPlugin, Message } from "../interfaces/types";
import { StreamHandler } from "./StreamHandler";
import { StorageService } from "../services/StorageService";
import { PythonPlugin } from "../plugins/PythonPlugin";
import { RedisPlugin } from "../plugins/RedisPlugin";
import { FileSystemPlugin } from "../plugins/FileSystemPlugin";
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
import type {
  TaskExecutionHooks,
  TaskExecutionInput,
  TaskExecutionResult,
} from "../ports/SandboxExecutionPort";
import {
  workspaceLeaseKey,
  sameSandboxExecutionLease,
  sameWorkspaceScope,
  type SandboxExecutionLease,
  type WorkspaceScope,
} from "../ports/SandboxExecutionLease";
import type { DurableObjectState as LegacyDurableObjectState } from "@cloudflare/workers-types";
import { OwnedNativeCommandSession, hasUnsettledNativeCommand, nativeClosureEvidence, nativeCommandScope, sameExecutionLease, type NativeSessionFields } from "./OwnedNativeCommandSession";
import { readNativeCheckoutDeployment, readNativeContainerDeploymentEvidence, type NativeContainerDeploymentEvidence } from "./NativeContainerDeploymentReader";
import type { NativeBootstrapObservation, OwnedNativeSandboxPort } from "../toolbox/contracts/OwnedSandboxCommand";
import { isWorkerCheckout, assertExecutionDomainAdmission, isRetiredExecutionSession, retiredExecutionBinding, validExecutionDomain, hasExecutionDomain,
  type ExecutionDomainSessionFields, type RetiredExecutionSessionRecord } from "./ExecutionSessionDomain";
import { NativeCommandScopeSchema, parseNativeCommandClosure } from "@repo/shared-types/native-command-closure";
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

interface RuntimeSessionRecord extends NativeSessionFields, ExecutionDomainSessionFields {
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
  workerClosure?: { checks: number; escalatedAt?: number };
  cleanupAttempts?: number;
  cleanupFailureCode?: "SANDBOX_CLEANUP_FAILED" | "ORIGINAL_COMMAND_CLOSURE_UNKNOWN";
  cleanupRetryAt?: number;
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
const WORKER_CLOSURE_CHECKS = 4;
// One bounded list per one-shot lease, covering the worker tool budget.
const WORKER_STOP_PREFIX = "execution:worker-stops:";
const MAX_WORKER_STOPS = 48;
const CLEANUP_RETRY_BASE_MS = 15_000;
const CLEANUP_RETRY_MAX_MS = 5 * 60_000;
const SANDBOX_DESTROY_TIMEOUT_MS = 15_000;

export class AgentRuntime extends DurableObject<Env> {
  private qualificationAuthority?: NativeBoundaryQualificationOwner;
  private readonly nativeCommands = new Map<string, OwnedNativeCommandSession>();
  private readonly workerAdmissions = new Map<string, AbortController>();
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

  private createPluginRegistry(): Map<string, IPlugin> {
    const plugins = [
      new PythonPlugin(),
      new RedisPlugin(),
      new FileSystemPlugin(),
      new GitPlugin(),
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
  ): Promise<WorkspaceRuntimeEntry> {
    const original = await this.getExecutionSession(lease.owner);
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
        const creation = this.composeWorkspaceRuntime(lease);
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

    // Private checkouts are one-shot even on the workspace backend.
    // Only ordinary unmarked callers may share a cache entry across leases.
    if (
      (isWorkerCheckout(lease.workspaceScope) || entry.lease.executionDomainDigest !== undefined ||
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
  ): Promise<WorkspaceRuntimeEntry> {
    const original = await this.getExecutionSession(lease.owner);
    if (!original || !sameExecutionLease(original.lease, lease)) throw new Error("ORIGINAL_SESSION_UNAVAILABLE");
    if (hasExecutionDomain(original) && original.executionDomain?.domain !== "legioncode_native")
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    const nativeSandboxBinding = original.executionDomain?.domain === "legioncode_native"
      ? snapshotNativeSandboxPhysicalBinding(original.nativeSandboxBinding) : undefined;
    // SDK composition types its RPC stub as the concrete Sandbox class. This
    // transport-only adaptation follows exact resolver validation, not proof.
    const sandbox = nativeSandboxBinding
      ? await resolveNativeSandbox(this.env.NativeSandbox, lease, nativeSandboxBinding) as unknown as Sandbox
      : this.env.Sandbox.getByName(lease.sandboxId);
    const plugins = this.createPluginRegistry();
    const composed = composeRuntime({
      durableObjectState: this.ctx as unknown as LegacyDurableObjectState,
      sandbox,
      plugins,
      r2Bucket: this.artifactBucket,
      executionLease: lease,
    });
    return { composed, sandbox, plugins, lease, nativeSandboxBinding, pluginsBooted: false };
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
    if (!sandbox?.executeNativeCheckoutSnapshot) throw nativeSnapshotUnavailable();
    const invoke = sandbox.executeNativeCheckoutSnapshot.bind(sandbox);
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
        const raw = await invoke(runtime.commandBinding, operation, originals);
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

  async executeTask(
    sessionId: string,
    input: TaskExecutionInput,
    hooks?: TaskExecutionHooks,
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
    const commandKey = `${input.lease.leaseId}:${input.taskId}`;
    const admission = isWorkerCheckout(input.lease.workspaceScope) ? new AbortController() : undefined;
    if (admission) {
      // Only admit identities that can be retained by the matching Stop RPC.
      NativeCommandScopeSchema.shape.taskId.parse(input.taskId);
      if (this.workerAdmissions.has(commandKey) || this.nativeCommands.has(commandKey))
        throw new Error("Worker admission already owned");
      // Cancellation must find this exact task even during the first storage
      // read or the sandbox readiness callback outside the admission lock.
      this.workerAdmissions.set(commandKey, admission);
    }
    let execution;
    try {
      execution = await this.admitTask(sessionId, input, admission?.signal);
    } finally {
      // No await from removing the admission through native or adapter registration.
      if (admission) this.workerAdmissions.delete(commandKey);
    }
    const cancelledBeforeDispatch = (): TaskExecutionResult => ({
      taskId: input.taskId, leaseId: input.lease.leaseId, correlationId: input.lease.correlationId,
      status: "cancelled", retryable: false,
      error: { code: "WORKER_CANCELLED_BEFORE_DISPATCH", message: "Worker stopped before dispatch." },
    });
    if (execution === "cancelled" || (execution && admission?.signal.aborted)) return cancelledBeforeDispatch();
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
    const { runtime, nativeDomain } = execution;
    if (nativeDomain && !input.borrowedLease && this.nativeCommands.has(commandKey)) {
      throw new Error("Native command execution already has an owner");
    }
    const nativeCommands = nativeDomain && !input.borrowedLease ? new OwnedNativeCommandSession({
      state: this.ctx, sessionId, lease: input.lease, taskId: input.taskId, workerStop: admission,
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
      return this.env.Sandbox.getByName(lease.sandboxId);
    };
    const cloudFiles: TaskExecutionInput["cloudFiles"] = this.env.ENVIRONMENT === "development" &&
      !nativeDomain && !input.borrowedLease && lease.mutationMode === "serialized" &&
      sameSandboxExecutionLease(runtime.lease, lease)
      ? async request => (await originalWorkspace()).checkoutFile(lease.sandboxId, lease.workspaceScope.root, request)
      : undefined;
    const workspaceCheck: TaskExecutionInput["workspaceCheck"] = cloudFiles && developmentWorkspace(this.env) &&
      input.action === "bash.execute" && !lease.executionDomainDigest
      ? async (command, cwd, signal) => {
          const original = await originalWorkspace();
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
      if (nativeCommands.cancelledBeforeDispatch(input.lease.leaseId, input.taskId)) {
        this.nativeCommands.delete(commandKey);
        return cancelledBeforeDispatch();
      }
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
    return { ...result, ...(nativeCommandClosure ? { nativeCommandClosure } : {}) };
  }

  private async admitTask(sessionId: string, input: TaskExecutionInput, signal?: AbortSignal) {
    const key = this.getExecutionSessionKey(sessionId);
    const before = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
    let qualifiedRow: string | undefined;
    if (!signal?.aborted && before && !isQualificationRecord(before) && !isRetiredExecutionSession(before) &&
      before.executionDomain?.domain === "legioncode_native" && !input.borrowedLease && this.matchesLease(before.lease, input.lease)) {
      // The original Sandbox observation calls back into this actor. Verify it
      // before taking the storage lock, then compare the exact row under lock.
      try {
        await this.getNativeCheckoutReadyEvidence(sessionId, input.lease);
        qualifiedRow = JSON.stringify(before);
      } catch { /* A missing current proof leaves this lease unavailable. */ }
    }
    return this.ctx.blockConcurrencyWhile(async () => {
      const persisted = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      if (
        !persisted ||
        isQualificationRecord(persisted) ||
        isRetiredExecutionSession(persisted) ||
        persisted.cleanupInProgress ||
        hasUnsettledNativeCommand(persisted) ||
        persisted.nativeCommand?.binding.taskId === input.taskId ||
        persisted.lease.owner !== sessionId ||
        !this.matchesLease(persisted.lease, input.lease)
      ) {
        return null;
      }
      if (signal && (signal.aborted ||
          (await this.ctx.storage.get<string[]>(WORKER_STOP_PREFIX + input.lease.leaseId))?.includes(input.taskId)))
        return "cancelled" as const;
      const nativeDomain = hasExecutionDomain(persisted);
      if (nativeDomain && qualifiedRow !== JSON.stringify(persisted)) return null;
      if (persisted.executionDomain?.domain === "legioncode_native" && await this.hasNativeSnapshotWriter(input.lease.sandboxId))
        return null;
      const runtime = await this.ensureWorkspaceRuntime(input.lease, !input.borrowedLease);
      return { runtime, nativeDomain };
    });
  }

  async getNativeCommandClosure(sessionId: string, lease: SandboxExecutionLease, taskId: string) {
    this.assertProductPlane();
    const session = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(sessionId));
    if (!session || isQualificationRecord(session) || isRetiredExecutionSession(session) || !this.matchesLease(session.lease, lease) || (await validExecutionDomain(session))?.domain !== "legioncode_native") return undefined;
    await resolveNativeSandbox(this.env.NativeSandbox, lease, session.nativeSandboxBinding);
    const runtime = this.workspaceRuntimes.get(workspaceLeaseKey(lease));
    const captured = await runtime?.composed.executionPort.getNativeCommandClosure?.(sessionId, lease, taskId);
    if (captured) return captured;
    if (isWorkerCheckout(lease.workspaceScope)) {
      // A signed edit can own several physical operations. A session slot
      // sampled before adapter observation may still describe an earlier one.
      const owner = this.nativeCommands.get(`${lease.leaseId}:${taskId}`);
      if (owner) return await owner.awaitClosure() ? owner.closureEvidence() : undefined;
      const current = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(this.getExecutionSessionKey(sessionId));
      if (JSON.stringify(current) !== JSON.stringify(session)) return undefined;
    }
    return nativeClosureEvidence(sessionId, lease, taskId, session);
  }

  async cancelTask(leaseId: string, taskId: string): Promise<boolean> {
    this.assertProductPlane();
    const key = `${leaseId}:${taskId}`;
    const pending = this.workerAdmissions.get(key);
    pending?.abort();
    const nativeCommands = this.nativeCommands.get(key);
    const stopping = nativeCommands?.cancelTask().catch(() => false);
    // The authenticated cancel RPC can overtake execute at the HTTP route.
    // Serialize this lookup with admission, without holding the lock during
    // physical Stop. A recorded refusal is never a native closure receipt.
    let retained = false;
    const owned = await this.ctx.blockConcurrencyWhile(async () => {
      const rows = (await this.listExecutionSessions()).filter(([, row]) => row.lease.leaseId === leaseId);
      for (const [, session] of rows) {
        if (hasExecutionDomain(session) && !await validExecutionDomain(session)) return null;
      }
      const row = rows.length === 1 ? rows[0]?.[1] : undefined;
      if (row && isWorkerCheckout(row.workspaceScope) && !row.cleanupInProgress &&
          row.lease.expiresAt > Date.now() &&
          (!hasExecutionDomain(row) || row.executionDomain?.domain === "legioncode_native") &&
          NativeCommandScopeSchema.shape.taskId.safeParse(taskId).success) {
        const stopKey = WORKER_STOP_PREFIX + leaseId;
        const stopped = await this.ctx.storage.get<string[]>(stopKey) ?? [];
        if (!stopped.includes(taskId)) {
          if (stopped.length >= MAX_WORKER_STOPS) return null;
          await this.ctx.storage.put(stopKey, [...stopped, taskId]);
        }
        retained = true;
        this.workerAdmissions.get(key)?.abort();
      }
      return rows;
    });
    if (stopping && !await stopping) return false;
    if (!owned) return false;
    if (pending && retained) return true;
    // Worker runtime keys contain the physical attempt, not the lease ID.
    // A missing owner after restart cannot be replaced by a sibling adapter.
    const worker = owned.find(([, row]) => isWorkerCheckout(row.workspaceScope))?.[1];
    if (worker) {
      const runtime = this.workspaceRuntimes.get(workspaceLeaseKey(worker.lease));
      if (!runtime) return retained;
      if (owned.length !== 1 || !this.matchesLease(runtime.lease, worker.lease)) return false;
      // Acknowledge the durable fence even when execute has not arrived.
      // Only the original transport and physical retirement prove closure.
      return await runtime.composed.executionPort.cancelTask(leaseId, taskId) || retained;
    }
    for (const [workspaceKey, runtime] of this.workspaceRuntimes) {
      if (isWorkerCheckout(runtime.lease.workspaceScope)) continue;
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
    await this.ctx.blockConcurrencyWhile(() =>
      this.releaseLeaseInLock(leaseId),
    );
  }

  private async releaseLeaseInLock(leaseId: string): Promise<void> {
    const records = await this.listExecutionSessions();
    const owned = records.filter(
      ([, session]) => session.lease.leaseId === leaseId,
    );
    const lease = owned[0]?.[1].lease;
    const worker = owned.some(([, row]) => isWorkerCheckout(row.workspaceScope));
    if (!lease || (worker && owned.length !== 1)) throw new Error("ORIGINAL_EXECUTION_SESSION_UNAVAILABLE");
    // Revoke bearer/capability before any awaited drain. Existing operations
    // may finish their original proof, but no fresh creator can use this row.
    // Keep a durable wakeup even if the owner disappears during Stop.
    if (worker) await this.armWorkerCleanup(Date.now() + CLEANUP_RETRY_BASE_MS);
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
        await this.releaseLoadedLease(lease);
        continue;
      }

      await this.markSandboxCleanupInProgress(group);
      try {
        await this.releaseLoadedLease(lease);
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
    requireRetirement: boolean | "workspace" = false,
  ): Promise<void | true> {
    this.assertProductPlane();
    return await this.ctx.blockConcurrencyWhile(async () => {
      const key = this.getExecutionSessionKey(sessionId);
      const existing = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
      // Workers must be able to distinguish destruction from a missing
      // row, a stale lease, or a release that only dropped a shared reference.
      if (requireRetirement) {
        if (!existing || isQualificationRecord(existing) ||
            !this.matchesLease(existing.lease, expectedLease) || sessionId !== expectedLease.owner)
          throw new Error("ORIGINAL_EXECUTION_SESSION_UNAVAILABLE");
        if (requireRetirement === "workspace"
          ? hasExecutionDomain(existing) || existing.nativeSandboxBinding || expectedLease.executionDomainDigest
          : existing.executionDomain?.domain !== "legioncode_native" || !expectedLease.executionDomainDigest)
          throw new Error("ORIGINAL_EXECUTION_SESSION_UNAVAILABLE");
        if (!isRetiredExecutionSession(existing)) await this.releaseLeaseInLock(expectedLease.leaseId);
        const retired = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(key);
        if (!retired || isQualificationRecord(retired) || !isRetiredExecutionSession(retired) ||
            !this.matchesLease(retired.lease, expectedLease))
          throw new Error("MARKED_EXECUTION_CLEANUP_UNAVAILABLE");
        return true as const;
      }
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

  private async releaseLoadedLease(lease: SandboxExecutionLease): Promise<void> {
    const { leaseId } = lease;
    if (isWorkerCheckout(lease.workspaceScope)) {
      const runtime = this.workspaceRuntimes.get(workspaceLeaseKey(lease));
      // A cold owner has no local tasks. Durable closure and physical destroy
      // are still required by cleanupSandbox before issuing retirement.
      if (!runtime) return;
      if (!this.matchesLease(runtime.lease, lease))
        throw new Error("ORIGINAL_EXECUTION_SESSION_UNAVAILABLE");
      await runtime.composed.executionPort.releaseLease(leaseId, { destroySandbox: false });
      return;
    }
    for (const [workspaceKey, runtime] of this.workspaceRuntimes) {
      if (isWorkerCheckout(runtime.lease.workspaceScope)) continue;
      const release = await runtime.composed.executionPort.releaseLease(
        leaseId,
        {
          destroySandbox: false,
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

  async storeExecutionSession(
    sessionId: string,
    session: RuntimeSessionRecord,
  ): Promise<void> {
    this.assertProductPlane();
    const incomingDomain = session.executionDomain ? snapshotExecutionDomain(session.executionDomain) : undefined;
    const incomingPhysical = session.nativeSandboxBinding ? snapshotNativeSandboxPhysicalBinding(session.nativeSandboxBinding) : undefined;
    session = { ...session, ...(incomingPhysical ? { nativeSandboxBinding: incomingPhysical } : {}), workspaceScope: Object.freeze({ ...session.workspaceScope }),
      lease: Object.freeze({ ...session.lease, workspaceScope: Object.freeze({ ...session.lease.workspaceScope }) }),
      ...(incomingDomain ? { executionDomain: incomingDomain } : {}) };
    if (incomingDomain && (session.lease.owner !== sessionId || session.runId !== incomingDomain.scope.runId))
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    await this.ctx.blockConcurrencyWhile(async () => {
      const bindings = await this.ctx.storage.list<PhysicalExecutionSessionRecord>({ prefix: EXECUTION_SESSION_KEY_PREFIX });
      if ([...bindings.values()].some(isQualificationRecord)) throw new Error("QUALIFICATION_PLANE_ONLY");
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
      // Session API updates cannot supply or transplant physical command proof.
      const { workerClosure: _closure, nativeWorkspace: _workspace, nativeCommand: _command, nativeCheckout: _checkout,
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
      if (isWorkerCheckout(session.workspaceScope)) {
        const lease = session.lease;
        if (!sameWorkspaceScope(session.workspaceScope, lease.workspaceScope) || lease.owner !== sessionId ||
            lease.generation !== 0 || !Number.isSafeInteger(lease.expiresAt) || lease.expiresAt <= Date.now())
          throw new Error("ORIGINAL_EXECUTION_SESSION_UNAVAILABLE");
        // An early alarm is harmless. A published row without an alarm can
        // outlive the host that was supposed to release this checkout.
        await this.armWorkerCleanup(lease.expiresAt);
      }
      await this.ctx.storage.put(
        this.getExecutionSessionKey(sessionId),
        { ...incoming, ...native, ...(nativeSandboxBinding ? { nativeSandboxBinding } : {}) },
      );
      await this.scheduleExecutionSessionAlarm();
    });
  }

  async alarm(): Promise<void> {
    if (isQualificationEnvironment(this.env)) return; // No qualification wake/start/recreate path.
    await this.ctx.blockConcurrencyWhile(async () => {
      const records = await this.listExecutionSessions();
      const now = Date.now();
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
            session.cleanupRetryAt === undefined ||
            session.cleanupRetryAt <= now,
        );
        if (due.length === 0) continue;

        const hasLiveReference = group.some(
          ([, session]) =>
            !session.cleanupInProgress && session.lease.expiresAt > now,
        );
        if (hasLiveReference) continue;

        // Re-read durable evidence on each alarm. Neither expiry nor a lost
        // in-memory owner implies that the original transport has settled.
        const worker = group.length === 1 ? group[0] : undefined;
        if (worker && this.workerClosureUnknown(worker[1])) {
          if (worker[1].workerClosure?.escalatedAt === undefined)
            await this.deferWorkerClosure(worker, now);
          continue;
        }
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
  }

  async getExecutionSession(
    sessionId: string,
  ): Promise<RuntimeSessionRecord | null> {
    this.assertProductPlane();
    const session = await this.ctx.storage.get<PhysicalExecutionSessionRecord>(
      this.getExecutionSessionKey(sessionId),
    );
    if (!session || isQualificationRecord(session) || isRetiredExecutionSession(session) || session.cleanupInProgress) return null;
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

  private workerClosureUnknown(row: RuntimeSessionRecord): boolean {
    if (!isWorkerCheckout(row.workspaceScope) || row.executionDomain?.domain !== "legioncode_native") return false;
    try { return !this.hasPositiveNativeClosure(row); }
    catch { return true; }
  }

  private async deferWorkerClosure([key, row]: [string, RuntimeSessionRecord], now: number) {
    const checks = (row.workerClosure?.checks ?? 0) + 1;
    const escalated = checks >= WORKER_CLOSURE_CHECKS;
    // Persist revocation and the independent reconciliation budget before
    // calling a potentially unavailable owner. Keep custody and quota charged.
    const closing: RuntimeSessionRecord = {
      ...row, token: "", cleanupInProgress: true,
      cleanupFailureCode: "ORIGINAL_COMMAND_CLOSURE_UNKNOWN",
      workerClosure: escalated ? { checks, escalatedAt: now } : { checks },
      cleanupRetryAt: escalated ? undefined : now + CLEANUP_RETRY_BASE_MS * 2 ** (checks - 1),
    };
    await this.ctx.storage.put(key, closing);
    if (escalated) console.error("WORKER_ORIGINAL_CLOSURE_REQUIRES_REVIEW");
    if (!row.cleanupInProgress) {
      try { await this.markSandboxCleanupInProgress([[key, closing]]); }
      catch { /* The durable fence and reconciliation deadline remain authoritative. */ }
    }
  }

  private async armWorkerCleanup(deadline: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > deadline) await this.ctx.storage.setAlarm(deadline);
  }

  private async scheduleExecutionSessionAlarm(): Promise<void> {
    const sessions = await this.listExecutionSessions();
    if (sessions.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }

    const now = Date.now();
    let nextAlarm = Number.POSITIVE_INFINITY;
    const bySandbox = new Map<string, RuntimeSessionRecord[]>();
    for (const [, session] of sessions) {
      const group = bySandbox.get(session.lease.sandboxId) ?? [];
      group.push(session);
      bySandbox.set(session.lease.sandboxId, group);
    }

    for (const group of bySandbox.values()) {
      const worker = group.length === 1 ? group[0] : undefined;
      if (worker && this.workerClosureUnknown(worker)) {
        if (worker.workerClosure?.escalatedAt === undefined) {
          const deadline = worker.cleanupInProgress ? worker.cleanupRetryAt ?? now : worker.lease.expiresAt;
          nextAlarm = Math.min(nextAlarm, Math.max(deadline, now + 1));
        }
        continue;
      }
      if (group.some(hasUnsettledNativeCommand)) {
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
        await this.releaseLoadedLease(session.lease);
      }
      await destroySandboxWithTimeout(sandbox, SANDBOX_DESTROY_TIMEOUT_MS);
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
    if (this.hasActiveNativeBootstrap(session.lease) || hasUnsettledNativeCommand(session)) return false;
    const checkout = session.nativeCheckout;
    // Under the cleanup lock, only the exact initial reservation proves
    // non-dispatch. Materialization persists a command and changes phase
    // before any sandbox call. Still require physical destruction below.
    if (checkout?.phase === "reserved") {
      const intent = NativeCheckoutBootstrapIntentSchema.safeParse(checkout.intent);
      return intent.success && intent.data.root === session.lease.workspaceScope.root &&
        checkout.intent.root === session.workspaceScope.root && !!session.nativeSandboxBinding &&
        Object.keys(checkout).every(key => key === "phase" || key === "intent") &&
        session.nativeCommand === undefined && session.nativeWorkspace === undefined &&
        ![...this.nativeCommands.keys()].some(key => key.startsWith(session.lease.leaseId + ":"));
    }
    const taskId = session.nativeCommand?.binding.taskId;
    return !!taskId && nativeClosureEvidence(session.lease.owner, session.lease, taskId, session)?.state === "settled";
  }

  private hasActiveNativeBootstrap(lease: SandboxExecutionLease): boolean {
    return this.nativeCommands.has(`${lease.leaseId}:bootstrap-${lease.owner}`);
  }

  private async retireExecutionSessionRecord(sessionId: string, session: RuntimeSessionRecord): Promise<void> {
    if (hasExecutionDomain(session) && (session.executionDomain?.domain !== "legioncode_native" || !this.hasPositiveNativeClosure(session)))
      throw new Error("MARKED_EXECUTION_CLEANUP_UNAVAILABLE");
    // Same original row is permanent deny/reconciliation history; no TTL or sweep.
    // Only actual physical destruction plus retained original transport settlement
    // reaches this caller. Unknown rows remain closing and count as active.
    await this.ctx.storage.put(this.getExecutionSessionKey(sessionId),
      retiredExecutionBinding(session, session.nativeCheckout?.artifactGit?.receipt,
        session.nativeCheckout?.artifactGit?.preRefClosure));
    const logs = await this.ctx.storage.list({
      prefix: this.getExecutionLogPrefix(sessionId),
    });
    const logKeys = Array.from(logs.keys());
    const keysToDelete = logKeys;
    if (isWorkerCheckout(session.workspaceScope)) keysToDelete.push(WORKER_STOP_PREFIX + session.lease.leaseId);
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
