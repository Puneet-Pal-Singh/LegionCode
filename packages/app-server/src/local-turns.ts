import { deviceChatExecutor, type DeviceChatRunner } from "./device-chat.js";
import { deviceReportResponse } from "./device-reports.js";
import { contextAdmissions } from "./local-context-history.js";
import type { LocalHarnessOperations } from "./harness/LocalHarnessOperations.js";
import { LocalHarnessControlPlaneError } from "@repo/event-store";
import { isDeepStrictEqual } from "node:util";
import { readLocalThreadHistory } from "./local-thread-history.js";
import type { LocalTurnAttemptIdentity, LocalTurnAttemptInput } from "@legioncode/execution-engine/runtime/desktop/LocalReadOnlyTurnExecutor";
import { ThreadInputConflictError, type StoredThreadInput, type ThreadInputScope } from "@repo/event-store";
import { LocalWorkspaceWriterLeaseError } from "./local-workspace-writer-lease.js";
import type { InputCommand } from "./thread-inputs/ports.js";
import { resolveImageInputSupport, type BYOKDiscoveredProviderModel, type RuntimeCredentialReference } from "@repo/shared-types";
import {
  TurnAdmissionSchema, isDeviceChat, usesHarnessBinding, childChatRequest, ProviderIdSchema,
  parseLocalQueuedInputConfiguration,
  ModelIdSchema,
  ContentDigestSchema,
  WorkspaceIdSchema,
  ThreadIdSchema,
  LocalTurnConfigurationSchema,
  LocalTurnConfigurationOptionsSchema,
  type LocalTurnConfiguration,
  type LocalTurnConfigurationOptions,
} from "@repo/platform-protocol";
import type { LocalPersistence } from "@repo/event-store/local";
import { EventStoreError } from "@repo/event-store/errors";
import type {
  TurnAdmission,
  HarnessAdmissionSelection,
  Thread,
  ProviderId,
  ModelId,
  LocalWorkspaceGrant,
  TurnId,
  LifecycleEvent,
  SubmitLifecycleApprovalRequest,
  TurnPermissionsParams,
  TurnPermissionsResult,
  SubmitUserInputResponseRequest,
  ReplayLifecycleEventsRequest,
} from "@repo/platform-protocol";
import type {
  LocalTurnStartParams,
  LocalThreadHistoryParams,
  LocalReviewParams, LocalReviews, LocalTurnInterruptParams,
} from "./protocol.js";
import { readLocalTurnArtifactPublication } from "./local-turn-artifact-publication.js";
import { digest, orchestratePatchReview, type RunPatchReview } from "./patch-review.js";
import { ReviewChildren, interruptReview } from "./review-child.js";
import { LocalTurnStartParamsSchema } from "./protocol.js";
import type {
  LocalWorkspaceService,
  LocalWorkspaceExecutionBinding,
  LocalWorkspaceNativeTurnBinding,
} from "./local-workspace.js";
import type { LocalThreadService } from "./local-threads.js";
import type { LocalProviderService, ProviderSelection } from "./local-providers.js";
import { AppServerOperationError } from "./server.js";
import { LocalApprovalService } from "./local-approvals.js";
import { UserInputResponses } from "./user-input-responses.js";
import type { LocalTurnMediaPort, LocalTurnPreparedMedia } from "./local-turn-media.js";
import { localTurnImageReferences } from "./local-turn-images.js";
import { assertLocalTurnReasoningEffort, captureLocalTurnModel } from "./local-turn-model.js";
import { LocalTurnResources, type LocalTurnPreparation, type LocalTurnBindingClosure } from "./local-turn-resources.js";
import { LocalThreadTitleGeneration } from "./local-thread-title-generation.js";
import type { ThreadTitleGenerator } from "./thread-titles/index.js";
import {
  LocalInterruptionService,
  LocalInterruptionAttemptNotActiveError,
} from "./local-interruption.js";

/** Runtime objects and ports only; this host never produces lifecycle events. */
export type LocalTurnExecutor = {
  turnPermissions?(change: TurnPermissionsParams["change"]): Promise<TurnPermissionsResult | null>;
  execute(admission: TurnAdmission): Promise<unknown>;
  child?(turnId: TurnId): Pick<LocalTurnExecutor, "interrupt" | "resolveApproval" | "acceptThreadInputAttempt" | "supportsImageInput"> | undefined;
  /** Frozen admitted model capability; never rediscovered during Steer. */
  readonly supportsImageInput?: boolean;
  /** True only after physical quiescence and canonical terminal/capture settlement. */
  awaitResourceRelease(turnId: TurnId): Promise<boolean>;
  /** Native receipt capability. Absence certifies no predecessor settlement. */
  prepareResourceSettlement?(admission: TurnAdmission): Promise<(closure: LocalTurnBindingClosure) => Promise<void>>;
  interrupt(turnId: TurnId, reason: string): Promise<void>;
  /** Private exact-attempt input; the durable input service owns admission first. */
  acceptThreadInputAttempt?(identity: LocalTurnAttemptIdentity, input: LocalTurnAttemptInput): Promise<number>;
  resolveApproval: ConstructorParameters<
    typeof LocalApprovalService
  >[0]["resolveApproval"];
  respondUserInput(input: SubmitUserInputResponseRequest): Promise<void>;
};
export type LocalTurnServiceOptions = {
  harnessTurns?: import("./harness/LocalTurnService.js").LocalTurnService;
  persistence: Pick<LocalPersistence, "turnAdmissions" | "lifecycleEvents" | "readThreadUserHistory" | "reviewTasks">;
  workspaces: LocalWorkspaceService;
  threads: LocalThreadService;
  providers: LocalProviderService;
  harnessSelection?: { environmentId: string; operations: LocalHarnessOperations };
  media?: LocalTurnMediaPort;
  queuedInputs?: Pick<LocalPersistence["threadInputs"], "reserveQueuedStart" | "listAcceptedForTurn" | "admitSideChat">;
  onResourcesReleased?(admission: TurnAdmission): Promise<void>;
  runtime?: {
    readonly runDeviceChat?: DeviceChatRunner;
    interruptReview?(id: TurnId): boolean;
    readonly configurationOptions: LocalTurnConfigurationOptions;
    readonly folderPlanAvailable?: true;
    /** Private metadata captured once and persisted by the sole admission owner. */
    captureRuntimeCredentialReference(providerId: ProviderId, signal?: AbortSignal): Promise<Readonly<RuntimeCredentialReference>>;
    /** Startup-only reconciliation before new commands can acquire ownership. */
    reconcileLostTurn(admission: TurnAdmission): Promise<"settled" | "already_terminal" | "unsupported">;
    createAdmission(input: {
      workspace: LocalWorkspaceGrant;
      folderPlan?: true;
      thread: Thread;
      prompt: string;
      clientRequestId: string;
      providerId: ProviderId;
      modelId: ModelId;
      configuration: LocalTurnConfiguration;
      harnessSelection?: HarnessAdmissionSelection;
      media?: { preparation: LocalTurnPreparedMedia; imageCount: number };
    }): Promise<TurnAdmission>;
    createExecutor(binding: LocalWorkspaceNativeTurnBinding, admission: TurnAdmission, model: BYOKDiscoveredProviderModel): LocalTurnExecutor;
    /** Private auxiliary inference; the canonical first admission fixes its model. */
    createTitleGenerator?(admission: TurnAdmission, model: BYOKDiscoveredProviderModel, credentialReference: Readonly<RuntimeCredentialReference>): ThreadTitleGenerator;
    /** Opaque same-writer acquisition, synchronously retained before ready(). */
    prepareQueuedExecution?(input: {
      binding: LocalWorkspaceExecutionBinding;
      admission: TurnAdmission;
      model: BYOKDiscoveredProviderModel;
      signal: AbortSignal;
    }): {
      ready(): Promise<{ executor: LocalTurnExecutor; predecessorTurnId: TurnId | null }>;
      releaseUnadmitted(): Promise<boolean>;
    };
  };
};

export type LocalTurnRuntime = NonNullable<LocalTurnServiceOptions["runtime"]>;

export class LocalTurnService {
  private readonly resources: LocalTurnResources;
  private readonly approvals: LocalApprovalService;
  private readonly userInputs = new UserInputResponses();
  private readonly interruption: LocalInterruptionService;
  private readonly titles: LocalThreadTitleGeneration;
  private shutdownPromise?: Promise<void>;

  constructor(private readonly options: LocalTurnServiceOptions) {
    this.approvals = new LocalApprovalService({
      lifecycleEvents: options.persistence.lifecycleEvents,
      threads: options.threads,
      resolveApproval: (turnId, approvalId, resolution) =>
        this.requireControl(turnId).resolveApproval(
          turnId,
          approvalId,
          resolution,
        ),
    });
    this.interruption = new LocalInterruptionService({
      turnAdmissions: options.persistence.turnAdmissions,
      lifecycleEvents: options.persistence.lifecycleEvents,
      executor: {
        interrupt: async (turnId, reason) => {
          if (!options.runtime?.interruptReview?.(turnId)) await this.requireControl(turnId).interrupt(turnId, reason);
        },
      },
    });
    this.resources = new LocalTurnResources({
      hasUnsettledWorkspaceResources: () => options.workspaces.hasUnsettledResources,
      onResourcesReleased: (admission) => options.onResourcesReleased?.(admission) ?? Promise.resolve(),
      interrupt: async (admission) => {
        await this.interruption.interruptTurn({
          workspaceId: admission.run.workspaceId,
          threadId: admission.run.threadId,
          runId: admission.run.id,
          turnId: admission.turn.id,
          runAttemptId: admission.runAttemptId,
          reason: "Local runtime is shutting down",
        });
      },
    });
    this.titles = new LocalThreadTitleGeneration({
      threads: options.threads,
      admissions: options.persistence.turnAdmissions,
      getWorkspace: options.workspaces.getAuthorized.bind(options.workspaces),
      createGenerator: options.runtime?.createTitleGenerator?.bind(options.runtime),
    });
  }

  get hasActiveExecutions(): boolean { return this.resources.hasActiveExecutions || this.titles.hasActiveWork || this.options.harnessTurns?.hasActiveExecutions === true; }

  initializeTitles(): Promise<void> { return this.titles.initialize(); }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.titles.stop();
    const runtimeShutdown = this.resources.shutdown();
    this.shutdownPromise = Promise.allSettled([runtimeShutdown, this.options.harnessTurns?.shutdown()]).then(async ([runtime, harness]) => {
      // Preparation joins confirmAdmission, including pending claim and job registration.
      // Only then is the set of title jobs closed to new admissions.
      await this.titles.drain();
      if (runtime?.status === "rejected") throw runtime.reason;
      if (harness?.status === "rejected") throw harness.reason;
    });
    return this.shutdownPromise;
  }

  supportsFolderPlan(): boolean {
    return this.options.runtime?.folderPlanAvailable === true;
  }

  getConfigurationOptions(): LocalTurnConfigurationOptions {
    return LocalTurnConfigurationOptionsSchema.parse(this.options.runtime?.configurationOptions);
  }

  async startTurn(input: LocalTurnStartParams): Promise<TurnAdmission> {
    const params = LocalTurnStartParamsSchema.parse(input);
    try {
      return await this.resources.prepare((preparation) => this.startPreparedTurn(params, preparation));
    } catch (error) {
      // Only classify a busy writer after unused preparation cleanup succeeded.
      if (params.queuedSource && error instanceof LocalWorkspaceWriterLeaseError &&
          error.code === "workspace_writer_busy" && error.awaitAcquisitionQuiescence) {
        throw new AppServerOperationError(409, "conflict", "Another task is writing to this workspace.", "local_queue_source_busy", false);
      }
      throw error;
    }
  }

  async startQueuedTurn(input: {
    scope: ThreadInputScope; item: StoredThreadInput; command: InputCommand<"thread.input.start">; explicitStart: boolean;
    prepareMedia(signal: AbortSignal): Promise<LocalTurnPreparedMedia | undefined>;
  }): Promise<TurnAdmission> {
    if (!this.options.queuedInputs) throw new AppServerOperationError(503, "server_unavailable", "Local queued input storage is unavailable");
    if (input.item.threadId !== input.scope.threadId || input.item.userId !== input.scope.userId ||
        input.item.workspaceId !== input.scope.workspaceId || input.item.itemId !== input.command.itemId)
      throw new AppServerOperationError(409, "conflict", "Queued input scope has changed");
    let captured: ReturnType<typeof parseLocalQueuedInputConfiguration>;
    try { captured = parseLocalQueuedInputConfiguration(input.item.configuration); }
    catch {
      throw new AppServerOperationError(400, "invalid_request", "Native queued input configuration is unsupported", "local_input_configuration_unsupported", false);
    }
    const params: LocalTurnStartParams = { workspaceId: WorkspaceIdSchema.parse(input.scope.workspaceId),
      threadId: ThreadIdSchema.parse(input.scope.threadId), clientRequestId: `thread-input:${input.item.itemId}`, prompt: input.item.text,
      ...captured.configuration,
      ...(captured.expectedSelection ? { expectedSelection: captured.expectedSelection } : {}),
    };
    try {
      return await this.resources.prepare((preparation) => this.startPreparedTurn(params, preparation, input));
    } catch (error) {
      // The ORIGINAL preparation includes its unused-acquisition proof and
      // binding.close in finally. Failed or unknown cleanup replaces the busy
      // error, so only a positively closed candidate reaches this classification.
      if (error instanceof LocalWorkspaceWriterLeaseError && error.code === "workspace_writer_busy" &&
          error.awaitAcquisitionQuiescence !== undefined) {
        throw new ThreadInputConflictError("Workspace writer is busy; this input remains queued.", "thread_not_idle");
      }
      throw error;
    }
  }

  async assertSteerImageInput(turnId: TurnId, runAttemptId: TurnAdmission["runAttemptId"]): Promise<void> {
    const admission = await this.getTurn(turnId);
    if (admission.runAttemptId !== runAttemptId)
      throw new AppServerOperationError(409, "conflict", "Steer target has changed");
    if (this.requireExecutor(turnId).supportsImageInput !== true)
      throw new AppServerOperationError(409, "conflict", "The admitted model does not support image input", "local_image_model_unsupported", false);
  }

  async acceptQueuedSteer(input: { scope: ThreadInputScope; item: StoredThreadInput; message: LocalTurnAttemptInput["accepted"]["message"] }): Promise<number> {
    const admission = await this.getTurn(input.item.targetTurnId!);
    if (admission.run.userId !== input.scope.userId || admission.run.workspaceId !== input.scope.workspaceId ||
        admission.run.threadId !== input.scope.threadId || admission.runAttemptId !== input.item.targetRunAttemptId)
      throw new AppServerOperationError(409, "conflict", "Steer target has changed");
    // The durable inbox has already admitted this exact turn and attempt.
    // A supervised child is owned by the parent resource lease.
    const executor = this.resources.getExecutor(admission.turn.id) ?? this.resources.getChildExecutor(admission.turn.id);
    if (!executor) throw new LocalInterruptionAttemptNotActiveError();
    if (input.item.mediaRefs.length && executor.supportsImageInput !== true)
      throw new AppServerOperationError(409, "conflict", "The admitted model does not support image input", "local_image_model_unsupported", false);
    if (!executor.acceptThreadInputAttempt) throw new AppServerOperationError(503, "server_unavailable", "The Native runtime does not accept input");
    return executor.acceptThreadInputAttempt({ workspaceId: admission.run.workspaceId, threadId: admission.run.threadId,
      runId: admission.run.id, turnId: admission.turn.id, runAttemptId: admission.runAttemptId }, {
      accepted: { inputId: input.item.itemId, message: input.message }, clientInputId: input.item.clientInputId,
      transcriptMessageId: `thread-input:${input.item.itemId}`,
    });
  }

  private async startPreparedTurn(params: LocalTurnStartParams, preparation: LocalTurnPreparation, queued?: Parameters<LocalTurnService["startQueuedTurn"]>[0]): Promise<TurnAdmission> {
    const images = params.images ?? [];
    const thread = await this.options.threads.get(params.threadId);
    if (thread.workspaceId !== params.workspaceId) {
      throw new AppServerOperationError(
        404,
        "not_found",
        "Local thread was not found in the granted workspace",
      );
    }
    const previous =
      await this.options.persistence.turnAdmissions.findByRequest(
        thread.id,
        params.clientRequestId,
      );
    if (previous) {
      // A receipt retry does not create records, acquire execution authority or resolve credentials.
      const imageFingerprint = queued?.item.mediaFingerprint ?? await this.submittedImageFingerprint(images);
      const currentThread = await this.options.threads.get(thread.id);
      return await this.confirmAdmission(validateSavedAdmission(previous, params, currentThread, imageFingerprint));
    }
    if (thread.status !== "active") {
      throw new AppServerOperationError(
        409,
        "conflict",
        "The local thread is not active in this workspace",
      );
    }
    if (usesHarnessBinding(params.harnessSelection?.selection)) {
      if (queued || !this.options.harnessTurns) throw localHarnessExecutionUnavailable();
      // The harness service owns the same selection lock through publication.
      return this.options.harnessTurns.startTurn(params);
    }
    const guard = this.options.harnessSelection;
    if (guard) return guard.operations.withSelection({ workspaceId: thread.workspaceId,
      threadId: thread.id, sessionId: thread.id, environmentId: guard.environmentId }, async (saved, published) => {
      // Another identical request may publish while this request waits for the
      // selection exclusion. Its immutable receipt still wins over today's picker.
      if (await this.options.persistence.turnAdmissions.findByRequest(thread.id, params.clientRequestId)) {
        published();
        return this.startPreparedTurn(params, preparation, queued);
      }
      const intent = params.harnessSelection;
      if (intent && isDeviceChat(intent.selection)) {
        if (queued || saved.selection || intent.environmentId !== saved.environmentId ||
            intent.selectionRevision !== saved.revision) throw localHarnessSelectionChanged();
        return this.startDeviceChat(params, preparation, thread, published);
      }
      if (intent && (intent.environmentId !== saved.environmentId ||
          intent.selectionRevision !== saved.revision || !isDeepStrictEqual(intent.selection, saved.selection))) {
        throw localHarnessSelectionChanged();
      }
      if (saved.selection !== null) throw localHarnessExecutionUnavailable();
      return this.startNativePreparedTurn(params, preparation, thread, published, queued);
    });
    if (params.harnessSelection) throw localHarnessExecutionUnavailable();
    return this.startNativePreparedTurn(params, preparation, thread, () => {}, queued);
  }

  private async startDeviceChat(params: LocalTurnStartParams, preparation: LocalTurnPreparation,
    thread: Thread, published: () => void): Promise<TurnAdmission> {
    const runtime = this.options.runtime;
    const route = params.harnessSelection?.selection;
    const report = params.clientRequestId.startsWith("agent-report-");
    const assignment = !report && childChatRequest(params.prompt);
    if (!runtime?.runDeviceChat || !isDeviceChat(route) ||
        params.expectedSelection?.providerId !== route.harness || params.expectedSelection.modelId !== route.modelId ||
        params.mode !== "plan" || params.productMode !== "ask_always" || params.contextAction || params.images?.length ||
        params.reviewTargets || params.queuedSource || params.personalSkills || params.mcpTools || params.reasoningEffort ||
        (!report && (thread.parentThreadId ? assignment : !assignment))) throw localHarnessExecutionUnavailable();

    const binding = await this.options.workspaces.bindForExecution(params.workspaceId);
    preparation.binding = binding;
    try {
      const response = report ? await deviceReportResponse(this.options, thread, params) : undefined;
      const base = await runtime.createAdmission({
        workspace: binding.workspace, thread, clientRequestId: params.clientRequestId, prompt: params.prompt,
        configuration: { mode: "plan", productMode: "ask_always" },
        providerId: ProviderIdSchema.parse(route.harness), modelId: route.modelId,
      });
      const candidate = TurnAdmissionSchema.parse({
        ...base, run: { ...base.run, harnessSelection: params.harnessSelection },
      });
      const executor = deviceChatExecutor(candidate, binding, this.options.persistence.lifecycleEvents,
        runtime.runDeviceChat, route, params.prompt, !!assignment, response);
      binding.assertCurrent();
      this.resources.assertAcceptingAdmission();
      const { admission, newlyAdmitted } = await this.options.persistence.turnAdmissions.admit(candidate).catch(async error => {
        const saved = await this.options.persistence.turnAdmissions.findByRequest(thread.id, params.clientRequestId);
        if (!saved || !isDeepStrictEqual(saved, candidate)) throw error;
        return { admission: saved, newlyAdmitted: true };
      });
      published();
      if (newlyAdmitted) this.resources.ownExecution(preparation, admission, executor);
      return await this.confirmAdmission(validateSavedAdmission(admission, params, thread));
    } finally {
      await this.resources.closePreparation(preparation);
    }
  }

  private async startNativePreparedTurn(params: LocalTurnStartParams, preparation: LocalTurnPreparation,
    thread: Thread, published: () => void, queued?: Parameters<LocalTurnService["startQueuedTurn"]>[0]): Promise<TurnAdmission> {
    const images = params.images ?? [];
    const runtime = this.options.runtime;
    if (!runtime)
      throw new AppServerOperationError(
        503,
        "server_unavailable",
        "Local turn execution is not configured",
      );
    if (params.reviewTargets && (!runtime.runDeviceChat || queued)) throw localHarnessExecutionUnavailable();
    await this.initializeTitles();
    const configuration = LocalTurnConfigurationSchema.parse({
      mode: params.mode,
      productMode: params.productMode,
      ...(params.contextAction ? { contextAction: params.contextAction } : {}),
      ...(params.personalSkills ? { personalSkills: params.personalSkills } : {}),
      ...(params.mcpTools !== undefined ? { mcpTools: params.mcpTools } : {}),
      ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
    });
    const productModes = runtime.configurationOptions.productModesByMode?.[configuration.mode]
      ?? runtime.configurationOptions.productModes;
    if (!runtime.configurationOptions.modes.includes(configuration.mode) ||
        !productModes.includes(configuration.productMode)) {
      throw new AppServerOperationError(503, "server_unavailable", "The selected local execution mode is unavailable");
    }
    let preparedMedia: LocalTurnPreparedMedia | undefined;
    let candidate: TurnAdmission | undefined;
    let preparedExecutor: LocalTurnExecutor | undefined;
    let credentialReference: Readonly<RuntimeCredentialReference> | undefined;
    try {
      this.resources.assertAcceptingAdmission();
      const binding = await this.options.workspaces.bindForNativeTurn(
        params.workspaceId,
        !queued && configuration.mode === "plan" && runtime.folderPlanAvailable === true,
      );
      preparation.binding = binding;
      this.resources.assertAcceptingAdmission();
      const selection = await this.options.providers.getSelection();
      assertProviderSelection(selection, params.expectedSelection);
      if (!selection)
        throw new AppServerOperationError(
          409,
          "conflict",
          "Select a protected provider and model before starting a turn",
        );
      const model = captureLocalTurnModel(
        await this.options.providers.getModel(selection.providerId, selection.modelId),
        selection,
      );
      assertLocalTurnReasoningEffort(model, configuration.reasoningEffort);
      const mediaSignal = AbortSignal.any([binding.signal, this.resources.admissionSignal]);
      mediaSignal.throwIfAborted();
      credentialReference = await runtime.captureRuntimeCredentialReference(selection.providerId, mediaSignal);
      mediaSignal.throwIfAborted();
      const imageCount = queued?.item.mediaRefs.length ?? images.length;
      // Only a model that cannot accept images needs a history preflight.
      // Execution still resolves and validates each attachment from its owner.
      if (resolveImageInputSupport(model) !== true &&
          (imageCount > 0 || (configuration.contextAction !== "clear" && await this.hasImageHistory(thread, credentialReference)))) {
        throw new AppServerOperationError(409, "conflict", "The selected model does not support image input", "local_image_model_unsupported", false);
      }
      preparedMedia = queued ? await queued.prepareMedia(mediaSignal) : await this.prepareImages(images, mediaSignal);
      binding.assertCurrent();
      this.resources.assertAcceptingAdmission();
      try {
        candidate = await runtime.createAdmission({
          workspace: binding.workspace,
          ...("folderAnchor" in binding ? { folderPlan: true as const } : {}),
          thread,
          prompt: params.prompt,
          clientRequestId: params.clientRequestId,
          providerId: selection.providerId,
          modelId: ModelIdSchema.parse(selection.modelId),
          configuration,
          ...(params.harnessSelection ? { harnessSelection: params.harnessSelection } : {}),
          ...(preparedMedia ? { media: { preparation: preparedMedia, imageCount } } : {}),
        });
      } catch (error) {
        if (!preparedMedia) throw error;
        // Candidate preparation has not called the sole atomic admission owner.
        throw new AppServerOperationError(503, "server_unavailable", "Image attachments are unavailable", "local_image_unavailable", false);
      }
      if (params.reviewTargets) {
        candidate = TurnAdmissionSchema.parse({
          ...candidate, userMessage: { ...candidate.userMessage,
            content: { ...candidate.userMessage.content, reviewTargets: params.reviewTargets } },
        });
      }
      if (params.harnessSelection && !isDeepStrictEqual(candidate.run.harnessSelection, params.harnessSelection)) {
        throw localHarnessExecutionUnavailable();
      }
      this.resources.assertAcceptingAdmission();
      // Construct ports before admission; providers execute only through execute().
      let predecessorTurnId: TurnId | null = null;
      let executor: LocalTurnExecutor;
      // A moved build needs the writer before admission consumes its source.
      // Read-only side chats can still run alongside the original turn.
      if (queued || (params.queuedSource && configuration.mode === "build")) {
        if ("folderAnchor" in binding || !runtime.prepareQueuedExecution) throw new AppServerOperationError(
          503, "server_unavailable", "Native queued execution requires the physical successor owner",
          "local_queue_writer_unavailable", false,
        );
        const held = runtime.prepareQueuedExecution({ binding, admission: candidate, model, signal: mediaSignal });
        preparation.releaseUnadmitted = () => held.releaseUnadmitted();
        const ready = await held.ready();
        executor = ready.executor;
        predecessorTurnId = ready.predecessorTurnId;
      } else {
        executor = runtime.createExecutor(binding, candidate, model);
      }
      preparedExecutor = executor;
      if (typeof executor.awaitResourceRelease !== "function") {
        throw new AppServerOperationError(
          503,
          "server_unavailable",
          "Local execution requires runtime resource-settlement confirmation",
        );
      }
      binding.assertCurrent();
      assertProviderSelection(await this.options.providers.getSelection(), selection);
      binding.assertCurrent();
      this.resources.assertAcceptingAdmission();
      if (params.queuedSource && (!this.options.queuedInputs || "folderAnchor" in binding)) {
        throw new AppServerOperationError(409, "conflict", "This workspace cannot move queued inputs.", "local_queue_source_unavailable", false);
      }
      const { admission, newlyAdmitted } =
        await (queued ? this.options.queuedInputs!.reserveQueuedStart({ ...queued.scope, itemId: queued.item.itemId,
          expectedVersion: queued.command.expectedVersion, expectedRevision: queued.command.expectedThreadRevision,
          explicitStart: queued.explicitStart, expectedPredecessorTurnId: predecessorTurnId, candidate,
          credentialAcquisition: credentialReference })
          : params.queuedSource ? this.options.queuedInputs!.admitSideChat(candidate, params.queuedSource, credentialReference)
          : this.options.persistence.turnAdmissions.admit(candidate, credentialReference, "folderAnchor" in binding ? binding.folderAnchor : undefined));
      published();
      if (newlyAdmitted) this.resources.ownExecution(preparation, admission, executor);
      // The initial preview can only be created at version one. A title
      // already present before this admission belongs to an earlier turn or
      // the user, so this turn cannot claim initial title generation either.
      if (thread.titleSource !== "none" || thread.titleVersion !== 1) return admission;
      return await this.confirmAdmission(admission, newlyAdmitted ? model : undefined);
    } catch (error) {
      // Another identical request can commit while this request prepares its
      // binding/provider or loses the repository's stricter fingerprint race.
      const saved = await this.options.persistence.turnAdmissions.findByRequest(
        thread.id,
        params.clientRequestId,
      );
      if (saved) {
        // A concurrent winner can commit before this request reaches image
        // preparation. Derive only the submitted content identity for its receipt.
        const imageFingerprint = preparedMedia?.fingerprint
          ?? queued?.item.mediaFingerprint ?? await this.submittedImageFingerprint(images);
        const currentThread = await this.options.threads.get(thread.id);
        if (currentThread.workspaceId !== params.workspaceId) {
          throw new AppServerOperationError(
            404,
            "not_found",
            "Local thread was not found in the granted workspace",
          );
        }
        const validated = validateSavedAdmission(saved, params, currentThread, imageFingerprint);
        // A lost publication ACK can be reconciled only to this exact prepared
        // candidate. Transfer its original executor/fence before returning it.
        if (candidate && preparedExecutor && preparation.binding && credentialReference &&
            isDeepStrictEqual(TurnAdmissionSchema.parse(saved), TurnAdmissionSchema.parse(candidate)) &&
            await this.options.persistence.turnAdmissions.matchesCredentialAcquisition({
              userId: saved.run.userId, workspaceId: saved.run.workspaceId,
              threadId: saved.run.threadId, runId: saved.run.id,
              turnId: saved.turn.id, runAttemptId: saved.runAttemptId,
            }, credentialReference)) {
          published();
          this.resources.ownExecution(preparation, saved, preparedExecutor);
        }
        published();
        return await this.confirmAdmission(validated);
      }
      if (params.queuedSource && error instanceof ThreadInputConflictError) {
        throw new AppServerOperationError(409, "conflict", "The original queued message changed or already started.", "local_queue_source_changed", false);
      }
      if (error instanceof LocalHarnessControlPlaneError) {
        if (error.code === "revision_conflict") throw localHarnessSelectionChanged();
        if (error.code === "execution_unavailable") throw localHarnessExecutionUnavailable();
      }
      if (error instanceof EventStoreError && error.code === "folder_closure_unconfirmed") {
        throw new AppServerOperationError(409, "conflict", "Cleanup for the earlier folder task could not be confirmed", "local_folder_closure_unconfirmed", false);
      }
      if (error instanceof EventStoreError && error.code === "idempotency_conflict") {
        throw new AppServerOperationError(409, "conflict", "Local Turn admission conflicts with its current thread state or request content", "local_admission_conflict", false);
      }
      throw error;
    } finally {
      if (preparedMedia) {
        try {
          // The synchronous SQLite admission attempt above has settled. Only a
          // fresh exact-scope absence permits cleanup; unknown outcomes retain.
          await preparedMedia.discardUnadmitted(async (scope) =>
            await this.options.persistence.turnAdmissions.getByTurn(scope.turnId) === null,
          );
        } catch {
          console.error("Local image resources retained pending canonical admission reconciliation");
        }
      }
      await this.resources.closePreparation(preparation);
    }
  }

  private async submittedImageFingerprint(images: LocalTurnStartParams["images"]): Promise<string | undefined> {
    try {
      return (await this.prepareImages(images, this.resources.admissionSignal))?.fingerprint;
    } catch {
      throw new AppServerOperationError(409, "conflict", "Admission request key has different image content");
    }
  }

  private async prepareImages(images: LocalTurnStartParams["images"], signal?: AbortSignal): Promise<LocalTurnPreparedMedia | undefined> {
    if (!images?.length) return undefined;
    if (!this.options.media) {
      throw new AppServerOperationError(503, "server_unavailable", "Local image input is unavailable", "local_image_unavailable", false);
    }
    try {
      const prepared = await this.options.media.prepare(images, signal);
      ContentDigestSchema.parse(prepared.fingerprint);
      return prepared;
    } catch {
      signal?.throwIfAborted();
      throw new AppServerOperationError(400, "invalid_request", "Image attachments could not be validated", "local_image_validation_failed", false);
    }
  }

  private async hasImageHistory(thread: Thread, account: RuntimeCredentialReference): Promise<boolean> {
    const history = await contextAdmissions(this.options.persistence.turnAdmissions, thread,
      () => this.resources.assertAcceptingAdmission(), undefined, account);
    for (const admission of history) {
      this.resources.assertAcceptingAdmission();
      if (localTurnImageReferences(admission).length > 0) return true;
      if (this.options.queuedInputs) {
        const inputs = await this.options.queuedInputs.listAcceptedForTurn({ sessionId: thread.id, threadId: thread.id,
          userId: admission.run.userId, workspaceId: admission.run.workspaceId, turnId: admission.turn.id, runAttemptId: admission.runAttemptId });
        if (inputs.some((item) => item.receipt?.status === "applied" && item.mediaRefs.length)) return true;
      }
    }
    return false;
  }

  private async confirmAdmission(admission: TurnAdmission, model?: BYOKDiscoveredProviderModel): Promise<TurnAdmission> {
    try {
      await this.options.threads.previewFirstAdmission(admission, async () => {
        const page = await this.options.persistence.turnAdmissions.listByThread({
          threadId: admission.turn.threadId, afterCursor: null, limit: 1,
        });
        return page.admissions[0] ?? null;
      });
      if (model) {
        // Optional titles use only the durable admission capture. Legacy NULL
        // receipts remain valid and never trigger a fresh credential capture.
        const credentialReference = await this.options.persistence.turnAdmissions.readCredentialAcquisition({
          userId: admission.run.userId, workspaceId: admission.run.workspaceId,
          threadId: admission.run.threadId, runId: admission.run.id,
          turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
        });
        if (credentialReference) await this.titles.prepareFirstAdmission(admission, model, credentialReference);
      }
    } catch {
      // Canonical admission/execution has already succeeded. Metadata failure
      // cannot turn that receipt into an unconfirmed prompt or run failure.
      console.warn("Local Thread title preview could not be persisted; admission remains confirmed");
    }
    return admission;
  }

  async getTurn(turnId: TurnId): Promise<TurnAdmission> {
    const admission =
      await this.options.persistence.turnAdmissions.getByTurn(turnId);
    if (!admission)
      throw new AppServerOperationError(
        404,
        "not_found",
        "Local turn was not found",
      );
    const thread = await this.options.threads.authorizeRead(admission.run.threadId);
    if (thread.workspaceId !== admission.run.workspaceId || thread.userId !== admission.run.userId) {
      throw new AppServerOperationError(
        404,
        "not_found",
        "Local turn was not found in the granted workspace",
      );
    }
    return admission;
  }

  readHistory(params: LocalThreadHistoryParams) {
    return readLocalThreadHistory({ persistence: this.options.persistence, threads: this.options.threads }, params);
  }

  async replayLifecycleEvents(params: ReplayLifecycleEventsRequest) {
    if (params.backend !== undefined)
      throw new AppServerOperationError(
        400,
        "invalid_request",
        "Local replay does not accept a hosted backend",
      );
    await this.getTurn(params.turnId);
    const page = await this.options.persistence.lifecycleEvents.replay({
      turnId: params.turnId,
      afterSequence: params.afterSequence ?? null,
      limit: params.limit ?? 1_000,
    });
    await this.getTurn(params.turnId);
    return page;
  }

  async turnPermissions(params: TurnPermissionsParams) {
    const { run, runAttemptId } = await this.getTurn(params.turnId);
    const executor = this.resources.getExecutor(params.turnId);
    if (run.id !== params.runId || run.workspaceId !== params.workspaceId ||
        run.threadId !== params.threadId || runAttemptId !== params.runAttemptId ||
        run.mode !== "auto_edit" || !executor?.turnPermissions) {
      throw new AppServerOperationError(409, "conflict", "This turn is not available for permission changes.");
    }
    const state = await executor.turnPermissions(params.change);
    if (!state) throw new AppServerOperationError(409, "conflict", "Refresh the current turn permissions.");
    return state;
  }

  async reviews(params: LocalReviewParams): Promise<LocalReviews> {
    const thread = await this.options.threads.get(params.threadId);
    if (thread.workspaceId !== params.workspaceId || thread.status !== "active")
      throw new AppServerOperationError(403, "forbidden", "Review thread unavailable");
    const journal = this.options.persistence.reviewTasks;
    const list = () => journal.list(thread.id).filter(t => t.workspace === thread.workspaceId && t.user === thread.userId);
    const rows = list();
    if (!rows.length && params.action === "list") return [];
    const binding = await this.options.workspaces.bindForExecution(thread.workspaceId);
    try {
      await binding.assertReadCurrent();
      if (params.action !== "list") {
        const entry = rows.find(t => t.id === params.id);
        if (!entry) throw new AppServerOperationError(404, "not_found", "Unknown review");
        const parent = await this.getTurn(entry.parent);
        if (parent.runAttemptId !== entry.attempt || parent.run.threadId !== thread.id ||
            parent.run.userId !== thread.userId || parent.run.workspaceId !== thread.workspaceId)
          throw new AppServerOperationError(409, "conflict", "Review owner changed");
        if (params.action === "ack") journal.acknowledge(thread.id, entry.id);
        else if (params.action === "cancel") {
          if (entry.delivery !== "waiting" || !interruptReview(this.options.persistence, entry.child))
            throw new AppServerOperationError(409, "conflict", "Review is no longer running");
        } else if (!rows.some(t => t.previous === entry.id)) {
          const recheck = params.action === "recheck";
          if (!entry.account || !(recheck ? entry.state === "completed" && entry.receipt && entry.answer
            : entry.state === "failed" && entry.retryable))
            throw new AppServerOperationError(409, "conflict", "No verified review available for this request");
          const source = await this.getTurn(entry.source);
          const prior = await this.getTurn(entry.child);
          const { diff } = await readLocalTurnArtifactPublication(this.options.persistence.lifecycleEvents, source);
          if (source.run.threadId !== thread.id || !diff || digest(diff.patch) !== entry.patch ||
              prior.runAttemptId !== entry.childAttempt || prior.run.userId !== thread.userId ||
              !isDeepStrictEqual(prior.run.harnessSelection?.selection, entry.target))
            throw new AppServerOperationError(409, "conflict", "Review source changed");
          let account: string;
          let run: RunPatchReview;
          if (isDeviceChat(entry.target)) {
            const device = this.options.runtime?.runDeviceChat;
            if (!device) throw localHarnessExecutionUnavailable();
            const expectedAccount = await device(entry.target, "", binding, binding.signal, { expectedAccount: null });
            account = JSON.stringify([expectedAccount, binding.workspace.grantedAt, binding.metadataIdentity]);
            run = (prompt, signal, start) => device(entry.target, prompt, binding, signal, { expectedAccount }, start);
          } else {
            const service = this.options.harnessTurns;
            if (!service) throw localHarnessExecutionUnavailable();
            ({ account, run } = await service.repeatReviewer(parent, entry.target));
          }
          if (digest(account) !== entry.account)
            throw new AppServerOperationError(409, "conflict", "Review account or workspace changed");
          await binding.assertReadCurrent();
          const child = new ReviewChildren(this.options.persistence, prior.run.permissionProfileId);
          const review = orchestratePatchReview([{ target: entry.target, account, run, controller: new AbortController() }],
            new Map([[entry.target.harness, entry.focus]]), binding, parent, child,
            { id: entry.id, ...(recheck && entry.answer ? { findings: entry.answer } : {}) });
          const closed = async (): Promise<never> => { throw new Error("Original lead has settled"); };
          await review({ diff, signal: binding.signal, observe: closed, summarize: closed });
          if (!list().some(t => t.previous === entry.id))
            throw new AppServerOperationError(409, "conflict", "Review admission could not be confirmed");
        }
      }
      await binding.assertReadCurrent();
      return list().slice(-24).map(t => ({
        id: t.id, parent: t.parent, harness: t.target.harness, model: t.target.modelId,
        state: t.state, delivery: t.delivery,
        ...(t.delivery === "pending" || t.delivery === "chat"
          ? { result: t.state === "completed" ? t.answer : t.failure } : {}),
      }));
    } finally {
      await binding.close();
    }
  }

  async interruptTurn(params: LocalTurnInterruptParams) {
    const admission = await this.getTurn(params.turnId);
    if (usesHarnessBinding(admission.run.harnessSelection?.selection)) {
      if (!this.options.harnessTurns) throw localHarnessExecutionUnavailable();
      return this.options.harnessTurns.interruptTurn(params);
    }
    try {
      return await this.interruption.interruptTurn(params);
    } catch (error) {
      if (error instanceof LocalInterruptionAttemptNotActiveError) {
        throw new AppServerOperationError(409, "conflict", error.message);
      }
      throw error;
    }
  }

  async submitLifecycleApproval(
    params: SubmitLifecycleApprovalRequest,
  ): Promise<LifecycleEvent> {
    const admission = await this.getTurn(params.turnId);
    if (usesHarnessBinding(admission.run.harnessSelection?.selection)) {
      if (!this.options.harnessTurns) throw localHarnessExecutionUnavailable();
      return this.options.harnessTurns.submitLifecycleApproval(params);
    }
    return this.approvals.submitLifecycleApproval(params);
  }

  async submitUserInputResponse(params: SubmitUserInputResponseRequest): Promise<LifecycleEvent> {
    const { run, runAttemptId } = await this.getTurn(params.turnId);
    if (params.respondedBy !== null && params.respondedBy !== run.userId) {
      throw new AppServerOperationError(403, "forbidden", "This question belongs to another user.");
    }
    const result = await this.userInputs.submit(
      { ...params, respondedBy: run.userId },
      { threadId: run.threadId, runAttemptId, producerId: run.workerId },
      this.options.persistence.lifecycleEvents,
      () => usesHarnessBinding(run.harnessSelection?.selection)
        ? this.options.harnessTurns?.questionOwner(params.turnId, runAttemptId)
        : this.resources.getExecutor(params.turnId)?.respondUserInput,
    );
    if (!result.ok) {
      const code = result.status === 400 ? "invalid_request" : result.status === 409 ? "conflict" : "server_unavailable";
      throw new AppServerOperationError(result.status, code, result.message);
    }
    await this.getTurn(params.turnId);
    return result.event;
  }

  private requireExecutor(turnId: TurnId): LocalTurnExecutor {
    const executor = this.resources.getExecutor(turnId);
    if (!executor) throw new LocalInterruptionAttemptNotActiveError();
    return executor;
  }

  private requireControl(turnId: TurnId): Pick<LocalTurnExecutor, "interrupt" | "resolveApproval"> {
    const executor = this.resources.getExecutor(turnId) ?? this.resources.getChildExecutor(turnId);
    if (!executor) throw new LocalInterruptionAttemptNotActiveError();
    return executor;
  }
}

function validateSavedAdmission(
  admission: TurnAdmission,
  params: LocalTurnStartParams,
  thread: Thread,
  imageFingerprint?: string,
): TurnAdmission {
  const configuration = LocalTurnConfigurationSchema.parse({
    mode: params.mode, productMode: params.productMode, reasoningEffort: params.reasoningEffort,
    personalSkills: params.personalSkills, mcpTools: params.mcpTools, contextAction: params.contextAction,
  });
  const saved = admission.userMessage.type === "user_message"
    ? admission.userMessage.content.configuration
    : undefined;
  const savedConfiguration = saved === undefined ? undefined : LocalTurnConfigurationSchema.parse(saved);
  if (
    admission.run.workspaceId !== params.workspaceId ||
    admission.run.userId !== thread.userId ||
    admission.userMessage.type !== "user_message" ||
    admission.userMessage.content.text !== params.prompt ||
    !isDeepStrictEqual(admission.userMessage.content.reviewTargets, params.reviewTargets) ||
    admission.userMessage.content.imageFingerprint !== imageFingerprint ||
    savedConfiguration?.contextAction !== configuration.contextAction ||
    !isDeepStrictEqual(savedConfiguration?.personalSkills, configuration.personalSkills) ||
    !isDeepStrictEqual(savedConfiguration?.mcpTools, configuration.mcpTools) ||
    (params.harnessSelection !== undefined &&
      !isDeepStrictEqual(admission.run.harnessSelection, params.harnessSelection)) ||
    (params.expectedSelection !== undefined && (
      admission.run.providerId !== params.expectedSelection.providerId ||
      admission.run.modelId !== params.expectedSelection.modelId
    )) ||
    (savedConfiguration
      ? savedConfiguration.mode !== configuration.mode ||
        savedConfiguration.productMode !== configuration.productMode ||
        savedConfiguration.reasoningEffort !== configuration.reasoningEffort
      : params.mode !== undefined || params.productMode !== undefined || params.reasoningEffort !== undefined)
  ) {
    throw new AppServerOperationError(
      409,
      "conflict",
      "Admission request key has different content or ownership",
    );
  }
  return admission;
}

function assertProviderSelection(
  selection: ProviderSelection | null,
  expected: Pick<ProviderSelection, "providerId" | "modelId"> | undefined,
): void {
  if (expected && (!selection || selection.providerId !== expected.providerId || selection.modelId !== expected.modelId)) {
    throw new AppServerOperationError(
      409,
      "conflict",
      "The selected provider or model changed before this message was admitted",
      "local_provider_selection_changed",
      false,
    );
  }
}

function localHarnessSelectionChanged(): AppServerOperationError {
  return new AppServerOperationError(
    409, "conflict", "The saved agent changed before this message was admitted", "local_harness_selection_changed", false,
  );
}

function localHarnessExecutionUnavailable(): AppServerOperationError {
  return new AppServerOperationError(503, "server_unavailable", "The selected local harness execution is unavailable", "local_harness_execution_unavailable", false);
}
