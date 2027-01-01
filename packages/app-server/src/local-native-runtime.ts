import { personalInstructions } from "@repo/platform-protocol/skills";
import { createChildReader } from "@legioncode/execution-engine/runtime/desktop/LocalChildReader";
import { workerHistoryTurnLimit } from "@legioncode/execution-engine/runtime/engine/WorkerHistory";
import { bindWorkerAdmission } from "@legioncode/execution-engine/runtime/engine/NativeWorkerPreflight";
import { localWorkerHistory, localWorkerTerminal, type LocalWorkerTerminal } from "./local-subagent-context.js";
import { workerSessions, type WorkerTerminal } from "./local-worker-sessions.js";
import { createSubagentSupervisor } from "./local-subagent-supervisor.js";
import { recoverDeviceChat, type DeviceChatRunner } from "./device-chat.js";
import { isDeviceChat } from "@repo/platform-protocol";
import { mcpCatalogFailure } from "@legioncode/execution-engine/runtime/desktop/LocalMcpWorker";
import { contextAction, contextAdmissions } from "./local-context-history.js";
import type { LocalSkills } from "./skills/service.js";
import { skillContext } from "./skills/activation.js";
import {
  createLocalBuildHooks, type LocalBuildHookConnection, type LocalBuildHookTarget,
  type LocalBuildObservers, type LocalCommandHookConnection, type LocalCommandHookTarget,
} from "./local-build-hooks.js";
export type {
  LocalBuildHookConnection, LocalBuildHookEvent, LocalBuildHookTarget,
  LocalCommandHookConnection, LocalCommandHookEvent, LocalCommandHookTarget,
} from "./local-build-hooks.js";
import { resolveImageInputSupport, type BYOKDiscoveredProviderModel } from "@repo/shared-types";
import type { StoredThreadInput } from "@repo/event-store";
import { localQueuedInputMediaRead, type LocalQueuedInputMediaPort } from "./local-queued-input-media.js";
import { lstat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { basename, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { LocalPersistence } from "@repo/event-store/local";
import type { DefaultGitService } from "@repo/git-service";
import {
  PermissionPolicySchema,
  type PermissionPolicy,
} from "@repo/permission-policy";
import {
  isExecutionLimitCode,
  PermissionProfileIdSchema,
  ProviderIdSchema,
  LocalTurnConfigurationSchema,
  TurnAdmissionSchema,
  PRODUCT_MODES,
  UserIdSchema,
  WorkerIdSchema,
  type LifecycleEvent,
  type PermissionProfileId,
  type TurnAdmission,
  type TurnId,
  type WorkerId,
  type ProductMode,
  type LocalTurnConfiguration,
} from "@repo/platform-protocol";
import {
  RuntimeKernelError,
  type RuntimeKernelDependencies,
} from "@repo/runtime-kernel";
import {
  MemoryWorkspaceManifestRepository,
  parseWorkspaceManifest,
} from "@repo/workspace-core";
import { RegistryToolAuthorization } from "@legioncode/execution-engine/runtime/contracts/RegistryToolAuthorization";
import { supportsLocalToolAuthorization } from "@legioncode/execution-engine/runtime/desktop/LocalToolApproval";
import { reconcileLocalNativePlanTurn } from "@legioncode/execution-engine/runtime/desktop/LocalNativePlanRecovery";
import { createLocalTurnAdmission } from "@legioncode/execution-engine/runtime/desktop/LocalTurnAdmission";
import { LocalTurnPreparationFailure } from "@legioncode/execution-engine/runtime/desktop/LocalTurnPreparationFailure";
import { LocalTurnExecutor } from "@legioncode/execution-engine/runtime/desktop/LocalReadOnlyTurnExecutor";
import type { LocalTurnAttemptIdentity } from "@legioncode/execution-engine/runtime/desktop/LocalReadOnlyTurnExecutor";
import type { LocalTurnExecutionCapability } from "@legioncode/execution-engine/runtime/desktop/LocalTurnExecutionCapability";
import { applyContextAction, createLocalNativeProviderPorts } from "@legioncode/execution-engine/runtime/desktop/LocalNativeProviderPorts";
import { createNativeReadExecutionService } from "@legioncode/execution-engine/runtime/desktop/LocalNativeReadExecutionService";
import { NativeFilesystemBridge } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import {
  CHILD_RESULT_PROVIDER, createProtectedProviderGateway, supportsProtectedChildResults,
} from "@legioncode/execution-engine/runtime/provider/ProtectedProviderGateway";
import {
  createLocalNativeCredentialResolver,
  readLocalNativeCredentialReference,
  requireLocalNativeCredentialReference,
  type LocalNativeCredentialRuntime,
  type LocalNativeRuntimeCredentialPorts,
} from "./local-native-credential.js";
import type { LocalTurnRuntime } from "./local-turns.js";
import type { LocalWorkspaceExecutionBinding, LocalWorkspaceNativeTurnBinding } from "./local-workspace.js";
import type { LocalTurnMediaPort } from "./local-turn-media.js";
import { attachPreparedLocalImages, localUserProviderMessage } from "./local-turn-images.js";
import { assertLocalTurnReasoningEffort, captureLocalTurnModel } from "./local-turn-model.js";
import { createLocalNativeThreadTitleGenerator } from "./local-native-thread-titles.js";
import { prepareLocalFolderSettlement, prepareLocalNativeSettlement } from "./local-native-settlement.js";
import { NativeProviderRequests } from "@legioncode/execution-engine/runtime/llm/NativeProviderRequests";
import type { LocalWorkspaceWriterReleaseReceipt } from "./local-workspace-writer-lease.js";

type LifecycleStore = LocalPersistence["lifecycleEvents"];
type NativeMessages = Parameters<
  typeof createLocalNativeProviderPorts
>[0]["messages"];

/** Returned synchronously so the original acquisition is retained before I/O. */
export interface LocalNativeQueuedPreparation {
  ready(): Promise<{
    capability: LocalTurnExecutionCapability<LocalWorkspaceExecutionBinding>;
    predecessorTurnId: TurnId | null;
  }>;
  releaseUnadmitted(): Promise<boolean>;
}

export interface LocalNativeRuntimeOptions extends LocalNativeRuntimeCredentialPorts {
  readonly runDeviceChat?: DeviceChatRunner;
  readonly connectBuildHooks?: LocalBuildHookConnection;
  readonly connectCommandHooks?: LocalCommandHookConnection;
  readonly loadBuildObservers?: LocalBuildObservers;
  readonly persistence: Pick<
    LocalPersistence,
    "turnAdmissions" | "lifecycleEvents" | "turnArtifacts"
  > & Partial<Pick<LocalPersistence, "threadInputs" | "childResults">>;
  readonly workerId: WorkerId;
  readonly permissionProfileId: PermissionProfileId;
  readonly resolvePermissionPolicy: (productMode: ProductMode) => Promise<PermissionPolicy>;
  readonly skills?: LocalSkills;
  readonly nativeFilesystemHelperPath: string;
  readonly media?: LocalTurnMediaPort & Partial<LocalQueuedInputMediaPort>;
  readonly capability?: LocalTurnExecutionCapability<LocalWorkspaceExecutionBinding>;
  /** Same actual host writer; absence leaves queued execution unavailable. */
  readonly prepareQueuedExecution?: (input: {
    binding: LocalWorkspaceExecutionBinding;
    admission: TurnAdmission;
    signal: AbortSignal;
  }) => LocalNativeQueuedPreparation;
  /** The same host writer owner releases only after this factory's combined proof. */
  readonly releaseExecution?: (
    attempt: LocalTurnAttemptIdentity,
    proof: LocalTurnExecutor<LocalWorkspaceExecutionBinding>["awaitResourceRelease"],
    onReleased?: (receipt: LocalWorkspaceWriterReleaseReceipt) => void,
  ) => Promise<boolean>;
  /** Canonical Git owner. Success requires actual child/pipe closure; rejection is uncertain. */
  readonly createGitService: (
    binding: LocalWorkspaceExecutionBinding,
    signal: AbortSignal,
  ) =>
    | Pick<DefaultGitService, "probeRepository" | "getStatus" | "readRepositoryHead">
    | Promise<Pick<DefaultGitService, "probeRepository" | "getStatus" | "readRepositoryHead">>;
}

/** Concrete 6C composition. The host keeps the one root FD and closes it after execution. */
export function createLocalNativeRuntime(
  options: LocalNativeRuntimeOptions,
): LocalTurnRuntime & LocalNativeCredentialRuntime {
  const workerId = WorkerIdSchema.parse(options.workerId);
  const permissionProfileId = PermissionProfileIdSchema.parse(
    options.permissionProfileId,
  );
  const profileFor = (configuration: LocalTurnConfiguration) =>
    PermissionProfileIdSchema.parse(`${permissionProfileId}_${configuration.productMode}`);
  const helperPath = options.nativeFilesystemHelperPath;
  if (!isAbsolute(helperPath) || helperPath.includes("\0")) {
    throw new Error(
      "Native runtime requires the trusted absolute filesystem helper path",
    );
  }
  const childResults = options.persistence.childResults;
  const subagents = childResults ? { mode: "plan" as const, build: options.capability?.artifactCapture === "required", providerId: ProviderIdSchema.parse(CHILD_RESULT_PROVIDER) } : undefined;
  const approvals = createApprovalWaitPort(options.persistence.lifecycleEvents);
  const availableCapability: LocalTurnExecutionCapability<LocalWorkspaceExecutionBinding> =
    options.capability
      ? Object.freeze({ ...options.capability })
      : { artifactCapture: "omitted_read_only" };
  const releaseExecution = options.releaseExecution;
  if ((availableCapability.artifactCapture === "required" || options.prepareQueuedExecution) && !releaseExecution) {
    throw new Error(
      "Captured execution requires the canonical host writer's release port",
    );
  }
  const createExecutor = (
    binding: LocalWorkspaceNativeTurnBinding,
    preparedAdmission: TurnAdmission,
    model: BYOKDiscoveredProviderModel,
    heldCapability?: LocalTurnExecutionCapability<LocalWorkspaceExecutionBinding>,
  ): ReturnType<LocalTurnRuntime["createExecutor"]> => {
      const modelSnapshot = captureLocalTurnModel(model, {
        providerId: preparedAdmission.run.providerId,
        modelId: preparedAdmission.run.modelId,
      });
      binding.assertCurrent();
      const configuration = readConfiguration(preparedAdmission);
      // A Cloud report can only narrow the parent turn's permissions. Its
      // content must never activate a workspace skill or authorize a tool.
      const report = preparedAdmission.clientRequestId.startsWith("agent-report-");
      if (isWorkerMessage(preparedAdmission.clientRequestId) &&
          (configuration.shareParentHistory === true || configuration.proactiveDelegation === true)) {
        throw new Error("Worker messages cannot authorize history or delegation.");
      }
      if (report && (configuration.mode !== "plan" || configuration.productMode !== PRODUCT_MODES.ASK_ALWAYS)) {
        throw new Error("Cloud reports require a read-only parent turn.");
      }
      assertLocalTurnReasoningEffort(modelSnapshot, configuration.reasoningEffort);
      const selectedProfileId = profileFor(configuration);
      const folder = "folderAnchor" in binding ? binding : undefined;
      if ((preparedAdmission.run.executionCapability === "folder_read_only") !== (folder !== undefined) ||
          (folder && (configuration.mode !== "plan" || heldCapability))) {
        throw new Error("Folder execution requires its direct Native Plan admission");
      }
      const repositoryCapability = heldCapability ??
        (configuration.mode === "build" ? availableCapability : { artifactCapture: "omitted_read_only" as const });
      if (heldCapability && heldCapability.artifactCapture !==
          (configuration.mode === "build" ? "required" : "omitted_read_only")) {
        throw new Error("Queued capability must match the exact admitted execution mode");
      }
      const capability: LocalTurnExecutionCapability<LocalWorkspaceNativeTurnBinding> =
        repositoryCapability.artifactCapture === "required" ? {
          ...repositoryCapability,
          proveUnusedReservation: repositoryCapability.proveUnusedReservation
            ? async (admission, bound) => !("folderAnchor" in bound) &&
              await repositoryCapability.proveUnusedReservation!(admission, bound)
            : undefined,
          createExecutionPorts(admission, bound, signal, authorization, _delegation, watchAuthority) {
            if ("folderAnchor" in bound) throw new Error("Captured execution requires a repository binding");
            return repositoryCapability.createExecutionPorts(admission, bound, signal, authorization, childReader ? {
              prepare: childReader.prepare,
              execute: async (input) => {
                if (!supervisor) throw new Error("No delegated task was scheduled for this attempt.");
                return supervisor.delegate(input);
              },
            } : undefined, watchAuthority);
          },
        } : repositoryCapability;
      let permissionPolicy: Promise<PermissionPolicy> | undefined;
      let liveMode = configuration.productMode;
      let revision = 0;
      let revocationFailed = false;
      let workerPermissions = new AbortController();
      let running = false;
      const readPolicy = (mode: ProductMode) => Promise.resolve()
        .then(() => options.resolvePermissionPolicy(mode))
        .then((policy) => PermissionPolicySchema.parse(policy));
      const resolvePolicy = () => permissionPolicy ??= readPolicy(liveMode);
      const availableToolIds = new Set<string>();
      const toolAuthorization = new RegistryToolAuthorization({
        revision: () => revision,
        workerPermissions: () => ({ revision, invalidated: workerPermissions.signal }),
        async resolve(profileId) {
          if (revocationFailed) throw new Error("Worker permission revocation unconfirmed");
          if (profileId !== selectedProfileId) throw new Error("Unknown native permission profile");
          return resolvePolicy();
        },
      }, capability.artifactCapture === "required" ? {
        workspaceGrantedAt: binding.workspace.grantedAt,
        supportsTool: supportsLocalToolAuthorization,
        async hasMatchingInChatGrant(query) {
          binding.assertCurrent();
          const { run } = preparedAdmission;
          if (query.userId !== run.userId || query.threadId !== run.threadId || query.workspaceId !== run.workspaceId ||
              query.workspaceId !== binding.workspace.workspaceId || selectedProfileId !== run.permissionProfileId)
            throw new Error("Local approval scope does not match the active admission");
          const granted = await options.persistence.turnAdmissions.hasMatchingInChatGrant({
            ...query,
            userId: run.userId,
            permissionProfileId: selectedProfileId,
            workspaceGrantedAt: binding.workspace.grantedAt,
          });
          binding.assertCurrent();
          return granted;
        },
      } : undefined, preparedAdmission.run.userId, availableToolIds, preparedAdmission.run.id);
      const filesystem = new NativeFilesystemBridge({
        helperPath,
        rootDirectory: binding.rootDirectory,
        ...(folder ? { observeExecution: folder.observeNativeExecution } : {}),
      });
      const providerRequests = new NativeProviderRequests();
      const workerLimit = report ? "Cloud report turns cannot launch workers."
        : folder ? "Local workers require an authorized repository workspace."
        : !subagents || (configuration.mode !== subagents.mode && !subagents.build)
          ? "This runtime cannot supervise local workers in the selected mode."
        : !("workerCheckout" in binding) || !binding.workerCheckout || !binding.observeNativeExecution
          ? "This workspace cannot provide a private local worker checkout."
        : modelSnapshot.capabilities?.supportsTools === false ? "The selected model does not support tools."
        : !supportsProtectedChildResults(modelSnapshot)
          ? "Local workers require guarded OpenAI Responses result delivery, unavailable on the selected provider route."
        : undefined;
      const childReader = workerLimit ? undefined : createChildReader();
      let supervisor: ReturnType<typeof createSubagentSupervisor> | undefined;
      let hookTarget: LocalBuildHookTarget | null = null;
      let commandHooks: LocalCommandHookTarget | undefined;
      let manifestGitClosureUnknown = false;
      let kernelPortsReturned = false;
      let attempt: LocalTurnAttemptIdentity | undefined;
      const executor = new LocalTurnExecutor<LocalWorkspaceNativeTurnBinding>({
        capability,
        toolAuthorization,
        producerId: workerId,
        lifecycleEvents: options.persistence.lifecycleEvents,
        ...(capability.artifactCapture === "omitted_read_only" ? {
          awaitPreparationQuiescence: async (identity: LocalTurnAttemptIdentity) => {
            const expected = {
              workspaceId: preparedAdmission.run.workspaceId,
              threadId: preparedAdmission.run.threadId,
              runId: preparedAdmission.run.id,
              turnId: preparedAdmission.turn.id,
              runAttemptId: preparedAdmission.runAttemptId,
            };
            if ((Object.keys(expected) as Array<keyof typeof expected>).some((key) => identity[key] !== expected[key])) return false;
            // No NativeFS tool can run before this factory returns kernel ports.
            // Every attempted Git operation either returned positive closure or
            // set the sticky unknown marker. The Engine additionally requires
            // settled execution and exact durable canonical terminal evidence.
            return !kernelPortsReturned && !manifestGitClosureUnknown;
          },
        } : {
          proveUninvokedCapturedPreparation(
            admission: TurnAdmission,
            bound: LocalWorkspaceNativeTurnBinding | undefined,
            cause: unknown,
          ) {
            const expected = TurnAdmissionSchema.parse(preparedAdmission);
            return new LocalTurnPreparationFailure({
              attempt: {
                workspaceId: expected.run.workspaceId,
                threadId: expected.run.threadId,
                runId: expected.run.id,
                turnId: expected.turn.id,
                runAttemptId: expected.runAttemptId,
              },
              async awaitQuiescence() {
                if ((bound !== undefined && bound !== binding) ||
                    !isDeepStrictEqual(TurnAdmissionSchema.parse(admission), expected) ||
                    binding.workspace.workspaceId !== expected.run.workspaceId ||
                    !isDeepStrictEqual(await options.persistence.turnAdmissions.getByTurn(expected.turn.id), expected))
                  return false;
                // bindWorkspace only checks this retained binding; it starts no
                // helpers. A direct writer is acquired only by captured construction.
                binding.assertSettlementCurrent();
                if (!(await binding.rootDirectory.stat()).isDirectory()) return false;
                const unused = heldCapability
                  ? !("folderAnchor" in binding) && heldCapability.artifactCapture === "required" &&
                    await heldCapability.proveUnusedReservation?.(expected, binding) === true
                  : true;
                binding.assertSettlementCurrent();
                return unused;
              },
            }, cause);
          },
        }),
        async bindWorkspace(admission, signal) {
          signal.throwIfAborted();
          binding.assertCurrent();
          const admittedConfiguration = readConfiguration(admission);
          if (folder && (!isDeepStrictEqual(TurnAdmissionSchema.parse(admission), TurnAdmissionSchema.parse(preparedAdmission)) ||
              !isDeepStrictEqual(await options.persistence.turnAdmissions.readFolderAnchor(admission.turn.id), folder.folderAnchor))) {
            throw new Error("Folder admission does not match its original grant");
          }
          binding.assertCurrent();
          if (
            admission.run.providerId !== modelSnapshot.providerId ||
            admission.run.modelId !== modelSnapshot.id ||
            admission.run.workspaceId !== binding.workspace.workspaceId ||
            admission.run.workerId !== workerId ||
            admission.run.permissionProfileId !== selectedProfileId ||
            admission.clientRequestId !== preparedAdmission.clientRequestId ||
            admission.run.userId !== preparedAdmission.run.userId ||
            (admittedConfiguration.shareParentHistory === true) !== (configuration.shareParentHistory === true) ||
            admittedConfiguration.mode !== configuration.mode ||
            admittedConfiguration.productMode !== configuration.productMode ||
            admittedConfiguration.proactiveDelegation !== configuration.proactiveDelegation ||
            admittedConfiguration.reasoningEffort !== configuration.reasoningEffort ||
            admittedConfiguration.contextAction !== configuration.contextAction ||
            !isDeepStrictEqual(admittedConfiguration.mcpTools, configuration.mcpTools) ||
            admission.run.mode !== (configuration.mode === "build" ? "auto_edit" : "plan")
          ) {
            throw new Error(
              "Native admission does not match its trusted runtime binding",
            );
          }
          return binding;
        },
        createReadExecutionService(admission, bound) {
          const attempt = {
            workspaceId: admission.run.workspaceId, threadId: admission.run.threadId,
            runId: admission.run.id, turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
          };
          const reader = {
            readFile: filesystem.readFile.bind(filesystem),
            listDirectory: filesystem.listDirectory.bind(filesystem),
          };
          childReader?.prepare({ attempt, binding: bound, reader });
          return createNativeReadExecutionService({
            attempt, binding: bound, ...reader,
            readWindow: filesystem.readWindow.bind(filesystem),
          });
        },
        async createKernelPorts(admission, bound, signal, execution) {
          signal.throwIfAborted();
          // A server can be disabled or a tab can navigate after the composer
          // checks its references. Never silently run a different task.
          if (configuration.mcpTools?.length && !execution?.tools["mcp_call"]) {
            const failure = execution?.mcpCatalogFailure ?? mcpCatalogFailure("mcp_selection_stale");
            throw new RuntimeKernelError("worker_failed", failure.message, failure);
          }
          const credentialReference = await readLocalNativeCredentialReference(options.persistence.turnAdmissions, admission);
          signal.throwIfAborted();
          const initialPolicy = await resolvePolicy();
          signal.throwIfAborted();
          const manifests = new MemoryWorkspaceManifestRepository();
          // These reads share the granted binding but neither depends on
          // the other's result. Drain both before releasing any resources.
          const loadManifest = async () => {
            if ("folderAnchor" in bound) return;
            try {
              const git = await options.createGitService(bound, signal);
              const manifest = await readManifest(admission, bound, git, signal);
              await manifests.create(manifest);
              return manifest;
            } catch (error) {
              // A rejected Git operation does not prove physical closure.
              manifestGitClosureUnknown = true;
              throw error;
            }
          };
          const [loaded, conversation] = await Promise.allSettled([
            loadManifest(),
            readConversation(options.persistence, admission, signal, options.media),
          ]);
          if (loaded.status === "rejected") throw loaded.reason;
          const manifest = loaded.value;
          if (conversation.status === "rejected") throw conversation.reason;
          const { messages, settledCallIds } = conversation.value;
          bound.assertCurrent();
          signal.throwIfAborted();
          const user = admission.userMessage;
          const text = user.type === "user_message" ? user.content.text : undefined;
          const personal = !report && typeof text === "string" && configuration.personalSkills
            ? personalInstructions(text, configuration.personalSkills, configuration.mode) : undefined;
          const context = !report && options.skills && typeof text === "string"
            ? await options.skills.withCatalog(bound, signal, access =>
                skillContext(access, text, modelSnapshot.contextWindow, configuration.mode))
            : undefined;
          bound.assertCurrent();
          signal.throwIfAborted();
          const protectedGateway = createProtectedProviderGateway({
            providerId: admission.run.providerId,
            modelId: admission.run.modelId,
            model: modelSnapshot,
            resolveCredential: createLocalNativeCredentialResolver(credentialReference, options.acquireRuntimeCredential),
          });
          const gateway: typeof protectedGateway = {
            generateChildResultText: (...args) =>
              providerRequests.track(() => protectedGateway.generateChildResultText(...args)),
            generateText: (request: Parameters<typeof protectedGateway.generateText>[0]) =>
              providerRequests.track(() => {
                signal.throwIfAborted();
                request.signal?.throwIfAborted();
                bound.assertCurrent();
                return protectedGateway.generateText(request);
              }),
          };
          // The supervisor copies its configuration into child admissions.
          const { proactiveDelegation, shareParentHistory, ...childConfiguration } = configuration;
          if (childReader && manifest && childResults && (!execution || execution.supportsDelegation) && !("folderAnchor" in bound)) {
            await bound.workerCheckout?.capacity.initialize();
            signal.throwIfAborted();
            bound.assertCurrent();
            const history = conversation.value.history;
            const workerHistory = shareParentHistory === true && !isWorkerMessage(preparedAdmission.clientRequestId)
              ? localWorkerHistory(history, admission, conversation.value.approved) : undefined;
            bindWorkerAdmission(gateway, {
              catalog: { binding: "protected", model: modelSnapshot },
              shareParentHistory, workerHistory,
            });
            const sessions = bound.workerCheckout && workerSessions(bound, admission,
              [credentialReference, configuration.productMode, initialPolicy,
                shareParentHistory === true, proactiveDelegation === true],
              history, conversation.value.terminalAttempts);
            if (sessions) {
              await sessions.reconcile(childResults);
              bound.assertCurrent();
              signal.throwIfAborted();
            }
            supervisor = createSubagentSupervisor({
              sessions, history,
              policy: initialPolicy, policyUnchanged: () => revision === 0,
              admission, configuration: childConfiguration, childReader, binding: bound, manifest, signal, results: childResults,
              gateway, modelSnapshot, toolAuthorization, approvals,
              workerHistory,
            });
          }
          const provider = createLocalNativeProviderPorts({
            childResultInference: supervisor?.childResultInference,
            workerLimit: supervisor ? undefined : workerLimit ?? "This workspace cannot provide isolated worker execution.",
            admission,
            messages,
            settledCallIds,
            skillContext: [personal, context].filter(Boolean).join("\n\n") || undefined,
            gateway,
            metadata: {
              ...(shareParentHistory === true && !isWorkerMessage(preparedAdmission.clientRequestId)
                ? { shareParentHistory: true } : {}),
              ...(proactiveDelegation === true && !isWorkerMessage(preparedAdmission.clientRequestId)
                ? { proactiveDelegation: true } : {}),
              ...(report ? { featureFlags: { agenticLoopMaxToolCalls: 0 } } : {}),
              modelCapabilities: modelSnapshot.capabilities,
              ...(modelSnapshot.contextWindow !== undefined
                ? { contextWindowTokens: modelSnapshot.contextWindow } : {}),
              ...(configuration.reasoningEffort !== undefined
                ? { reasoningEffort: configuration.reasoningEffort } : {}),
            },
            signal,
            execution,
          });
          // The provider has verified these tools against the captured backend.
          for (const id of execution ? Object.keys(execution.tools) : provider.availableToolIds) availableToolIds.add(id);
          if (supervisor) {
            availableToolIds.add("subagent_spawn");
            availableToolIds.add("subagent_wait");
          }
          let hooks: ReturnType<typeof createLocalBuildHooks> | undefined;
          if (execution && admission.run.mode === "auto_edit" && !("folderAnchor" in bound)) {
            hookTarget = await options.connectBuildHooks?.(bound) ?? null;
            const observers = await options.loadBuildObservers?.(bound.workspace) ?? [];
            if (observers.some(row => row.enabled && row.command))
              commandHooks = options.connectCommandHooks?.(bound);
            if (hookTarget || observers.some(row => row.enabled))
              hooks = createLocalBuildHooks(admission, bound.filesystemRoot, hookTarget, observers, commandHooks);
            bound.assertCurrent();
            signal.throwIfAborted();
          }
          const kernelPorts = {
            ...provider,
            delegate: supervisor?.delegate,
            ...(hooks ? { hooks } : {}),
            ...("folderAnchor" in bound ? { folderReadScope: Object.freeze({
              kind: "folder_read_only" as const,
              userId: admission.run.userId,
              workspaceId: admission.run.workspaceId,
              threadId: admission.run.threadId,
              runId: admission.run.id,
              turnId: admission.turn.id,
              runAttemptId: admission.runAttemptId,
              workerId: admission.run.workerId,
              permissionProfileId: admission.run.permissionProfileId,
            }) } : { workspaceManifests: manifests }),
            toolAuthorization,
            approvals,
          };
          kernelPortsReturned = true;
          return kernelPorts;
        },
      });
      const proveRelease = async (turnId: TurnAdmission["turn"]["id"]) => {
        if (manifestGitClosureUnknown) return false;
        const releasable = await executor.awaitResourceRelease(turnId);
        if (!releasable) return false;
        // The provider cancellation poll races its observer with cancellation.
        // Keep the original adapter promises until they actually settle before
        // accepting writer release, closing this binding or publishing closure.
        if (supervisor && !(await supervisor.drain())) return false;
        await providerRequests.drain();
        await hookTarget?.drain();
        await commandHooks?.drain();
        return !manifestGitClosureUnknown;
      };
      let releasedWriter: LocalWorkspaceWriterReleaseReceipt | undefined;
      let positivelyReleased = false;
      return {
        execute(admission) {
          const identity: LocalTurnAttemptIdentity = {
            workspaceId: admission.run.workspaceId,
            threadId: admission.run.threadId,
            runId: admission.run.id,
            turnId: admission.turn.id,
            runAttemptId: admission.runAttemptId,
          };
          const previous = attempt;
          if (
            previous &&
            (Object.keys(identity) as Array<keyof typeof identity>).some(
              (key) => identity[key] !== previous[key],
            )
          )
            throw new Error(
              "Native host executor already owns a different admitted attempt",
            );
          attempt ??= Object.freeze(identity);
          running = true;
          return executor.execute(admission).finally(() => { running = false; });
        },
        async turnPermissions(change) {
          if (!running || revocationFailed || configuration.mode !== "build") return null;
          binding.assertCurrent();
          if (change) {
            if (change.expectedRevision !== revision) return null;
            const policy = await readPolicy(change.mode);
            binding.assertCurrent();
            if (!running || change.expectedRevision !== revision) return null;
            // Invalidate live authorizations even if the durable fence fails.
            revision++;
            try {
              supervisor?.revokePending();
            } catch {
              revocationFailed = true;
              workerPermissions.abort();
              const reason = "Worker permission revocation could not be confirmed.";
              await Promise.allSettled([supervisor?.stop(reason), executor.interrupt(preparedAdmission.turn.id, reason)]);
              throw new Error(reason);
            }
            permissionPolicy = Promise.resolve(policy);
            liveMode = change.mode;
            const previous = workerPermissions;
            workerPermissions = new AbortController();
            previous.abort();
          }
          return { mode: liveMode, revision };
        },
        child: (turnId) => supervisor?.child(turnId),
        async interrupt(turnId, reason) {
          if (supervisor && turnId === preparedAdmission.turn.id) {
            await Promise.all([supervisor.stop(reason), executor.interrupt(turnId, reason)]);
          } else await executor.interrupt(turnId, reason);
        },
        acceptThreadInputAttempt: executor.acceptThreadInputAttempt.bind(executor),
        supportsImageInput: resolveImageInputSupport(modelSnapshot) === true,
        readWorkerApproval: executor.readWorkerApproval,
        resolveApproval: executor.resolveApproval,
        respondUserInput: executor.respondUserInput,
        async awaitResourceRelease(turnId) {
          if (!(await proveRelease(turnId))) return false;
          // A successor may reconcile only after the live writer has drained.
          // Keep the writer fence until an uncertain denial is durable.
          try { supervisor?.releaseSessions(); }
          catch { return false; }
          if (capability.artifactCapture === "omitted_read_only" && !heldCapability) {
            positivelyReleased = true;
            return true;
          }
          if (!attempt || attempt.turnId !== turnId || !releaseExecution)
            return false;
          const released = await releaseExecution(attempt, proveRelease, (receipt) => { releasedWriter = receipt; });
          // A queued candidate already acquired its writer before admission.
          // The owner's missing-entry proof fallback cannot release that fence.
          positivelyReleased = released === true && (!heldCapability || releasedWriter !== undefined);
          return positivelyReleased;
        },
        async prepareResourceSettlement(savedAdmission) {
          if (!positivelyReleased || !attempt ||
              !isDeepStrictEqual(TurnAdmissionSchema.parse(preparedAdmission), TurnAdmissionSchema.parse(savedAdmission)) ||
              attempt.workspaceId !== savedAdmission.run.workspaceId || attempt.threadId !== savedAdmission.run.threadId ||
              attempt.runId !== savedAdmission.run.id || attempt.turnId !== savedAdmission.turn.id ||
              attempt.runAttemptId !== savedAdmission.runAttemptId) {
            throw new Error("Native resource settlement requires the original positive release");
          }
          if ("folderAnchor" in binding) return prepareLocalFolderSettlement({
            persistence: options.persistence, admission: savedAdmission, binding,
          });
          const writerFence = releasedWriter
            ? { kind: "released" as const, identity: releasedWriter.writerFence }
            : capability.artifactCapture === "omitted_read_only" && !heldCapability ? { kind: "read_only" as const }
            : executor.hasPreparationResourceProof(savedAdmission.turn.id)
              ? { kind: "not_acquired" as const }
              : undefined;
          if (!writerFence) throw new Error("Native writer release provenance is unavailable");
          return prepareLocalNativeSettlement({
            persistence: options.persistence, admission: savedAdmission, binding,
            artifactCapture: capability.artifactCapture, writerFence, releasedWriter,
          });
        },
      };
  };
  return {
    runDeviceChat: options.runDeviceChat,
    createTitleGenerator(admission, model, credentialReference) {
      return createLocalNativeThreadTitleGenerator({
        admission, model, credentialReference, acquireRuntimeCredential: options.acquireRuntimeCredential,
      });
    },
    async captureRuntimeCredentialReference(providerId, signal) {
      signal?.throwIfAborted();
      const reference = await options.captureRuntimeCredentialReference(providerId, signal);
      signal?.throwIfAborted();
      return requireLocalNativeCredentialReference(reference, providerId);
    },
    async reconcileLostTurn(admission) {
      if (admission.run.workerId === workerId && admission.run.mode === "plan" &&
          isDeviceChat(admission.run.harnessSelection?.selection)) {
        return recoverDeviceChat(admission, options.persistence.lifecycleEvents);
      }
      const folder = admission.run.executionCapability === "folder_read_only";
      if (folder) {
        const admissions = options.persistence.turnAdmissions;
        const saved = await admissions.getByTurn(admission.turn.id);
        // Use the original admission and its private anchor. The current grant
        // and process-loss history cannot prove the original binding closed.
        if (!saved || !isDeepStrictEqual(saved, TurnAdmissionSchema.parse(admission)) ||
            !(await admissions.readFolderAnchor(saved.turn.id))) return "unsupported";
      }
      return reconcileLocalNativePlanTurn({
        admission,
        ...(folder ? { verifiedFolderAdmission: true as const } : {}),
        lifecycleEvents: childResults?.lifecycleForRecovery(admission.turn.id) ?? options.persistence.lifecycleEvents,
        workerId,
        permissionProfileId,
        producerId: workerId,
        clock: { now: () => new Date().toISOString() },
      });
    },
    folderPlanAvailable: true,
    configurationOptions: {
      ...(subagents ? { subagents } : {}),
      modes: availableCapability.artifactCapture === "required" ? ["plan", "build"] : ["plan"],
      productModes: Object.values(PRODUCT_MODES),
      productModesByMode: {
        plan: Object.values(PRODUCT_MODES),
        ...(availableCapability.artifactCapture === "required" ? { build: Object.values(PRODUCT_MODES) } : {}),
      },
      commandExecution: {
        plan: "unavailable",
        ...(availableCapability.artifactCapture === "required" && availableCapability.commandExecution
          ? { build: availableCapability.commandExecution }
          : {}),
      },
      ...(options.media ? { attachments: options.media.limits } : {}),
    },
    async createAdmission(input) {
      if (input.workspace.readiness !== "ready")
        throw new Error("Native workspace is unavailable");
      const configuration = LocalTurnConfigurationSchema.parse(input.configuration);
      if ((configuration.proactiveDelegation === true || configuration.shareParentHistory === true) &&
          (input.thread.parentThreadId || isWorkerMessage(input.clientRequestId))) {
        throw new Error("Worker messages cannot authorize history or delegation.");
      }
      if (input.folderPlan && configuration.mode !== "plan")
        throw new Error("Filesystem-only workspaces support Native Plan only");
      if (configuration.mode === "build" && availableCapability.artifactCapture !== "required") {
        throw new Error("Local Build mode requires the actual captured execution ports");
      }
      const admission = createLocalTurnAdmission(
        {
          thread: input.thread,
          workspaceId: input.workspace.workspaceId,
          clientRequestId: input.clientRequestId,
          prompt: input.prompt,
          providerId: input.providerId,
          modelId: input.modelId,
          workerId,
          permissionProfileId: profileFor(configuration),
          configuration,
          ...(input.folderPlan ? { executionCapability: "folder_read_only" as const } : {}),
          imageFingerprint: input.media?.preparation.fingerprint,
          harnessSelection: input.harnessSelection,
        },
        configuration.mode === "build" ? "auto_edit" : "plan",
      );
      if (!input.media) return admission;
      if (!options.media) throw new Error("Local image admission is unavailable");
      return attachPreparedLocalImages(admission, input.media.preparation, input.media.imageCount, options.media);
    },
    createExecutor,
    ...(options.prepareQueuedExecution ? {
      prepareQueuedExecution(input: Parameters<NonNullable<LocalTurnRuntime["prepareQueuedExecution"]>>[0]) {
        const preparation = options.prepareQueuedExecution!(input);
        let ready: Promise<{ executor: ReturnType<LocalTurnRuntime["createExecutor"]>; predecessorTurnId: TurnId | null }> | undefined;
        return {
          ready: () => ready ??= preparation.ready().then(({ capability, predecessorTurnId }) => ({
            executor: createExecutor(input.binding, input.admission, input.model, capability), predecessorTurnId,
          })),
          releaseUnadmitted: () => preparation.releaseUnadmitted(),
        };
      },
    } : {}),
  };
}

function isWorkerMessage(clientRequestId: string): boolean {
  return /^(?:agent-report-|local-child-|toolcall_)/u.test(clientRequestId.trim());
}

function readConfiguration(admission: TurnAdmission): LocalTurnConfiguration {
  if (admission.userMessage.type !== "user_message") {
    throw new Error("Native execution requires its admitted user configuration");
  }
  return LocalTurnConfigurationSchema.parse(admission.userMessage.content.configuration);
}

async function readManifest(
  admission: TurnAdmission,
  binding: LocalWorkspaceExecutionBinding,
  git: Awaited<ReturnType<LocalNativeRuntimeOptions["createGitService"]>>,
  signal: AbortSignal,
) {
  await assertHeldRoot(binding, signal);
  const input = { runId: admission.run.id, workspaceRoot: binding.filesystemRoot };
  // HEAD is independently read twice by the Git owner. Keep the branch
  // and status observations ordered and cross-check all three below.
  const readWorkspace = async () => {
    const probe = await git.probeRepository({ workspaceRoot: input.workspaceRoot });
    signal.throwIfAborted();
    return { probe, status: await git.getStatus(input) };
  };
  const [workspace, revision] = await Promise.allSettled([
    readWorkspace(),
    Promise.resolve().then(() => git.readRepositoryHead(input)),
  ]);
  if (workspace.status === "rejected") throw workspace.reason;
  if (revision.status === "rejected") throw revision.reason;
  const { probe, status } = workspace.value;
  const head = revision.value;
  await assertHeldRoot(binding, signal);
  const objectIdLength = head.objectFormat === "sha1" ? 40 : head.objectFormat === "sha256" ? 64 : 0;
  const absentHead = "0".repeat(objectIdLength);
  const headMatchesStatus = objectIdLength > 0 && head.headSha.length === objectIdLength && /^[0-9a-f]+$/.test(head.headSha) && (
    head.kind === "born"
      ? status.branch.oid === head.headSha && head.headSha !== absentHead
      : head.kind === "unborn" && status.branch.oid === "(initial)" && head.headSha === absentHead
  );
  if (
    probe.repositoryRoot !== binding.filesystemRoot ||
    probe.repositoryIdentity !== binding.workspace.repositoryIdentity ||
    !headMatchesStatus ||
    head.branchRef !== `refs/heads/${status.branch.head}` ||
    !status.branch.head ||
    status.branch.detached ||
    probe.branch !== status.branch.head ||
    binding.workspace.branch !== status.branch.head
  ) {
    throw new Error(
      "Native execution requires the current granted repository, named branch and verified HEAD state",
    );
  }
  return parseWorkspaceManifest({
    runId: admission.run.id,
    workspaceId: admission.run.workspaceId,
    repoOwner: admission.run.userId,
    repoName: basename(binding.filesystemRoot),
    repoUrl: pathToFileURL(binding.filesystemRoot).href,
    baseBranch: status.branch.head,
    workingBranch: status.branch.head,
    // For unborn repositories, this is the Git owner's format-sized absent-HEAD
    // guard. It is never a synthesized commit or a claim that HEAD exists.
    baseSha: head.headSha,
    headSha: head.headSha,
    executionLocation: "desktop_local",
    workerId: admission.run.workerId,
    filesystemRoot: binding.filesystemRoot,
    artifactNamespace: `${admission.run.workspaceId}/${admission.run.id}/${admission.runAttemptId}`,
    permissionProfileId: admission.run.permissionProfileId,
    state: status.isDirty ? "dirty" : "ready",
    lastError: null,
    createdAt: admission.run.createdAt,
    updatedAt: admission.run.updatedAt,
  });
}

async function assertHeldRoot(
  binding: LocalWorkspaceExecutionBinding,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  binding.signal.throwIfAborted();
  binding.assertCurrent();
  const [opened, current] = await Promise.all([
    binding.rootDirectory.stat(),
    lstat(binding.filesystemRoot),
  ]);
  if (
    !opened.isDirectory() ||
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    opened.dev !== current.dev ||
    opened.ino !== current.ino
  ) {
    throw new Error("Granted native root changed during execution preparation");
  }
  binding.assertCurrent();
  signal.throwIfAborted();
}

/** Project only stored admission prompts and canonically completed assistant items. */
async function readConversation(
  persistence: LocalNativeRuntimeOptions["persistence"],
  current: TurnAdmission,
  signal: AbortSignal,
  media?: LocalTurnMediaPort & Partial<LocalQueuedInputMediaPort>,
): Promise<{ messages: NativeMessages; settledCallIds: string[]; history: TurnAdmission[];
  approved: Map<TurnAdmission, LocalWorkerTerminal>;
  terminalAttempts: Map<TurnId, WorkerTerminal> }> {
  const approved = new Map<TurnAdmission, LocalWorkerTerminal>();
  const sharing = readConfiguration(current).shareParentHistory === true;
  const terminalAttempts = new Map<TurnId, WorkerTerminal>();
  const superseded = new Set<TurnId>();
  let settledCallIds: string[] = [];
  let messages: NativeMessages = [];
  const history = await contextAdmissions(persistence.turnAdmissions,
    { id: current.run.threadId, workspaceId: current.run.workspaceId }, () => signal.throwIfAborted(), current);
  for (const [position, admission] of history.entries()) {
    signal.throwIfAborted();
    messages.push(await localUserProviderMessage(admission, media, signal));
    if (contextAction(admission) === "compact" && admission.userMessage.type === "user_message") {
      const prompt = admission.userMessage.content.text;
      messages = applyContextAction(messages, "compact", typeof prompt === "string" ? prompt : "");
    }
    if (admission === current) break;
    const events = await readLifecycle(
      persistence.lifecycleEvents,
      admission.turn.id,
      signal,
    );
    const assistantIds = new Set<string>();
    let hasAppliedInput = false;
    let canonical = events[0]?.type === "turn.queued" && events[1]?.type === "turn.started" &&
      events[2]?.type === "run_attempt.started";
    for (const [index, event] of events.entries()) {
      if (event.threadId !== admission.run.threadId || event.turnId !== admission.turn.id ||
          event.runAttemptId !== admission.runAttemptId || event.producer.id !== admission.run.workerId)
        throw new Error("Native history lifecycle crosses canonical admission scope");
      if (event.type === "turn.started" && event.payload.revisionOfTurnId) superseded.add(event.payload.revisionOfTurnId);
      if (event.sequence !== index + 1 || event.producer.kind !== "runtime_kernel" ||
          (index < events.length - 2 && (event.type === "turn.completed" || event.type === "turn.failed" ||
            event.type === "turn.interrupted" || event.type === "run_attempt.succeeded" ||
            event.type === "run_attempt.failed" || event.type === "run_attempt.interrupted"))) canonical = false;
      if (event.type === "item.started" && event.payload.kind === "assistant_message") assistantIds.add(event.itemId);
      if (event.type === "turn.input.applied") hasAppliedInput = true;
    }
    if (sharing && position >= history.length - 1 - workerHistoryTurnLimit) {
      const terminal = localWorkerTerminal(admission, events);
      if (terminal && await hasUserOrigin(persistence, admission)) approved.set(admission, terminal);
      signal.throwIfAborted();
    }
    const tail = events.at(-1);
    if (tail?.type === "turn.completed" || tail?.type === "turn.failed" || tail?.type === "turn.interrupted")
      terminalAttempts.set(admission.turn.id, {
        attempt: admission.runAttemptId, terminal: tail.eventId,
        completed: canonical && tail.type === "turn.completed" && events.at(-2)?.type === "run_attempt.succeeded",
      });
    // Carry only identities across consecutive limited turns, never raw tool outputs.
    const limited = events.some(event => event.type === "turn.failed" &&
      isExecutionLimitCode(event.payload.outcome.failure.code));
    if (limited) {
      for (const event of events) {
        if (event.type === "tool_call.completed") settledCallIds.push(event.toolCallId);
      }
    } else {
      settledCallIds = [];
    }
    const nativeInputOwner = admission.run.harnessSelection?.selection == null &&
      admission.userMessage.type === "user_message" && admission.userMessage.content.harnessSelection === undefined;
    const inputs = nativeInputOwner && hasAppliedInput ? await persistence.threadInputs?.listAcceptedForTurn({ sessionId: admission.run.threadId,
      threadId: admission.run.threadId, workspaceId: admission.run.workspaceId, userId: admission.run.userId,
      turnId: admission.turn.id, runAttemptId: admission.runAttemptId }) : undefined;
    for (const event of events) {
      if (nativeInputOwner && event.type === "turn.input.applied") {
        const input = inputs?.find((item) => item.itemId === event.payload.inputId && item.receipt?.status === "applied" &&
          item.receipt.acceptedSequence === event.payload.acceptedSequence && item.receipt.appliedSequence === event.sequence);
        if (!input) throw new Error("Applied Native input has no canonical durable inbox owner");
        messages.push(await queuedUserProviderMessage(input, media, signal));
      }
      if (
        event.type === "item.completed" &&
        assistantIds.has(event.itemId) &&
        typeof event.payload.result.output === "string"
      ) {
        messages.push({
          role: "assistant",
          content: event.payload.result.output,
        });
      }
    }
  }
  for (const id of superseded) {
    const sender = terminalAttempts.get(id);
    if (sender) sender.completed = false;
  }
  return { messages, settledCallIds, history, approved, terminalAttempts };
}

// Older queue admissions replaced clientInputId with a generated prompt ID.
async function hasUserOrigin(persistence: LocalNativeRuntimeOptions["persistence"], admission: TurnAdmission) {
  if (!admission.clientRequestId.startsWith("thread-input:")) return !isWorkerMessage(admission.clientRequestId);
  const { run } = admission;
  const itemId = admission.clientRequestId.slice("thread-input:".length);
  const item = await persistence.threadInputs?.getById({
    sessionId: run.threadId, userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId, itemId,
  });
  return item?.delivery === "queue" && item.state === "consumed" && !isWorkerMessage(item.clientInputId) &&
    item.receipt?.status === "started" && item.receipt.itemId === itemId && item.receipt.runId === run.id &&
    item.receipt.turnId === admission.turn.id && item.receipt.runAttemptId === admission.runAttemptId;
}

async function queuedUserProviderMessage(item: StoredThreadInput,
  media: (LocalTurnMediaPort & Partial<LocalQueuedInputMediaPort>) | undefined,
  signal: AbortSignal): Promise<NativeMessages[number]> {
  signal.throwIfAborted();
  if (!item.mediaRefs.length) return { role: "user", content: item.text };
  if (!media?.resolveQueuedForProvider || !item.mediaRevision || !item.mediaFingerprint)
    throw new Error("Native input image history has no canonical media owner");
  const parts = await media.resolveQueuedForProvider({ ...localQueuedInputMediaRead(item), signal });
  return { role: "user", content: [{ type: "text", text: item.text }, ...parts] };
}

async function readLifecycle(
  store: LifecycleStore,
  turnId: TurnAdmission["turn"]["id"],
  signal?: AbortSignal,
  afterSequence: number | null = null,
): Promise<LifecycleEvent[]> {
  const events: LifecycleEvent[] = [];
  do {
    signal?.throwIfAborted();
    const page = await store.replay({ turnId, afterSequence, limit: 1000, endAtTail: true });
    events.push(...page.events);
    afterSequence = page.nextSequence;
  } while (afterSequence !== null);
  return events;
}

/** No decision registry: 05 delivers to kernel.resolveApproval; this reads its canonical receipt. */
function createApprovalWaitPort(
  store: LifecycleStore,
): RuntimeKernelDependencies["approvals"] {
  return {
    async waitForDecision(input) {
      // The canonical stream is append-only. Each wait starts with a full
      // read, then consumes only rows committed since the previous poll.
      let afterSequence: number | null = null;
      while (true) {
        input.signal?.throwIfAborted();
        const events = await readLifecycle(store, input.turnId, input.signal, afterSequence);
        for (const event of events) {
          afterSequence = event.sequence;
          if (event.runAttemptId !== input.runAttemptId) continue;
          if (
            event.type === "approval.decided" &&
            event.approvalId === input.request.approvalId
          ) {
            const decidedBy =
              event.payload.decidedBy === null
                ? null
                : UserIdSchema.parse(event.payload.decidedBy);
            const reason = event.payload.reason;
            if (reason !== null && typeof reason !== "string")
              throw new Error("Canonical approval receipt has no reason");
            return {
              decision:
                event.payload.status === "timed_out"
                  ? "denied"
                  : event.payload.status,
              decidedBy,
              reason,
              ...(event.payload.status === "timed_out"
                ? { timedOut: true }
                : {}),
              ...(event.payload.grantScope
                ? { grantScope: event.payload.grantScope }
                : {}),
            };
          }
          if (
            event.type === "turn.completed" ||
            event.type === "turn.failed" ||
            event.type === "turn.interrupted"
          ) {
            throw new RuntimeKernelError(
              "approval_not_active",
              "Native approval is no longer active",
            );
          }
        }
        await waitForReplay(input.signal);
      }
    },
  };
}

function waitForReplay(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", abort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, 50);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
