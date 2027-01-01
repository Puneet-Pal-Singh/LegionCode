import { WorkerCapacity, type RetirementProbe } from "./local-worker-capacity.js";
import { workerStorageRecovery, type RetireWorkerStorage } from "./local-worker-recovery.js";
import { readProfileAnchor } from "./local-workspace-remount.js";
import { LocalSkills } from "./skills/service.js";
import { LocalHarnessOperations } from "./harness/LocalHarnessOperations.js";
import { createLocalThreadInputOperations, readQueuedInputMediaOwnership } from "./local-thread-inputs.js";
import type { LocalQueuedInputMediaPort } from "./local-queued-input-media.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { WorkspaceIdSchema, type WorkspaceId } from "@repo/platform-protocol";
import { LocalPersistence, savedGitCheckouts } from "@repo/event-store/local";
import { realpath } from "node:fs/promises";
import { parseNativeGitMetadataIdentity } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import {
  AppServerRequestSchema,
  LOCAL_APP_SERVER_IMAGE_REQUEST_HEADER,
  MAX_LOCAL_APP_SERVER_IMAGE_REQUEST_BYTES,
  MAX_LOCAL_APP_SERVER_REQUEST_BYTES,
  assertLocalAppServerRequestBudget,
  isLocalAppServerImageRequest,
} from "./protocol.js";
import type { AppServerComposition } from "./server.js";
import { AppServerOperationError, handleAppServerHttpRequest, validateAppServerHttpBoundary } from "./server.js";
import { LocalWorkspaceService, type LocalWorkspaceFilesystemBinding, type LocalWorkspaceServiceOptions } from "./local-workspace.js";
import type { WorktreeGrantReads } from "./local-workspace-worktrees.js";
import { DefaultGitService } from "@repo/git-service";
import { createNodeGitExecutor } from "./local-node-git-executor.js";
import type { VerifiedMacGitExecution, VerifiedMacGitOptions } from "./local-mac-git-execution.js";
import { LOCAL_USER_ID, LocalThreadService } from "./local-threads.js";
import { LocalProviderService, ProviderConfigurationSchema } from "./local-providers.js";
import type { LocalProviderModelCatalog } from "./local-provider-model-catalog.js";
import { LocalTurnService, type LocalTurnRuntime, type LocalTurnServiceOptions } from "./local-turns.js";
import { reconcileLostLocalTurns } from "./local-turn-recovery.js";
import { attachLocalServerShutdown, combineLocalShutdownOwners, createLocalHttpRequestDrain, type LocalShutdownOwner } from "./local-server-shutdown.js";
import { LocalProviderPreferences } from "./local-provider-preferences.js";
import { LocalTurnArtifactReads } from "./local-turn-artifact-reads.js";
import type { LocalReviewedCommitExport } from "./local-reviewed-commit-export.js";
import { LocalChatMediaStore } from "./local-chat-media-store.js";
import { LocalChatMediaReads } from "./local-chat-media-reads.js";
import { LocalSubagentGraphReads } from "./local-subagent-graph-reads.js";
import { LocalLifecycleReplay } from "./local-lifecycle-replay.js";
import type { LocalTurnMediaPort } from "./local-turn-media.js";
import type { LocalWorktreeSourceObservation } from "./local-worktree-source-observation.js";

export {
  LocalWorktreeSourceObservation, LocalWorktreeSourceDescriptionSchema,
  LocalWorktreeSourceRequestSchema, LocalWorktreeSourceReplySchema, LocalWorktreeSourceBoundSchema,
  type LocalWorktreeSourceRequest, type LocalWorktreeSourceReply,
} from "./local-worktree-source-observation.js";

export type LocalAppServerStartConfig = {
  credential: string;
  serverVersion: string;
  storageDirectory: string;
  protectedHostRoots?: readonly string[];
  reservedStorageRoots?: readonly string[];
  nativeFilesystemHelperPath?: string;
  nativeProcessHelperPath?: string;
};

/** Offer only the same physical folders. A suggestion never grants access. */
export async function savedMacProjectFolders(directory: string, repository: string): Promise<string[]> {
  if (process.platform !== "darwin") return [];
  const folders = new Set<string>();
  for (const record of savedGitCheckouts(directory, repository)) {
    const [, device, inode, seconds, nanos] = parseNativeGitMetadataIdentity(record.identity).split(":");
    const birthtime = BigInt("0x" + seconds) * 1_000_000_000n + BigInt("0x" + nanos);
    const current = await readProfileAnchor(record.path).catch(() => undefined);
    if (!current || current.device !== device || current.inode !== inode || current.birthtimeNs !== birthtime.toString(16)) continue;
    if (await realpath(record.path).catch(() => null) === record.path) folders.add(record.path);
  }
  return [...folders].sort();
}

export type LocalAppServerMessage =
  | { type: "ready"; baseUrl: string }
  | { type: "closed" }
  | { type: "fatal"; reason?: "runtime-shutdown-failed" };

/** Private utility-process control, never an HTTP or renderer capability. */
export type LocalAppServerProcessControl = {
  requestShutdown(): Promise<void>;
  exportReviewedCommit?: LocalReviewedCommitExport;
  bindWorkspaceFiles?: (workspaceId: WorkspaceId) => Promise<LocalWorkspaceFilesystemBinding>;
  worktreeSource?: LocalWorktreeSourceObservation["request"];
};

export type LocalAppServerParentPort = {
  postMessage(message: LocalAppServerMessage): void;
};

export type LocalAppServerCompositionOptions = {
  deviceSlots?: LocalTurnServiceOptions["deviceSlots"];
  connectionInventory?: import("./harness/LocalHarnessOperations.js").LocalHarnessConnectionInventory;
  providerModelCatalog?: LocalProviderModelCatalog;
  workspaceTerminals?: LocalShutdownOwner;
  createMetadataInspector?: LocalWorkspaceServiceOptions["createMetadataInspector"];
  /** Trusted native owner only. Never supplied by the renderer or a request. */
  retireWorkerStorage?: RetireWorkerStorage;
  probeWorkerStorage?: RetirementProbe;
  createProbeExecution?: (authority: Pick<VerifiedMacGitOptions, "probeRoot" | "withRootAuthority">) => Promise<VerifiedMacGitExecution>;
  createWorkspaceFilesService?(workspaces: LocalWorkspaceService): NonNullable<AppServerComposition["localWorkspaceFilesService"]>;
  createWorkspaceGitReadsService?(workspaces: LocalWorkspaceService, grants: WorktreeGrantReads): NonNullable<AppServerComposition["localWorkspaceGitReadsService"]> & LocalShutdownOwner;
  createWorktreeSourceObservation?(workspaces: LocalWorkspaceService): LocalWorktreeSourceObservation;
  createTurnRuntime?(persistence: Pick<LocalPersistence, "turnAdmissions" | "lifecycleEvents" | "turnArtifacts" | "threadInputs" | "childResults">, media?: LocalTurnMediaPort & Partial<LocalQueuedInputMediaPort>, skills?: LocalSkills): LocalTurnRuntime;
  createArtifactCommitService?(input: {
    persistence: Pick<LocalPersistence, "turnAdmissions" | "lifecycleEvents" | "turnArtifacts" | "workspaceGrants">;
    workspaces: LocalWorkspaceService;
    reads: LocalTurnArtifactReads;
  }): NonNullable<AppServerComposition["localTurnArtifactCommitService"]> & LocalShutdownOwner & {
    readonly exportReviewedCommit?: LocalReviewedCommitExport;
  };
};

export async function createLocalAppServer(config: LocalAppServerStartConfig, options?: LocalAppServerCompositionOptions) {
  if (options?.createWorkspaceFilesService && !config.protectedHostRoots?.length) {
    throw new Error("Workspace file queries require trusted protected host roots");
  }
  if (options?.createWorkspaceGitReadsService && !config.protectedHostRoots?.length) {
    throw new Error("Workspace Git queries require trusted protected host roots");
  }
  const persistence = new LocalPersistence({ storageDirectory: config.storageDirectory });
  try {
    const createProbeExecution = options?.createProbeExecution;
    const profileAnchor = await readProfileAnchor(config.storageDirectory);
    const capacity = profileAnchor && config.nativeFilesystemHelperPath && options?.retireWorkerStorage &&
      options.probeWorkerStorage
      ? new WorkerCapacity(config.storageDirectory, profileAnchor, options.probeWorkerStorage) : undefined;
    const workspaceService = new LocalWorkspaceService({
      profileAnchor,
      // Only the restart owner receives retirement authority.
      workerCheckout: config.nativeFilesystemHelperPath && capacity ? {
        capacity: capacity.admission,
        storageDirectory: config.storageDirectory, helperPath: config.nativeFilesystemHelperPath,
      } : undefined,
      workspaceGrants: persistence.workspaceGrants,
      createMetadataInspector: options?.createMetadataInspector,
      createProbeService: createProbeExecution ? async (authority) => {
        const macExecution = await createProbeExecution(authority);
        const git = new DefaultGitService(createNodeGitExecutor({ macExecution }));
        return { probeRepository: (input) => git.probeRepository(input) };
      } : undefined,
      reservedStorageRoots: config.reservedStorageRoots,
      protectedHostRoots: [
        config.storageDirectory, ...(config.protectedHostRoots ?? []),
        ...(config.nativeFilesystemHelperPath ? [config.nativeFilesystemHelperPath] : []),
        ...(config.nativeProcessHelperPath ? [config.nativeProcessHelperPath] : []),
      ],
    });
    const threadService = new LocalThreadService({
      events: persistence.events,
      listProjects: persistence.workspaceGrants.listProjects,
      getWorkspace: (workspaceId) => workspaceId === undefined
        ? workspaceService.getAuthorizedCurrent()
        : workspaceService.getAuthorized(workspaceId),
      readRuntimeSummary: persistence.turnAdmissions.readThreadSummary,
      readActivity: persistence.turnAdmissions.readThreadActivity,
      appendActivityReview: (scope, terminalTurnId, settled) => persistence.appendThreadActivityReview(scope, terminalTurnId, settled),
    });
    const harnessOperations = new LocalHarnessOperations({
      environmentId: persistence.environmentId, workspaceService, threadService,
      controlPlane: persistence.createHarnessControlPlane(LOCAL_USER_ID),
      connectionInventory: options?.connectionInventory,
    });
    const providerService = new LocalProviderService({
      selectionStore: persistence.providerSelection,
      modelCatalog: options?.providerModelCatalog,
    });
    const providerPreferences = new LocalProviderPreferences({
      getWorkspace: (workspaceId) => workspaceId === undefined
        ? workspaceService.getAuthorizedCurrent()
        : workspaceService.getAuthorized(workspaceId),
      store: persistence.providerPreferences,
      providers: providerService,
    });
    const workspaceFilesService = options?.createWorkspaceFilesService?.(workspaceService);
    const skills = workspaceFilesService && config.nativeFilesystemHelperPath
      ? new LocalSkills(workspaceService, persistence, config.nativeFilesystemHelperPath) : undefined;
    const workspaceGitReads = options?.createWorkspaceGitReadsService?.(workspaceService, persistence.workspaceGrants);
    const worktreeSource = options?.createWorktreeSourceObservation?.(workspaceService);
    const media = new LocalChatMediaStore({
      storageDirectory: config.storageDirectory,
      lookupAdmission: (scope) => persistence.turnAdmissions.getByTurn(scope.turnId),
      lookupThreadInput: (scope) => readQueuedInputMediaOwnership(persistence, scope),
    });
    const runtime = options?.createTurnRuntime?.(persistence, media, skills);
    if (runtime) await reconcileLostLocalTurns(persistence, runtime);
    let threadInputs: ReturnType<typeof createLocalThreadInputOperations> | undefined;
    const turnService = runtime ? new LocalTurnService({
      deviceSlots: options?.deviceSlots,
      persistence,
      workspaces: workspaceService,
      threads: threadService,
      providers: providerService,
      harnessSelection: { environmentId: persistence.environmentId, operations: harnessOperations },
      runtime,
      media,
      queuedInputs: persistence.threadInputs,
      onResourcesReleased: (admission) => threadInputs?.onResourcesReleased(admission) ?? Promise.resolve(),
    }) : undefined;
    if (turnService && runtime?.prepareQueuedExecution) {
      threadInputs = createLocalThreadInputOperations({
        persistence, threads: threadService, turns: turnService, media,
        startQueuedTurn: turnService.startQueuedTurn.bind(turnService),
      });
    }
    const artifactReads = turnService ? new LocalTurnArtifactReads({
      turns: turnService,
      persistence,
    }) : undefined;
    const imageReads = turnService ? new LocalChatMediaReads({ turns: turnService, store: media, queuedInputs: persistence.threadInputs }) : undefined;
    const artifactCommits = artifactReads ? options?.createArtifactCommitService?.({
      persistence, workspaces: workspaceService, reads: artifactReads,
    }) : undefined;
    const requests = createLocalHttpRequestDrain();
    const server = createServer((request, response) => {
      void requests.track(() => handleRequest(request, response, config, workspaceService, threadService, providerService, persistence, workspaceFilesService, workspaceGitReads, turnService, providerPreferences, artifactReads, imageReads, artifactCommits, threadInputs, harnessOperations, skills?.request, () => requests.stopping));
    });
    const recovery = config.nativeFilesystemHelperPath && profileAnchor
      ? workerStorageRecovery(config.storageDirectory, profileAnchor, options?.retireWorkerStorage, capacity) : undefined;
    if (recovery) server.once("listening", recovery.start);
    const owner = attachLocalServerShutdown(
      server, persistence, combineLocalShutdownOwners(turnService, artifactCommits, workspaceGitReads, worktreeSource, options?.workspaceTerminals, requests, recovery),
      () => workspaceService.hasUnsettledResources,
    );
    // Attach the actual shutdown owner before invoking metadata recovery. Its
    // original promise must not enter the construction catch's direct close.
    const localTitleInitialization = Promise.resolve().then(() => turnService?.initializeTitles());
    void localTitleInitialization.catch(() => undefined);
    return Object.defineProperties(owner, {
      bindWorkspaceFiles: { value: workspaceService.bindForFilesystem.bind(workspaceService), enumerable: false },
      localTitleInitialization: { value: localTitleInitialization, enumerable: false },
      worktreeSource: { value: worktreeSource?.request.bind(worktreeSource), enumerable: false },
      exportReviewedCommit: { value: artifactCommits?.exportReviewedCommit, enumerable: false },
    }) as typeof owner & {
      readonly bindWorkspaceFiles: NonNullable<LocalAppServerProcessControl["bindWorkspaceFiles"]>;
      readonly localTitleInitialization: Promise<void>;
      readonly exportReviewedCommit?: LocalReviewedCommitExport;
      readonly worktreeSource?: LocalWorktreeSourceObservation["request"];
    };
  } catch (error) {
    persistence.close();
    throw error;
  }
}

export async function runLocalAppServerProcess(
  parentPort: LocalAppServerParentPort,
  config: LocalAppServerStartConfig,
  options?: LocalAppServerCompositionOptions,
): Promise<LocalAppServerProcessControl | undefined> {
  let server: Awaited<ReturnType<typeof createLocalAppServer>>;
  try {
    server = await createLocalAppServer(config, options);
  } catch {
    postFatal();
    process.exit(1);
    return;
  }
  server.once("runtime-shutdown-failed", () => postFatal("runtime-shutdown-failed"));
  let finalExitCode = 0;
  let stopRequested = false;
  let exitAfterClosed: Promise<void> | undefined;
  // Metadata recovery can wait without a listener. Retain process liveness
  // until actual listening or the existing owner's positive closed receipt.
  const startupKeepAlive = setInterval(() => undefined, 1_000);
  const exitAfterSettlement = (exitCode: number): Promise<void> => {
    stopRequested = true;
    if (exitCode !== 0) finalExitCode = 1;
    const closed = server.requestShutdown();
    exitAfterClosed ??= closed.then(() => {
      clearInterval(startupKeepAlive);
      // Physical closure receipt is separate from observing child process exit.
      try { parentPort.postMessage({ type: "closed" }); }
      finally { process.exit(finalExitCode); }
    }, () => undefined);
    return closed;
  };
  server.once("error", () => {
    postFatal();
    exitAfterSettlement(1);
  });
  process.on("SIGTERM", () => exitAfterSettlement(0));
  // Install and return private shutdown control while title initialization is
  // pending; command readiness alone waits for the original recovery promise.
  void startListening().catch(() => {
    if (stopRequested) return;
    postFatal();
    void exitAfterSettlement(1);
  });
  return {
    requestShutdown: () => exitAfterSettlement(0),
    bindWorkspaceFiles: server.bindWorkspaceFiles,
    ...(server.exportReviewedCommit ? { exportReviewedCommit: server.exportReviewedCommit } : {}),
    ...(server.worktreeSource ? { worktreeSource: server.worktreeSource } : {}),
  };

  async function startListening(): Promise<void> {
    await server.localTitleInitialization;
    if (stopRequested) return;
    server.listen(0, "127.0.0.1", () => {
      if (stopRequested) return;
      clearInterval(startupKeepAlive);
      const address = server.address();
      if (!address || typeof address === "string") {
        postFatal();
        exitAfterSettlement(1);
        return;
      }
      try {
        parentPort.postMessage({
          type: "ready",
          baseUrl: `http://127.0.0.1:${address.port}`,
        });
      } catch { void exitAfterSettlement(1); }
    });
  }

  function postFatal(reason?: "runtime-shutdown-failed"): void {
    try { parentPort.postMessage({ type: "fatal", ...(reason ? { reason } : {}) }); }
    catch { /* Losing the notification channel is not physical closure. */ }
  }
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  config: LocalAppServerStartConfig,
  workspaceService: LocalWorkspaceService,
  threadService: LocalThreadService,
  providerService: LocalProviderService,
  persistence: LocalPersistence,
  workspaceFilesService?: AppServerComposition["localWorkspaceFilesService"],
  workspaceGitReads?: AppServerComposition["localWorkspaceGitReadsService"],
  turnService?: LocalTurnService,
  providerPreferences?: LocalProviderPreferences,
  artifactReads?: LocalTurnArtifactReads,
  imageReads?: LocalChatMediaReads,
  artifactCommits?: AppServerComposition["localTurnArtifactCommitService"],
  threadInputs?: AppServerComposition["hostedThreadInputOperationsService"],
  harnessOperations?: LocalHarnessOperations,
  localSkills?: AppServerComposition["localSkills"],
  isShuttingDown: () => boolean = () => false,
): Promise<void> {
  const baseInput = {
    method: request.method ?? "",
    path: request.url ?? "/",
    host: request.headers.host,
    origin: request.headers.origin,
    authorization: request.headers.authorization,
    contentType: request.headers["content-type"],
  };
  const lifecycleReplay = new LocalLifecycleReplay(persistence, threadService);
  const composition = {
    environment: "local" as const,
    serverId: "legioncode-local",
    serverVersion: config.serverVersion,
    credential: config.credential,
    workspaceService,
    localWorkspaceFilesService: workspaceFilesService,
    localSkills,
    localWorkspaceGitReadsService: workspaceGitReads,
    localTurnService: turnService,
    harnessOperations,
    environmentId: persistence.environmentId,
    localProviderPreferenceService: providerPreferences,
    localTurnArtifactReadsService: artifactReads,
    localChatMediaService: imageReads,
    localTurnArtifactCommitService: artifactCommits,
    hostedThreadInputOperationsService: threadInputs ? {
      async execute(command: Parameters<typeof threadInputs.execute>[0]) {
        const grant = await persistence.workspaceGrants.read(WorkspaceIdSchema.parse(command.workspaceId));
        if (grant?.version === 3)
          throw new AppServerOperationError(409, "conflict", "Filesystem-only workspaces support direct Native Plan only", "folder_queue_unavailable", false);
        return threadInputs.execute(command);
      },
    } : undefined,
    threadService,
    localSubagentGraphReadsService: new LocalSubagentGraphReads(workspaceService, persistence.childResults, lifecycleReplay),
    localLifecycleReplayService: lifecycleReplay,
  };
  const boundaryFailure = validateAppServerHttpBoundary(baseInput, composition);
  if (boundaryFailure) {
    writeJson(response, boundaryFailure.statusCode, boundaryFailure.payload, boundaryFailure.headers);
    return;
  }
  if (isShuttingDown()) {
    writeJson(response, 503, { code: "server_unavailable", message: "Local App Server is shutting down", operationCode: "server_shutting_down", retryable: false });
    return;
  }
  const imageOptIn = request.headers[LOCAL_APP_SERVER_IMAGE_REQUEST_HEADER];
  if (imageOptIn !== undefined && imageOptIn !== "1") {
    writeJson(response, 400, { code: "invalid_request", message: "Image upload request is invalid" });
    return;
  }
  // Authentication above is mandatory before accepting the larger image body.
  const body = await readBody(request, imageOptIn === "1"
    ? MAX_LOCAL_APP_SERVER_IMAGE_REQUEST_BYTES
    : MAX_LOCAL_APP_SERVER_REQUEST_BYTES);
  if (body.tooLarge) {
    writeJson(response, 413, { code: "invalid_request", message: "App Server request is too large" });
    return;
  }
  if (body.timedOut) {
    writeJson(response, 408, { code: "invalid_request", message: "App Server request timed out" });
    return;
  }
  // A body may finish after shutdown fenced new work. Do not dispatch it then.
  if (isShuttingDown()) {
    writeJson(response, 503, { code: "server_unavailable", message: "Local App Server is shutting down", operationCode: "server_shutting_down", retryable: false });
    return;
  }
  if (imageOptIn === "1") {
    try {
      const envelope = AppServerRequestSchema.parse(JSON.parse(body.value));
      if (!isLocalAppServerImageRequest(envelope)) throw new Error("ineligible");
      assertLocalAppServerRequestBudget(envelope, body.value);
    } catch {
      writeJson(response, 400, { code: "invalid_request", message: "This request cannot upload images" });
      return;
    }
  }
  const rawProviderConfiguration = request.headers["x-legioncode-provider-configuration"];
  let providerConfiguration: ReturnType<typeof ProviderConfigurationSchema.parse> | undefined;
  if (rawProviderConfiguration !== undefined) {
    if (typeof rawProviderConfiguration !== "string" || rawProviderConfiguration.length > 1_024) {
      writeJson(response, 400, { code: "invalid_request", message: "Provider configuration header is invalid" });
      return;
    }
    try {
      providerConfiguration = ProviderConfigurationSchema.parse(JSON.parse(rawProviderConfiguration) as unknown);
    } catch {
      writeJson(response, 400, { code: "invalid_request", message: "Provider configuration header is invalid" });
      return;
    }
  }
  const result = await handleAppServerHttpRequest(
    {
      ...baseInput,
      rawBody: body.value,
    },
    { ...composition, providerService, providerConfiguration },
  );
  writeJson(response, result.statusCode, result.payload, result.headers);
}

function readBody(
  request: IncomingMessage,
  maxBytes: number,
): Promise<{ value: string; tooLarge: boolean; timedOut: boolean }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    const timer = setTimeout(() => {
      if (rejected) return;
      rejected = true;
      chunks.length = 0;
      request.resume();
      resolve({ value: "", tooLarge: false, timedOut: true });
    }, 15_000);
    request.on("data", (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > maxBytes) {
        rejected = true;
        chunks.length = 0;
        clearTimeout(timer);
        request.resume();
        resolve({ value: "", tooLarge: true, timedOut: false });
        return;
      }
      chunks.push(chunk);
    });
    request.once("end", () => {
      if (rejected) return;
      clearTimeout(timer);
      resolve({ value: Buffer.concat(chunks).toString("utf8"), tooLarge: false, timedOut: false });
    });
    request.once("error", () => {
      if (!rejected) {
        clearTimeout(timer);
        resolve({ value: "", tooLarge: false, timedOut: false });
      }
    });
  });
}

function writeJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(payload));
}
