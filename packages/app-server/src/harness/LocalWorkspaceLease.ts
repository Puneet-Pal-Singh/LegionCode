import { createHash } from "node:crypto";
import { ArtifactMetadataSchema, JsonRecordSchema, LeaseIdSchema, TurnWorkspaceSnapshotSchema,
  type EventId, type HarnessSelection, type LeaseId, type LifecycleEvent, type TurnId } from "@repo/platform-protocol";
import type { TurnAdmission } from "@repo/platform-protocol/conversation";
import { isDeviceChat } from "@repo/platform-protocol";
import type { LocalPersistence } from "@repo/event-store/local";
import { isUnboundReviewChild, localAdmissions } from "./LocalHarnessRestart.js";
import { readLocalTurnArtifactPublication } from "../local-turn-artifact-publication.js";
import { LocalWorkspaceWriterLeaseError, type LocalWorkspaceWriterLease, type LocalWorkspaceWriterLeaseOwner } from "../local-workspace-writer-lease.js";
import type { LocalWorkspaceExecutionBinding, LocalWorkspaceService } from "../local-workspace.js";

/** The exclusive SQLite writer admits local work. Its canonical admission is the
 * durable checkout owner; release is derived from canonical terminal + immutable
 * artifact evidence, never a second lease file or process-local success flag.
 */
export class LocalWorkspaceLease {
  private queue: Promise<void> = Promise.resolve();
  private readonly writers = new Map<TurnId, {
    root: LocalWorkspaceExecutionBinding;
    writer?: LocalWorkspaceWriterLease;
  }>();
  constructor(private readonly persistence: LocalPersistence, private readonly workspace: LocalWorkspaceService,
    private readonly hasExecutionOwner: (turnId: TurnId) => boolean,
    private readonly owner?: LocalWorkspaceWriterLeaseOwner) {}

  async acquireWriter(admission: TurnAdmission, grant: Awaited<ReturnType<LocalWorkspaceService["requireExecutionGrant"]>>) {
    const { run, turn, runAttemptId } = admission;
    if (!this.owner || this.writers.has(turn.id)) throw new Error("Local harness writer unavailable");
    const root = await this.workspace.bindForExecution(run.workspaceId);
    if (root.filesystemRoot !== grant.path || root.metadataIdentity !== grant.gitMetadataIdentity ||
        root.workspace.grantedAt !== grant.grant.grantedAt || root.workspace.workspaceId !== grant.grant.workspaceId) {
      await root.close();
      throw new Error("Local workspace changed before writer acquisition");
    }
    const attempt = { workspaceId: run.workspaceId, threadId: run.threadId, runId: run.id, turnId: turn.id, runAttemptId };
    this.writers.set(turn.id, { root });
    try {
      const writer = await this.owner.acquire({ binding: root, attempt });
      this.writers.set(turn.id, { root, writer });
      return { root, writer };
    } catch (error) {
      // Keep the original pin when acquisition may have exposed a physical resource.
      if (error instanceof LocalWorkspaceWriterLeaseError && await error.awaitAcquisitionQuiescence?.(attempt)) {
        await root.close();
        this.writers.delete(turn.id);
      }
      throw error;
    }
  }

  /** Called only after CORE and SQLite retire this opening. The physical owner
   * separately drains loans and tracked resources before releasing its fence. */
  async releaseWriter(admission: TurnAdmission): Promise<void> {
    const held = this.writers.get(admission.turn.id);
    if (!held) return;
    if (!held.writer || !await held.writer.release(async (turnId) => {
      if (turnId !== admission.turn.id || held.writer?.attempt.runAttemptId !== admission.runAttemptId) return false;
      await this.assertSettled(admission);
      return true;
    })) throw new Error("Local harness physical writer closure is unconfirmed");
    await held.root.close();
    this.writers.delete(admission.turn.id);
  }

  leaseId(admission: TurnAdmission): LeaseId {
    const key = `${admission.run.workspaceId}:${admission.runAttemptId}`;
    return LeaseIdSchema.parse(`lease_${createHash("sha256").update(key).digest("hex").slice(0, 32)}`);
  }
  admit(candidate: TurnAdmission): ReturnType<LocalPersistence["turnAdmissions"]["admit"]> {
    const operation = this.queue.then(async () => {
      await this.workspace.requireExecutionGrant(candidate.run.workspaceId);
      const priorRequest = await this.persistence.turnAdmissions.findByRequest(candidate.run.threadId, candidate.clientRequestId);
      if (priorRequest) return this.persistence.turnAdmissions.admit(candidate);
      for await (const prior of localAdmissions(this.persistence)) {
        if (prior.run.workspaceId !== candidate.run.workspaceId || prior.turn.id === candidate.turn.id) continue;
        if (prior.run.executionCapability !== "conversation") {
          // A retirement commit may have succeeded with an unknown return value.
          // Do not bypass the retained runtime owner merely because replay now
          // shows a cleared attachment. That owner still requires reconciliation.
          if (this.hasExecutionOwner(prior.turn.id)) throw new Error("Local checkout retains its active execution owner");
          await this.assertSettled(prior);
        }
      }
      return this.persistence.turnAdmissions.admit(candidate);
    });
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }
  async assertActive(input: { readonly selection: HarnessSelection; readonly leaseId: LeaseId; readonly filesystemRoot: string }): Promise<void> {
    const admission = await this.persistence.turnAdmissions.getByTurn(input.selection.turnId);
    if (!admission || admission.runAttemptId !== input.selection.runAttemptId || admission.run.id !== input.selection.runId ||
        admission.run.workspaceId !== input.selection.workspaceId || admission.run.userId !== input.selection.userId ||
        this.leaseId(admission) !== input.leaseId) throw new Error("Local checkout lease does not match canonical admission");
    const grant = await this.workspace.requireExecutionGrant(admission.run.workspaceId);
    if (grant.path !== input.filesystemRoot) throw new Error("Local checkout lease root is no longer granted");
    const held = this.writers.get(admission.turn.id);
    if (!held?.writer || held.writer.attempt.runAttemptId !== input.selection.runAttemptId ||
        held.root.filesystemRoot !== grant.path || held.root.metadataIdentity !== grant.gitMetadataIdentity ||
        held.root.workspace.grantedAt !== grant.grant.grantedAt)
      throw new Error("The admitted harness writer no longer owns this grant");
    await held.writer.assertCurrent();
    const history = await this.history(admission);
    if (history.some((event) => ["turn.completed", "turn.failed", "turn.interrupted"].includes(event.type))) {
      throw new Error("Local checkout lease belongs to a terminal turn");
    }
  }
  async assertSettled(admission: TurnAdmission): Promise<void> {
    // Native receipts use their own artifact store. A terminal event alone
    // does not establish closure of the original root or writer.
    if (admission.run.harnessSelection?.selection == null) {
      if (admission.run.executionCapability === "folder_read_only") {
        if (!await this.persistence.turnAdmissions.hasFolderClosure(admission.turn.id))
          throw new Error("Local folder execution still requires closure");
        return;
      }
      const { userId, workspaceId, threadId, id: runId } = admission.run;
      const store = this.persistence.turnArtifacts.forAttempt({
        userId, workspaceId, threadId, runId, turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
      });
      const saved = await store.getNativeResourceSettlement();
      const { terminal } = await readLocalTurnArtifactPublication(this.persistence.lifecycleEvents, admission);
      if (!saved || !terminal || saved.terminal.eventId !== terminal.eventId ||
          saved.terminal.sequence !== terminal.sequence || saved.terminal.status !== terminal.payload.outcome.status)
        throw new Error("Local Native execution still requires resource settlement");
      return;
    }
    if (isDeviceChat(admission.run.harnessSelection?.selection) || await isUnboundReviewChild(this.persistence, admission)) {
      // Device chats and unbound patch reviews record lifecycle events without checkout artifacts.
      const terminal = (await this.history(admission)).at(-1);
      if (!terminal || !["turn.completed", "turn.failed", "turn.interrupted"].includes(terminal.type))
        throw new Error("Read-only local turn is still active");
      return;
    }
    await this.assertArtifactsCommitted(admission);
    const binding = await this.persistence.harnessBindings.read({ userId: admission.run.userId,
      turnId: admission.turn.id, runAttemptId: admission.runAttemptId });
    const opening = binding && await this.persistence.harnessBindings.readOpening({
      userId: admission.run.userId, turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
    });
    if (binding?.attachment || (opening && opening.phase !== "retired" && opening.phase !== "cancelled_before_dispatch")) {
      throw new Error("Local checkout lease retains its external stream until canonical integrity retirement is verified");
    }
  }

  /** Canonical terminal/artifact precondition for the owner-driven release path.
   * Passing this check alone never retires an external stream or releases a lease.
   */
  async assertArtifactsCommitted(admission: TurnAdmission): Promise<EventId> {
    const history = await this.history(admission);
    const terminal = history.at(-1);
    if (!terminal || !["turn.completed", "turn.failed", "turn.interrupted"].includes(terminal.type)) {
      throw new Error("Local checkout is retained by an unsettled admitted attempt");
    }
    const events = await this.persistence.events.listAll();
    const artifacts = events.filter((event) => event.type === "artifact.created").filter((event) =>
      event.runId === admission.run.id && event.threadId === admission.run.threadId &&
      event.workspaceId === admission.run.workspaceId && event.payload.artifact.metadata.createdBy === admission.run.userId &&
      event.payload.artifact.payloadRef.backend === "local_blob" && event.payload.artifact.payloadRef.sha256 !== null &&
      event.payload.artifact.payloadRef.objectKey === `sha256:${event.payload.artifact.payloadRef.sha256}`);
    const hasStartEvidence = history.some((event) => event.type === "workspace.snapshot_captured") || artifacts.length > 0;
    const binding = await this.persistence.harnessBindings.read({ userId: admission.run.userId,
      turnId: admission.turn.id, runAttemptId: admission.runAttemptId });
    // A learned attachment invalidates the pre-start exemption even when start
    // evidence is missing. Missing evidence must retain, never release, ownership.
    if (!hasStartEvidence && !binding?.attachment && terminal.type !== "turn.completed") return terminal.eventId;
    const snapshot = artifacts.find((event) => event.payload.artifact.kind === "workspace_snapshot" &&
      event.payload.artifact.metadata.turnId === admission.turn.id && event.payload.artifact.metadata.phase === "snapshot:terminal");
    const diff = artifacts.find((event) => event.payload.artifact.kind === "diff" &&
      event.payload.artifact.metadata.turnId === admission.turn.id && event.payload.artifact.metadata.role === "turn_diff");
    if (!snapshot || !diff) throw new Error("Local checkout lease retains ownership until immutable artifact settlement");
    const snapshotReferenced = history.some((event) => {
      if (event.type !== "workspace.snapshot_captured") return false;
      const wrapper = JsonRecordSchema.safeParse(event.payload.snapshot);
      if (!wrapper.success) return false;
      const captured = TurnWorkspaceSnapshotSchema.safeParse(wrapper.data.snapshot);
      const artifact = ArtifactMetadataSchema.safeParse(wrapper.data.artifact);
      return captured.success && captured.data.turnId === admission.turn.id && captured.data.phase === "terminal" &&
        artifact.success && JSON.stringify(artifact.data) === JSON.stringify(snapshot.payload.artifact);
    });
    const diffReferenced = history.some((event) => {
      if (event.type !== "artifact.created") return false;
      const artifact = ArtifactMetadataSchema.safeParse(event.payload.artifact);
      return artifact.success && JSON.stringify(artifact.data) === JSON.stringify(diff.payload.artifact);
    });
    if (!snapshotReferenced || !diffReferenced) throw new Error("Local terminal artifacts have no matching canonical lifecycle references");
    return terminal.eventId;
  }
  async completed(admission: TurnAdmission): Promise<boolean> {
    await this.assertSettled(admission);
    return (await this.history(admission)).at(-1)?.type === "turn.completed";
  }
  private async history(admission: TurnAdmission): Promise<LifecycleEvent[]> {
    const history: LifecycleEvent[] = [];
    let afterSequence: number | null = null;
    for (let page = 0; page < 100; page += 1) {
      const replay = await this.persistence.lifecycleEvents.replay({ turnId: admission.turn.id, afterSequence, limit: 1000 });
      for (const event of replay.events) {
        if (event.threadId !== admission.run.threadId || event.runAttemptId !== admission.runAttemptId) throw new Error("Local lease replay identity mismatch");
        history.push(event);
      }
      if (replay.nextSequence === null || replay.nextSequence === afterSequence) return history;
      afterSequence = replay.nextSequence;
    }
    throw new Error("Local lease replay exceeds its explicit recovery bound");
  }
}
