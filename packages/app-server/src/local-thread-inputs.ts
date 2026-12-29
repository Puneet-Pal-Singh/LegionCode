import { planHarnessTransition } from "@repo/harness-core/client";
import {
  ThreadInputReceiptSchema, ThreadIdSchema,
  parseLocalQueuedInputConfiguration,
  type ChatImageAttachmentRef, type TurnAdmission,
} from "@repo/platform-protocol";
import type { LocalPersistence } from "@repo/event-store/local";
import { ThreadInputConflictError, type StoredThreadInput, type ThreadInputScope } from "@repo/event-store";
import { RuntimeKernelError } from "@repo/runtime-kernel";
import type { LocalThreadService } from "./local-threads.js";
import type { LocalTurnService } from "./local-turns.js";
import { LocalQueuedInputMediaOwnershipSchema, LocalQueuedInputMediaScopeSchema, localQueuedInputMediaRead, type LocalQueuedInputMediaPort, type LocalQueuedInputMediaScope } from "./local-queued-input-media.js";
import { AppServerMethodOutcome, AppServerOperationError } from "./server.js";
import { readLocalTurnArtifactPublication } from "./local-turn-artifact-publication.js";
import { LocalInterruptionAttemptNotActiveError } from "./local-interruption.js";
import { ThreadInputCommandService, ThreadInputCommandError } from "./thread-inputs/ThreadInputCommandService.js";
import type { PreparedThreadInputMedia } from "./thread-inputs/ports.js";

/** Native placement adapter only. The actual held-successor admission owner is
 * required; no default can turn terminal history or absent maps into closure. */
export function createLocalThreadInputOperations(options: {
  persistence: Pick<LocalPersistence, "threadInputs" | "lifecycleEvents">;
  threads: LocalThreadService;
  turns: Pick<LocalTurnService, "getTurn" | "acceptQueuedSteer" | "assertSteerImageInput">;
  media: LocalQueuedInputMediaPort;
  startQueuedTurn: LocalTurnService["startQueuedTurn"];
}) {
  const repository = options.persistence.threadInputs;
  const authorize = async (identity: { threadId: string; workspaceId: string }): Promise<ThreadInputScope> => {
    const thread = await options.threads.get(ThreadIdSchema.parse(identity.threadId));
    if (thread.workspaceId !== identity.workspaceId)
      throw new AppServerOperationError(404, "not_found", "Local thread was not found in the granted workspace");
    return { sessionId: thread.id, threadId: thread.id, userId: thread.userId, workspaceId: thread.workspaceId };
  };
  // Only a wake-up list. The durable inbox and the held writer lease still
  // determine which input, if any, may be admitted after workspace cleanup.
  const waitingForWriter = new Map<string, ThreadInputScope>();
  const service = new ThreadInputCommandService({
    repository, authorize,
    validateConfiguration: (configuration) => {
      if (configuration.harnessSelection)
        throw new AppServerOperationError(409, "conflict", "Queued harness execution is unavailable", "LOCAL_HARNESS_EXECUTION_UNAVAILABLE", false);
      validateNativeConfiguration(configuration);
    },
    prepareMedia: async ({ scope, inputId, mediaRevision, images }): Promise<PreparedThreadInputMedia> => {
      if (!images.length) return { references: [], fingerprint: null, mediaRevision: null, discardUnpublished: async () => undefined };
      const mediaScope = LocalQueuedInputMediaScopeSchema.parse({ userId: scope.userId, workspaceId: scope.workspaceId, threadId: scope.threadId, inputId, mediaRevision });
      const token = await options.media.prepareQueued(images);
      let references: readonly ChatImageAttachmentRef[];
      try { references = await token.persist(mediaScope); }
      catch (error) {
        await token.discardUnadmitted(async (requested) => {
          const item = await repository.readForMedia({ ...scope, itemId: requested.inputId });
          return item === null || item.mediaRevision !== requested.mediaRevision;
        });
        throw error;
      }
      return { references, fingerprint: token.fingerprint, mediaRevision,
        discardUnpublished: async () => {
          await token.discardUnadmitted(async (requested) => {
            const item = await repository.readForMedia({ ...scope, itemId: requested.inputId });
            return item === null || item.mediaRevision !== requested.mediaRevision;
          });
        } };
    },
    assertSteeringTarget: async (scope, target, hasImages) => {
      const admission = await options.turns.getTurn(target.expectedTurnId);
      if (!sameTarget(scope, admission, target.expectedRunAttemptId) ||
          (await repository.list(scope)).activeRunId !== admission.run.id)
        return { status: "conflict", code: "target_superseded", message: "The selected turn is no longer active." };
      if (admission.run.harnessSelection?.selection || (target.queued &&
          planHarnessTransition(admission.run, target.queued, "local", "steer") !== "reuse"))
        return { status: "conflict", code: "target_superseded", message: "Keep this input queued for its original model." };
      if (hasImages) await options.turns.assertSteerImageInput(admission.turn.id, admission.runAttemptId);
    },
    deliverSteer: async (scope, item) => {
      const parts = item.mediaRefs.length ? await options.media.resolveQueuedForProvider(mediaRead(item)) : [];
      await authorize(scope);
      try {
        const acceptedSequence = await options.turns.acceptQueuedSteer({ scope, item,
          message: { role: "user", content: parts.length ? [{ type: "text", text: item.text }, ...parts] : item.text } });
        return { acceptedSequence };
      } catch (error) {
        // Only these pre-effect exact-attempt failures are known denial. Any
        // append/ACK/provider ambiguity remains owned by shared receipt reread.
        if ((error instanceof RuntimeKernelError && error.code === "turn_not_active") || error instanceof LocalInterruptionAttemptNotActiveError)
          return { status: "conflict", code: "turn_not_active", message: "The selected turn no longer accepts input." };
        throw error;
      }
    },
    startQueued: async ({ scope, command, explicitStart }) => {
      const item = await repository.getById({ ...scope, itemId: command.itemId });
      if (!item) return { status: "conflict", code: "queue_item_changed", message: "Queue item was not found." };
      if (item.receipt?.status === "started") return item.receipt;
      if (item.delivery !== "queue" || item.state !== "pending" || item.version !== command.expectedVersion)
        return { status: "conflict", code: "queue_item_changed", message: "Queue item changed or was already consumed." };
      validateNativeConfiguration(item.configuration);
      try {
        const admission = await options.startQueuedTurn({ scope, item, command, explicitStart,
          prepareMedia: async (signal) => item.mediaRefs.length ? options.media.promoteQueued({ ...mediaRead(item), signal }) : undefined });
        const saved = await repository.getById({ ...scope, itemId: item.itemId });
        if (saved?.receipt?.status !== "started" || saved.receipt.turnId !== admission.turn.id ||
            saved.receipt.runAttemptId !== admission.runAttemptId || saved.receipt.runId !== admission.run.id)
          throw new AppServerOperationError(503, "server_unavailable", "Queued admission requires reconciliation", "THREAD_INPUT_OUTCOME_UNKNOWN", false);
        waitingForWriter.delete(scope.threadId);
        return saved.receipt;
      } catch (error) {
        // A known selection refusal reaches this boundary only after the original
        // preparation cleanup settled. Unknown cleanup replaces that refusal.
        if (error instanceof AppServerOperationError && error.operationCode === "local_harness_execution_unavailable")
          throw error;
        if (error instanceof AppServerOperationError && error.operationCode === "local_provider_selection_changed") {
          // The provider rejected this selection before admission. Keep the
          // captured configuration until the user chooses how to proceed.
          await repository.setPaused({ ...scope, paused: true, reason: error.operationCode });
          return { status: "conflict", code: "queue_paused", message: "The selected model changed. Review the saved model before starting this message." };
        }
        if (!explicitStart && error instanceof ThreadInputConflictError && error.code === "thread_not_idle") {
          waitingForWriter.set(scope.threadId, scope);
        }
        if (error instanceof ThreadInputConflictError && ["queue_item_changed", "queue_revision_conflict", "queue_paused", "thread_not_idle"].includes(error.code))
          return ThreadInputReceiptSchema.parse({ status: "conflict", code: error.code, message: error.message });
        // Preserve actual intent and require explicit reconciliation. This also
        // covers a committed admission whose acknowledgement was interrupted.
        await repository.setPaused({ ...scope, paused: true, reason: "Queued admission or predecessor resource settlement requires reconciliation." });
        throw error;
      }
    },
  });
  return {
    execute: async (command: Parameters<ThreadInputCommandService["execute"]>[0]) => {
      try { const result = await service.execute(command); return new AppServerMethodOutcome(result.statusCode, result.result); }
      catch (error) {
        if (error instanceof ThreadInputCommandError)
          throw new AppServerOperationError(error.statusCode, error.statusCode === 400 ? "invalid_request" : error.statusCode === 404 ? "not_found" : "server_unavailable", error.message, error.operationCode, false);
        if (error instanceof ThreadInputConflictError)
          throw new AppServerOperationError(409, "conflict", error.message, error.code, false);
        throw error;
      }
    },
    onResourcesReleased: async (admission: TurnAdmission) => {
      // A different thread may have held the workspace past the short retry
      // window. Wake each waiter at most once per release, even after Stop.
      for (const waiting of [...waitingForWriter.values()]) {
        if (waiting.workspaceId !== admission.run.workspaceId || waiting.userId !== admission.run.userId) continue;
        waitingForWriter.delete(waiting.threadId);
        if (waiting.threadId === admission.run.threadId) continue;
        try {
          const current = await authorize(waiting);
          if (current.userId !== waiting.userId) continue;
          await service.recheckQueue(current);
          if (waitingForWriter.has(waiting.threadId) || (await repository.list(current)).activeRunId) break;
        } catch {
          // A removed or unavailable thread cannot block the releasing thread.
          console.error("A waiting queue could not be refreshed after workspace release");
        }
      }
      const scope = await authorize({ threadId: admission.run.threadId, workspaceId: admission.run.workspaceId });
      const current = await repository.list(scope);
      if (current.paused) return;
      const publication = await readLocalTurnArtifactPublication(options.persistence.lifecycleEvents, admission);
      if (!publication.terminal || publication.terminal.type !== "turn.completed") return;
      // The callback comes only from the original positive receipt owner. The
      // next start still verifies the predecessor under its held successor lease.
      await service.onTurnTerminal({ ...scope, type: publication.terminal.type });
    },
  };
}

function validateNativeConfiguration(configuration: unknown): void {
  try { parseLocalQueuedInputConfiguration(configuration); }
  catch {
    throw new AppServerOperationError(400, "invalid_request", "Native queued input configuration is unsupported", "local_input_configuration_unsupported", false);
  }
}

function sameTarget(scope: ThreadInputScope, admission: TurnAdmission, runAttemptId: string): boolean {
  return admission.run.userId === scope.userId && admission.run.workspaceId === scope.workspaceId &&
    admission.run.threadId === scope.threadId && admission.runAttemptId === runAttemptId;
}
function mediaRead(item: StoredThreadInput) {
  if (!item.mediaRevision || !item.mediaFingerprint) throw new AppServerOperationError(503, "server_unavailable", "Queued image ownership is unavailable", "local_image_unavailable", false);
  return localQueuedInputMediaRead(item);
}

/** Same canonical row owner for startup journal reconciliation and all byte reads. */
export async function readQueuedInputMediaOwnership(persistence: Pick<LocalPersistence, "threadInputs">,
  scope: LocalQueuedInputMediaScope) {
  const item = await persistence.threadInputs.readForMedia({ sessionId: scope.threadId, threadId: scope.threadId,
    userId: scope.userId, workspaceId: scope.workspaceId, itemId: scope.inputId });
  if (!item || item.mediaRevision !== scope.mediaRevision) return null;
  return LocalQueuedInputMediaOwnershipSchema.parse({ scope, fingerprint: item.mediaFingerprint, references: item.mediaRefs });
}
