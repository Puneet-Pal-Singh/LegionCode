import type { LocalPersistence } from "@repo/event-store/local";
import { randomUUID } from "node:crypto";
import { GitServiceError } from "@repo/git-service/errors";
import type { NativeGitRefEffect } from "@repo/git-service/executor";
import {
  ReadTurnArtifactCommitRequestSchema,
  ReadTurnArtifactCommitResponseSchema,
  type ReadTurnArtifactCommitRequest,
  type ReadTurnArtifactCommitResponse,
} from "@repo/platform-protocol";
import type {
  ArtifactGitCommonBorrow,
  ArtifactGitCommitDelivery,
  createArtifactGitService,
} from "./local-artifact-git.js";
import { LocalGitService, LocalGitOperationError } from "./local-git.js";
import type { LocalTurnArtifactReads } from "./local-turn-artifact-reads.js";
import { LocalTurnArtifactCommitService, savedCommitWaitMs } from "./local-turn-artifact-commit.js";
import type { LocalWorkspaceService, LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import {
  LocalWorkspaceWriterLeaseError,
  type LocalReviewedGitOperationIdentity,
  type LocalReviewedGitWriterLease,
  type LocalWorkspaceWriterLeaseOwner,
} from "./local-workspace-writer-lease.js";
import type { LocalReviewedCommitExport } from "./local-reviewed-commit-export.js";
import { AppServerOperationError } from "./server.js";

export { createLocalReviewedCommitExport } from "./local-reviewed-commit-export.js";

export type LocalArtifactCommitCompositionOptions = {
  readonly persistence: Pick<LocalPersistence, "turnAdmissions" | "workspaceGrants" | "turnArtifacts" | "lifecycleEvents">;
  readonly workspaces: Pick<LocalWorkspaceService, "bindForExecution" | "getAuthorizedCurrent">;
  readonly reads: LocalTurnArtifactReads;
  readonly leases: LocalWorkspaceWriterLeaseOwner;
  readonly createGitService: (
    lease: LocalReviewedGitWriterLease,
    binding: LocalWorkspaceExecutionBinding,
    common?: ArtifactGitCommonBorrow,
  ) => ReturnType<typeof createArtifactGitService>;
  readonly requireCommonGitWriterFence?: true;
  readonly reviewedCommitExport?: LocalReviewedCommitExport;
};

/** Only the local supervised App Server exposes receipt recovery. */
export type LocalArtifactCommitComposition = LocalTurnArtifactCommitService & {
  shutdown(): Promise<void>;
  readTurnArtifactCommit(request: ReadTurnArtifactCommitRequest): Promise<ReadTurnArtifactCommitResponse>;
  readonly exportReviewedCommit?: LocalReviewedCommitExport;
};

type CommitResources = {
  readonly options: LocalArtifactCommitCompositionOptions;
  readonly bindings: Set<LocalWorkspaceExecutionBinding>;
  readonly leases: Set<LocalReviewedGitWriterLease>;
  readonly operations: Set<Promise<unknown>>;
};
// Actual physical owners survive a rejected shutdown or a dropped caller facade.
const retainedCommitOwners = new Set<CommitResources>();
export const LOCAL_SAVED_COMMIT_DELIVERY_MS = 60_000;

/** Canonical Git owns policy; the existing lease proves physical resource closure. */
export function createLocalArtifactCommitComposition(
  options: LocalArtifactCommitCompositionOptions,
): LocalArtifactCommitComposition {
  const retainedBindings = new Set<LocalWorkspaceExecutionBinding>();
  const resources: CommitResources = {
    options, bindings: retainedBindings, leases: new Set(), operations: new Set(),
  };
  let stopping = false;
  let shutdownPromise: Promise<void> | undefined;
  const reviewedCommitExport = options.reviewedCommitExport;
  const exportReviewedCommit: LocalReviewedCommitExport | undefined = reviewedCommitExport
    ? (request, signal) => own(() => reviewedCommitExport(request, signal))
    : undefined;

  function own<T>(run: () => Promise<T>, readOnly = false): Promise<T> {
    if (stopping || (!readOnly && retainedBindings.size)) throw unavailable();
    // Register original work before its first await, including private exports.
    const operation = Promise.resolve().then(run);
    resources.operations.add(operation);
    retainedCommitOwners.add(resources);
    const settled = () => {
      resources.operations.delete(operation);
      if (!resources.operations.size && !retainedBindings.size && !resources.leases.size)
        retainedCommitOwners.delete(resources);
    };
    void operation.then(settled, settled);
    return operation;
  }

  const service = new LocalTurnArtifactCommitService({
    reads: options.requireCommonGitWriterFence ? {
      // A timed-out preparation read can still be using the original persistence.
      getTurnDiffArtifact: (request) => own(() => options.reads.getTurnDiffArtifact(request)),
    } : options.reads,
    ...(options.requireCommonGitWriterFence ? { deliveryTimeoutMs: LOCAL_SAVED_COMMIT_DELIVERY_MS } : {}),
    git: {
      commit(command, deadlineNs) {
        if (!options.requireCommonGitWriterFence) return own(() => commitOwned(command));
        if (deadlineNs === undefined) throw unavailable();
        return commitWithBoundedDelivery(command, deadlineNs);
      },
    },
  });
  return Object.assign(service, {
    ...(exportReviewedCommit ? { exportReviewedCommit } : {}),
    readTurnArtifactCommit: (request: ReadTurnArtifactCommitRequest) =>
      own(() => readTurnArtifactCommit(request), true),
    shutdown(): Promise<void> {
      stopping = true; // Synchronous fence before waiting for original work.
      shutdownPromise ??= Promise.resolve().then(async () => {
        await Promise.allSettled([...resources.operations]);
        if (resources.operations.size || retainedBindings.size || resources.leases.size) {
          retainedCommitOwners.add(resources);
          throw unavailable();
        }
        retainedCommitOwners.delete(resources);
      });
      return shutdownPromise;
    },
  });

  async function readTurnArtifactCommit(input: ReadTurnArtifactCommitRequest): Promise<ReadTurnArtifactCommitResponse> {
    const request = ReadTurnArtifactCommitRequestSchema.parse(input);
    const source = await options.reads.getTurnDiffArtifact({ turnId: request.turnId });
    if (!source || source.admission.turn.id !== request.turnId || source.diff.turnId !== request.turnId)
      throw receiptUnavailable();
    const { run, turn, runAttemptId } = source.admission;
    const matchesGrant = (grant: Awaited<ReturnType<LocalWorkspaceService["getAuthorizedCurrent"]>>) =>
      grant?.readiness === "ready" && grant.workspaceId === run.workspaceId &&
      grant.grantedAt === request.grantedAt;
    if (!matchesGrant(await options.workspaces.getAuthorizedCurrent())) throw receiptUnavailable();

    const binding = await options.workspaces.bindForExecution(run.workspaceId);
    const repositoryIdentity = binding.workspace.repositoryIdentity;
    let result: ReadTurnArtifactCommitResponse;
    try {
      binding.assertCurrent();
      if (!matchesGrant(binding.workspace) || !repositoryIdentity) throw receiptUnavailable();
      const outcome = await options.persistence.turnArtifacts.forAttempt({
        userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
        runId: run.id, turnId: turn.id, runAttemptId,
      }).readReviewedCommitOutcome(source.artifactId);
      binding.assertCurrent();
      const durable = outcome.status === "closed" ? outcome.receipt : null;
      const dispatch = outcome.status === "dispatch" ? outcome.dispatch : null;
      const evidence = durable ?? dispatch;
      const effect = durable ?? dispatch?.effect;
      if (outcome.status === "unrecorded") result = { status: "unrecorded" };
      else if (!evidence || !effect || evidence.grantedAt !== request.grantedAt ||
          evidence.repositoryIdentity !== repositoryIdentity) result = { status: "unconfirmed" };
      else result = ReadTurnArtifactCommitResponseSchema.parse({
        status: "recorded",
        canPublish: durable !== null && durable.parentSha !== null,
        receipt: {
          turnId: request.turnId, artifactId: source.artifactId,
          commitSha: effect.commitSha, branchName: effect.branchName,
          cleanupStatus: durable ? "closed" : "retained",
        },
      });
    } finally {
      await binding.close();
    }
    const current = await options.workspaces.getAuthorizedCurrent();
    binding.signal.throwIfAborted();
    if (!matchesGrant(current) || current?.repositoryIdentity !== repositoryIdentity) throw receiptUnavailable();
    return result;
  }

  function commitWithBoundedDelivery(
    command: Parameters<LocalGitService["commit"]>[0],
    deadlineNs: bigint,
  ) {
    let effect: NativeGitRefEffect | undefined;
    const original = own(() => commitOwned(command, {
      deadlineNs,
      assertAdmissionOpen() {
        if (stopping) throw unavailable();
        if (process.hrtime.bigint() >= deadlineNs) throw deliveryUnconfirmed();
      },
      recordRefEffect(receipt) { effect = receipt; },
    }));
    // Only the response races this timer. The registered operation still owns
    // its original fences and can collect a real settlement after delivery.
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<Awaited<typeof original>>((resolve, reject) => {
      timer = setTimeout(() => {
        if (effect) resolve({ ...effect, cleanupStatus: "retained" });
        else reject(deliveryUnconfirmed());
      }, savedCommitWaitMs(deadlineNs));
    });
    return Promise.race([original, timeout]).finally(() => clearTimeout(timer));
  }

  async function commitOwned(
    command: Parameters<LocalGitService["commit"]>[0],
    delivery?: ArtifactGitCommitDelivery,
  ) {
    if (retainedBindings.size) throw unavailable();
    let source: Awaited<ReturnType<LocalTurnArtifactReads["getTurnDiffArtifact"]>>;
    let binding: LocalWorkspaceExecutionBinding;
    try {
      source = await options.reads.getTurnDiffArtifact({ turnId: command.turnId });
      if (!source || source.artifactId !== command.artifactId ||
          source.admission.run.workspaceId !== command.workspaceId ||
          source.admission.run.threadId !== command.threadId ||
          source.admission.run.id !== command.runId ||
          source.admission.turn.id !== command.turnId ||
          source.admission.runAttemptId !== command.runAttemptId) {
        throw new LocalGitOperationError("identity_mismatch", "Saved commit scope could not be verified");
      }
      delivery?.assertAdmissionOpen();
      binding = await options.workspaces.bindForExecution(command.workspaceId);
    } catch (error) {
      if (error instanceof LocalGitOperationError) throw error;
      throw unavailable(); // No commit or writer acquisition has begun.
    }
    const attempt = {
      workspaceId: command.workspaceId,
      threadId: command.threadId,
      runId: command.runId,
      turnId: command.turnId,
      runAttemptId: command.runAttemptId,
    };
    const { repositoryIdentity, grantedAt } = binding.workspace;
    const operationId = randomUUID();
    const operation: LocalReviewedGitOperationIdentity = Object.freeze({
      operationId,
      workspaceId: command.workspaceId,
      artifactId: source.artifactId,
      sourceRunId: source.admission.run.id,
    });
    const journal = options.persistence.turnArtifacts.forAttempt({
      ...attempt, userId: source.admission.run.userId,
    });
    const dispatch = { artifactId: command.artifactId, operationId };
    let reserved = false;
    let knownNoEffect = false;
    let lease: LocalReviewedGitWriterLease | undefined;
    let acquisitionQuiescent = false;
    let operationSettled = false;
    let cleanupConfirmed = false;
    let commonClosed = !options.requireCommonGitWriterFence;
    type CommitResult = Awaited<ReturnType<LocalGitService["commit"]>>;
    let committed: CommitResult;
    try {
      try {
        lease = await options.leases.acquireReviewedGitOperation({ binding, operation });
        resources.leases.add(lease);
      } catch (error) {
        if (error instanceof LocalWorkspaceWriterLeaseError && error.awaitReviewedGitAcquisitionQuiescence) {
          acquisitionQuiescent = await error.awaitReviewedGitAcquisitionQuiescence(operation).catch(() => false);
        }
        throw unavailable(); // The canonical Git commit owner was never invoked.
      }
      const heldLease = lease;
      const commit = (common?: ArtifactGitCommonBorrow) => new LocalGitService({
        workspaceGrants: options.persistence.workspaceGrants,
        getAdmission: (turnId) => options.persistence.turnAdmissions.getByTurn(turnId),
        lifecycleEvents: options.persistence.lifecycleEvents,
        artifactForAttempt: (scope) => options.persistence.turnArtifacts.forAttempt(scope),
        gitService: options.createGitService(heldLease, binding, common),
        async withWorkspaceGrant(workspaceId, operation) {
          if (workspaceId !== attempt.workspaceId) throw unavailable();
          binding.assertCurrent();
          return operation(binding);
        },
      }).commit(command);

      if (delivery) {
        delivery.assertAdmissionOpen();
        const evidenceDelivery = {
          ...delivery,
          recordRefEffect(effect: NativeGitRefEffect) {
            delivery.recordRefEffect(effect);
            try {
              journal.recordReviewedCommitEffect({
                ...dispatch, commitSha: effect.commitSha, branchName: effect.branchName,
              });
            } catch {
              // Keep the known live SHA and the earlier durable dispatch marker.
            }
          },
        };
        type Outcome = { ok: true; value: CommitResult } | { ok: false; error: unknown };
        const receipt = await heldLease.withCommonGitWriterFence<Outcome>(async (fence, authority) => {
          try {
            const value = await commit({ fence, authority, delivery: evidenceDelivery,
              reserveRefPublication() {
                if (reserved) return;
                if (!repositoryIdentity || !journal.reserveReviewedCommitDispatch({
                  ...dispatch, repositoryIdentity, grantedAt,
                })) throw unavailable();
                reserved = true;
              },
            });
            return { result: { ok: true, value }, resourcesClosed: true };
          } catch (error) {
            // A logical refusal can have clean physical resources. The lease
            // checks the original tracked completions and sticky uncertainty.
            return { result: { ok: false, error }, resourcesClosed: true };
          }
        });
        commonClosed = receipt.cleanupStatus === "closed";
        if (!receipt.result.ok) {
          const error = receipt.result.error;
          // After the dispatch marker, this is the native updater's positive
          // unchanged-ref readback. Unknown index/helper closure takes precedence.
          knownNoEffect = error instanceof GitServiceError && error.code === "git_artifact_conflict";
          throw error;
        }
        committed = receipt.result.value;
      } else {
        committed = await commit();
      }
    } finally {
      operationSettled = true;
      // Settle the original reviewed Git operation. The shared writer also
      // verifies that every tracked helper and its physical resources closed.
      let released = acquisitionQuiescent;
      try {
        if (lease) released = await lease.release(async (owner) =>
          operationSettled &&
          owner.operationId === operation.operationId &&
          owner.artifactId === operation.artifactId &&
          owner.workspaceId === operation.workspaceId &&
          owner.sourceRunId === operation.sourceRunId);
      } catch {
        released = false;
      }
      if (released) {
        try {
          await binding.close();
          if (lease) resources.leases.delete(lease);
          cleanupConfirmed = true;
        } catch { retainedBindings.add(binding); }
      } else retainedBindings.add(binding);
      if (reserved && knownNoEffect && cleanupConfirmed && commonClosed) {
        try { journal.clearReviewedCommitNoEffect(dispatch); }
        catch { /* Unconfirmed durable retirement stays fenced. */ }
      }
    }
    // An irreversible commit keeps its SHA even when the original owner
    // cannot confirm closure.
    const cleanupStatus: "closed" | "retained" = cleanupConfirmed && commonClosed ? "closed" : "retained";
    if (cleanupStatus === "closed" && repositoryIdentity) {
      try {
        await journal.putReviewedCommit({
          artifactId: command.artifactId,
          commitSha: committed.commitSha,
          parentSha: committed.parentSha,
          branchName: committed.branchName,
          repositoryIdentity,
          grantedAt,
          cleanupStatus,
        }, delivery ? operationId : undefined);
      } catch {
        // Preserve the known Git result. Publishing requires the durable receipt.
      }
    }
    return { ...committed, cleanupStatus };
  }
}

function receiptUnavailable(): AppServerOperationError {
  return new AppServerOperationError(503, "server_unavailable", "The current saved commit could not be verified");
}

function unavailable(): LocalGitOperationError {
  return new LocalGitOperationError("workspace_unavailable", "Saved commit resources are unavailable");
}

function deliveryUnconfirmed(): GitServiceError {
  return new GitServiceError(
    "git_commit_indeterminate",
    "The original saved commit did not settle within the delivery deadline; do not retry automatically",
  );
}
