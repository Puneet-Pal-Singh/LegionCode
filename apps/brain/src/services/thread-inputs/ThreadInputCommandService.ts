import { verifyHostedHarnessAdmission } from "../../integration/app-server/HostedHarnessAdmission";
import { requireAdmittedHarnessSelection } from "../chat/ChatExecutionStrategy";
import { ValidationError } from "../../domain/errors";
import { advanceThreadInputQueue } from "@legioncode/app-server/thread-inputs";
import { hostedThreadInputRepository } from "./ThreadInputRepositoryPort";
import {
  ResumeTurnReceiptSchema,
  StartedThreadInputReceiptSchema,
  ThreadInputReceiptSchema,
  ThreadInputConfigurationSchema,
  TurnScopeBootstrapSchema,
  type ThreadInputCommand,
  type ResumeTurnReceipt,
} from "@repo/platform-protocol";
import { z } from "zod";
import type { Env } from "../../types/ai";
import { ResumeTurnService } from "../turn-admissions/ResumeTurnService";
import {
  dispatchAdmittedTurn,
  prepareAdmittedTurnModel,
  settleUnclaimedStartupFailure,
} from "./AdmittedTurnExecutionService";
import { createThreadInputCommandIdentity } from "./ThreadInputCommandIdentity";
import { assertHostedNativeRootAdmissionAllowed, withTurnAdmissionRepository } from "../turn-admissions/TurnAdmissionPersistenceFactory";
import { withThreadInputRepository } from "./ThreadInputPersistenceFactory";
import { withTranscriptRepository } from "../sessions/TranscriptPersistenceFactory";
import { assertChatImageModelSupport } from "../chat/ChatImageModelPolicy";
import { ThreadInputConflictError } from "@repo/persistence";
import { readRunTerminal } from "./AdmittedTurnExecutionService";
import { RunAdmissionService, type RunAdmissionGrant } from "../../runtime/RunAdmissionService";
import { hasUserCloudAccess } from "../AuthService";
import type { DeferredQueueStart, QueueCapacityWakeup } from "./QueueCapacityWakeup";
import type { ClaimedNativeAttempt, NativeAttemptDisposition } from "../../runtime/RetainedNativeAttempt";
import { toRuntimeRunMode } from "../chat/RuntimeRunMode";
import { resolveSessionRepositoryContext } from "../workspaces/SessionRepositoryContext";

type ResumeTurnCommand = Extract<
  ThreadInputCommand,
  { operation: "turn.resume" }
>;
type StartQueuedThreadInputCommand = Extract<
  ThreadInputCommand,
  { operation: "thread.input.start" }
>;
type StartedThreadInputReceipt = z.infer<
  typeof StartedThreadInputReceiptSchema
>;

/** Owns commands that reserve and dispatch a whole admitted turn. */
export class ThreadInputCommandService {
  constructor(private readonly env: Env, private readonly wakeup?: QueueCapacityWakeup) {}

  /** Called by the retained original attempt only after its resource receipt. */
  async onNativeAttemptSettled(
    request: Request,
    attempt: ClaimedNativeAttempt,
    disposition: NativeAttemptDisposition = "closed",
  ): Promise<void> {
    const admitted = attempt.admission;
    const current = await withTurnAdmissionRepository(this.env, repository => repository.getByTurnId(admitted.turnId));
    if (!current || !admitted.workspaceId || current.state !== "admitted" ||
        current.userId !== admitted.userId || current.sessionId !== admitted.sessionId ||
        current.workspaceId !== admitted.workspaceId || current.runId !== admitted.runId ||
        current.threadId !== admitted.threadId || current.turnId !== admitted.turnId ||
        current.runAttemptId !== admitted.runAttemptId) {
      throw new Error("Settled Native attempt no longer matches its durable admission");
    }
    const type = await readRunTerminal(this.env, admitted.runId, admitted.turnId, {
      threadId: admitted.threadId, runAttemptId: admitted.runAttemptId,
    });
    if (!type) throw new Error("Settled Native attempt has no canonical terminal receipt");
    const admission = new RunAdmissionService(this.env);
    if (disposition === "retained_for_review") {
      if (type !== "turn.completed" || current.executionState !== "settled") {
        throw new Error("Retained checkout lacks completed turn evidence");
      }
      await admission.retainCheckout(admitted.runAttemptId, attempt.admissionLease, attempt.claimId, attempt.correlationId);
    } else {
      await admission.releaseAttempt(admitted.runAttemptId, attempt.admissionLease, attempt.claimId, attempt.correlationId);
    }
    await this.onTurnTerminal({ type, request, completedRunId: admitted.runId,
      userId: admitted.userId, sessionId: admitted.sessionId, threadId: admitted.threadId,
      workspaceId: admitted.workspaceId, correlationId: attempt.correlationId });
  }

  async retryCapacityBlockedHead(request: Request): Promise<void> {
    const retry = await this.wakeup?.take();
    if (!retry) return;
    const { userId, sessionId, command, completedRunId } = retry;
    if (!await hasUserCloudAccess(request, this.env, userId)) return;
    const { sessions } = await withTranscriptRepository(this.env, repo => repo.listSessions(userId, sessionId));
    const session = sessions.find(entry => entry.id === sessionId);
    if (!session?.repository || session.userId !== userId || session.threadId !== command.threadId ||
        session.workspaceId !== command.workspaceId || session.activeRunId || session.archivedAt ||
        session.status !== "completed" || session.latestRunId !== completedRunId) return;
    const queue = await hostedThreadInputRepository(this.env).list({
      userId, sessionId, threadId: command.threadId, workspaceId: command.workspaceId,
    });
    if (queue.paused || queue.activeRunId || queue.revision !== command.expectedThreadRevision) return;
    const head = queue.items.find(item => item.delivery === "queue" || !item.receipt);
    if (head?.itemId !== command.itemId || head.version !== command.expectedVersion ||
        head.delivery !== "queue" || head.state !== "pending" || head.receipt) return;
    // No conflict loop on wake. Only the exact previously selected head may start.
    await this.startQueuedInput({ request, userId, sessionId, command, completedRunId, retry,
      explicitStart: false, correlationId: crypto.randomUUID() });
  }

  async reconcileTerminal(input: {
    readonly request: Request;
    readonly executionContext?: ExecutionContext;
    readonly runId: string;
    readonly turnId: string;
    readonly userId: string;
    readonly sessionId: string;
    readonly threadId: string;
    readonly workspaceId: string;
    readonly correlationId: string;
  }): Promise<void> {
    const type = await readRunTerminal(this.env, input.runId, input.turnId);
    if (!type) return;
    await this.onTurnTerminal({ ...input, type });
  }

  scheduleTerminalReconciliation(input: {
    readonly response: Response;
    readonly request: Request;
    readonly executionContext?: ExecutionContext;
    readonly runId: string;
    readonly turnId: string;
    readonly userId: string;
    readonly sessionId: string;
    readonly threadId: string;
    readonly workspaceId: string;
    readonly correlationId: string;
  }): void {
    if (!input.executionContext) return;
    const { response, ...reconciliation } = input;
    input.executionContext.waitUntil(
      response
        .clone()
        .arrayBuffer()
        .then(() => this.reconcileTerminal(reconciliation))
        .catch((error: unknown) => {
          console.error("[thread-input/terminal] queue reconciliation failed", {
            correlationId: input.correlationId,
            turnId: input.turnId,
            error: error instanceof Error ? error.message : String(error),
          });
        }),
    );
  }

  async resume(input: {
    readonly request: Request;
    readonly executionContext?: ExecutionContext;
    readonly userId: string;
    readonly sessionId: string;
    readonly command: ResumeTurnCommand;
    readonly correlationId: string;
  }): Promise<ResumeTurnReceipt> {
    const { request, command } = input;
    const identity = await createThreadInputCommandIdentity(
      `resume:${input.sessionId}:${command.clientCommandId}`,
    );
    const existing = await withTurnAdmissionRepository(this.env, (repository) =>
      repository.getByTurnId(identity.turnId),
    );
    if (
      existing?.state === "admitted" &&
      existing.executionState !== "pending" &&
      existing.clientMessageId === command.clientCommandId &&
      existing.userId === input.userId &&
      existing.sessionId === input.sessionId &&
      existing.threadId === command.threadId &&
      existing.workspaceId === command.workspaceId &&
      existing.runAttemptId === identity.runAttemptId
    ) {
      const resumed = await new ResumeTurnService(this.env).resume({
        request, correlationId: input.correlationId,
        sessionId: input.sessionId,
        userId: input.userId,
        threadId: command.threadId,
        workspaceId: command.workspaceId,
        expectedTurnId: command.expectedTurnId,
        expectedRunAttemptId: command.expectedRunAttemptId,
        terminalSequence: command.expectedTerminalSequence,
        clientCommandId: command.clientCommandId,
        configuration: command.configuration,
        ...identity,
      });
      return ResumeTurnReceiptSchema.parse({
        status: "resumed",
        clientCommandId: command.clientCommandId,
        continuationOfTurnId: resumed.admission.continuationOfTurnId,
        originalPromptId: resumed.originalPromptId,
        turnId: resumed.admission.turnId,
        runAttemptId: resumed.admission.runAttemptId,
        runId: resumed.admission.runId,
      });
    }
    const admissionService = new RunAdmissionService(this.env);
    const grant = await admissionService.enforce(
      {
        userId: input.userId,
        workspaceId: command.workspaceId,
        threadId: command.threadId,
        runAttemptId: identity.runAttemptId,
        mode: admissionMode(command.configuration?.mode),
      },
      input.correlationId,
    );
    let leaseTransferred = false;
    let preserveLease = false;
    let leaseReleased = false;
    const releaseGrantOnce = async () => {
      if (leaseReleased) return;
      leaseReleased = true;
      await admissionService.release(grant, input.correlationId);
    };
    let startupFailure:
      | {
          run: import("@repo/persistence").RunRecord;
          identity: ReturnType<typeof TurnScopeBootstrapSchema.parse>;
        }
      | undefined;
    let dispatchStarted = false;
    try {
      const resumed = await new ResumeTurnService(this.env).resume({
        request, correlationId: input.correlationId,
        sessionId: input.sessionId,
        userId: input.userId,
        threadId: command.threadId,
        workspaceId: command.workspaceId,
        expectedTurnId: command.expectedTurnId,
        expectedRunAttemptId: command.expectedRunAttemptId,
        terminalSequence: command.expectedTerminalSequence,
        clientCommandId: command.clientCommandId,
        configuration: command.configuration,
        ...identity,
      });
      const turnIdentity = TurnScopeBootstrapSchema.parse({
        workspaceId: command.workspaceId,
        threadId: command.threadId,
        turnId: resumed.admission.turnId,
        runAttemptId: resumed.admission.runAttemptId,
        continuationOfTurnId: resumed.admission.continuationOfTurnId,
        originalPromptId: resumed.admission.originalPromptId,
      });
      startupFailure = { run: resumed.run, identity: turnIdentity };
      if (resumed.admission.executionState === "pending") {
        dispatchStarted = true;
        leaseTransferred = true;
        await dispatchAdmittedTurn({
          request,
          env: this.env,
          executionContext: input.executionContext,
          sessionId: input.sessionId,
          run: resumed.run,
          userId: input.userId,
          workspaceId: command.workspaceId,
          correlationId: input.correlationId,
          identity: turnIdentity,
          admission: resumed.admission,
          admissionLease: grant.lease,
          prompt: resumed.prompt.text,
          promptMessageId: resumed.originalPromptId,
          configuration: resumed.configuration,
          resumeSnapshotRef: resumed.resumeSnapshot,
          repository: resumed.repository,
          onStartupFailure: async (error) => {
            const settled = await settleUnclaimedStartupFailure({
              env: this.env,
              userId: input.userId,
              sessionId: input.sessionId,
              run: resumed.run,
              workspaceId: command.workspaceId,
              identity: turnIdentity,
              correlationId: input.correlationId,
              error,
            });
            preserveLease = !settled;
            return settled;
          },
          onDispatchSettled: releaseGrantOnce,
        });
      } else if (
        resumed.admission.executionState === "running" ||
        resumed.admission.executionState === "recovery_required"
      ) {
        preserveLease = true;
      }
      return ResumeTurnReceiptSchema.parse({
        status: "resumed",
        clientCommandId: command.clientCommandId,
        continuationOfTurnId: resumed.admission.continuationOfTurnId,
        originalPromptId: resumed.originalPromptId,
        turnId: resumed.admission.turnId,
        runAttemptId: resumed.admission.runAttemptId,
        runId: resumed.admission.runId,
      });
    } catch (error) {
      if (startupFailure && !dispatchStarted) {
        const settled = await settleUnclaimedStartupFailure({
          env: this.env,
          userId: input.userId,
          sessionId: input.sessionId,
          run: startupFailure.run,
          workspaceId: command.workspaceId,
          identity: startupFailure.identity,
          correlationId: input.correlationId,
          error,
        });
        preserveLease = !settled;
      } else if (!startupFailure) {
        preserveLease = await admissionMayOwnLease(this.env, identity.turnId);
      }
      throw error;
    } finally {
      if (!leaseTransferred && !preserveLease) await releaseGrantOnce();
    }
  }

  async startQueuedInput(input: {
    readonly request: Request;
    readonly executionContext?: ExecutionContext;
    readonly userId: string;
    readonly sessionId: string;
    readonly command: StartQueuedThreadInputCommand;
    readonly correlationId: string;
    readonly explicitStart?: boolean;
    readonly completedRunId?: string;
    readonly retry?: DeferredQueueStart;
  }): Promise<
    | StartedThreadInputReceipt
    | import("@repo/platform-protocol").ThreadInputReceipt
  > {
    const { command } = input;
    const scope = {
      sessionId: input.sessionId,
      userId: input.userId,
      threadId: command.threadId,
      workspaceId: command.workspaceId,
    };
    const item = await withThreadInputRepository(this.env, (repository) =>
      repository.getById({ ...scope, itemId: command.itemId }),
    );
    if (!item)
      throw new ThreadInputConflictError(
        "Queue item not found.",
        "queue_item_changed",
      );
    const repositoryContext = await resolveSessionRepositoryContext({
      env: this.env,
      userId: input.userId,
      sessionId: input.sessionId,
      workspaceId: command.workspaceId,
    });
    if (
      item.delivery !== "queue" ||
      (input.retry && (item.state !== "pending" || item.receipt || !repositoryContext ||
        input.retry.repositoryFingerprint !== await fingerprint(repositoryContext))) ||
      (item.state === "pending" && item.version !== command.expectedVersion)
    ) {
      return ThreadInputReceiptSchema.parse({
        status: "conflict",
        code: "queue_item_changed",
        message: "Queue item changed or was already consumed.",
      });
    }
    const identities = await createThreadInputCommandIdentity(
      `queue-start:${input.sessionId}:${command.itemId}`,
    );
    const configuration = ThreadInputConfigurationSchema.parse(item.configuration);
    const storedReceipt = item.receipt;
    if (storedReceipt?.status === "started") {
      const existing = await withTurnAdmissionRepository(
        this.env,
        (repository) => repository.getByTurnId(storedReceipt.turnId),
      );
      if (
        existing?.state === "admitted" &&
        existing.executionState !== "pending" &&
        existing.userId === input.userId &&
        existing.sessionId === input.sessionId &&
        existing.threadId === command.threadId &&
        existing.workspaceId === command.workspaceId &&
        existing.runAttemptId === storedReceipt.runAttemptId &&
        existing.runId === storedReceipt.runId
      ) {
        requireAdmittedHarnessSelection(configuration.harnessSelection, existing, input.correlationId);
        return storedReceipt;
      }
    }
    const capture = configuration.harnessSelection && await verifyHostedHarnessAdmission({
      ...scope, request: input.request, env: this.env, runId: identities.runId, correlationId: input.correlationId,
      identity: TurnScopeBootstrapSchema.parse({ workspaceId: scope.workspaceId, threadId: scope.threadId,
        turnId: identities.turnId, runAttemptId: identities.runAttemptId }),
      capture: configuration.harnessSelection, productMode: configuration.productMode,
    });
    const selected = capture?.selection;
    if (selected && !repositoryContext)
      throw new ValidationError("Delegated execution requires a saved repository", "HARNESS_REPOSITORY_REQUIRED", input.correlationId);
    if (selected && item.mediaRefs.length)
      throw new ValidationError("Delegated prompts do not support images", "HARNESS_IMAGES_UNAVAILABLE", input.correlationId);
    if (!selected) await assertHostedNativeRootAdmissionAllowed(this.env, {
      ...scope, ...identities, clientMessageId: `thread-input:${item.itemId}`,
    });
    const admissionService = new RunAdmissionService(this.env);
    let grant: RunAdmissionGrant;
    try {
      grant = await admissionService.enforce({
        userId: input.userId,
        workspaceId: command.workspaceId,
        threadId: command.threadId,
        runAttemptId: identities.runAttemptId,
        mode: admissionMode(item.configuration.mode),
      }, input.correlationId);
    } catch (error) {
      // Only an automatic start rejected before acquiring a lease is safe
      // to defer. Reservation or dispatch errors below are never retried.
      if (input.explicitStart !== false || !input.completedRunId || !repositoryContext ||
          item.state !== "pending" || item.receipt || !this.wakeup ||
          !await this.wakeup.schedule(error, identities.runAttemptId, {
            userId: input.userId, sessionId: input.sessionId, command,
            completedRunId: input.completedRunId, repositoryFingerprint: await fingerprint(repositoryContext),
          }, input.retry)) throw error;
      return ThreadInputReceiptSchema.parse({
        status: "pending", itemId: item.itemId, clientInputId: item.clientInputId,
        version: item.version, order: item.order, revision: command.expectedThreadRevision,
      });
    }
    if (input.retry && grant.lease.created !== true) {
      return ThreadInputReceiptSchema.parse({
        status: "conflict", code: "queue_item_changed", message: "Queue item already has an admission lease.",
      });
    }
    let leaseTransferred = false;
    let preserveLease = false;
    let leaseReleased = false;
    const releaseGrantOnce = async () => {
      if (leaseReleased) return;
      leaseReleased = true;
      await admissionService.release(grant, input.correlationId);
    };
    let startupFailure:
      | {
          run: import("@repo/persistence").RunRecord;
          identity: ReturnType<typeof TurnScopeBootstrapSchema.parse>;
        }
      | undefined;
    let dispatchStarted = false;
    try {
      const modelMetadata = selected ? undefined : await prepareAdmittedTurnModel({
        env: this.env,
        run: {
          id: identities.runId,
          providerId: item.configuration.providerId ?? null,
          modelId: item.configuration.modelId ?? null,
        },
        userId: input.userId,
        workspaceId: command.workspaceId,
        configuration: item.configuration,
      });
      if (modelMetadata && item.mediaRefs.length > 0) assertChatImageModelSupport(modelMetadata);
      const session = await withTranscriptRepository(
        this.env,
        (repository) => repository.findSessionScope(input.userId, { sessionId: input.sessionId }),
      );
      if (!session || session.id !== input.sessionId || session.userId !== input.userId)
        throw new Error("Conversation not found.");
      const requestFingerprint = await fingerprint({
        itemId: item.itemId,
        version: command.expectedVersion,
        text: item.text,
        mediaRefs: item.mediaRefs,
        configuration: item.configuration,
      });
      const result = await withTurnAdmissionRepository(this.env, (repository) =>
        repository.reserveQueuedStart({
          executionRoute: selected ? "delegated" : "native",
          harnessSelection: capture,
          harnessEnvironmentId: this.env.APP_SERVER_ENVIRONMENT_ID,
          ...scope,
          expectedRevision: command.expectedThreadRevision,
          expectedVersion: item.version,
          itemId: item.itemId,
          ...identities,
          taskId: session.taskId ?? session.id,
          requestFingerprint,
          mode: item.configuration.mode ?? "auto_edit",
          providerId: selected ? null : configuration.providerId ?? null,
          modelId: selected?.modelId ?? configuration.modelId ?? null,
          branch: repositoryContext?.repositoryBranch ?? null,
          explicitStart: input.explicitStart ?? true,
          promptMessage: {
            parts: [
              {
                type: "text",
                content: {
                  text: item.text,
                  metadata: {
                    canonicalIdentity: {
                      threadId: command.threadId,
                      turnId: identities.turnId,
                      runAttemptId: identities.runAttemptId,
                    },
                    ...(item.mediaRefs.length
                      ? { imageAttachments: item.mediaRefs }
                      : {}),
                  },
                },
              },
            ],
          },
        }),
      );
      if (
        result.status !== "admitted" ||
        !result.admission ||
        !result.run ||
        !result.promptMessageId ||
        !result.item
      ) {
        const code =
          result.code === "turn_not_idle"
            ? "thread_not_idle"
            : result.code === "queue_paused"
              ? "queue_paused"
              : result.code === "queue_item_consumed"
                ? "queue_item_consumed"
                : "queue_revision_conflict";
        return ThreadInputReceiptSchema.parse({
          status: "conflict",
          code,
          message: result.code ?? "Queued start could not be admitted.",
        });
      }
      const turnIdentity = TurnScopeBootstrapSchema.parse({
        workspaceId: command.workspaceId,
        threadId: command.threadId,
        turnId: result.admission.turnId,
        runAttemptId: result.admission.runAttemptId,
      });
      startupFailure = { run: result.run, identity: turnIdentity };
      const receipt = StartedThreadInputReceiptSchema.parse({
        status: "started",
        itemId: item.itemId,
        turnId: result.admission.turnId,
        runAttemptId: result.admission.runAttemptId,
        runId: result.admission.runId,
      });
      if (result.item.receipt?.status !== "started") {
        const recorded = await withThreadInputRepository(
          this.env,
          (repository) =>
            repository.recordReceipt({
              ...scope,
              itemId: item.itemId,
              expectedVersion: result.item!.version,
              receipt,
              state: "consumed",
            }),
        );
        if (recorded.status !== "changed")
          throw new Error(
            "Queued start was admitted but its receipt requires reconciliation.",
          );
      }
      if (result.admission.executionState === "pending") {
        dispatchStarted = true;
        leaseTransferred = true;
        await dispatchAdmittedTurn({
          request: input.request,
          env: this.env,
          executionContext: input.executionContext,
          sessionId: input.sessionId,
          run: result.run,
          userId: input.userId,
          workspaceId: command.workspaceId,
          correlationId: input.correlationId,
          identity: turnIdentity,
          admission: result.admission,
          admissionLease: grant.lease,
          prompt: item.text,
          promptMessageId: result.promptMessageId,
          configuration,
          repository: repositoryContext,
          modelMetadata,
          onStartupFailure: async (error) => {
            const settled = await settleUnclaimedStartupFailure({
              env: this.env,
              userId: input.userId,
              sessionId: input.sessionId,
              run: result.run!,
              workspaceId: command.workspaceId,
              identity: turnIdentity,
              correlationId: input.correlationId,
              error,
            });
            preserveLease = !settled;
            return settled;
          },
          onDispatchSettled: releaseGrantOnce,
        });
      } else if (
        result.admission.executionState === "running" ||
        result.admission.executionState === "recovery_required"
      ) {
        preserveLease = true;
      }
      return receipt;
    } catch (error) {
      if (startupFailure && !dispatchStarted) {
        const settled = await settleUnclaimedStartupFailure({
          env: this.env,
          userId: input.userId,
          sessionId: input.sessionId,
          run: startupFailure.run,
          workspaceId: command.workspaceId,
          identity: startupFailure.identity,
          correlationId: input.correlationId,
          error,
        });
        preserveLease = !settled;
      } else if (!startupFailure) {
        preserveLease = await admissionMayOwnLease(this.env, identities.turnId);
      }
      throw error;
    } finally {
      if (!leaseTransferred && !preserveLease) await releaseGrantOnce();
    }
  }

  async onTurnTerminal(input: {
    readonly type: "turn.completed" | "turn.failed" | "turn.interrupted";
    readonly completedRunId?: string;
    readonly request: Request;
    readonly executionContext?: ExecutionContext;
    readonly userId: string;
    readonly sessionId: string;
    readonly threadId: string;
    readonly workspaceId: string;
    readonly correlationId: string;
  }): Promise<void> {
    const scope = {
      sessionId: input.sessionId,
      userId: input.userId,
      threadId: input.threadId,
      workspaceId: input.workspaceId,
    };
    if (input.type !== "turn.completed") {
      // Terminal append projects failure/Stop pause in the same canonical transaction.
      return;
    }
    const repository = hostedThreadInputRepository(this.env);
    await advanceThreadInputQueue(scope, {
      repository,
      startQueued: ({ command, explicitStart }) => this.startQueuedInput({
        completedRunId: input.completedRunId,
        request: input.request, executionContext: input.executionContext, userId: input.userId,
        sessionId: input.sessionId, correlationId: input.correlationId, command, explicitStart,
      }),
    });
  }
}

async function fingerprint(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function admissionMode(mode: string | undefined): "build" | "plan" {
  return toRuntimeRunMode(mode);
}

async function admissionMayOwnLease(
  env: Env,
  turnId: string,
): Promise<boolean> {
  try {
    return (
      (await withTurnAdmissionRepository(env, (repository) =>
        repository.getByTurnId(turnId),
      )) !== null
    );
  } catch {
    return true;
  }
}
