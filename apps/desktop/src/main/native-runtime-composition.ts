import { deviceChatRunner } from "./device-chat-runner";
import { type PullRequestPort } from "@legioncode/execution-engine/runtime/tools/PullRequestTools";
import { HarnessConnectionsListResponseSchema } from "@repo/platform-protocol";
import type { LocalMcpPort } from "@legioncode/execution-engine/runtime/desktop/LocalMcpWorker";
import type { LocalObserverStore } from "./hooks/local-observers";
import { commandHookConnection } from "./hooks/command-runtime";
import { connectEntireHooks } from "./hooks/entire-runtime";
import { resolveTrustedMacGitExecutable } from "@legioncode/app-server/local-mac-git-execution";
import { createLocalNativeRuntime } from "@legioncode/app-server/local-native-runtime";
import { searchWithExa } from "@legioncode/execution-engine/runtime/mcp/ExaWebSearch";
import { createLocalProviderModelDiscovery } from "@legioncode/app-server/local-provider-model-discovery";
import { createLocalReadOnlyGitService } from "@legioncode/app-server/local-readonly-git";
import { LocalWorkspaceGitReads } from "@legioncode/app-server/local-workspace-git-reads";
import { LocalWorkspaceWriterLeaseOwner } from "@legioncode/app-server/local-workspace-writer-lease";
import { createLocalCapturedExecutionCapability, type LocalCapturedReservedLease } from "@legioncode/app-server/local-captured-execution";
import { prepareLocalNativeQueuedExecution, type LocalNativeQueuedPreparationInput } from "@legioncode/app-server/local-native-queued-preparation";
import { createCaptureGitService } from "@legioncode/app-server/local-capture-git";
import { createArtifactGitService } from "@legioncode/app-server/local-artifact-git";
import { createLocalArtifactCommitComposition, createLocalReviewedCommitExport } from "@legioncode/app-server/local-artifact-commit-composition";
import { LocalWorktreeSourceObservation, type LocalAppServerCompositionOptions } from "@legioncode/app-server/local-process";
import { NativePermissionPolicyResolver } from "@legioncode/execution-engine/runtime/engine/NativePermissionPolicyResolver";
import { probeNativeWriterIntentABI } from "@legioncode/execution-engine/runtime/desktop/NativeWriterFence";
import { PermissionProfileIdSchema, WorkerIdSchema } from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import type { LocalAppServerStartMessage } from "../shared/desktop-api";
import { createDesktopHarnessTurns } from "./local-harness-turns";
import type { RuntimeCredentialClient } from "./runtime-credentials";
import { createWorkspaceFileComposition } from "./workspace-file-composition";
import { getDesktopProtectedProfilePath } from "./desktop-private-profile";
import { connectDesktopNativeHostBroker } from "./native-host-broker-composition";

/** Trusted host adapters only; runtime owns admission, tools and lifecycle settlement. */
export async function createDesktopNativeComposition(
  config: LocalAppServerStartMessage,
  credentials: RuntimeCredentialClient,
  observers: LocalObserverStore,
  mcp?: LocalMcpPort & { pullRequests: PullRequestPort },
): Promise<LocalAppServerCompositionOptions | undefined> {
  const protectedCredentialDirectory = getDesktopProtectedProfilePath(config.storageDirectory);
  const files = createWorkspaceFileComposition(config, protectedCredentialDirectory);
  const discovery = {
    ...files,
    createHarnessTurns: createDesktopHarnessTurns(credentials),
    connectionInventory: {
      async listConnections(params: import("@repo/platform-protocol").HarnessConnectionsListRequest) {
        // Capture reads only reference columns in the private provider store.
        const anthropic = params.harness === "claude";
        const provider = ProviderIdSchema.parse(anthropic ? "anthropic" : "openai");
        const reference = await credentials.captureRuntimeCredentialReference(provider);
        if (reference && reference.providerId !== provider) throw new Error("Connection identity mismatch");
        return HarnessConnectionsListResponseSchema.parse({
          environmentId: params.environmentId, workspaceId: params.workspaceId, harness: params.harness ?? null,
          connections: reference ? [{
            connectionId: reference.connectionId, providerId: reference.providerId,
            credentialKind: "api_key" as const, label: anthropic ? "Anthropic API key" : "OpenAI API key", status: "saved" as const,
          }] : [],
          availability: "available" as const, reason: null, observedAt: new Date().toISOString(),
        });
      },
    },
    providerModelCatalog: createLocalProviderModelDiscovery({
      resolveCredential: (providerId) => credentials.resolveRuntimeCredential(ProviderIdSchema.parse(providerId)),
    }),
  };
  const filesystemHelperPath = config.nativeFilesystemHelperPath;
  const processHelperPath = config.nativeProcessHelperPath;
  if (!files || !filesystemHelperPath || !processHelperPath) return discovery;
  let gitExecutable: string;
  try {
    gitExecutable = resolveTrustedMacGitExecutable();
  } catch (error) {
    // Only the selector's typed unavailability degrades to the existing files ports.
    if (error instanceof Error && "code" in error && error.code === "git_process_containment_unavailable") return discovery;
    throw error;
  }
  // Complete the original helper probe before advertising captured execution.
  // Unsupported helpers leave Build/commits unavailable; requests are never rerouted.
  const writerIntentSupported = config.nativeWriterFenceDirectory
    ? await probeNativeWriterIntentABI({ helperPath: processHelperPath, signal: new AbortController().signal })
    : false;
  const leases = config.nativeWriterFenceDirectory && writerIntentSupported ? new LocalWorkspaceWriterLeaseOwner({
    trustedFenceDirectory: config.nativeWriterFenceDirectory,
    helperPath: processHelperPath,
  }) : undefined;
  const hostBroker = leases ? await connectDesktopNativeHostBroker(config.nativeHostBroker) : undefined;
  return {
    ...discovery,
    createHarnessTurns: createDesktopHarnessTurns(credentials, {
      writerOwner: leases,
      git: { gitExecutable, processHelperPath, filesystemHelperPath, protectedCredentialDirectory },
    }),
    createWorktreeSourceObservation: leases
      ? (workspaces) => new LocalWorktreeSourceObservation(workspaces, hostBroker, leases) : undefined,
    createWorkspaceGitReadsService: (workspaces, grants) => new LocalWorkspaceGitReads(async (workspaceId) => {
      const binding = await workspaces.bindForExecution(workspaceId);
      const authorizeResult = async () => {
        const current = await workspaces.getAuthorized(binding.workspace.workspaceId);
        if (!current || current.readiness !== "ready" ||
            current.workspaceId !== binding.workspace.workspaceId ||
            current.grantedAt !== binding.workspace.grantedAt) {
          throw new Error("The workspace grant changed during Git review");
        }
      };
      return {
        filesystemRoot: binding.filesystemRoot,
        grantScope: `${binding.workspace.grantedAt}:${binding.generation}`,
        signal: binding.signal,
        worktreeBinding: binding,
        assertCurrent: binding.assertReadCurrent,
        authorizeResult,
        createGit: (signal) => createLocalReadOnlyGitService({
          purpose: "repo_probe",
          probeRoot: binding.filesystemRoot,
          withRootAuthority: binding.withRootAuthority,
          gitExecutable,
          processHelperPath,
          protectedCredentialDirectory,
          turnSignal: signal,
          worktreeBinding: binding,
        }),
        close: binding.close,
      };
    }, { workspaces, grants }),
    createArtifactCommitService: leases ? (input) => createLocalArtifactCommitComposition({
      ...input,
      leases,
      reviewedCommitExport: createLocalReviewedCommitExport({
        ...input, gitExecutable, processHelperPath, protectedCredentialDirectory,
      }),
      requireCommonGitWriterFence: true,
      createGitService: (lease, binding, common) => createArtifactGitService(lease, {
        gitExecutable,
        processHelperPath,
        protectedCredentialDirectory,
        filesystemHelperPath,
        metadataIdentity: binding.metadataIdentity,
        inspectMetadataLayout: binding.inspectMetadataLayout,
      }, common),
    }) : undefined,
    createTurnRuntime: (persistence, media, skills) => {
      const captured = leases ? (reservedLease?: LocalCapturedReservedLease) => createLocalCapturedExecutionCapability({
        persistence,
        leases,
        reservedLease,
        mcp,
        webSearch: searchWithExa,
        pullRequests: mcp?.pullRequests,
        hostBroker,
        storageDirectory: config.storageDirectory,
        filesystemHelperPath,
        processHelperPath,
        protectedCredentialDirectory,
        createCaptureGitService: (lease, binding, readSignal) => createCaptureGitService(lease, {
          gitExecutable,
          processHelperPath,
          protectedCredentialDirectory,
          filesystemHelperPath,
          metadataIdentity: binding.metadataIdentity,
          inspectMetadataLayout: binding.inspectMetadataLayout,
        }, readSignal),
      }) : undefined;
      return createLocalNativeRuntime({
        runDeviceChat: deviceChatRunner(config.storageDirectory, credentials),
        connectBuildHooks: connectEntireHooks,
        connectCommandHooks: commandHookConnection(observers),
        loadBuildObservers: workspace => observers.load(workspace),
        persistence,
        media,
        skills,
        capability: captured?.(),
        prepareQueuedExecution: leases && captured ? (input: LocalNativeQueuedPreparationInput) => prepareLocalNativeQueuedExecution({
          persistence, leases, createCapturedCapability: (reservedLease) => captured(reservedLease),
        }, input) : undefined,
        releaseExecution: leases ? (attempt, proof, onReleased) => leases.releaseAttempt(attempt, proof, onReleased) : undefined,
        workerId: WorkerIdSchema.parse("worker_localdesktop"),
        permissionProfileId: PermissionProfileIdSchema.parse("perm_localdesktop"),
        resolvePermissionPolicy: (productMode) => new NativePermissionPolicyResolver(productMode).resolve(),
        nativeFilesystemHelperPath: filesystemHelperPath,
        captureRuntimeCredentialReference: credentials.captureRuntimeCredentialReference.bind(credentials),
        acquireRuntimeCredential: credentials.acquireRuntimeCredential.bind(credentials),
        createGitService: (binding, turnSignal) => createLocalReadOnlyGitService({
          purpose: "repo_probe",
          probeRoot: binding.filesystemRoot,
          withRootAuthority: binding.withRootAuthority,
          gitExecutable,
          processHelperPath,
          protectedCredentialDirectory,
          turnSignal,
        }),
      });
    },
  };
}
