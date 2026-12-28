import { snapshotNativeSandboxPhysicalBinding } from "@repo/worker-protocol/private/native-sandbox-binding";
import { gitCommandRunnerArgs, gitCommandRunnerEnvironment, gitProtectedWorktreeDiffRunnerArgs,
  gitProtectedWorktreeSnapshotRunnerArgs, gitReviewedPackRunnerArgs, parseGitIndexTransactionResult,
  type GitCommandExecutionInput } from "@repo/git-service/executor";
import { NativeCheckoutBootstrapIntentSchema, NativeCheckoutGitIdentitySchema, NativeArtifactGitDispatchSchema,
  NativeCheckoutGitSnapshotReceiptSchema, NativeCheckoutSnapshotOperationSchema, freezeBootstrap,
  type NativeCheckoutBootstrapReceipt, type NativeCheckoutGitIdentity, type NativeArtifactGitDispatch,
  type NativeArtifactGitStepResult, type NativeCheckoutSnapshotOperation } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { materializeNativeCheckout } from "./NativeCheckoutMaterialization";
import { executeNativeArtifactGitStep } from "./NativeArtifactGitSteps";
import { captureNativeCheckoutSnapshot } from "./NativeCheckoutSnapshotCapture";
import { diffNativeCheckoutSnapshots } from "./NativeCheckoutSnapshotDiff";
import { retainNativeReviewedGitPack } from "./NativeReviewedGitPack";
import { Sandbox as ManagedSandbox } from "../runtime/Sandbox";
import {
  NativeCommandBindingSchema, NativeCommandReceiptSchema, NativeCommandRequestSchema,
  NativeWorkspacePreparationSchema, NativeWorkspaceWriteReceiptSchema, sameNativeBinding,
  type NativeBootstrapObservation, type NativeCheckoutSnapshotExecutionResult, type NativeCheckoutSnapshotPair,
  type NativeCommandOriginal, type NativeCommandRequest, type NativeCommandBinding, type OwnedNativeSandboxPort,
} from "../toolbox/contracts/OwnedSandboxCommand";

import { authorizeQualification, type QualificationAuthorization } from "../qualification/NativeBoundaryQualificationAuth";
import { RESOURCE_POLICY, ResourceSetupBindingSchema, ResourceObservationSchema, ResourceProvisionReceiptSchema,
  ResourceObservationInputSchema, ResourceProvisionInputSchema, freezeQualification,
  type ResourceSetupBinding, type QualificationRawAction, QualificationNamespaceInputSchema, QualificationFixtureSchema,
  QualificationNamespaceReceiptSchema, QualificationMarkersSchema } from "../qualification/contracts";
import { NativeResourceSetupBindingSchema, NativeResourceObservationSchema, NativeResourceProvisionReceiptSchema, NativeRuntimePreparationSchema } from "../qualification/contracts";
import type { Env } from "../index";

const helper = "/usr/local/libexec/legioncode-command-supervisor";
const enterControl = `printf '%s' "$$" > /sys/fs/cgroup/legioncode-native/control/cgroup.procs && exec ${helper} --serve`;
const encoder = new TextEncoder();
const snapshotTreeSchema = NativeCheckoutGitSnapshotReceiptSchema.innerType().pick({ headSha: true, treeSha: true });
type SnapshotExecution = NonNullable<OwnedNativeSandboxPort["executeNativeCheckoutSnapshot"]>;
type ProtectedGitCreator = { readonly onBegin: () => void } & (
  { readonly artifactGit: NativeArtifactGitDispatch }
  | { readonly snapshot: Exclude<NativeCheckoutSnapshotOperation, { kind: "stop" }> }
);

/** Same configured Sandbox DO and backend. AgentRuntime retains durable intent. */
export class Sandbox extends ManagedSandbox implements OwnedNativeSandboxPort {
  private readonly nativeState: DurableObjectState;
  private readonly nativeEnvironment: Env;
  private nativeOriginal: Promise<unknown> | undefined;
  // Retain the actual provider creator/process on every ambiguous outcome.
  // This is an original loan, not a separate execution authority or registry.
  private nativeExec?: { creation?: Promise<unknown>; process?: unknown; barriers?: Promise<PromiseSettledResult<unknown>[]> };
  private nativeBootstrapCreator?: <T>(binding: NativeCommandBinding, effect: (deadline: number) => Promise<T>, readOnly?: NativeBootstrapObservation) => Promise<T>;
  private nativeRuntimeObserver?: (binding: NativeCommandBinding, preparation: unknown, mode: "candidate" | "ready" | "git") => Promise<NativeCheckoutGitIdentity | undefined>;
  private nativeArtifactGitStep?: (binding: NativeCommandBinding, dispatch: NativeArtifactGitDispatch) => Promise<NativeArtifactGitStepResult>;
  private nativeCheckoutSnapshot?: SnapshotExecution;
  private nativeBootstrap?: { binding: NativeCommandBinding; sealed: boolean; creators: Set<Promise<unknown>> };

  constructor(state: DurableObjectState<Record<string, never>>, env: Env) {
    super(state, env);
    this.nativeState = state;
    this.nativeEnvironment = env as Env;
  }

  private async containerFetchIfRunning(request: Request, port: number) {
    const container = this.nativeState.container;
    if (!container?.running || port !== 3101) throw unavailable();
    return container.getTcpPort(port).fetch(request);
  }

  private async authorizeQualificationRaw(auth: QualificationAuthorization, binding: ResourceSetupBinding,
    action: QualificationRawAction): Promise<void> {
    authorizeQualification(this.nativeEnvironment, auth);
    const ownerId = this.nativeEnvironment.AGENT_RUNTIME.idFromString(binding.physicalOwnerId);
    const allowed = await this.nativeEnvironment.AGENT_RUNTIME.get(ownerId).qualificationAdmitRaw(
      auth, binding, this.nativeState.id.toString(), action);
    if (!allowed || (!["retire", "verify"].includes(action) && binding.expiresAt <= Date.now())) throw unavailable();
  }

  private async continueQualificationRaw(auth: QualificationAuthorization, binding: ResourceSetupBinding,
    action: Exclude<QualificationRawAction, "retire">): Promise<void> {
    const ownerId = this.nativeEnvironment.AGENT_RUNTIME.idFromString(binding.physicalOwnerId);
    const allowed = await this.nativeEnvironment.AGENT_RUNTIME.get(ownerId).qualificationContinueRaw(
      auth, binding, this.nativeState.id.toString(), action);
    if (!allowed || (action !== "verify" && binding.expiresAt <= Date.now())) throw unavailable();
  }

  async qualificationObserveResources(auth: QualificationAuthorization, value: unknown) {
    const input = freezeQualification(ResourceObservationInputSchema.parse(value));
    if (input.version !== 1 || input.policy !== RESOURCE_POLICY || this.nativeOriginal) throw unavailable();
    const original = Promise.resolve().then(async () => {
      await this.authorizeQualificationRaw(auth, input.binding, "observe");
      if (!this.nativeState.container || this.nativeState.container.running) throw unavailable();
      // The exclusive persisted operator grant precedes the SAME SDK startup,
      // image entrypoint and default policy. No customer env or alternate engine.
      if (input.binding.expiresAt <= Date.now()) throw unavailable();
      await this.ensureRunning("basic");
      await this.continueQualificationRaw(auth, input.binding, "observe");
      return this.runOriginal([helper, "--observe-resources"], input, 64 * 1024, input.binding.expiresAt);
    });
    this.nativeOriginal = original;
    try {
      const result = await original;
      if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
      return ResourceObservationSchema.parse(JSON.parse(result.stdout));
    } finally { if (this.nativeOriginal === original) this.nativeOriginal = undefined; }
  }

  async qualificationProvisionResources(auth: QualificationAuthorization, value: unknown) {
    const input = freezeQualification(ResourceProvisionInputSchema.parse(value));
    if (input.version !== 1 || input.policy !== RESOURCE_POLICY || this.nativeOriginal) throw unavailable();
    const original = Promise.resolve().then(async () => {
      await this.authorizeQualificationRaw(auth, input.binding, "provision");
      await this.continueQualificationRaw(auth, input.binding, "provision");
      return this.runOriginal([helper, "--provision-resources"], input, 64 * 1024, input.binding.expiresAt);
    });
    this.nativeOriginal = original;
    try {
      const result = await original;
      if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
      return ResourceProvisionReceiptSchema.parse(JSON.parse(result.stdout));
    } finally { if (this.nativeOriginal === original) this.nativeOriginal = undefined; }
  }

  async qualificationFixture(auth: QualificationAuthorization, value: unknown, mode: "prepare" | "observe") {
    const input = freezeQualification(QualificationNamespaceInputSchema.parse(value));
    if (this.nativeOriginal || (mode !== "prepare" && mode !== "observe")) throw unavailable();
    const action = mode === "prepare" ? "fixture" : "verify";
    const original = Promise.resolve().then(async () => {
      await this.authorizeQualificationRaw(auth, input.binding, action);
      await this.continueQualificationRaw(auth, input.binding, action);
      return this.runOriginal([helper, mode === "prepare" ? "--prepare-qualification-fixture" : "--observe-qualification-fixture"], input,
        64 * 1024, mode === "prepare" ? input.binding.expiresAt : undefined);
    });
    this.nativeOriginal = original;
    try {
      const result = await original;
      if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
      return mode === "prepare" ? QualificationFixtureSchema.parse(JSON.parse(result.stdout)) : QualificationMarkersSchema.parse(JSON.parse(result.stdout));
    } finally { if (this.nativeOriginal === original) this.nativeOriginal = undefined; }
  }

  async qualificationStartNamespace(auth: QualificationAuthorization, value: unknown) {
    const input = freezeQualification(QualificationNamespaceInputSchema.parse(value));
    if (this.nativeOriginal || !input.fixture || !input.controlToken) throw unavailable();
    const original = Promise.resolve().then(async () => {
      await this.authorizeQualificationRaw(auth, input.binding, "namespace");
      await this.continueQualificationRaw(auth, input.binding, "namespace");
      const enter = `printf '%s' "$$" > /sys/fs/cgroup/legioncode-native/control/cgroup.procs && exec ${helper} --qualify-namespace`;
      return this.runOriginal(["/bin/sh", "-c", enter], input, 64 * 1024, input.binding.expiresAt);
    });
    this.nativeOriginal = original;
    try {
      const result = await original;
      if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
      return QualificationNamespaceReceiptSchema.parse(JSON.parse(result.stdout));
    } finally { if (this.nativeOriginal === original) this.nativeOriginal = undefined; }
  }

  async qualificationNamespaceControl(auth: QualificationAuthorization, binding: ResourceSetupBinding, nonce: string,
    token: string, identity: unknown, action: "status" | "start" | "stop" | "ack") {
    authorizeQualification(this.nativeEnvironment, auth);
    ResourceSetupBindingSchema.parse(binding);
    if (!/^[a-f0-9]{64}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(token) || !["status", "start", "stop", "ack"].includes(action)) throw unavailable();
    const ownerId = this.nativeEnvironment.AGENT_RUNTIME.idFromString(binding.physicalOwnerId);
    const allowed = await this.nativeEnvironment.AGENT_RUNTIME.get(ownerId).qualificationAuthorizeNamespaceControl(
      auth, binding, nonce, token, identity, action, this.nativeState.id.toString());
    if (!allowed || (action === "start" && binding.expiresAt <= Date.now())) throw unavailable();
    // Nonwaking transport and full original body drain, including non-200s.
    const response = await this.containerFetchIfRunning(new Request(`http://native-control/v1/${action}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ binding: { qualification: binding, nonce }, ...(identity ? { identity } : {}) }),
    }), 3101);
    const body = await readBounded(response.body, 256 * 1024);
    if (!response.ok) throw unavailable();
    const receipt = QualificationNamespaceReceiptSchema.parse(JSON.parse(body));
    if (JSON.stringify(receipt.binding) !== JSON.stringify({ qualification: binding, nonce })) throw unavailable();
    return receipt;
  }

  async qualificationDestroy(auth: QualificationAuthorization, binding: ResourceSetupBinding): Promise<void> {
    ResourceSetupBindingSchema.parse(binding);
    await this.authorizeQualificationRaw(auth, binding, "retire");
    if (this.nativeOriginal) throw unavailable();
    await this.destroy();
  }

  async executeNativeCommand(value: NativeCommandRequest): Promise<NativeCommandOriginal> {
    const input = NativeCommandRequestSchema.parse(value);
    const container = this.nativeState.container;
    if (!container?.running || typeof container.exec !== "function" || this.nativeOriginal) {
      throw unavailable();
    }
    // The parent enters its reserved control sibling before it creates any
    // untrusted process. The helper independently checks the real membership.
    // The fixed shell script contains no user data, credentials or identity.
    const runtimeProbe = input.argv.length === 2 && input.argv[0] === helper && input.argv[1] === "--native-runtime-payload";
    if (runtimeProbe && !this.nativeBootstrapCreator) throw unavailable();
    const original = this.nativeBootstrapCreator && runtimeProbe
      ? this.nativeBootstrapCreator(input.binding, deadline => this.runOriginal(["/bin/sh", "-c", enterControl], input, 64 * 1024, deadline))
      : this.runOriginal(["/bin/sh", "-c", enterControl], input);
    this.nativeOriginal = original;
    try { return await original; }
    finally { if (this.nativeOriginal === original) this.nativeOriginal = undefined; }
  }

  async controlNativeCommand(input: Parameters<OwnedNativeSandboxPort["controlNativeCommand"]>[0]) {
    const binding = NativeCommandBindingSchema.parse(input.binding);
    if (input.action === "start" && this.nativeBootstrap &&
      sameNativeBinding(this.nativeBootstrap.binding, { ...binding, nonce: this.nativeBootstrap.binding.nonce })) {
      if (!this.nativeBootstrapCreator) throw unavailable();
      return this.nativeBootstrapCreator(binding, () => this.readNativeCommandControl(input));
    }
    return this.readNativeCommandControl(input);
  }

  private async readNativeCommandControl(input: Parameters<OwnedNativeSandboxPort["controlNativeCommand"]>[0]) {
    const binding = NativeCommandBindingSchema.parse(input.binding);
    if (!/^[a-f0-9]{64}$/.test(input.controlToken) || !["status", "start", "stop", "ack"].includes(input.action)) throw unavailable();
    // Do not wake a replacement container or retry an ambiguous creator gate.
    const response = await this.containerFetchIfRunning(new Request(`http://native-control/v1/${input.action}`, {
      method: "POST", headers: { "Authorization": `Bearer ${input.controlToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ binding, ...(input.identity ? { identity: input.identity } : {}) }),
    }), 3101);
    if (!response.ok) { await response.body?.cancel(); throw unavailable(); }
    const receipt = NativeCommandReceiptSchema.parse(JSON.parse(await readBounded(response.body, 12 * 1024 * 1024)));
    if (!sameNativeBinding(receipt.binding, binding)) throw unavailable();
    return receipt;
  }

  async verifyNativeRuntimeOriginal(binding: NativeCommandBinding, preparation: unknown): Promise<void> {
    if (!this.nativeRuntimeObserver) throw unavailable();
    await this.nativeRuntimeObserver(binding, preparation, "ready");
  }

  async verifyNativeRuntimeCandidate(binding: NativeCommandBinding, preparation: unknown): Promise<void> {
    if (!this.nativeRuntimeObserver) throw unavailable();
    await this.nativeRuntimeObserver(binding, preparation, "candidate");
  }

  async observeNativeCheckoutGitIdentity(binding: NativeCommandBinding, preparation: unknown): Promise<NativeCheckoutGitIdentity> {
    const identity = await this.nativeRuntimeObserver?.(binding, preparation, "git");
    if (!identity) throw unavailable();
    return identity;
  }

  async executeNativeArtifactGitStep(binding: NativeCommandBinding, value: NativeArtifactGitDispatch): Promise<NativeArtifactGitStepResult> {
    if (!this.nativeArtifactGitStep) throw unavailable();
    const dispatch = freezeBootstrap(NativeArtifactGitDispatchSchema.parse(value));
    return await this.nativeArtifactGitStep(NativeCommandBindingSchema.parse(binding), dispatch);
  }

  async executeNativeCheckoutSnapshot(
    bindingValue: NativeCommandBinding,
    operationValue: Exclude<NativeCheckoutSnapshotOperation, { kind: "stop" }>,
    snapshots?: NativeCheckoutSnapshotPair,
  ): Promise<NativeCheckoutSnapshotExecutionResult> {
    const execute = this.nativeCheckoutSnapshot;
    if (!execute || this.nativeOriginal || this.nativeExec) throw unavailable();
    const binding = freezeBootstrap(NativeCommandBindingSchema.parse(bindingValue));
    const operation = freezeBootstrap(NativeCheckoutSnapshotOperationSchema.parse(operationValue));
    if (operation.kind === "stop" || (operation.kind === "diff" ? !snapshots : snapshots !== undefined)) throw unavailable();
    const retained = snapshots && freezeBootstrap({
      start: NativeCheckoutGitSnapshotReceiptSchema.parse(snapshots.start),
      terminal: NativeCheckoutGitSnapshotReceiptSchema.parse(snapshots.terminal),
    });
    const original = Promise.resolve().then(() => execute(binding, operation, retained));
    this.nativeOriginal = original;
    try { return await original; }
    finally { if (this.nativeOriginal === original) this.nativeOriginal = undefined; }
  }

  async sealNativeBootstrap(value: NativeCommandBinding): Promise<void> {
    const binding = NativeCommandBindingSchema.parse(value);
    const current = this.nativeBootstrap;
    if (current && !sameNativeBinding(current.binding, { ...binding, nonce: current.binding.nonce })) throw unavailable();
    const gate = current ?? { binding, sealed: true, creators: new Set<Promise<unknown>>() };
    this.nativeBootstrap = gate;
    // Synchronous physical admission fence, before waiting for any creator.
    gate.sealed = true;
    await Promise.allSettled([...gate.creators]);
    if (this.nativeOriginal) await Promise.allSettled([this.nativeOriginal]);
    if (this.nativeExec) throw unavailable();
  }

  async materializeNativeCheckout(input: Parameters<NonNullable<OwnedNativeSandboxPort["materializeNativeCheckout"]>>[0]) {
    const binding = NativeCommandBindingSchema.parse(input.binding);
    const intent = NativeCheckoutBootstrapIntentSchema.parse(input.intent);
    const physical = snapshotNativeSandboxPhysicalBinding(input.physicalBinding);
    const { expectedWorkerVersionId, expectedImageReference, expectedHelperSha256, expectedDeploymentExpiresAt } = input;
    if (!this.nativeEnvironment.NativeSandbox || this.nativeEnvironment.CF_VERSION_METADATA?.id !== expectedWorkerVersionId ||
      !expectedWorkerVersionId || !Number.isSafeInteger(expectedDeploymentExpiresAt) || expectedDeploymentExpiresAt <= Date.now() ||
      physical.sandboxObjectId !== this.nativeState.id.toString() ||
      this.nativeEnvironment.NativeSandbox.idFromName(binding.sandboxId).toString() !== physical.sandboxObjectId) throw unavailable();
    if (this.nativeOriginal || this.nativeBootstrap) throw unavailable();
    const gate = { binding, sealed: false, creators: new Set<Promise<unknown>>() };
    this.nativeBootstrap = gate;
    const gitReceipts: NativeCheckoutBootstrapReceipt["git"] = [];
    const owner = this.nativeEnvironment.AGENT_RUNTIME.get(this.nativeEnvironment.AGENT_RUNTIME.idFromString(input.physicalOwnerId));
    const originalContainer = this.nativeState.container;
    const inspect = async (): Promise<unknown> => {
      // Feature detection is not evidence: validate each actual provider result.
      const candidate: unknown = originalContainer;
      if (!candidate || typeof candidate !== "object" || !("inspect" in candidate) || typeof candidate.inspect !== "function") throw unavailable();
      return await candidate.inspect();
    };
    let observedImage: { reference: string; digest: string } | undefined;
    const readImage = async (startupDeadline?: number) => {
      let result = await inspect();
      // A cold start reports an empty image until the VM is ready. Only the
      // original start may wait for it. Later checks require immediate proof.
      let delay = 100;
      while (startupDeadline !== undefined && result && typeof result === "object" &&
          "image" in result && result.image === "") {
        physicalAdmission(startupDeadline);
        if (!originalContainer?.running) throw unavailable();
        await new Promise(resolve => setTimeout(resolve, Math.min(delay, Math.max(0, startupDeadline - Date.now()))));
        physicalAdmission(startupDeadline);
        if (!originalContainer.running) throw unavailable();
        result = await inspect();
        delay = Math.min(1000, delay * 2);
      }
      if (!result || typeof result !== "object" || !("image" in result) || typeof result.image !== "string" ||
        result.image.length > 2048 || !/^(?:[A-Za-z0-9._:/-]+@)?sha256:[a-f0-9]{64}$/.test(result.image)) throw unavailable();
      return { reference: result.image, digest: result.image.slice(-71) };
    };
    const physicalAdmission = (deadline: number) => {
      if (gate.sealed || deadline <= Date.now() || this.nativeState.container !== originalContainer) throw unavailable();
    };
    const assertPhysical = async (deadline: number) => {
      if (observedImage) {
        const image = await readImage();
        if (image.reference !== observedImage.reference || !originalContainer?.running) throw unavailable();
      }
      physicalAdmission(deadline);
    };
    const create = async <T>(creatorBinding: NativeCommandBinding, effect: (deadline: number) => Promise<T>, readOnly: NativeBootstrapObservation = false,
      protectedGit?: ProtectedGitCreator): Promise<T> => {
      // Register the entire pending authorization/creator before any effect.
      const creator = Promise.resolve().then(async () => {
        const admission = protectedGit
          ? "artifactGit" in protectedGit
            ? await owner.continueNativeArtifactGit(creatorBinding, this.nativeState.id.toString(), intent, protectedGit.artifactGit, true)
            : await owner.continueNativeCheckoutSnapshot(creatorBinding, this.nativeState.id.toString(), intent, protectedGit.snapshot, true)
          : await owner.continueNativeBootstrap(creatorBinding, this.nativeState.id.toString(), intent, readOnly);
        if (!admission) throw unavailable();
        const deadline = protectedGit || readOnly === true
          ? admission.expiresAt : Math.min(admission.expiresAt, expectedDeploymentExpiresAt);
        protectedGit?.onBegin();
        await assertPhysical(deadline);
        // Keep the final admission synchronous with the actual effect.
        physicalAdmission(deadline);
        return effect(deadline);
      });
      gate.creators.add(creator);
      try { return await creator; } finally { gate.creators.delete(creator); }
    };
    this.nativeBootstrapCreator = create;
    const createOriginal = <T>(effect: (deadline: number) => Promise<T>) => create(binding, effect);
    const operation = Promise.resolve().then(async () => {
      if (!await owner.authorizeNativeBootstrap(binding, this.nativeState.id.toString(), intent)) throw unavailable();
      observedImage = await createOriginal(async deadline => {
        if (!originalContainer || originalContainer.images.sandbox !== expectedImageReference ||
          originalContainer.running || await inspect() !== null) throw unavailable();
        if (originalContainer.running) throw unavailable();
        physicalAdmission(deadline);
        const abort = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
        abort.throwIfAborted();
        await this.ensureRunning("basic", intent.prepared ? false : undefined);
        abort.throwIfAborted();
        const image = await readImage(deadline);
        physicalAdmission(deadline);
        if (!originalContainer.running || image.reference !== expectedImageReference) throw unavailable();
        return image;
      });
      const admission = await owner.continueNativeBootstrap(binding, this.nativeState.id.toString(), intent);
      if (!admission) throw unavailable();
      const resourceBinding = NativeResourceSetupBindingSchema.parse({ purpose: "legioncode_native", native: binding,
        physicalOwnerId: input.physicalOwnerId, expiresAt: admission.expiresAt });
      const fixed = async (mode: string, body: unknown) => {
        const result = await createOriginal(deadline => this.runOriginal([helper, mode], body, 64 * 1024, deadline));
        if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
        return JSON.parse(result.stdout) as unknown;
      };
      const observation = NativeResourceObservationSchema.parse(await fixed("--observe-resources", { version: 1, binding: resourceBinding, policy: RESOURCE_POLICY }));
      if (observation.helperSha256 !== expectedHelperSha256) throw unavailable();
      const resources = NativeResourceProvisionReceiptSchema.parse(await fixed("--provision-resources", { version: 1,
        binding: resourceBinding, policy: RESOURCE_POLICY, expectedBootId: observation.sandboxBootId, expectedParent: observation.parent.identity }));
      if (JSON.stringify(observation.binding) !== JSON.stringify(resourceBinding) || JSON.stringify(resources.binding) !== JSON.stringify(resourceBinding) ||
        resources.sandboxBootId !== observation.sandboxBootId) throw unavailable();
      const runtimePreparation = NativeRuntimePreparationSchema.parse({ physicalBinding: physical, imageReference: observedImage.reference, imageDigest: observedImage.digest,
        sandboxObjectId: this.nativeState.id.toString(), observation, resources });
      const secondary = new Set(intent.prepared?.repositories.slice(1).map(repo =>
        `${intent.root}/cloud-repos/${repo.owner}/${repo.name}`));
      const materialized = await materializeNativeCheckout({
      restore: async () => {
        const archive = intent.prepared;
        const archiveOwner = input.archiveOwner;
        if (!archive || !archiveOwner || archiveOwner === "." || archiveOwner === "..") throw unavailable();
        // The one-shot bootstrap owns both the original backup operation and
        // the merge. Reauthorize between them. No restart or observer retry.
        await createOriginal(() => this.restoreEnvironment(archiveOwner, archive));
        const result = await createOriginal(deadline => this.runOriginal(
          ["/usr/bin/python3", "-I", "/opt/legioncode/cloud-filesystem.py", "restore-native", intent.root],
          [...secondary], 64 * 1024, deadline));
        if (result.exitCode !== 0 || result.stdout !== "" || result.stderr !== "") throw unavailable();
      },
      binding, physicalBinding: physical, intent, authEnvironment: input.authEnvironment, gitReceipts,
      expectedBootId: observation.sandboxBootId, expectedHelperSha256,
      original: (argv, body) => createOriginal(deadline => this.runOriginal(argv, body, 64 * 1024, deadline)),
      git: { execute: async (command: GitCommandExecutionInput) => {
        if (gitReceipts.length >= 64 || (command.cwd !== intent.root &&
            (!secondary.has(command.cwd) || !command.readOnlyProbe || command.environment || command.stdin || command.indexTransaction ||
             JSON.stringify(command.args) !== '["rev-parse","HEAD","HEAD^{tree}"]'))) throw unavailable();
        const args = gitCommandRunnerArgs(command), env = gitCommandRunnerEnvironment(command);
        const original = await createOriginal(deadline => this.runOriginal(["/usr/local/bin/node", ...args], {}, 64 * 1024, deadline, { cwd: command.cwd, env }));
        if (original.exitCode !== 0 || original.stderr !== "") throw unavailable();
        const result = parseGitIndexTransactionResult(original.stdout);
        if (result.exitCode !== 0 || result.indexPublication || result.artifactConflict) throw unavailable();
        const bytes = encoder.encode(JSON.stringify({ cwd: command.cwd, argv: ["/usr/local/bin/node", ...args] }));
        const commandSha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
        gitReceipts.push({ commandSha256, originalTransportSettled: true });
        return result;
      } },
      });
      const readIdentity = async (commandBinding: NativeCommandBinding,
        run: (argv: string[], input: unknown) => Promise<NativeCommandOriginal>) => {
        const workspace = materialized.workspace;
        const git = await run([helper, "--observe-protected-git-identity"], {
          binding: commandBinding,
          root: intent.root,
          expectedRoot: workspace.root,
          expectedBootId: workspace.sandboxBootId,
          metadata: workspace.metadata,
          workingBranch: intent.workingBranch,
          objectIdLength: intent.authorizedCommitId.length,
        });
        if (git.exitCode !== 0 || git.stderr !== "") throw unavailable();
        return NativeCheckoutGitIdentitySchema.parse(JSON.parse(git.stdout));
      };
      this.nativeRuntimeObserver = async (commandBinding, expected, mode) => {
        const preparation = NativeRuntimePreparationSchema.parse(expected);
        if (JSON.stringify(preparation) !== JSON.stringify(runtimePreparation)) throw unavailable();
        // Read-only original evidence observation: never call SDK startup here.
        const result = await create(commandBinding, deadline => this.runOriginal([helper, "--observe-resources"],
          { version: 1, binding: resourceBinding, policy: RESOURCE_POLICY }, 64 * 1024, deadline), mode === "candidate" ? "candidate" : true);
        if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
        const observed = NativeResourceObservationSchema.parse(JSON.parse(result.stdout));
        if (observed.sandboxBootId !== observation.sandboxBootId || observed.helperSha256 !== observation.helperSha256 ||
          JSON.stringify(observed.binding) !== JSON.stringify(resourceBinding) ||
          JSON.stringify(observed.parent.identity) !== JSON.stringify(observation.parent.identity)) throw unavailable();
        if (mode !== "git") return;
        return await readIdentity(commandBinding,
          (argv, input) => create(commandBinding, deadline => this.runOriginal(argv, input, 64 * 1024, deadline), true));
      };
      this.nativeArtifactGitStep = async (commandBinding, dispatch) => {
        let began = false;
        let transportOutstanding = false;
        let refDispatched = false;
        try {
          return await create(commandBinding, async (dispatchDeadline) => {
            const originallyScoped = async <T>(
              args: (remainingMs: number) => string[],
              input: unknown,
              verifyClosure: (original: NativeCommandOriginal) => T,
              refMutation?: true,
            ): Promise<T> => {
              await assertPhysical(dispatchDeadline);
              const admission = await owner.continueNativeArtifactGit(commandBinding,
                this.nativeState.id.toString(), intent, dispatch, false);
              if (!admission) throw unavailable();
              const argv = args(Math.min(30_000, admission.expiresAt - Date.now()));
              physicalAdmission(admission.expiresAt);
              // A rejected spawn, outer transport or nested Git closure check
              // leaves the original step uncertain.
              transportOutstanding = true;
              if (refMutation) refDispatched = true;
              const original = await this.runOriginal(argv, input, 64 * 1024, admission.expiresAt,
                { cwd: intent.root, env: {} });
              const result = verifyClosure(original);
              transportOutstanding = false;
              return result;
            };
            return await executeNativeArtifactGitStep(dispatch, intent.workingBranch, {
              readIdentity: () => readIdentity(commandBinding,
                (argv, input) => originallyScoped(() => argv, input, (original) => original)),
              retainReviewedPack: async (commitSha, parentSha) => {
                const encoded = await originallyScoped(
                  timeoutMs => ["/usr/local/bin/node",
                    ...gitReviewedPackRunnerArgs({ cwd: intent.root, commitSha, parentSha, timeoutMs })],
                  {},
                  (original) => {
                    if (original.exitCode !== 0 || original.stderr !== "") throw unavailable();
                    const result = parseGitIndexTransactionResult(original.stdout);
                    if (result.indexPublication || result.artifactConflict) throw unavailable();
                    return result.exitCode === 0 && result.stderr === "" ? result.stdout : undefined;
                  },
                );
                if (!encoded) return;
                const admission = await owner.continueNativeArtifactGit(commandBinding,
                  this.nativeState.id.toString(), intent, dispatch, false);
                if (!admission) throw unavailable();
                physicalAdmission(admission.expiresAt);
                // A storage failure leaves the original commit eligible to
                // settle, without a pack authorizing later publication.
                return await retainNativeReviewedGitPack(this.nativeEnvironment.ARTIFACTS, {
                  operationId: dispatch.operationId, artifactSha256: dispatch.plan.artifactSha256,
                  commitSha, parentSha, encoded, expiresAt: admission.expiresAt,
                }).catch(() => undefined);
              },
              run: (args, refMutation) => originallyScoped(
                timeoutMs => ["/usr/local/bin/node", ...gitCommandRunnerArgs({ cwd: intent.root, args, timeoutMs })],
                {},
                (original) => {
                  if (original.exitCode !== 0 || original.stderr !== "") throw unavailable();
                  const result = parseGitIndexTransactionResult(original.stdout);
                  if (result.indexPublication) throw unavailable();
                  return result;
                },
                refMutation,
              ),
            });
          }, false, { artifactGit: dispatch, onBegin: () => { began = true; } });
        } catch (error) {
          // A refused begin may belong to a duplicate while the original is still running.
          if (!began || transportOutstanding || refDispatched) throw error;
          return { phase: "closed_before_ref", operationId: dispatch.operationId, originalTransportSettled: true };
        }
      };
      this.nativeCheckoutSnapshot = async (commandBinding, snapshot, snapshots) => {
        let began = false;
        let transportOutstanding = false;
        try {
          return await create<NativeCheckoutSnapshotExecutionResult>(commandBinding, async (dispatchDeadline) => {
            const runScoped = async <T>(
              args: (remainingMs: number) => string[],
              body: unknown,
              verifyClosure: (original: NativeCommandOriginal) => T,
            ): Promise<T> => {
              await assertPhysical(dispatchDeadline);
              const admission = await owner.continueNativeCheckoutSnapshot(commandBinding,
                this.nativeState.id.toString(), intent, snapshot, false);
              if (!admission) throw unavailable();
              const expiresAt = Math.min(dispatchDeadline, admission.expiresAt);
              const argv = args(Math.min(30_000, expiresAt - Date.now()));
              physicalAdmission(expiresAt);
              // A previously admitted observer can still own the raw transport.
              // If so, this invocation has not started an original to drain.
              if (this.nativeExec) throw unavailable();
              // Once this admission is consumed, only its original can finish.
              // Stop denies subsequent permits rather than abandoning the pipes.
              transportOutstanding = true;
              const original = await this.runOriginal(argv, body, 64 * 1024, expiresAt, { cwd: intent.root, env: {} });
              const result = verifyClosure(original);
              transportOutstanding = false;
              return result;
            };
            const observe = () => readIdentity(commandBinding, (argv, body) =>
              runScoped(() => argv, body, original => original));
            const runGit = (args: (remainingMs: number) => string[]) =>
              runScoped(timeout => ["/usr/local/bin/node", ...args(timeout)], {}, original => {
                if (original.exitCode !== 0 || original.stderr !== "") throw unavailable();
                const result = parseGitIndexTransactionResult(original.stdout);
                if (!Number.isSafeInteger(result.exitCode) || result.exitCode < 0 || result.exitCode > 255 ||
                    result.indexPublication !== undefined || result.artifactConflict !== undefined ||
                    result.commitSha !== undefined || result.branchName !== undefined) throw unavailable();
                return { ...result, originalTransportSettled: true as const };
              });
            if (snapshot.kind === "capture") {
              const receipt = await captureNativeCheckoutSnapshot({ intent, binding: commandBinding, dispatch: snapshot.dispatch }, {
                readIdentity: observe,
                captureTree: async expectedHead => {
                  const result = await runGit(timeoutMs => gitProtectedWorktreeSnapshotRunnerArgs({ cwd: intent.root, expectedHead, timeoutMs }));
                  if (result.exitCode !== 0 || result.stderr !== "") throw unavailable();
                  const tree = snapshotTreeSchema.parse(JSON.parse(result.stdout));
                  return { ...tree, originalTransportSettled: result.originalTransportSettled };
                },
              });
              return { kind: "capture", receipt };
            }
            if (!snapshots) throw unavailable();
            const diff = await diffNativeCheckoutSnapshots({ intent, ...snapshots }, {
              readIdentity: observe,
              execute: command => {
                if (command.cwd !== intent.root || command.readOnlyProbe !== true) throw unavailable();
                return runGit(timeoutMs => gitProtectedWorktreeDiffRunnerArgs({ cwd: intent.root, args: command.args, timeoutMs }));
              },
            });
            return { kind: "diff", diff };
          }, false, { snapshot, onBegin: () => { began = true; } });
        } catch (error) {
          // A refused begin cannot disprove a different in-flight original.
          // A failed outer or nested drain likewise cannot retire ownership.
          if (!began || transportOutstanding) throw error;
          return { kind: "failed", originalTransportSettled: true };
        }
      };
      return { ...materialized, runtimePreparation };
    });
    this.nativeOriginal = operation;
    const retained = this.nativeOriginal;
    try { return await operation; }
    finally { if (this.nativeOriginal === retained) this.nativeOriginal = undefined; }
  }

  async prepareNativeWorkspace(input: Parameters<OwnedNativeSandboxPort["prepareNativeWorkspace"]>[0]) {
    NativeCommandBindingSchema.parse(input.binding);
    if (!/^\/home\/sandbox\/checkouts\/[A-Za-z0-9_.-]+$/.test(input.root) || this.nativeOriginal) throw unavailable();
    const operation = this.runOriginal([helper, "--prepare-workspace"], input);
    this.nativeOriginal = operation;
    let original: NativeCommandOriginal;
    try { original = await operation; }
    finally { if (this.nativeOriginal === operation) this.nativeOriginal = undefined; }
    if (original.exitCode !== 0 || original.stderr !== "") throw unavailable();
    const prepared = NativeWorkspacePreparationSchema.parse(JSON.parse(original.stdout));
    if (!sameNativeBinding(prepared.binding, input.binding)) throw unavailable();
    return prepared;
  }

  async writeNativeWorkspaceFile(input: Parameters<NonNullable<OwnedNativeSandboxPort["writeNativeWorkspaceFile"]>>[0]) {
    NativeCommandBindingSchema.parse(input.binding);
    if (this.nativeOriginal) throw unavailable();
    const operation = this.runOriginal([helper, "--write-workspace-file"], input, 2 * 1024 * 1024);
    this.nativeOriginal = operation;
    let original: NativeCommandOriginal;
    try { original = await operation; }
    finally { if (this.nativeOriginal === operation) this.nativeOriginal = undefined; }
    if (original.exitCode !== 0 || original.stderr !== "") throw unavailable();
    const receipt = NativeWorkspaceWriteReceiptSchema.parse(JSON.parse(original.stdout));
    if (!sameNativeBinding(receipt.binding, input.binding)) throw unavailable();
    return receipt;
  }

  private async runOriginal(argv: string[], input: unknown, limit = 64 * 1024, expiresAt?: number, trustedGit?: { cwd: string; env: Record<string, string> }): Promise<NativeCommandOriginal> {
    const container = this.nativeState.container;
    if (!container?.running || typeof container.exec !== "function" || this.nativeExec) throw unavailable();
    const body = encoder.encode(JSON.stringify(input));
    if (body.byteLength > limit) throw unavailable();
    // Check in the synchronous creator section, not before an awaited
    // authorization helper whose continuation may resume past the deadline.
    if (expiresAt !== undefined && expiresAt <= Date.now()) throw unavailable();
    const retained: NonNullable<Sandbox["nativeExec"]> = {};
    this.nativeExec = retained;
    const creation = container.exec(argv, {
      user: "0:0", cwd: trustedGit?.cwd ?? "/", env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", ...(trustedGit?.env ?? {}) },
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    retained.creation = creation;
    const process = await creation;
    retained.process = process;
    if (!process.stdin || !process.stdout || !process.stderr) throw unavailable();
    const stdin = process.stdin;
    const inputSettled = (async () => {
      const writer = stdin.getWriter();
      try { await writer.write(body); await writer.close(); }
      finally { writer.releaseLock(); }
    })();
    // Consume original channels concurrently through EOF, including rejected
    // reads. An observer timeout or a process-status label cannot replace them.
    const barriers = Promise.allSettled([
      readBounded(process.stdout, 12 * 1024 * 1024), readBounded(process.stderr, 4096), process.exitCode, inputSettled,
    ]);
    retained.barriers = barriers;
    const settled = await barriers;
    const [stdout, stderr, exit, inputClosed] = settled;
    if (stdout.status !== "fulfilled" || stderr.status !== "fulfilled" || exit.status !== "fulfilled" || inputClosed.status !== "fulfilled") throw unavailable();
    if (this.nativeExec === retained) this.nativeExec = undefined;
    return { stdout: stdout.value, stderr: stderr.value, exitCode: exit.value };
  }
}

async function readBounded(stream: ReadableStream<Uint8Array> | null, limit: number): Promise<string> {
  if (!stream) throw unavailable();
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let text = "", bytes = 0, invalid = false;
  try {
    while (true) {
      const value = await reader.read();
      if (value.done) break;
      bytes += value.value.byteLength;
      if (bytes > limit) invalid = true;
      if (!invalid) {
        try { text += decoder.decode(value.value, { stream: true }); } catch { invalid = true; }
      }
    }
    if (invalid) throw unavailable();
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}
function unavailable(): Error { return new Error("NATIVE_COMMAND_TRANSPORT_UNAVAILABLE"); }
