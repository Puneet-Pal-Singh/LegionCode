import type { NativeContainerPlacementReader, NativeContainerPlacementObservation } from "./NativeContainerPlacementReader";
import type { NativeContainerDeploymentEvidence } from "./NativeContainerDeploymentReader";
import { encodeNativeRuntimePolicy, NATIVE_PRODUCT_RUNTIME_POLICY } from "./NativeDeploymentWire.mjs";
import { snapshotNativeSandboxPhysicalBinding } from "@repo/worker-protocol/private/native-sandbox-binding";
import { NativeCheckoutBootstrapIntentSchema, NativeCheckoutBootstrapReceiptSchema, freezeBootstrap,
  NativeRuntimeObservationSchema, NativeArtifactGitPreRefClosureSchema, NativeArtifactGitReceiptSchema, parseNativeCheckoutReadyEvidence, parseNativeCheckoutGitIdentity,
  type NativeArtifactGitDispatch, type NativeArtifactGitPreRefClosure, type NativeArtifactGitReceipt, type NativeRuntimeObservation, type NativeCheckoutBootstrapIntent, type NativeCheckoutBootstrapReceipt, type NativeCheckoutReadyEvidence,
  type NativeCheckoutGitSnapshotReceipt, type NativeCheckoutSnapshotOperation } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { NativeRuntimePreparationSchema, type NativeRuntimePreparation } from "../qualification/contracts";
import type { ArtifactStorePort } from "../ports/ArtifactStorePort";
import type { SandboxExecutionLease } from "../ports/SandboxExecutionLease";
import type { GitRepositoryMetadataPaths } from "@repo/git-service";
import { NativeCommandClosureSchema, NativeCommandScopeSchema, type NativeCommandClosure, type NativeCommandScope } from "@repo/shared-types/native-command-closure";
import { isWorkerCheckout, validExecutionDomain, type ExecutionDomainSessionFields } from "./ExecutionSessionDomain";
import {
  NativeCommandReceiptSchema, NativeCommandRequestSchema, NativeWorkspaceStateSchema, NativeWorkspaceWriteReceiptSchema,
  sameNativeBinding, sameNativeIdentity,
  type NativeCommandBinding, type NativeCommandCapability, type NativeCommandIdentity,
  type NativeCommandOriginal, type NativeCommandReceipt, type NativeCommandRequest,
  type NativeCommandSpec, type NativeRootIdentity,
  type NativeWorkspaceState, type NativeWorkspaceWriteReceipt,
  type OwnedNativeSandboxPort,
} from "../toolbox/contracts/OwnedSandboxCommand";

export interface NativeCommandIntent {
  kind: "workspace_prepare" | "file_write" | "command";
  binding: NativeCommandBinding;
  phase: "dispatching" | "prepared" | "gate_dispatching" | "scope_closed" | "settled" | "unknown";
  controlToken: string;
  request?: NativeCommandRequest;
  identity?: NativeCommandIdentity;
  receipt?: Omit<NativeCommandReceipt, "stdout" | "stderr">;
  receiptArtifact?: { id: string; sha256: string; size: number };
  originalTransportSettled?: true;
  stopRequested?: true;
  writeReceipt?: NativeWorkspaceWriteReceipt;
  writeReceiptSha256?: string;
  writeIntent?: { path: string; bytes: number; sha256: string };
}
export interface NativeCheckoutState {
  intent: NativeCheckoutBootstrapIntent;
  phase: "reserved" | "dispatching" | "materialized" | "unknown";
  receipt?: NativeCheckoutBootstrapReceipt;
  artifact?: { id: string; sha256: string; size: number };
  runtime?: NativeCheckoutReadyEvidence["runtime"];
  deploymentEvidence?: NativeContainerDeploymentEvidence;
  runtimeQualificationNonce?: string;
  runtimePreparation?: NativeRuntimePreparation;
  runtimeCommandReceipt?: NativeCommandReceipt;
  runtimeObservation?: { evidence: NativeRuntimeObservation; artifact: { id: string; sha256: string } };
  placementObservation?: { observation: NativeContainerPlacementObservation; artifact: { id: string; sha256: string; size: number } };
  artifactGit?: {
    phase: "active" | "settled" | "closed_before_ref" | "unknown";
    dispatch: NativeArtifactGitDispatch;
    permitExpiresAt: number;
    rawStarted?: true;
    receipt?: NativeArtifactGitReceipt;
    preRefClosure?: NativeArtifactGitPreRefClosure;
  };
  snapshotGit?: {
    start?: NativeCheckoutGitSnapshotReceipt;
    terminal?: NativeCheckoutGitSnapshotReceipt;
    completedDiff?: string;
    stopped?: string;
    active?: {
      operation: Exclude<NativeCheckoutSnapshotOperation, { kind: "stop" }>;
      phase: "reserved" | "running" | "unknown";
      expiresAt: number;
    };
  };

  rawStarted?: true;
}
export interface NativeSessionFields {
  nativeCheckout?: NativeCheckoutState;
  nativeWorkspace?: NativeWorkspaceState;
  nativeCommand?: NativeCommandIntent;
}
interface Session extends NativeSessionFields, ExecutionDomainSessionFields {
  lease: SandboxExecutionLease;
  workspaceScope: SandboxExecutionLease["workspaceScope"];
  cleanupInProgress?: boolean;
  expiresAt?: number;
}
/** Trusted bootstrap transport/FD settlement is not untrusted containment closure. */
export interface NativeBootstrapTransportSettlement {
  readonly kind: "bootstrap_transport";
  readonly receipt: NativeCheckoutBootstrapReceipt;
  readonly artifact: Readonly<{ id: string; sha256: string; size: number }>;
}
const prefix = "execution:session:";
const runtimePayload = ["/usr/local/libexec/legioncode-command-supervisor", "--native-runtime-payload"] as const;
const maxRuntimeProofBytes = 128 * 1024;

/** Same persisted execution session and physical writer; no parallel lifecycle. */
export class OwnedNativeCommandSession implements NativeCommandCapability {
  private original: Promise<unknown> | undefined;
  private readonly operations = new Set<Promise<unknown>>();
  private stopped = false;
  private dispatched = false;
  private reservationPending = false;
  private stopRequested = false;
  private materializedDeployment?: NativeContainerDeploymentEvidence;
  private readySettlement?: Promise<NativeCheckoutReadyEvidence>;
  private qualificationTransportUnconfirmed = false;
  private settledBootstrap?: NativeBootstrapTransportSettlement;
  // Commands retain their immutable R2 artifact. Fixed writes retain the
  // verified inline receipt in the session. Both keep the exact task proof
  // even after the next owner replaces the durable command slot.
  private settledOriginal?: Readonly<{
    closure: NativeCommandClosure;
    artifact?: Readonly<NonNullable<NativeCommandIntent["receiptArtifact"]>>;
  }>;

  constructor(private readonly input: {
    state: DurableObjectState; sessionId: string; lease: SandboxExecutionLease; taskId: string;
    sandbox: OwnedNativeSandboxPort; artifacts: ArtifactStorePort;
    workerStop?: AbortController;
  }) {}

  /** One-shot materialization of the plan admitted by the original session API.
   * The Git credential owner supplies only its private canonical Git environment. */
  materializeCheckout(authEnvironment?: Readonly<Record<string, string>>, deployment?: NativeContainerDeploymentEvidence) {
    const claim = deployment && Object.freeze({ ...deployment });
    return this.track(async () => {
      if (!claim || !isCurrentDeployment(claim, Date.now())) throw unavailable();
      const session = await this.read();
      const checkout = session.nativeCheckout;
      const materialize = this.input.sandbox.materializeNativeCheckout;
      if (!checkout || checkout.phase !== "reserved" || !materialize) throw unavailable();
      const intent = freezeBootstrap(NativeCheckoutBootstrapIntentSchema.parse(checkout.intent));
      if (intent.root !== this.input.lease.workspaceScope.root) throw unavailable();
      const command = this.intent("workspace_prepare");
      await this.reserve(command);
      await this.update(command.binding.nonce, current => {
        if (current.nativeCheckout?.phase !== "reserved" || JSON.stringify(current.nativeCheckout.intent) !== JSON.stringify(intent)) throw unavailable();
        return { ...current, nativeCheckout: { intent, phase: "dispatching" } };
      });
      try {
        const current = await this.read();
        if (this.stopped || current.nativeCommand?.stopRequested || !isCurrentDeployment(claim, Date.now())) throw unavailable();
        const original = materialize.call(this.input.sandbox, {
          binding: command.binding, physicalBinding: snapshotNativeSandboxPhysicalBinding(session.nativeSandboxBinding),
          intent, authEnvironment, physicalOwnerId: this.input.state.id.toString(),
          archiveOwner: intent.prepared ? session.executionDomain?.scope.userId : undefined,
          expectedImageReference: claim.imageReference, expectedHelperSha256: claim.helperSha256,
          expectedWorkerVersionId: claim.workerVersionId, expectedDeploymentExpiresAt: claim.expiresAt,
        });
        this.original = original;
        const completed = await original;
        if (this.stopped || (await this.read()).nativeCommand?.stopRequested) throw unavailable();
        const receipt = freezeBootstrap(NativeCheckoutBootstrapReceiptSchema.parse(completed.receipt));
        const workspace = NativeWorkspaceStateSchema.parse(completed.workspace);
        const runtimePreparation = NativeRuntimePreparationSchema.parse(completed.runtimePreparation);
        if (JSON.stringify(receipt.physicalBinding) !== JSON.stringify(session.nativeSandboxBinding) ||
          JSON.stringify(runtimePreparation.physicalBinding) !== JSON.stringify(session.nativeSandboxBinding) ||
          runtimePreparation.imageReference !== claim.imageReference || runtimePreparation.imageDigest !== claim.imageDigest ||
          runtimePreparation.observation.helperSha256 !== claim.helperSha256 || receipt.observation.helperSha256 !== claim.helperSha256 ||
          !sameNativeBinding(receipt.observation.binding, command.binding) || JSON.stringify(receipt.intent) !== JSON.stringify(intent) ||
          workspace.root.device !== receipt.observation.root.device || workspace.root.inode !== receipt.observation.root.inode ||
          workspace.sandboxBootId !== receipt.observation.sandboxBootId || workspace.metadata.identity !== receipt.metadataIdentity) throw unavailable();
        const bytes = new TextEncoder().encode(JSON.stringify(receipt)), sha256 = await digest(bytes);
        const uploaded = await this.input.artifacts.upload({ sessionId: this.input.sessionId, contentType: "application/json", data: bytes });
        const stored = await this.input.artifacts.download(uploaded.id, this.input.sessionId);
        if (!stored || stored.byteLength !== bytes.byteLength || await digest(stored) !== sha256) throw unavailable();
        const artifact = { id: uploaded.id, sha256, size: bytes.byteLength };
        await this.update(command.binding.nonce, current => {
          const now = Date.now();
          // Recheck after artifact I/O, inside the same serialized write that
          // publishes materialization. Never overwrite a concurrent Stop fence.
          if (this.stopped || current.cleanupInProgress || current.nativeCommand?.stopRequested ||
            current.nativeCommand?.phase !== "dispatching" || current.nativeCheckout?.phase !== "dispatching" ||
            JSON.stringify(current.nativeCheckout.intent) !== JSON.stringify(intent) ||
            !isCurrentDeployment(claim, now) || current.expiresAt === undefined ||
            current.expiresAt <= now || current.lease.expiresAt <= now) throw unavailable();
          return { ...current, nativeWorkspace: workspace,
            nativeCheckout: { ...current.nativeCheckout, phase: "materialized", receipt, artifact, runtimePreparation },
            nativeCommand: { ...current.nativeCommand, phase: "settled", originalTransportSettled: true } };
        });
        this.materializedDeployment = claim;
        this.settledBootstrap = freezeBootstrap({ kind: "bootstrap_transport", receipt, artifact });
        this.original = undefined;
        return receipt;
      } catch {
        await this.update(command.binding.nonce, current => ({ ...current,
          nativeCheckout: { ...current.nativeCheckout, intent, phase: "unknown" }, nativeCommand: { ...current.nativeCommand!, phase: "unknown" } }));
        throw unavailable();
      }
    });
  }

  prepareWorkspace(metadataPaths: GitRepositoryMetadataPaths): Promise<NativeRootIdentity> {
    return this.track(() => this.prepareOwnedWorkspace(metadataPaths));
  }

  private async prepareOwnedWorkspace(metadataPaths: GitRepositoryMetadataPaths): Promise<NativeRootIdentity> {
    if (this.stopped || this.original) throw unavailable();
    if (metadataPaths.workspaceRoot !== this.input.lease.workspaceScope.root) throw unavailable();
    const intent = this.intent("workspace_prepare");
    const { original } = await this.createPhysical(intent, () => this.input.sandbox.prepareNativeWorkspace({
      binding: intent.binding, root: this.input.lease.workspaceScope.root, metadataPaths,
    }));
    try {
      const prepared = await original;
      await this.update(intent.binding.nonce, session => ({ ...session,
        nativeWorkspace: { root: prepared.root, sandboxBootId: prepared.sandboxBootId, metadata: prepared.metadata },
        nativeCommand: { ...intent, phase: "settled", originalTransportSettled: true },
      }));
      this.original = undefined;
      return prepared.root;
    } catch {
      await this.markUnknown(intent.binding.nonce);
      throw unavailable();
    }
  }

  produceNativeRuntimeObservation() {
    return this.track(async () => {
      const before = await this.read();
      const checkout = before.nativeCheckout;
      const deployment = this.materializedDeployment;
      if (!checkout?.receipt || !checkout.artifact || checkout.phase !== "materialized" || checkout.runtime || checkout.runtimeObservation ||
        !deployment || before.expiresAt === undefined) throw unavailable();
      const preparation = NativeRuntimePreparationSchema.parse(checkout.runtimePreparation);
      if (!sameNativeBinding(preparation.observation.binding.native, checkout.receipt.observation.binding) ||
        preparation.observation.sandboxBootId !== checkout.receipt.observation.sandboxBootId ||
        preparation.observation.helperSha256 !== checkout.receipt.observation.helperSha256) throw unavailable();
      const timeoutMs = Math.min(deployment.expiresAt, before.expiresAt, before.lease.expiresAt) - Date.now();
      if (timeoutMs < 100) throw unavailable();
      const result = await this.executeOwned({ argv: [...runtimePayload], timeoutMs: Math.min(30_000, timeoutMs) });
      if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
      const observedPolicySha256 = await readObservedPolicySha(result.stdout);
      const current = await this.read();
      const command = current.nativeCommand;
      if (!this.settledOriginal || command?.phase !== "settled" || !command.identity || !command.receiptArtifact) throw unavailable();
      const commandBytes = await this.input.artifacts.download(command.receiptArtifact.id, this.input.sessionId);
      if (!commandBytes || commandBytes.byteLength !== command.receiptArtifact.size || await digest(commandBytes) !== command.receiptArtifact.sha256) throw unavailable();
      const commandReceipt = NativeCommandReceiptSchema.parse(JSON.parse(new TextDecoder().decode(commandBytes)));
      if (commandReceipt.state !== "closed" || !commandReceipt.admission || commandReceipt.exitCode !== 0 || !commandReceipt.gateClosed || commandReceipt.outputLimited ||
        !commandReceipt.identity || !sameNativeBinding(commandReceipt.binding, command.binding) || !sameNativeIdentity(commandReceipt.identity, command.identity)) throw unavailable();
      const uploadVerified = async (value: unknown) => {
        const bytes = new TextEncoder().encode(JSON.stringify(value)), sha256 = await digest(bytes);
        const uploaded = await this.input.artifacts.upload({ sessionId: this.input.sessionId, contentType: "application/json", data: bytes });
        const readback = await this.input.artifacts.download(uploaded.id, this.input.sessionId);
        if (!readback || readback.byteLength !== bytes.byteLength || await digest(readback) !== sha256) throw unavailable();
        return { id: uploaded.id, sha256 };
      };
      const resourceArtifact = await uploadVerified(preparation);
      const identity = command.identity, binding = checkout.receipt.observation.binding;
      const proof = { physicalBinding: preparation.physicalBinding, providerImageReference: preparation.imageReference, providerImageDigestReference: preparation.imageDigest, helperSha256: preparation.observation.helperSha256,
        observedPolicySha256, sandboxObjectId: preparation.sandboxObjectId,
        binding, commandBinding: command.binding, resourceArtifactId: resourceArtifact.id, resourceSha256: resourceArtifact.sha256,
        commandArtifactId: command.receiptArtifact.id, commandSha256: command.receiptArtifact.sha256,
        sandboxBootId: identity.bootId, kernelRelease: checkout.receipt.observation.kernelRelease,
        executionDomainDigest: binding.executionDomainDigest, sessionId: binding.sessionId, leaseId: binding.leaseId, sandboxId: binding.sandboxId,
        generation: binding.generation, root: identity.root, metadataIdentity: identity.metadataIdentity,
        namespace: { device: identity.namespaceDevice, inode: identity.namespaceInode, initHostPid: identity.initHostPid },
        cgroup: identity.cgroup, limits: identity.limits };
      const evidence = freezeBootstrap(NativeRuntimeObservationSchema.parse(proof));
      const runtimeArtifact = await uploadVerified(evidence);
      await this.update(command.binding.nonce, row => {
        if (this.stopped || row.cleanupInProgress || row.nativeCommand?.stopRequested || row.expiresAt === undefined ||
          row.expiresAt <= Date.now() || row.lease.expiresAt <= Date.now() || row.nativeCommand?.phase !== "settled" ||
          row.nativeCheckout?.phase !== "materialized" || row.nativeCheckout.runtime) throw unavailable();
        return { ...row, nativeCheckout: { ...row.nativeCheckout, runtimeObservation: { evidence, artifact: runtimeArtifact }, runtimeCommandReceipt: commandReceipt } };
      });
      return evidence;
    });
  }

  /** This host-side GET is registered before fetch in the SAME operation loan.
   * Linking the guest artifact records observation order, not a same-boot image
   * attestation. Neither this record nor its artifact is Native Ready evidence. */
  observeNativeContainerPlacement(reader: NativeContainerPlacementReader) {
    return this.track(async () => {
      const before = await this.read();
      const checkout = before.nativeCheckout;
      const guest = checkout?.runtimeObservation;
      const command = before.nativeCommand;
      if (!guest || !command || !checkout.receipt || checkout.phase !== "materialized" ||
        checkout.runtime || checkout.placementObservation || command.phase !== "settled") throw unavailable();
      const evidence = freezeBootstrap(NativeRuntimeObservationSchema.parse(guest.evidence));
      const physical = snapshotNativeSandboxPhysicalBinding(before.nativeSandboxBinding);
      if (JSON.stringify(physical) !== JSON.stringify(evidence.physicalBinding) ||
        !sameNativeBinding(command.binding, evidence.commandBinding)) throw unavailable();
      const guestSnapshot = JSON.stringify(guest);
      const assertCurrent = (row: Session) => {
        if (this.stopped || row.cleanupInProgress || row.nativeCommand?.stopRequested || row.expiresAt === undefined ||
          row.expiresAt <= Date.now() || row.lease.expiresAt <= Date.now() || row.nativeCommand?.phase !== "settled" ||
          !sameNativeBinding(row.nativeCommand.binding, command.binding) || row.nativeCheckout?.phase !== "materialized" ||
          row.nativeCheckout.runtime || row.nativeCheckout.placementObservation ||
          JSON.stringify(row.nativeCheckout.runtimeObservation) !== guestSnapshot ||
          JSON.stringify(row.nativeSandboxBinding) !== JSON.stringify(physical)) throw unavailable();
      };
      assertCurrent(before);
      // read() also rechecks the original lease, complete scope and domain after
      // each await; it never resolves or creates a replacement sandbox.
      const observation = await reader.read(physical);
      assertCurrent(await this.read());
      if (observation.actorId !== physical.sandboxObjectId) throw unavailable();
      const bytes = new TextEncoder().encode(JSON.stringify({
        version: 1, kind: "native_placement_observation", qualifying: false,
        binding: evidence.commandBinding, physicalBinding: physical,
        guestObservationArtifact: guest.artifact, observation,
      }));
      const sha256 = await digest(bytes);
      assertCurrent(await this.read());
      const uploaded = await this.input.artifacts.upload({ sessionId: this.input.sessionId, contentType: "application/json", data: bytes });
      assertCurrent(await this.read());
      if (!uploaded.id.startsWith(`artifacts/${this.input.sessionId}/`) || uploaded.sessionId !== this.input.sessionId) throw unavailable();
      const readback = await this.input.artifacts.download(uploaded.id, this.input.sessionId);
      assertCurrent(await this.read());
      if (!readback || readback.byteLength !== bytes.byteLength || await digest(readback) !== sha256) throw unavailable();
      assertCurrent(await this.read());
      const artifact = { id: uploaded.id, sha256, size: bytes.byteLength };
      await this.update(command.binding.nonce, row => {
        assertCurrent(row);
        return { ...row, nativeCheckout: { ...row.nativeCheckout!, placementObservation: { observation, artifact } } };
      });
      return observation;
    }, "observation");
  }

  qualifyNativeRuntime(deployment: NativeContainerDeploymentEvidence): Promise<NativeCheckoutReadyEvidence> {
    if (this.readySettlement) return Promise.reject(unavailable());
    const settlement = this.qualifyNativeRuntimeOriginal(deployment);
    this.readySettlement = settlement;
    const settled = () => { if (this.readySettlement === settlement) this.readySettlement = undefined; };
    void settlement.then(settled, settled);
    return settlement;
  }

  private async qualifyNativeRuntimeOriginal(deployment: NativeContainerDeploymentEvidence): Promise<NativeCheckoutReadyEvidence> {
    const claim = this.materializedDeployment;
    if (!claim || JSON.stringify(deployment) !== JSON.stringify(claim)) throw unavailable();
    const { evidence, assertUnchanged } = await this.track(async () => {
      const before = await this.read();
      const checkout = before.nativeCheckout;
      const command = before.nativeCommand;
      const original = this.settledOriginal;
      const verifyCandidate = this.input.sandbox.verifyNativeRuntimeCandidate;
      if (!checkout?.receipt || !checkout.artifact || checkout.phase !== "materialized" || checkout.runtime || checkout.deploymentEvidence ||
        checkout.runtimeQualificationNonce !== undefined ||
        !checkout.runtimeObservation || !checkout.placementObservation || !checkout.runtimeCommandReceipt ||
        !command?.identity || !command.receiptArtifact || !original?.artifact || !verifyCandidate ||
        JSON.stringify(command.request?.argv) !== JSON.stringify(runtimePayload)) throw unavailable();
      const { receipt: bootstrap, artifact, runtimeObservation, placementObservation } = checkout;
      const closure = nativeClosureEvidence(this.input.sessionId, this.input.lease, this.input.taskId, before);
      if (closure?.state !== "settled" || JSON.stringify(closure) !== JSON.stringify(original.closure) ||
        JSON.stringify(command.receiptArtifact) !== JSON.stringify(original.artifact)) throw unavailable();

      let originalRow = JSON.stringify(before);
      const assertUnchanged = (row: Session) => {
        if (this.materializedDeployment !== claim || this.settledOriginal !== original ||
          JSON.stringify(row) !== originalRow) throw unavailable();
        this.assertReadyLifetime(row, claim);
      };
      // Persist the exact original obligation before any qualifying I/O. A
      // restarted owner cannot infer that the candidate observation closed.
      await this.update(command.binding.nonce, row => {
        assertUnchanged(row);
        const marked = { ...row, nativeCheckout: { ...checkout, runtimeQualificationNonce: command.binding.nonce } };
        originalRow = JSON.stringify(marked);
        this.qualificationTransportUnconfirmed = true;
        return marked;
      });
      assertUnchanged(await this.read());
      const preparation = NativeRuntimePreparationSchema.parse(checkout.runtimePreparation);
      const physical = snapshotNativeSandboxPhysicalBinding(before.nativeSandboxBinding);
      const placement = placementObservation.observation;
      const guest = NativeRuntimeObservationSchema.parse(await this.readVerifiedRuntimeArtifact(runtimeObservation.artifact));
      const { providerImageReference, providerImageDigestReference, observedPolicySha256, sandboxObjectId, ...guestProof } = guest;
      const { binding, commandBinding, sandboxBootId, helperSha256 } = guestProof;
      if (JSON.stringify(guest) !== JSON.stringify(NativeRuntimeObservationSchema.parse(runtimeObservation.evidence)) ||
        JSON.stringify(guest.physicalBinding) !== JSON.stringify(physical) ||
        JSON.stringify(preparation.physicalBinding) !== JSON.stringify(physical) ||
        !sameNativeBinding(binding, bootstrap.observation.binding) ||
        !sameNativeBinding(binding, preparation.observation.binding.native) || !sameNativeBinding(commandBinding, command.binding) ||
        sandboxObjectId !== physical.sandboxObjectId || preparation.sandboxObjectId !== sandboxObjectId ||
        sandboxBootId !== closure.sandboxBootId || sandboxBootId !== preparation.observation.sandboxBootId ||
        helperSha256 !== claim.helperSha256 || helperSha256 !== preparation.observation.helperSha256 ||
        providerImageReference !== claim.imageReference || preparation.imageReference !== claim.imageReference ||
        providerImageDigestReference !== claim.imageDigest || preparation.imageDigest !== claim.imageDigest ||
        observedPolicySha256 !== claim.policySha256 || placement.accountId !== claim.accountId ||
        placement.applicationId !== claim.applicationId || placement.actorId !== sandboxObjectId ||
        placement.status.state !== "running" || placement.imageReference !== claim.imageReference ||
        // Durable Object-managed containers choose their profile at start().
        // Confirm the live Basic assignment before admitting any user command.
        placement.configuration?.vcpu !== 0.25 || placement.configuration.memory !== 1024 ||
        placement.configuration.disk !== 4000 ||
        placement.requestedAt < claim.issuedAt || placement.completedAt < placement.requestedAt ||
        placement.completedAt > Date.now()) throw unavailable();

      const receipt = NativeCommandReceiptSchema.parse(await this.readVerifiedRuntimeArtifact(original.artifact));
      if (JSON.stringify(receipt) !== JSON.stringify(NativeCommandReceiptSchema.parse(checkout.runtimeCommandReceipt)) ||
        !sameNativeBinding(receipt.binding, commandBinding) || !receipt.identity || !sameNativeIdentity(receipt.identity, command.identity) ||
        receipt.state !== "closed" || !receipt.gateClosed || !receipt.admission || receipt.outputLimited || receipt.exitCode !== 0 ||
        decodeOutput(receipt.stderr) !== "" || guest.commandArtifactId !== original.artifact.id ||
        guest.commandSha256 !== original.artifact.sha256 || await readObservedPolicySha(decodeOutput(receipt.stdout)) !== observedPolicySha256)
        throw unavailable();
      const identity = receipt.identity;
      if (!sameNativeIdentity(identity, { bootId: sandboxBootId, root: guest.root, metadataIdentity: guest.metadataIdentity,
        namespaceDevice: guest.namespace.device, namespaceInode: guest.namespace.inode, initHostPid: guest.namespace.initHostPid,
        cgroup: guest.cgroup, limits: guest.limits })) throw unavailable();

      const runtimeProof = { ...guestProof, imageDigest: claim.imageDigest, policySha256: observedPolicySha256 };
      const bytes = new TextEncoder().encode(JSON.stringify(runtimeProof));
      if (bytes.byteLength > maxRuntimeProofBytes) throw unavailable();
      const sha256 = await digest(bytes);
      assertUnchanged(await this.read());
      const uploaded = await this.input.artifacts.upload({ sessionId: this.input.sessionId, contentType: "application/json", data: bytes });
      if (uploaded.sessionId !== this.input.sessionId || uploaded.size !== bytes.byteLength) throw unavailable();
      await this.readVerifiedRuntimeArtifact({ id: uploaded.id, sha256, size: bytes.byteLength });
      const evidence = parseNativeCheckoutReadyEvidence({ bootstrap, artifact,
        runtime: { ...runtimeProof, receiptArtifactId: uploaded.id, receiptSha256: sha256 } });
      assertUnchanged(await this.read());
      await verifyCandidate.call(this.input.sandbox, commandBinding, preparation);
      this.qualificationTransportUnconfirmed = false;
      assertUnchanged(await this.read());
      return { evidence, assertUnchanged };
    }, "observation");

    await this.drainOriginalOperations();
    if (!await this.awaitClosure()) throw unavailable();
    let readyRow: string | undefined;
    await this.update(evidence.runtime.commandBinding.nonce, row => {
      assertUnchanged(row);
      if (!row.nativeCheckout) throw unavailable();
      const nativeCheckout = { ...row.nativeCheckout, runtime: evidence.runtime, deploymentEvidence: claim };
      delete nativeCheckout.runtimeQualificationNonce;
      const next = { ...row, nativeCheckout };
      readyRow = JSON.stringify(next);
      return next;
    });
    const current = await this.read();
    this.assertReadyLifetime(current, claim);
    if (JSON.stringify(current) !== readyRow || current.lease.executionDomainDigest !== evidence.runtime.executionDomainDigest)
      throw unavailable();
    return evidence;
  }

  execute(spec: NativeCommandSpec) { return this.track(() => this.executeOwned(spec)); }

  private async executeOwned(spec: NativeCommandSpec) {
    if (this.stopped || this.original) throw unavailable();
    const session = await this.read();
    if (!session.nativeWorkspace) throw new Error("NATIVE_WORKSPACE_PROTECTION_REQUIRED");
    const intent = this.intent("command");
    const root = this.input.lease.workspaceScope.root;
    const cwd = path.posix.relative(root, spec.cwd ?? root) || ".";
    if (cwd === ".." || cwd.startsWith("../") || path.posix.isAbsolute(cwd)) throw unavailable();
    const environment = Object.fromEntries(Object.entries(spec.env ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const request = NativeCommandRequestSchema.parse({
      version: 1, binding: intent.binding, controlToken: intent.controlToken,
      root, expectedRoot: session.nativeWorkspace.root, metadata: session.nativeWorkspace.metadata,
      expectedBootId: session.nativeWorkspace.sandboxBootId,
      cwd, argv: spec.argv, environment, timeoutMs: spec.timeoutMs ?? 30_000,
      outputLimit: 4 * 1024 * 1024,
      limits: { memoryBytes: 512 * 1024 * 1024, pids: 128, cpuQuotaMicros: 100_000, cpuPeriodMicros: 100_000 },
    });
    if (new TextEncoder().encode(JSON.stringify(request)).byteLength > 64 * 1024) throw unavailable();
    intent.request = request;
    const { original } = await this.createPhysical(intent, () => this.input.sandbox.executeNativeCommand(request));
    let originalOutcome: PromiseSettledResult<NativeCommandOriginal> | undefined;
    void original.then(value => { originalOutcome = { status: "fulfilled", value }; }, reason => { originalOutcome = { status: "rejected", reason }; });
    try {
      let receipt: NativeCommandReceipt | undefined;
      const deadline = Date.now() + request.timeoutMs + 20_000;
      while (Date.now() < deadline) {
        if (originalOutcome) throw unavailable(); // Cannot replace the original loan after failure.
        try { receipt = await this.control(intent, "status"); }
        catch { await pause(); continue; }
        if (receipt.state === "unknown") throw unavailable();
        if (receipt.identity && !intent.identity) {
          this.assertPreparedIdentity(request, receipt.identity);
          intent.identity = receipt.identity;
          await this.patch(intent.binding.nonce, { identity: intent.identity, phase: "prepared" });
        }
        if (intent.identity && (!receipt.identity || !sameNativeIdentity(intent.identity, receipt.identity))) throw unavailable();
        if (this.stopped || (await this.read(true)).cleanupInProgress || (await this.read(true)).nativeCommand?.stopRequested ||
          this.input.lease.expiresAt <= Date.now()) {
          await this.control(intent, "stop");
        } else if (receipt.state === "prepared") {
          // Do not retry this request if its response is lost. Persisted intent
          // plus subsequent status observation determines what actually happened.
          const current = await this.read(true);
          if (originalOutcome) throw unavailable();
          if (current.nativeCommand?.phase !== "gate_dispatching") {
            await this.patch(intent.binding.nonce, { phase: "gate_dispatching" });
            try { await this.control(intent, "start"); } catch { /* Observe the same gate; never redispatch it. */ }
          }
        }
        if (receipt.state === "closed" || receipt.state === "not_started") break;
        await pause();
      }
      if (!receipt || (receipt.state !== "closed" && receipt.state !== "not_started") || !receipt.gateClosed ||
        !receipt.identity || !intent.identity) throw unavailable();
      const bytes = new TextEncoder().encode(JSON.stringify(receipt));
      const sha256 = await digest(bytes);
      const artifact = await this.input.artifacts.upload({
        sessionId: this.input.sessionId, contentType: "application/json", data: bytes,
        metadata: { kind: "native-command-receipt", nonce: intent.binding.nonce, sha256 },
      });
      const persisted = await this.input.artifacts.download(artifact.id, this.input.sessionId);
      if (!persisted || await digest(persisted) !== sha256) throw unavailable();
      const { stdout: _stdout, stderr: _stderr, ...smallReceipt } = receipt;
      await this.patch(intent.binding.nonce, {
        phase: "scope_closed", receipt: smallReceipt,
        receiptArtifact: { id: artifact.id, sha256, size: bytes.byteLength },
      });
      await this.control(intent, "ack");
      const result = await original;
      if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
      const final = NativeCommandReceiptSchema.parse(JSON.parse(result.stdout));
      if (await digest(new TextEncoder().encode(JSON.stringify(final))) !== sha256) throw unavailable();
      await this.settleOriginal(intent);
      this.original = undefined;
      return {
        ...(receipt.state === "closed" && receipt.admission && !receipt.reason && !receipt.outputLimited &&
          receipt.exitCode !== undefined && receipt.exitCode >= 0 ? { confirmedExit: true as const } : {}),
        exitCode: receipt.exitCode ?? (receipt.admission ? 1 : 126),
        stdout: decodeOutput(receipt.stdout), stderr: decodeOutput(receipt.stderr),
      };
    } catch {
      await this.markUnknown(intent.binding.nonce);
      // Keep the original promise pinned. Losing a response or restarting an
      // isolate never creates proof of original EOF or permission to rerun.
      throw unavailable();
    }
  }

  writeFile(target: string, content: string, options: { exclusive?: boolean } = {}): Promise<void> {
    return this.track(() => this.writeOwnedFile(target, content, options));
  }

  private async writeOwnedFile(target: string, content: string, options: { exclusive?: boolean }): Promise<void> {
    if (this.stopped || this.original) throw unavailable();
    const write = this.input.sandbox.writeNativeWorkspaceFile;
    if (typeof write !== "function") throw unavailable();
    const session = await this.read();
    if (!session.nativeWorkspace) throw unavailable();
    const relative = path.posix.relative(this.input.lease.workspaceScope.root, target);
    const bytes = new TextEncoder().encode(content);
    if (!relative || relative === ".." || relative.startsWith("../") || path.posix.isAbsolute(relative) || bytes.byteLength > 200_000) throw unavailable();
    const intent = this.intent("file_write");
    intent.writeIntent = { path: relative, bytes: bytes.byteLength, sha256: await digest(bytes) };
    const workspace = session.nativeWorkspace;
    const { original } = await this.createPhysical(intent, () => write.call(this.input.sandbox, {
      binding: intent.binding, root: this.input.lease.workspaceScope.root,
      expectedRoot: workspace.root, expectedBootId: workspace.sandboxBootId,
      metadata: workspace.metadata, path: relative, content, exclusive: options.exclusive === true,
    }));
    try {
      const receipt = await original;
      if (!sameNativeBinding(receipt.binding, intent.binding) || receipt.root.device !== session.nativeWorkspace.root.device ||
        receipt.root.inode !== session.nativeWorkspace.root.inode || receipt.sandboxBootId !== session.nativeWorkspace.sandboxBootId ||
        receipt.metadataIdentity !== session.nativeWorkspace.metadata.identity || receipt.path !== relative ||
        receipt.bytes !== bytes.byteLength || receipt.sha256 !== intent.writeIntent.sha256) throw unavailable();
      if (this.input.workerStop) await this.settleOriginal(intent, NativeWorkspaceWriteReceiptSchema.parse(receipt));
      else await this.patch(intent.binding.nonce, { phase: "settled", originalTransportSettled: true, writeReceipt: receipt });
      this.original = undefined;
    } catch { await this.markUnknown(intent.binding.nonce); throw unavailable(); }
  }

  // Called only after the original RPC has returned and its result has been
  // verified. Persist the same evidence the adapter and cold retirement use.
  private async settleOriginal(intent: NativeCommandIntent, write?: NativeWorkspaceWriteReceipt): Promise<void> {
    await this.input.state.blockConcurrencyWhile(async () => {
      const current = await this.read(true);
      const command = current.nativeCommand;
      if (!command || !sameNativeBinding(command.binding, intent.binding) || command.kind !== intent.kind ||
          (write ? command.kind !== "file_write" || command.phase !== "dispatching"
            : command.kind !== "command" || command.phase !== "scope_closed" || !command.receiptArtifact)) throw unavailable();
      const settled = { ...current, nativeCommand: { ...command,
        ...(write ? { writeReceipt: write, writeReceiptSha256: writeDigest(write) } : {}),
        phase: "settled" as const, originalTransportSettled: true as const } };
      const closure = nativeClosureEvidence(this.input.sessionId, this.input.lease, this.input.taskId, settled);
      if (closure?.state !== "settled") throw unavailable();
      // A closing worker may already have exhausted its alarm budget.
      // Arm first under the same concurrency gate so losing the owner
      // cannot publish positive proof without a durable cleanup wakeup.
      if (current.cleanupInProgress && isWorkerCheckout(current.workspaceScope)) {
        const storage = this.input.state.storage;
        const alarm = await storage.getAlarm();
        const wake = Date.now() + 1;
        if (alarm === null || alarm > wake) await storage.setAlarm(wake);
      }
      await this.input.state.storage.put(prefix + this.input.sessionId, settled);
      this.settledOriginal = Object.freeze({
        closure: freezeOriginalEvidence(closure),
        ...(command.receiptArtifact ? { artifact: Object.freeze({ ...command.receiptArtifact }) } : {}),
      });
    });
  }

  async drainOriginalOperations(): Promise<void> {
    // Once the plugin observer settles it cannot create another operation.
    this.stopped = true;
    await Promise.allSettled([...this.operations]);
  }

  cancelTask(): Promise<boolean> {
    // Adapter settlement also calls stop(). Only explicit worker cancellation
    // can certify that a task ended before its first physical operation.
    this.input.workerStop?.abort();
    return this.stop();
  }

  cancelledBeforeDispatch(leaseId: string, taskId: string): boolean {
    return this.input.workerStop?.signal.aborted === true && this.stopped &&
      this.input.lease.leaseId === leaseId && this.input.taskId === taskId &&
      !this.dispatched && !this.reservationPending && !this.original && !this.operations.size;
  }

  async stop(): Promise<boolean> {
    this.stopRequested = true;
    this.stopped = true;
    if (this.input.workerStop && !this.original) {
      // A reservation still in preparation owns its rollback. Never send
      // control to a supervisor that has not been created.
      await this.drainOriginalOperations();
      return this.cancelledBeforeDispatch(this.input.lease.leaseId, this.input.taskId) || this.awaitClosure();
    }
    // The payload may already be closed while its original placement, proof
    // reread, or final Ready write is still draining under this owner.
    const settlement = this.readySettlement;
    if (settlement) await Promise.allSettled([settlement]);
    if (!this.materializedDeployment && this.settledOriginal && !this.original && this.operations.size === 0) return true;
    const session = await this.read(true);
    const intent = session.nativeCommand;
    const closure = this.settledOriginal?.closure;
    if (this.materializedDeployment && closure?.state === "settled" && intent?.binding.nonce === closure.nonce) {
      // Stop may arrive after the Ready write begins. Wait for that write, then
      // record Stop against the same original without reopening its lease.
      await this.patch(closure.nonce, { stopRequested: true });
    }
    if (session.nativeCheckout?.runtimeQualificationNonce !== undefined) return false;
    if (!intent || intent.phase === "settled") {
      if (!this.materializedDeployment) return true;
      await this.drainOriginalOperations();
      return !this.original;
    }
    if (intent.binding.taskId !== this.input.taskId) return false;
    await this.patch(intent.binding.nonce, { stopRequested: true });
    if (this.input.workerStop && intent.kind === "file_write") {
      // Fixed writes have no command control channel. Stop sealed subsequent
      // creators synchronously. Join this write through durable settlement.
      await this.drainOriginalOperations();
      return this.awaitClosure();
    }
    let bootstrapSeal: Promise<boolean> | undefined;
    if (session.nativeCheckout) {
      if (!this.input.sandbox.sealNativeBootstrap) return false;
      // Start physical sealing before control; do not wait for an original
      // supervisor whose settlement still needs this SAME Stop/ACK path.
      bootstrapSeal = this.input.sandbox.sealNativeBootstrap(intent.binding).then(() => true, () => false);
    }
    if (intent.kind === "command") {
      try { await this.control(intent, "stop"); } catch { return false; }
    }
    if (bootstrapSeal && !await bootstrapSeal) return false;
    return await this.awaitClosure();
  }

  bootstrapTransportSettlement(): NativeBootstrapTransportSettlement | undefined {
    if (!this.original && this.operations.size === 0) return this.settledBootstrap;
    return undefined;
  }

  async awaitClosure(): Promise<boolean> {
    return this.stopped && !this.reservationPending && !this.original && !this.qualificationTransportUnconfirmed && this.operations.size === 0 &&
      this.settledOriginal?.closure.state === "settled";
  }

  async closureEvidence(): Promise<NativeCommandClosure | undefined> {
    if (await this.awaitClosure()) return this.settledOriginal?.closure;
    // Live workers must seal and drain before exposing a terminal receipt.
    // Cold retirement validates the persisted row independently.
    if (this.input.workerStop) return undefined;
    // Without the exact retained original snapshot, a different task's latest
    // session slot is not evidence for this task. Recovery stays unknown.
    return nativeClosureEvidence(this.input.sessionId, this.input.lease, this.input.taskId, await this.read(true));
  }

  private intent(kind: NativeCommandIntent["kind"]): NativeCommandIntent {
    const lease = this.input.lease;
    if (!lease.executionDomainDigest) throw unavailable();
    return {
      kind, phase: "dispatching", controlToken: randomHex(),
      binding: { executionDomainDigest: lease.executionDomainDigest, sessionId: this.input.sessionId, leaseId: lease.leaseId, sandboxId: lease.sandboxId, generation: lease.generation,
        workspaceId: lease.workspaceScope.workspaceId, runId: lease.workspaceScope.runId,
        threadId: lease.workspaceScope.threadId, turnId: lease.workspaceScope.turnId,
        runAttemptId: lease.workspaceScope.runAttemptId, taskId: this.input.taskId, nonce: randomHex() },
    };
  }
  private track<T>(operation: () => Promise<T>, kind: "mutation" | "observation" = "mutation"): Promise<T> {
    if (this.stopped || this.original || this.reservationPending || this.operations.size > 0) return Promise.reject(unavailable());
    // Placement GET/artifact work borrows the same original-operation lifetime
    // without replacing the already settled physical command or bootstrap.
    // Every mutating caller still invalidates both receipts before its effects.
    if (kind === "mutation" && !this.input.workerStop) {
      this.settledOriginal = undefined;
      this.settledBootstrap = undefined;
    }
    const original = Promise.resolve().then(operation);
    this.operations.add(original);
    const settled = () => { this.operations.delete(original); };
    void original.then(settled, settled);
    return original;
  }
  private async createPhysical<T>(intent: NativeCommandIntent, create: () => Promise<T>) {
    if (this.stopped) throw unavailable();
    const previous = await this.reserve(intent);
    if (this.stopped) {
      // The durable intent preceded dispatch. Restore only our unlaunched
      // reservation, retaining any earlier physical receipt and cleanup flags.
      await this.update(intent.binding.nonce, row => {
        if (row.nativeCommand?.phase !== "dispatching") throw unavailable();
        return { ...row, nativeCommand: previous };
      });
      this.reservationPending = false;
      throw unavailable();
    }
    // No yield between the final fence, creator and original ownership.
    this.dispatched = true;
    this.reservationPending = false;
    this.settledOriginal = undefined;
    const original = create();
    this.original = original;
    return { original };
  }

  private async reserve(intent: NativeCommandIntent) {
    return this.input.state.blockConcurrencyWhile(async () => {
      const session = await this.read();
      const sessions = await this.input.state.storage.list<Session>({ prefix });
      if ([...sessions.values()].some(value => value.lease?.sandboxId === this.input.lease.sandboxId && hasUnsettledNativeCommand(value))) throw unavailable();
      if (this.input.workerStop) this.reservationPending = true;
      await this.input.state.storage.put(prefix + this.input.sessionId, { ...session, nativeCommand: intent });
      return session.nativeCommand;
    });
  }
  private async read(allowClosing = false): Promise<Session> {
    const session = await this.input.state.storage.get<Session>(prefix + this.input.sessionId);
    if (this.input.lease.owner !== this.input.sessionId || !session || (!allowClosing && session.cleanupInProgress) || !sameExecutionLease(session.lease, this.input.lease) ||
      !sameWorkspaceScope(session.workspaceScope, this.input.lease.workspaceScope)) throw unavailable();
    if ((await validExecutionDomain(session))?.domain !== "legioncode_native") throw unavailable();
    return session;
  }
  private async update(nonce: string, change: (session: Session) => Session): Promise<void> {
    await this.input.state.blockConcurrencyWhile(async () => {
      const session = await this.read(true);
      if (session.nativeCommand?.binding.nonce !== nonce) throw unavailable();
      await this.input.state.storage.put(prefix + this.input.sessionId, change(session));
    });
  }
  private patch(nonce: string, patch: Partial<NativeCommandIntent>): Promise<void> {
    return this.update(nonce, session => ({ ...session, nativeCommand: { ...session.nativeCommand!, ...patch } }));
  }
  private markUnknown(nonce: string): Promise<void> { return this.patch(nonce, { phase: "unknown" }); }
  private assertReadyLifetime(row: Session, claim: NativeContainerDeploymentEvidence): void {
    const now = Date.now();
    if (this.stopRequested || row.cleanupInProgress || row.nativeCommand?.stopRequested ||
      row.expiresAt === undefined || row.expiresAt <= now || row.lease.expiresAt <= now ||
      !isCurrentDeployment(claim, now)) throw unavailable();
  }
  private async readVerifiedRuntimeArtifact(reference: { id: string; sha256: string; size?: number }): Promise<unknown> {
    const { id, sha256, size } = reference;
    if (!id.startsWith(`artifacts/${this.input.sessionId}/`)) throw unavailable();
    const metadata = await this.input.artifacts.getMetadata(id, this.input.sessionId);
    if (!metadata || metadata.id !== id || metadata.sessionId !== this.input.sessionId ||
      !Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > maxRuntimeProofBytes ||
      (size !== undefined && size !== metadata.size)) throw unavailable();
    const bytes = await this.input.artifacts.download(id, this.input.sessionId);
    if (!bytes || bytes.byteLength !== metadata.size || await digest(bytes) !== sha256) throw unavailable();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  }
  private async control(intent: NativeCommandIntent, action: "status" | "start" | "stop" | "ack") {
    // Gate preparation and persistence can yield to Stop. Once a creator
    // exists, keep observing it through ACK and the original transport.
    if (action === "start") {
      const current = await this.read(true);
      if (current.nativeCommand?.binding.nonce !== intent.binding.nonce ||
          current.nativeCommand.phase !== "gate_dispatching" || current.nativeCommand.stopRequested ||
          current.cleanupInProgress || this.input.lease.expiresAt <= Date.now() || this.stopped) action = "stop";
    }
    const receipt = await this.input.sandbox.controlNativeCommand({
      action, binding: intent.binding, controlToken: intent.controlToken, identity: intent.identity,
    });
    if (!sameNativeBinding(receipt.binding, intent.binding)) throw unavailable();
    return receipt;
  }
  private assertPreparedIdentity(request: NativeCommandRequest, identity: NativeCommandIdentity): void {
    if (identity.bootId !== request.expectedBootId || identity.root.device !== request.expectedRoot.device || identity.root.inode !== request.expectedRoot.inode ||
      identity.metadataIdentity !== request.metadata.identity || JSON.stringify(identity.limits) !== JSON.stringify(request.limits)) throw unavailable();
  }
}

export function hasUnsettledNativeCommand(session: NativeSessionFields & { lease?: SandboxExecutionLease }): boolean {
  try { return unsettledNativeCommand(session); } catch { return true; }
}
function unsettledNativeCommand(session: NativeSessionFields & { lease?: SandboxExecutionLease }): boolean {
  if (session.nativeCheckout?.runtimeQualificationNonce !== undefined ||
    (session.nativeCheckout && ["dispatching", "unknown"].includes(session.nativeCheckout.phase))) return true;
  const checkout = session.nativeCheckout;
  if (checkout?.snapshotGit?.active) return true;
  const publication = checkout?.artifactGit;
  if (publication?.phase === "closed_before_ref") {
    const proof = NativeArtifactGitPreRefClosureSchema.safeParse(publication.preRefClosure);
    if (!proof.success || proof.data.operationId !== publication.dispatch.operationId || publication.receipt) return true;
  } else if (publication) {
    if (publication.phase !== "settled" || publication.dispatch.phase !== "ref" || !publication.rawStarted) return true;
    const receipt = NativeArtifactGitReceiptSchema.parse(publication.receipt);
    const { plan, operationId, candidateSha } = publication.dispatch;
    if (!checkout || receipt.operationId !== operationId || receipt.candidateSha !== candidateSha ||
        receipt.artifactId !== plan.artifactId || receipt.artifactSha256 !== plan.artifactSha256 ||
        receipt.expectedOld !== plan.expectedOld || receipt.terminalTree !== plan.terminalTree ||
        JSON.stringify(receipt.reviewedPack) !== JSON.stringify(
          receipt.outcome === "committed" ? publication.dispatch.reviewedPack : undefined,
        )) return true;
    parseNativeCheckoutGitIdentity(receipt.identity, parseNativeCheckoutReadyEvidence({
      bootstrap: checkout.receipt, artifact: checkout.artifact, runtime: checkout.runtime,
    }));
  }
  const intent = session.nativeCommand;
  if (!intent) return false;
  if (intent.phase !== "settled" || intent.originalTransportSettled !== true || !session.nativeWorkspace ||
    !NativeWorkspaceStateSchema.safeParse(session.nativeWorkspace).success) return true;
  if (intent.kind === "workspace_prepare") return false;
  if (intent.kind === "file_write") {
    const receipt = intent.writeReceipt, expected = intent.writeIntent;
    const parsed = NativeWorkspaceWriteReceiptSchema.safeParse(receipt);
    return !receipt || !expected || !parsed.success ||
      (!!session.lease && isWorkerCheckout(session.lease.workspaceScope) &&
        (writeDigest(parsed.data) !== intent.writeReceiptSha256 || !!intent.request || !!intent.receipt ||
          !!intent.identity || !!intent.receiptArtifact)) ||
      !sameNativeBinding(intent.binding, receipt.binding) || receipt.path !== expected.path || receipt.bytes !== expected.bytes ||
      receipt.sha256 !== expected.sha256 || receipt.sandboxBootId !== session.nativeWorkspace.sandboxBootId ||
      receipt.root.device !== session.nativeWorkspace.root.device || receipt.root.inode !== session.nativeWorkspace.root.inode ||
      receipt.metadataIdentity !== session.nativeWorkspace.metadata.identity;
  }
  const identity = intent.identity, request = intent.request, receipt = intent.receipt;
  if (!identity || !request || !receipt || !intent.receiptArtifact || !/^[a-f0-9]{64}$/.test(intent.receiptArtifact.sha256) ||
    !NativeCommandRequestSchema.safeParse(request).success || !NativeCommandReceiptSchema.safeParse(receipt).success || !receipt.gateClosed ||
    (receipt.state !== "closed" && receipt.state !== "not_started") || !receipt.identity ||
    !sameNativeBinding(intent.binding, request.binding) || !sameNativeBinding(intent.binding, receipt.binding) ||
    !sameNativeIdentity(identity, receipt.identity) || identity.bootId !== request.expectedBootId ||
    identity.root.device !== request.expectedRoot.device || identity.root.inode !== request.expectedRoot.inode ||
    identity.metadataIdentity !== request.metadata.identity || JSON.stringify(identity.limits) !== JSON.stringify(request.limits) ||
    identity.bootId !== session.nativeWorkspace.sandboxBootId || identity.metadataIdentity !== session.nativeWorkspace.metadata.identity ||
    identity.root.device !== session.nativeWorkspace.root.device || identity.root.inode !== session.nativeWorkspace.root.inode) return true;
  const lease = session.lease;
  return !!lease && (intent.binding.executionDomainDigest !== lease.executionDomainDigest || intent.binding.sessionId !== lease.owner || intent.binding.leaseId !== lease.leaseId ||
    intent.binding.sandboxId !== lease.sandboxId || intent.binding.generation !== lease.generation ||
    intent.binding.workspaceId !== lease.workspaceScope.workspaceId || intent.binding.runId !== lease.workspaceScope.runId ||
    intent.binding.threadId !== lease.workspaceScope.threadId || intent.binding.turnId !== lease.workspaceScope.turnId ||
    intent.binding.runAttemptId !== lease.workspaceScope.runAttemptId || request.root !== lease.workspaceScope.root);
}
function writeDigest(receipt: NativeWorkspaceWriteReceipt): string {
  return createHash("sha256").update(JSON.stringify(receipt)).digest("hex");
}

// The fixed helper emits its receipt after closing held descriptors. The
// sandbox joins exit and all original streams before returning that receipt.
// Only the qualified original checkout supplies the installed pins.
function workerWriteClosure(scope: NativeCommandScope, session: NativeSessionFields & ExecutionDomainSessionFields,
  intent: NativeCommandIntent): NativeCommandClosure | undefined {
  const checkout = session.nativeCheckout;
  const pins = checkout?.deploymentEvidence;
  if (!pins || checkout?.phase !== "materialized" || !intent.writeReceipt || !session.nativeWorkspace) return undefined;
  try {
    const receipt = intent.writeReceipt;
    const { runtime, bootstrap } = parseNativeCheckoutReadyEvidence({
      bootstrap: checkout.receipt, artifact: checkout.artifact, runtime: checkout.runtime,
    });
    const { workspaceRoot, ...binding } = scope;
    const nonce = intent.binding.nonce;
    if (!sameNativeBinding(receipt.binding, { ...binding, nonce }) ||
        !sameNativeBinding(runtime.binding, { ...binding, taskId: runtime.binding.taskId, nonce: runtime.binding.nonce }) ||
        bootstrap.intent.root !== workspaceRoot || session.nativeWorkspace.metadata.paths.workspaceRoot !== workspaceRoot ||
        JSON.stringify(snapshotNativeSandboxPhysicalBinding(session.nativeSandboxBinding)) !== JSON.stringify(runtime.physicalBinding) ||
        runtime.imageDigest !== pins.imageDigest || runtime.helperSha256 !== pins.helperSha256 ||
        runtime.policySha256 !== pins.policySha256 || receipt.sandboxBootId !== runtime.sandboxBootId ||
        receipt.root.device !== runtime.root.device || receipt.root.inode !== runtime.root.inode ||
        receipt.metadataIdentity !== runtime.metadataIdentity) return undefined;
    return NativeCommandClosureSchema.parse({
      state: "settled", scope, operationId: nonce, nonce, originalTransportSettled: true,
      profile: "fixed-native-filesystem-v1", operation: "file_write", creatorGateClosed: true,
      root: receipt.root, sandboxBootId: receipt.sandboxBootId, metadataIdentity: receipt.metadataIdentity,
      receiptSha256: intent.writeReceiptSha256, file: receipt.file, bytes: receipt.bytes, contentSha256: receipt.sha256,
      installed: { imageDigest: runtime.imageDigest, helperSha256: runtime.helperSha256, policyDigest: runtime.policySha256 },
    });
  } catch { return undefined; }
}

export function nativeClosureEvidence(sessionId: string, lease: SandboxExecutionLease, taskId: string, session: NativeSessionFields & ExecutionDomainSessionFields): NativeCommandClosure | undefined {
  const intent = session.nativeCommand;
  if (!intent || intent.binding.taskId !== taskId || !lease.executionDomainDigest || session.executionDomain?.domain !== "legioncode_native") return undefined;
  const scope = nativeCommandScope(sessionId, lease, taskId);
  if (!scope) return undefined;
  if (intent.kind === "file_write" && isWorkerCheckout(lease.workspaceScope)) {
    if (sessionId !== lease.owner || hasUnsettledNativeCommand({ ...session, lease })) return undefined;
    return workerWriteClosure(scope, session, intent);
  }
  if (intent.kind !== "command") return undefined;
  const identity = intent.identity;
  if (hasUnsettledNativeCommand({ ...session, lease }) || intent.binding.sessionId !== sessionId || !identity || !intent.receiptArtifact ||
    !intent.receipt?.gateClosed || !intent.request || !sameNativeBinding(intent.binding, intent.request.binding) ||
    !sameNativeBinding(intent.binding, intent.receipt.binding) || !intent.receipt.identity || !sameNativeIdentity(identity, intent.receipt.identity) ||
    (intent.receipt.state !== "closed" && intent.receipt.state !== "not_started")) {
    return NativeCommandClosureSchema.parse({ state: "unknown", scope, operationId: intent.binding.nonce, originalTransportSettled: false });
  }
  return NativeCommandClosureSchema.parse({ state: "settled", scope,
    profile: "linux-pid-namespace-cgroup-v2",
    operationId: intent.binding.nonce, nonce: intent.binding.nonce, originalTransportSettled: true,
    root: identity.root, sandboxBootId: identity.bootId,
    namespace: { device: identity.namespaceDevice, inode: identity.namespaceInode, initHostPid: identity.initHostPid },
    cgroup: identity.cgroup, metadataIdentity: identity.metadataIdentity, receiptSha256: intent.receiptArtifact.sha256 });
}
export function nativeCommandScope(sessionId: string, lease: SandboxExecutionLease, taskId: string): NativeCommandScope | undefined {
  if (!lease.executionDomainDigest) return undefined;
  return NativeCommandScopeSchema.parse({ executionDomainDigest: lease.executionDomainDigest,
    sessionId, leaseId: lease.leaseId, sandboxId: lease.sandboxId, generation: lease.generation,
    workspaceId: lease.workspaceScope.workspaceId, workspaceRoot: lease.workspaceScope.root,
    runId: lease.workspaceScope.runId, threadId: lease.workspaceScope.threadId,
    turnId: lease.workspaceScope.turnId, runAttemptId: lease.workspaceScope.runAttemptId, taskId });
}
function freezeOriginalEvidence<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeOriginalEvidence(child);
    Object.freeze(value);
  }
  return value;
}
export function sameExecutionLease(actual: SandboxExecutionLease, expected: SandboxExecutionLease): boolean {
  return actual.leaseId === expected.leaseId && actual.sandboxId === expected.sandboxId && actual.owner === expected.owner &&
    actual.executionDomainDigest === expected.executionDomainDigest &&
    actual.generation === expected.generation && actual.correlationId === expected.correlationId &&
    actual.expiresAt === expected.expiresAt && actual.mutationMode === expected.mutationMode &&
    sameWorkspaceScope(actual.workspaceScope, expected.workspaceScope);
}
function sameWorkspaceScope(actual: SandboxExecutionLease["workspaceScope"], expected: SandboxExecutionLease["workspaceScope"]): boolean {
  return Object.keys(expected).every(key => actual[key as keyof typeof actual] === expected[key as keyof typeof expected]);
}
function randomHex(): string { return [...crypto.getRandomValues(new Uint8Array(32))].map(value => value.toString(16).padStart(2, "0")).join(""); }
async function digest(value: Uint8Array): Promise<string> { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", value))].map(byte => byte.toString(16).padStart(2, "0")).join(""); }
function isCurrentDeployment(deployment: NativeContainerDeploymentEvidence, now: number): boolean {
  return deployment.version === 1 && Number.isSafeInteger(deployment.issuedAt) && deployment.issuedAt > 0 &&
    Number.isSafeInteger(deployment.expiresAt) && deployment.issuedAt <= now && now < deployment.expiresAt;
}
async function readObservedPolicySha(output: string): Promise<string> {
  const { profile, uid, gid, observed: expected } = NATIVE_PRODUCT_RUNTIME_POLICY;
  const policy = z.object({ policy: z.object({ profile: z.literal(profile), uid: z.literal(uid), gid: z.literal(gid),
    observed: z.object({ CapAmb: z.literal(expected.CapAmb), CapBnd: z.literal(expected.CapBnd), CapEff: z.literal(expected.CapEff),
      CapInh: z.literal(expected.CapInh), CapPrm: z.literal(expected.CapPrm), NoNewPrivs: z.literal(expected.NoNewPrivs), Seccomp: z.literal(expected.Seccomp) }).strict() }).strict(),
    policySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(JSON.parse(output));
  const observed = await digest(encodeNativeRuntimePolicy(policy.policy));
  if (observed !== policy.policySha256) throw unavailable();
  return observed;
}
function decodeOutput(value: string | undefined): string {
  if (!value) return "";
  const binary = atob(value);
  return new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)));
}
function pause(): Promise<void> { return new Promise(resolve => setTimeout(resolve, 100)); }
function unavailable(): Error { return new Error("NATIVE_COMMAND_CLOSURE_UNAVAILABLE"); }
