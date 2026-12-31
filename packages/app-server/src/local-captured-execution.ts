import { LocalMcpWorker, loadLocalMcpCatalog, type LocalMcpPort } from "@legioncode/execution-engine/runtime/desktop/LocalMcpWorker";
import { pullRequestCapabilities, pullRequestTools, type PullRequestPort } from "@legioncode/execution-engine/runtime/tools/PullRequestTools";
import { LocalIntegrationWorker } from "@legioncode/execution-engine/runtime/desktop/LocalIntegrationWorker";
import type { WebSearchPort } from "@legioncode/execution-engine/runtime/mcp/ExaWebSearch";
import { WorkerAuthorityLost, type ToolAuthorizationPort } from "@repo/runtime-kernel";
import { isDeepStrictEqual } from "node:util";
import type { LocalPersistence } from "@repo/event-store/local";
import {
  toPublicProtocolError,
  TurnAdmissionSchema,
  LocalTurnConfigurationSchema,
  TurnWorkspaceSnapshotSchema,
  type TurnAdmission,
} from "@repo/platform-protocol";
import { WorkerActionRefused, withWorkerPermission } from "./local-worker-refusal.js";
import { assertLocalToolAuthorized, LocalToolPolicyDenied } from "@legioncode/execution-engine/runtime/desktop/LocalToolApproval";
import { BASH_TOOL_INPUT_SCHEMA, EDIT_FILE_TOOL_INPUT_SCHEMA } from "@legioncode/execution-engine/runtime/tools/CodingToolRegistry";
import { LocalGuardedFileWorker } from "@legioncode/execution-engine/runtime/desktop/LocalGuardedFileWorker";
import { LocalHostCommandWorker } from "@legioncode/execution-engine/runtime/desktop/LocalHostCommandWorker";
import type { MacHostBrokerClient } from "@legioncode/execution-engine/runtime/desktop/MacHostBrokerClient";
import { LocalSingleExecutableWorker } from "@legioncode/execution-engine/runtime/desktop/LocalSingleExecutableWorker";
import { LocalReadOnlyToolWorker } from "@legioncode/execution-engine/runtime/desktop/LocalReadOnlyToolWorker";
import { createNativeReadExecutionService } from "@legioncode/execution-engine/runtime/desktop/LocalNativeReadExecutionService";
import {
  NativeFilesystemBridge,
  type NativeFilesystemExecution,
} from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { getCodingCoreToolRegistry } from "@legioncode/execution-engine/runtime/tools/CodingToolRegistry";
import type { LocalTurnAttemptIdentity } from "@legioncode/execution-engine/runtime/desktop/LocalReadOnlyTurnExecutor";
import { LocalTurnPreparationFailure } from "@legioncode/execution-engine/runtime/desktop/LocalTurnPreparationFailure";
import type {
  LocalCapturedDelegation,
  LocalTurnExecutionCapability,
  LocalQuiescentWorker,
} from "@legioncode/execution-engine/runtime/desktop/LocalTurnExecutionCapability";
import { createLocalArtifactCapture } from "./local-artifact-capture.js";
import type { createCaptureGitService } from "./local-capture-git.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import type {
  LocalWorkspaceWriterLease,
  LocalWorkspaceWriterLeaseOwner,
} from "./local-workspace-writer-lease.js";
import { LocalWorkspaceWriterLeaseError } from "./local-workspace-writer-lease.js";
import { LocalCommandSessions } from "./local-command-sessions.js";
import { LocalCapturedGitReadWorker } from "./local-captured-git-read-worker.js";

const AVAILABLE_TOOL_IDS = [
  "read_file",
  "list_files",
  "glob",
  "grep",
  "write_file",
  "edit_file",
  "run_executable",
  "shell_session",
  "git_status",
  "git_diff",
] as const;
const BACKEND_CAPABILITIES = [
  "filesystem_read",
  "filesystem_write",
  "approval",
  "single_executable_nofork",
  "git",
] as const;

export interface LocalCapturedReservedLease {
  readonly binding: LocalWorkspaceExecutionBinding;
  readonly admission: TurnAdmission;
  readonly lease: LocalWorkspaceWriterLease;
}

export interface LocalCapturedExecutionOptions {
  readonly mcp?: LocalMcpPort;
  readonly pullRequests?: PullRequestPort;
  readonly webSearch?: WebSearchPort;
  readonly persistence: Pick<
    LocalPersistence,
    "turnArtifacts" | "lifecycleEvents"
  >;
  readonly leases: LocalWorkspaceWriterLeaseOwner;
  /** Same pre-admission acquisition, held continuously through queued admission. */
  readonly reservedLease?: LocalCapturedReservedLease;
  readonly storageDirectory: string;
  readonly filesystemHelperPath: string;
  readonly processHelperPath: string;
  readonly protectedCredentialDirectory: string;
  /** Qualified authenticated service client from trusted host composition only. */
  readonly hostBroker?: MacHostBrokerClient;
  /** Real Git owner, using this lease's settlement authority and physical tracking.
   * The read-only Mac readiness adapter is insufficient for private-index capture.
   */
  readonly createCaptureGitService: (
    lease: LocalWorkspaceWriterLease,
    binding: LocalWorkspaceExecutionBinding,
    readSignal: AbortSignal,
  ) => ReturnType<typeof createCaptureGitService>;
}

/** Explicit captured consumer; the kernel still owns the only baseline and lifecycle. */
export function createLocalCapturedExecutionCapability(
  options: LocalCapturedExecutionOptions,
): Extract<
  LocalTurnExecutionCapability<LocalWorkspaceExecutionBinding>,
  { artifactCapture: "required" }
> {
  // Snapshot this trusted backend once. A supplied broker's failures never
  // select the restricted executable worker as a substitute for bash.
  const hostBroker = options.hostBroker;
  const builtins = hostBroker ? [...AVAILABLE_TOOL_IDS, "bash"] as const : AVAILABLE_TOOL_IDS;
  const capabilities = hostBroker ? [...BACKEND_CAPABILITIES, "shell"] as const : BACKEND_CAPABILITIES;
  const reserved = options.reservedLease ? Object.freeze({ ...options.reservedLease,
    admission: TurnAdmissionSchema.parse(options.reservedLease.admission) }) : undefined;
  return {
    artifactCapture: "required",
    commandExecution: hostBroker ? "native_host_sandbox" : "single_executable_nofork",
    async createExecutionPorts(
      input: TurnAdmission,
      binding: LocalWorkspaceExecutionBinding,
      signal: AbortSignal,
      toolAuthorization: ToolAuthorizationPort,
      delegation?: LocalCapturedDelegation,
      watchAuthority?: (source: AbortSignal) => void,
    ) {
      if (!toolAuthorization?.authorize) {
        throw new Error("Captured file execution requires the canonical tool authorizer");
      }
      const admission = TurnAdmissionSchema.parse(input);
      const attempt: LocalTurnAttemptIdentity = Object.freeze({
        workspaceId: admission.run.workspaceId,
        threadId: admission.run.threadId,
        runId: admission.run.id,
        turnId: admission.turn.id,
        runAttemptId: admission.runAttemptId,
      });
      if (
        admission.run.mode !== "auto_edit" ||
        admission.run.executionCapability !== "repository"
      ) {
        throw new Error(
          "Captured ports require a canonical mutating repository admission",
        );
      }
      if (reserved && (reserved.binding !== binding || !isDeepStrictEqual(reserved.admission, admission) ||
          reserved.lease.rootDirectory !== binding.rootDirectory || reserved.lease.filesystemRoot !== binding.filesystemRoot ||
          Object.keys(attempt).some((key) => reserved.lease.attempt[key as keyof LocalTurnAttemptIdentity] !== attempt[key as keyof LocalTurnAttemptIdentity])))
        throw new Error("Reserved captured lease belongs to a different exact admission or binding");
      const selection = admission.userMessage.type === "user_message"
        ? LocalTurnConfigurationSchema.parse(admission.userMessage.content.configuration ?? {}).mcpTools
        : [];
      const throwIfStopped = (lease?: LocalWorkspaceWriterLease) => {
        if (!signal.aborted) return;
        if (!lease) signal.throwIfAborted();
        else throw new LocalTurnPreparationFailure({
          attempt,
          awaitQuiescence: () => lease.proveUnusedPreparation(),
        }, signal.reason);
      };
      throwIfStopped(reserved?.lease);
      binding.assertCurrent();
      const lease = reserved?.lease ?? await options.leases
        .acquire({ binding, attempt })
        .catch((error: unknown) => {
          if (
            error instanceof LocalWorkspaceWriterLeaseError &&
            error.awaitAcquisitionQuiescence
          ) {
            const proof = error.awaitAcquisitionQuiescence;
            throw new LocalTurnPreparationFailure(
              {
                attempt,
                awaitQuiescence: ({ turnId }) =>
                  turnId === attempt.turnId
                    ? proof(attempt)
                    : Promise.resolve(false),
              },
              error,
            );
          }
          throw error;
        });
      watchAuthority?.(lease.signal);
      // Read metadata before exposing the lease to any physical worker so
      // cancellation during catalog IPC can prove this preparation unused.
      const activeSignal = AbortSignal.any([signal, binding.signal, lease.signal]);
      const lookup = await loadLocalMcpCatalog(options.mcp, admission.run, activeSignal, selection)
        .catch((error: unknown) => {
          throw new LocalTurnPreparationFailure({
            attempt, awaitQuiescence: () => lease.proveUnusedPreparation(),
          }, error);
        });
      // Construction below may hand authority to native owners. Only a Stop
      // observed before entering it can use the unused-preparation proof.
      throwIfStopped(lease);
      try {
        const scope = { userId: admission.run.userId, ...attempt };
        const artifacts = options.persistence.turnArtifacts.forAttempt(scope);
        const assertActive = async () => {
          activeSignal.throwIfAborted();
          binding.assertCurrent();
          await lease.assertCurrent();
          activeSignal.throwIfAborted();
        };
        const readStartReceipt = async () => {
          const saved = await artifacts.getSnapshot("start");
          if (!saved)
            throw new Error("Canonical start snapshot has not been persisted");
          const snapshot = TurnWorkspaceSnapshotSchema.parse(saved.snapshot);
          const artifact = saved.artifact;
          if (
            snapshot.phase !== "start" ||
            snapshot.turnId !== attempt.turnId ||
            snapshot.snapshotKey !== attempt.turnId ||
            snapshot.resumeUnavailableReason !== undefined ||
            artifact.kind !== "workspace_snapshot" ||
            artifact.workspaceId !== scope.workspaceId ||
            artifact.threadId !== scope.threadId ||
            artifact.runId !== scope.runId ||
            artifact.metadata.turnId !== scope.turnId ||
            artifact.metadata.runAttemptId !== scope.runAttemptId ||
            artifact.metadata.role !== "start" ||
            artifact.payloadRef.backend !== "local_blob" ||
            typeof artifact.payloadRef.sha256 !== "string"
          ) {
            throw new Error(
              "Saved baseline receipt does not match this exact captured attempt",
            );
          }
          return { snapshot, artifact };
        };
        const assertMutationReady = async (
          identity: LocalTurnAttemptIdentity,
        ) => {
          for (const key of Object.keys(attempt) as Array<
            keyof LocalTurnAttemptIdentity
          >) {
            if (
              identity[key] !== attempt[key] ||
              lease.attempt[key] !== attempt[key]
            ) {
              throw new Error(
                "Mutation baseline belongs to a different exact attempt",
              );
            }
          }
          await assertActive();
          // RuntimeKernel.begin() already captured and persisted this same start
          // receipt before provider/tools. Never acquire a second baseline here.
          const before = await readStartReceipt();
          await assertActive();
          const after = await readStartReceipt();
          if (
            before.artifact.artifactId !== after.artifact.artifactId ||
            before.artifact.payloadRef.objectKey !==
              after.artifact.payloadRef.objectKey ||
            before.artifact.payloadRef.sha256 !==
              after.artifact.payloadRef.sha256 ||
            JSON.stringify(before.snapshot) !== JSON.stringify(after.snapshot)
          ) {
            throw new Error(
              "Canonical start snapshot changed during mutation authorization",
            );
          }
          await assertActive();
        };
        const filesystem = new NativeFilesystemBridge({
          helperPath: options.filesystemHelperPath,
          rootDirectory: lease.rootDirectory,
          writerLease: lease.writerLease,
          observeExecution: (execution: NativeFilesystemExecution) =>
            lease.trackFilesystem(execution),
        });
        const workerBinding = {
          workspace: binding.workspace,
          filesystemRoot: binding.filesystemRoot,
          rootDirectory: lease.rootDirectory,
          writerLease: lease.writerLease,
          signal: activeSignal,
          assertCurrent: assertActive,
        };
        delegation?.prepare({ attempt, binding: workerBinding, reader: {
          readFile: filesystem.readFile.bind(filesystem),
          listDirectory: filesystem.listDirectory.bind(filesystem),
        } });
        const reader = new LocalReadOnlyToolWorker(
          createNativeReadExecutionService({
            attempt,
            binding: workerBinding,
            readFile: filesystem.readFile.bind(filesystem),
            readWindow: filesystem.readWindow.bind(filesystem),
            listDirectory: filesystem.listDirectory.bind(filesystem),
          }),
          attempt.threadId, undefined, undefined, delegation?.execute,
        );
        const files = new LocalGuardedFileWorker({
          admission,
          binding: workerBinding,
          helperPath: options.filesystemHelperPath,
          toolAuthorization,
          lifecycleEvents: options.persistence.lifecycleEvents,
          assertMutationReady,
          observeExecution: (execution: NativeFilesystemExecution) =>
            lease.trackFilesystem(execution),
        });
        const executable = new LocalSingleExecutableWorker({
          admission,
          toolAuthorization,
          protectedCredentialDirectory: options.protectedCredentialDirectory,
          lease,
          processHelperPath: options.processHelperPath,
          lifecycleEvents: options.persistence.lifecycleEvents,
          assertMutationReady,
        });
        const hostCommands = hostBroker ? new LocalHostCommandWorker({
          admission, lease, broker: hostBroker, toolAuthorization,
          lifecycleEvents: options.persistence.lifecycleEvents,
          assertMutationReady,
        }) : undefined;
        const git = await options.createCaptureGitService(lease, binding, activeSignal);
        await assertActive();
        const gitReads = new LocalCapturedGitReadWorker({ admission, binding: workerBinding, git });
        const mcp = options.mcp && lookup.kind === "ready" ? new LocalMcpWorker(
          options.mcp, lookup.catalog, { admission, lifecycleEvents: options.persistence.lifecycleEvents },
          () => assertMutationReady(attempt), activeSignal, selection,
        ) : undefined;
        const discovery = lookup.kind !== "empty";
        const port = options.pullRequests;
        const identity = binding.workspace.repositoryIdentity?.toLowerCase();
        const pullRequests: PullRequestPort | undefined = port && identity?.startsWith("github.com/")
          ? async (command, signal) => {
              if (identity !== `github.com/${command.owner}/${command.repo}`.toLowerCase())
                throw new Error("Pull request outside the granted repository");
              await assertActive();
              return port(command, signal);
            }
          : undefined;
        const integrations = options.webSearch || pullRequests ? new LocalIntegrationWorker(
          { admission, toolAuthorization, lifecycleEvents: options.persistence.lifecycleEvents },
          () => assertMutationReady(attempt), activeSignal, options.webSearch, pullRequests,
        ) : undefined;
        const availableToolIds = [
          ...builtins, ...(pullRequests ? pullRequestTools.map(t => t.id) : []), ...(mcp ? ["mcp_call"] as const : []),
          ...(discovery ? ["tool_discover"] as const : []), ...(options.webSearch ? ["web_search"] as const : []),
        ] as const;
        const backendCapabilities = [
          ...capabilities, ...(pullRequests ? pullRequestCapabilities : []), ...(mcp ? ["mcp"] as const : []),
          ...(discovery ? ["tool_discovery"] as const : []), ...(options.webSearch ? ["web_search", "network"] as const : []),
        ] as const;
        const otherWorkers = [reader, files, executable, gitReads, ...(mcp ? [mcp] : []), ...(integrations ? [integrations] : [])];
        const sessions = new LocalCommandSessions();
        const worker: LocalQuiescentWorker = {
          // The writer lease pins this checkout throughout the turn. Reads
          // use separate descriptor-scoped helpers and never request approval.
          leasedFileReads: true,
          // The existing executor's tracked wrapper forwards provider results;
          // these adapters never add a second tracker or lifecycle producer.
          executeTool(
            tool: Parameters<LocalQuiescentWorker["executeTool"]>[0],
          ) {
            const blocked = sessions.guard(tool.toolCall.toolName);
            if (blocked) return Promise.resolve(blocked);
            if (tool.workerCheckout !== undefined) {
              const shell = Boolean(hostBroker) && tool.toolCall.toolName === "bash";
              if (!delegation || (!shell && tool.toolCall.toolName !== "edit_file"))
                return Promise.resolve({ kind: "failed" as const, disposition: "recoverable" as const,
                  failure: toPublicProtocolError({ code: "tool_unavailable_in_backend" }) });
              return assertLocalToolAuthorized({
                admission, toolAuthorization, input: tool, schema: shell ? BASH_TOOL_INPUT_SCHEMA : EDIT_FILE_TOOL_INPUT_SCHEMA,
                lifecycleEvents: options.persistence.lifecycleEvents,
              }).then(async () => {
                await assertMutationReady(attempt);
                const policy = tool.workerPolicy;
                if (!policy?.current()) throw new WorkerActionRefused("policy_denied");
                return withWorkerPermission(policy.current, () => delegation.execute(tool));
              }).catch((error: unknown) => {
                // The turn owner tags revocation before composing tool signals.
                if (signal.reason instanceof WorkerAuthorityLost || tool.signal?.reason instanceof WorkerAuthorityLost ||
                    (!signal.aborted && (binding.signal.aborted || lease.signal.aborted)))
                  return { kind: "failed" as const, disposition: "terminal" as const,
                    failure: toPublicProtocolError({ code: "worker_unavailable" }) };
                if (signal.aborted || tool.signal?.aborted)
                  return { kind: "cancelled" as const, reason: "Private action cancelled" };
                if (error instanceof WorkerActionRefused || error instanceof LocalToolPolicyDenied)
                  return { kind: "failed" as const, disposition: "recoverable" as const,
                    failure: toPublicProtocolError({ code: error instanceof WorkerActionRefused ? error.code : "policy_denied" }) };
                // Missing evidence, lease loss and unconfirmed execution are not refusals.
                return { kind: "failed" as const, disposition: "terminal" as const,
                  failure: toPublicProtocolError(error) };
              });
            }
            switch (tool.toolCall.toolName) {
              case "shell_session":
                return sessions.control(tool);
              case "subagent_spawn":
              case "subagent_wait":
              case "read_file":
              case "list_files":
              case "grep":
              case "glob":
                return reader.executeTool(tool);
              case "git_status":
              case "git_diff":
                return gitReads.executeTool(tool);
              case "write_file":
              case "edit_file":
                return files.executeTool(tool);
              case "tool_discover":
                if (lookup.kind === "failed") {
                  const cancelled = activeSignal.aborted || tool.signal?.aborted;
                  return Promise.resolve(cancelled
                    ? { kind: "cancelled", reason: "MCP discovery interrupted" } as const
                    : { kind: "failed", disposition: "recoverable", failure: lookup.failure } as const);
                }
                if (!mcp) return Promise.reject(new Error("MCP discovery is unavailable"));
                return mcp.executeTool(tool);
              case "mcp_call":
                if (!mcp) return Promise.reject(new Error("MCP is unavailable"));
                return mcp.executeTool(tool);
              case "github_pr_update":
              case "github_pr_merge":
              case "github_pr_attach":
              case "web_search":
                if (!integrations) return Promise.reject(new Error("Integration unavailable"));
                return integrations.executeTool(tool);
              case "run_executable":
                return sessions.start(tool, (input, ready) => executable.executeTool(input, ready));
              case "bash":
                if (hostCommands) return sessions.start(tool, (input, ready) => hostCommands.executeTool(input, ready));
                return Promise.reject(new Error("Native host command backend is unavailable"));
              default:
                return Promise.reject(
                  new Error("Tool is outside the captured backend"),
                );
            }
          },
          async awaitQuiescence(
            request: Parameters<LocalQuiescentWorker["awaitQuiescence"]>[0],
          ) {
            if (request.turnId !== attempt.turnId) return false;
            sessions.close();
            const results = await Promise.all([
              ...otherWorkers.map((owner) => owner.awaitQuiescence(request)),
              hostCommands?.awaitQuiescence(request) ?? Promise.resolve(true),
            ]);
            return results.every(Boolean);
          },
        };
        const gitSnapshots = createLocalArtifactCapture({
          binding,
          lease,
          storageDirectory: options.storageDirectory,
          scope,
          git,
        });
        const registry = getCodingCoreToolRegistry(backendCapabilities);
        const tools = Object.fromEntries(
          availableToolIds.map((id) => {
            const tool = registry[id];
            if (!tool)
              throw new Error(
                "Canonical captured tool definition is unavailable",
              );
            return [id, tool];
          }),
        );
        return {
          worker,
          supportsDelegation: Boolean(delegation),
          async proveStartCapture(identity) {
            const request = { turnId: attempt.turnId, timeoutMs: 500 };
            const closed = await Promise.all(
              otherWorkers.map((owner) => owner.awaitQuiescence(request)),
            );
            await assertActive();
            if (
              !closed.every(Boolean) ||
              !isDeepStrictEqual(identity, attempt) ||
              !isDeepStrictEqual(lease.attempt, attempt) ||
              lease.rootDirectory !== binding.rootDirectory ||
              lease.filesystemRoot !== binding.filesystemRoot ||
              binding.workspace.workspaceId !== attempt.workspaceId
            ) return null;
            // The backend is fixed at composition. Only the original Bash worker
            // can prove that its intake and broker attempt are still untouched.
            const commandPristine = hostCommands
              ? hostCommands.isPristineForStartCapture(identity)
              : !hostBroker;
            return commandPristine ? activeSignal : null;
          },
          gitSnapshots,
          turnArtifacts: artifacts,
          mutationLease: lease,
          ...(lookup.kind === "failed" ? { mcpCatalogFailure: lookup.failure } : {}),
          availableToolIds,
          backendCapabilities,
          tools,
        };
      } catch (error) {
        // Construction may have started a physical helper before rejecting.
        // Keep the original owner/pins and prohibit both new work and settlement.
        lease.markUnknown();
        throw error;
      }
    },
  };
}
