import { LocalReviewClosures } from "./local-review-closures.js";
import { NativeUserInput } from "@repo/runtime-kernel";
import type { CloseDeviceSlot, PrivateChatRequest, PrivateReviewRequest } from "@repo/platform-protocol";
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
  reviewedAnswer, TurnAdmissionSchema, isDeviceChat, childChatRequest, ProviderIdSchema,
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
  LocalTurnInterruptParams,
} from "./protocol.js";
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
  readWorkerApproval?(scope: import("@repo/platform-protocol").WorkerApprovalScope):
    Promise<import("@repo/platform-protocol").WorkerApprovalReview | undefined>;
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
  deviceSlots?: {
    track(slot: CloseDeviceSlot): void;
    close(slot: CloseDeviceSlot): Promise<boolean>;
  };
  persistence: Pick<LocalPersistence, "turnAdmissions" | "lifecycleEvents" | "readThreadUserHistory">;
  workspaces: LocalWorkspaceService;
  threads: LocalThreadService;
  providers: LocalProviderService;
  harnessSelection?: { environmentId: string; operations: LocalHarnessOperations };
  media?: LocalTurnMediaPort;
  queuedInputs?: Pick<LocalPersistence["threadInputs"], "reserveQueuedStart" | "listAcceptedForTurn" | "admitSideChat">;
  onResourcesReleased?(admission: TurnAdmission): Promise<void>;
  runtime?: {
    readonly runDeviceChat?: DeviceChatRunner;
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
  private readonly reviews = new Map<TurnId, LocalReviewClosures>();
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
      onStop: ({ turnId }) => {
        if (this.resources.getExecutor(turnId)) this.reviewOwner(turnId).stop();
      },
      turnAdmissions: options.persistence.turnAdmissions,
      lifecycleEvents: options.persistence.lifecycleEvents,
      executor: {
        interrupt: (turnId, reason) =>
          this.requireControl(turnId).interrupt(turnId, reason),
      },
    });
    this.resources = new LocalTurnResources({
      hasUnsettledWorkspaceResources: () => options.workspaces.hasUnsettledResources,
      onExecutorReleased: turnId => {
        this.reviews.get(turnId)?.stop();
        this.reviews.delete(turnId);
      },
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

  get hasActiveExecutions(): boolean { return this.resources.hasActiveExecutions || this.titles.hasActiveWork; }

  initializeTitles(): Promise<void> { return this.titles.initialize(); }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.titles.stop();
    const runtimeShutdown = this.resources.shutdown();
    this.shutdownPromise = Promise.allSettled([runtimeShutdown]).then(async ([runtime]) => {
      // Preparation joins confirmAdmission, including pending claim and job registration.
      // Only then is the set of title jobs closed to new admissions.
      await this.titles.drain();
      if (runtime?.status === "rejected") throw runtime.reason;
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
    // Direct sends and queued starts both use the canonical thread, including receipt retries.
    if (thread.parentThreadId && (params.proactiveDelegation === true || params.shareParentHistory === true)) {
      params = { ...params, proactiveDelegation: undefined, shareParentHistory: undefined };
    }
    if ((queued || params.shareParentHistory === true || params.proactiveDelegation === true) &&
        /^(?:agent-report-|local-child-|toolcall_)/u.test((queued?.item.clientInputId ?? params.clientRequestId).trim())) {
      throw new AppServerOperationError(400, "invalid_request", "Worker messages cannot queue turns or authorize delegation or history.");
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
        params.queuedSource || params.personalSkills || params.mcpTools || params.reasoningEffort ||
        params.proactiveDelegation !== undefined || params.shareParentHistory !== undefined ||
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
    await this.initializeTitles();
    const configuration = LocalTurnConfigurationSchema.parse({
      mode: params.mode,
      productMode: params.productMode,
      ...(params.proactiveDelegation !== undefined ? { proactiveDelegation: params.proactiveDelegation } : {}),
      ...(params.shareParentHistory !== undefined ? { shareParentHistory: params.shareParentHistory } : {}),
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
      const imageCount = queued?.item.mediaRefs.length ?? images.length;
      // Only a model that cannot accept images needs a history preflight.
      // Execution still resolves and validates each attachment from its owner.
      if (resolveImageInputSupport(model) !== true &&
          (imageCount > 0 || (configuration.contextAction !== "clear" && await this.hasImageHistory(thread)))) {
        throw new AppServerOperationError(409, "conflict", "The selected model does not support image input", "local_image_model_unsupported", false);
      }
      const mediaSignal = AbortSignal.any([binding.signal, this.resources.admissionSignal]);
      mediaSignal.throwIfAborted();
      credentialReference = await runtime.captureRuntimeCredentialReference(selection.providerId, mediaSignal);
      mediaSignal.throwIfAborted();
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
      const admitted = candidate.userMessage.type === "user_message" && candidate.userMessage.content.configuration !== undefined
        ? LocalTurnConfigurationSchema.parse(candidate.userMessage.content.configuration)
        : undefined;
      if (admitted?.shareParentHistory !== params.shareParentHistory) {
        throw new AppServerOperationError(409, "conflict", "Worker history consent changed during admission.");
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
      if (newlyAdmitted) {
        this.resources.ownExecution(preparation, admission, executor);
      } else {
        // A concurrent start can return the winning receipt instead of our candidate.
        const fingerprint = preparedMedia?.fingerprint ?? queued?.item.mediaFingerprint ?? undefined;
        validateSavedAdmission(admission, params, thread, fingerprint);
      }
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

  private async hasImageHistory(thread: Thread): Promise<boolean> {
    const history = await contextAdmissions(this.options.persistence.turnAdmissions, thread,
      () => this.resources.assertAcceptingAdmission());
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

  async interruptTurn(params: LocalTurnInterruptParams) {
    await this.getTurn(params.turnId);
    try {
      return await this.interruption.interruptTurn(params);
    } catch (error) {
      if (error instanceof LocalInterruptionAttemptNotActiveError) {
        throw new AppServerOperationError(409, "conflict", error.message);
      }
      throw error;
    }
  }

  readWorkerApproval(scope: import("@repo/platform-protocol").WorkerApprovalScope) {
    return this.approvals.readWorkerApproval(scope, async () =>
      this.requireExecutor(scope.turnId).readWorkerApproval?.(scope));
  }

  submitLifecycleApproval(
    params: SubmitLifecycleApprovalRequest,
  ): Promise<LifecycleEvent> {
    return this.approvals.submitLifecycleApproval(params);
  }

  private reviewOwner(turnId: TurnId) {
    const owner = this.reviews.get(turnId) ?? new LocalReviewClosures(this.options.deviceSlots);
    this.reviews.set(turnId, owner);
    return owner;
  }

  async claimChat(params: PrivateChatRequest) {
    const { run, runAttemptId } = await this.getTurn(params.turnId);
    const thread = await this.options.threads.get(run.threadId);
    if (thread.archivedAt || thread.status !== "active" || thread.userId !== run.userId ||
        thread.workspaceId !== run.workspaceId || (thread.parentThreadId && params.action === "start_child_chats"))
      throw new AppServerOperationError(403, "forbidden", "Parent unavailable.");
    if (!this.resources.getExecutor(params.turnId) || this.reviews.get(params.turnId)?.stopped)
      throw new AppServerOperationError(409, "conflict", "Chat unavailable.");
    const result = NativeUserInput.claimChat({
      userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId, turnId: params.turnId, runAttemptId,
    }, params);
    if (!result) throw new AppServerOperationError(409, "conflict", "Chat unavailable.");
    return result;
  }

  async cloudReview(params: PrivateReviewRequest) {
    const { run, runAttemptId } = await this.getTurn(params.turnId);
    const thread = await this.options.threads.get(run.threadId);
    if (thread.archivedAt || thread.status !== "active" || thread.userId !== run.userId ||
        thread.workspaceId !== run.workspaceId || (thread.parentThreadId && params.reserve?.target))
      throw new AppServerOperationError(403, "forbidden", "Parent unavailable.");
    if (!this.resources.getExecutor(params.turnId) || this.reviewOwner(params.turnId).stopped)
      throw new AppServerOperationError(409, "conflict", "This review is stopping.");
    const result = NativeUserInput.cloudReview({
      userId: run.userId, threadId: run.threadId, turnId: params.turnId, runAttemptId,
    }, params, { kind: "local" });
    if (!result) throw new AppServerOperationError(409, "conflict", "This proposal is unavailable.");
    return this.reviewOwner(params.turnId).read(result, params.finalizeDeviceReview);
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
      () => {
        const executor = this.resources.getExecutor(params.turnId);
        if (!executor) return;
        return input => {
          if (this.reviews.get(params.turnId)?.stopped || this.resources.getExecutor(params.turnId) !== executor)
            throw new LocalInterruptionAttemptNotActiveError();
          return executor.respondUserInput(input);
        };
      },
      async scope => {
        const review = await this.cloudReview(scope);
        if (!review.decision?.target || review.deviceClosure === "closed") return review;
        // An explicit answer may race a dispatch in another view. Only the
        // exact saved, unconfirmed response may initiate closure here. The
        // response owner compares it again against the post-gate evidence
        // and rejects stale bytes if any publication won the race.
        const expected = reviewedAnswer(review.assignments, review.decision, new Set<string>());
        if (params.response.answers.cloudDispatch?.answers[0] !== expected) return;
        return this.cloudReview({ ...scope, finalizeDeviceReview: review.decision.id });
      },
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
    proactiveDelegation: params.proactiveDelegation,
    shareParentHistory: params.shareParentHistory,
    personalSkills: params.personalSkills, mcpTools: params.mcpTools, contextAction: params.contextAction,
  });
  const saved = admission.userMessage.type === "user_message"
    ? admission.userMessage.content.configuration
    : undefined;
  const savedConfiguration = saved === undefined ? undefined : LocalTurnConfigurationSchema.parse(saved);
  if (
    admission.clientRequestId !== params.clientRequestId ||
    admission.run.threadId !== params.threadId ||
    admission.run.workspaceId !== params.workspaceId ||
    admission.run.userId !== thread.userId ||
    admission.userMessage.type !== "user_message" ||
    admission.userMessage.content.text !== params.prompt ||
    admission.userMessage.content.imageFingerprint !== imageFingerprint ||
    savedConfiguration?.proactiveDelegation !== configuration.proactiveDelegation ||
    savedConfiguration?.shareParentHistory !== configuration.shareParentHistory ||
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
