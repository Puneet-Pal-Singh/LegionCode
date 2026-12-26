import { CreateWorktree, createManagedWorktree } from "./local-managed-worktree.js";
import { z } from "zod";
import { LocalWorkspaceGrantSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import type { MacHostBrokerClient } from "@legioncode/execution-engine/runtime/desktop/MacHostBrokerClient";
import { MacHostBrokerError } from "@legioncode/execution-engine/runtime/desktop/MacHostBrokerProtocol";
import type { LocalWorkspaceExecutionBinding, LocalWorkspaceService } from "./local-workspace.js";
import {
  LocalWorkspaceWriterLeaseError, type LocalManagedWorktreeOperationIdentity, type LocalManagedWorktreeWriterLease,
  type LocalWorkspaceWriterLeaseOwner,
} from "./local-workspace-writer-lease.js";

const decimal = z.string().regex(/^(0|[1-9][0-9]{0,19})$/u);
const grantedAt = LocalWorkspaceGrantSchema.shape.grantedAt;
const repositoryIdentity = LocalWorkspaceGrantSchema.shape.repositoryIdentity.unwrap();
export const LocalWorktreeSourceDescriptionSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  grantedAt,
  repositoryIdentity,
  root: z.object({ device: decimal, inode: decimal, birthtimeNs: decimal }).strict(),
  grantGeneration: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  brokerGeneration: z.string().regex(/^[0-9a-f]{64}$/u),
}).strict();

export const LocalWorktreeSourceRequestSchema = z.discriminatedUnion("mode", [
  CreateWorktree,
  z.object({ type: z.literal("worktree-source"), mode: z.literal("describe"), workspaceId: WorkspaceIdSchema, grantedAt }).strict(),
  z.object({
    type: z.literal("worktree-source"), mode: z.literal("observe"), joinNonce: z.string().regex(/^[0-9a-f]{64}$/u),
    brokerGeneration: LocalWorktreeSourceDescriptionSchema.shape.brokerGeneration,
    fields: z.object({
      operationId: z.string().regex(/^[0-9a-f]{32}$/u), actorUid: decimal, workspaceId: WorkspaceIdSchema, grantedAt,
      repositoryIdentity, grantGeneration: decimal, sourceDevice: decimal, sourceInode: decimal, sourceBirthtimeNs: decimal,
      baseCommitSha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
      parentDevice: decimal, parentInode: decimal, parentBirthtimeNs: decimal,
    }).strict(),
  }).strict(),
]);

export const LocalWorktreeSourceReplySchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("created") }).strict(),
  z.object({ status: z.literal("described"), source: LocalWorktreeSourceDescriptionSchema }).strict(),
  z.object({ status: z.literal("observed") }).strict(),
  z.object({ status: z.literal("unavailable"), outcomeUnknown: z.boolean() }).strict(),
]);
export const LocalWorktreeSourceBoundSchema = z.object({ status: z.literal("sourceBound") }).strict();
export type LocalWorktreeSourceRequest = z.infer<typeof LocalWorktreeSourceRequestSchema>;
export type LocalWorktreeSourceReply = z.infer<typeof LocalWorktreeSourceReplySchema>;

/** The supervised utility retains the canonical grant-root descriptor. No
 * renderer paths or raw descriptors enter its private Main port. */
export class LocalWorktreeSourceObservation {
  private readonly pending = new Set<Promise<LocalWorktreeSourceReply>>();
  private readonly retained = new Set<LocalWorkspaceExecutionBinding>();
  private stopping = false;

  constructor(private readonly workspaces: Pick<LocalWorkspaceService, "bindForExecution">,
    private readonly broker: Pick<MacHostBrokerClient, "generation" | "observeWorktreePair"> | undefined,
    private readonly leases: Pick<LocalWorkspaceWriterLeaseOwner, "acquireManagedWorktreeOperation">) {}

  request(request: LocalWorktreeSourceRequest, signal: AbortSignal, onSourceBound: () => void): Promise<LocalWorktreeSourceReply> {
    if (this.stopping || this.pending.size || this.retained.size || signal.aborted)
      return Promise.resolve({ status: "unavailable", outcomeUnknown: false });
    const original = Promise.resolve().then(() => this.observe(request, signal, onSourceBound));
    this.pending.add(original);
    const settled = () => this.pending.delete(original);
    void original.then(settled, settled);
    return original;
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled([...this.pending]);
    if (this.retained.size) throw new Error("Local worktree source closure is unconfirmed");
  }

  private async observe(request: LocalWorktreeSourceRequest, signal: AbortSignal,
    onSourceBound: () => void): Promise<LocalWorktreeSourceReply> {
    const sourceInput = request.mode === "observe" ? request.fields : request;
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (this.stopping) throw new Error("Local worktree source is unavailable");
      binding?.assertCurrent();
    };
    let binding: LocalWorkspaceExecutionBinding | undefined;
    let closed = true;
    let result: LocalWorktreeSourceReply = { status: "unavailable", outcomeUnknown: false };
    try {
      assertCurrent();
      binding = await this.workspaces.bindForExecution(sourceInput.workspaceId);
      assertCurrent();
      const root = await binding.rootDirectory.stat({ bigint: true });
      const workspace = binding.workspace;
      assertCurrent();
      if (!root.isDirectory() || root.uid !== BigInt(process.geteuid?.() ?? 0) ||
          workspace.workspaceId !== sourceInput.workspaceId || workspace.grantedAt !== sourceInput.grantedAt ||
          !workspace.repositoryIdentity || workspace.readiness !== "ready" || !workspace.capabilities.includes("git"))
        throw new Error("The original Local Git grant changed");
      if (request.mode === "create") {
        closed = false;
        const created = await createManagedWorktree(binding, request, this.leases, signal, assertCurrent);
        closed = !created.uncertain;
        result = created.success ? { status: "created" } : { status: "unavailable", outcomeUnknown: created.uncertain };
      } else {
        if (!this.broker) throw new Error("Worktree broker unavailable");
        const source = LocalWorktreeSourceDescriptionSchema.parse({
          workspaceId: workspace.workspaceId, grantedAt: workspace.grantedAt,
          repositoryIdentity: workspace.repositoryIdentity, grantGeneration: binding.generation,
          brokerGeneration: this.broker.generation,
          root: { device: root.dev.toString(), inode: root.ino.toString(), birthtimeNs: root.birthtimeNs.toString() },
        });
        if (request.mode === "describe") result = { status: "described", source };
        else {
          const { fields } = request;
          if (request.brokerGeneration !== source.brokerGeneration || fields.repositoryIdentity !== source.repositoryIdentity ||
              fields.grantGeneration !== String(source.grantGeneration) || fields.sourceDevice !== source.root.device ||
              fields.sourceInode !== source.root.inode || fields.sourceBirthtimeNs !== source.root.birthtimeNs ||
              fields.actorUid !== root.uid.toString()) throw new Error("The original Local worktree source changed");
          assertCurrent();
          closed = false;
          result = await this.observeWriters(binding, request, signal, assertCurrent, onSourceBound);
          closed = result.status !== "unavailable" || !result.outcomeUnknown;
        }
      }
    } catch (error) {
      if (error instanceof MacHostBrokerError && !error.outcomeUnknown) closed = true;
      result = { status: "unavailable", outcomeUnknown: !closed };
    }
    if (binding) {
      if (closed) {
        try { await binding.close(); }
        catch { closed = false; }
      }
      if (!closed) {
        this.retained.add(binding);
        return { status: "unavailable", outcomeUnknown: true };
      }
    }
    return result;
  }

  private async observeWriters(binding: LocalWorkspaceExecutionBinding,
    request: Extract<LocalWorktreeSourceRequest, { mode: "observe" }>, signal: AbortSignal,
    assertCurrent: () => void, onSourceBound: () => void): Promise<LocalWorktreeSourceReply> {
    const { fields, joinNonce } = request;
    const operation: LocalManagedWorktreeOperationIdentity = Object.freeze({
      workspaceId: fields.workspaceId, operationId: fields.operationId, repositoryIdentity: fields.repositoryIdentity,
      grantedAt: fields.grantedAt, grantGeneration: binding.generation, baseCommitSha: fields.baseCommitSha,
    });
    let lease: LocalManagedWorktreeWriterLease;
    try {
      lease = await this.leases.acquireManagedWorktreeOperation({ binding, operation });
    } catch (error) {
      const known = error instanceof LocalWorkspaceWriterLeaseError &&
        await error.awaitManagedWorktreeAcquisitionQuiescence?.(operation).catch(() => false);
      return { status: "unavailable", outcomeUnknown: known !== true };
    }
    let result: LocalWorktreeSourceReply = { status: "unavailable", outcomeUnknown: false };
    try {
      const paired = await lease.withCommonGitWriterFence<LocalWorktreeSourceReply>(async (fence, authority) => {
        let resourcesClosed = true;
        try {
          assertCurrent();
          const layout = await authority.readMetadataLayout({ signal, purpose: "mutation" });
          if (layout.identity !== binding.metadataIdentity) throw new Error("The original Local Git metadata changed");
          await fence.assertCurrent();
          assertCurrent();
          onSourceBound();
          assertCurrent();
          fence.assertActiveAdmission();
          resourcesClosed = false;
          if (!this.broker) throw new Error("Worktree broker unavailable");
          await this.broker.observeWorktreePair({
            side: "source", directory: authority.rootDirectory, joinNonce, fields,
            writers: {
              workspaceFence: authority.writerLease, namespaceDirectory: authority.namespaceDirectory,
              commonDirectoryFd: fence.directoryFd, commonFenceFd: fence.writerLeaseFd, metadataLayout: layout,
            },
          });
          resourcesClosed = true;
          assertCurrent();
          return { result: { status: "observed" }, resourcesClosed: true };
        } catch (error) {
          if (error instanceof MacHostBrokerError && !error.outcomeUnknown) resourcesClosed = true;
          return { result: { status: "unavailable", outcomeUnknown: !resourcesClosed }, resourcesClosed };
        }
      });
      result = paired.cleanupStatus === "closed" ? paired.result : { status: "unavailable", outcomeUnknown: true };
    } catch {
      // The common-fence owner makes uncertain acquisition or closure sticky
      // before rejecting. Root release below observes that same original state.
    }
    if (!await lease.release(async (owner) => owner === lease.operation))
      return { status: "unavailable", outcomeUnknown: true };
    return result;
  }
}
