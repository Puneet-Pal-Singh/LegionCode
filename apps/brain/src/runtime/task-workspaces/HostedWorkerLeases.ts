import { z } from "zod";
import type { HostedWorkerAssignment, RuntimeExecutionService } from "@legioncode/execution-engine/runtime";
import { MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS, DelegationIdSchema, RunAttemptIdSchema, type TaskCheckout } from "@repo/platform-protocol";
import { ExecutionService } from "../../services/ExecutionService";
import { canonicalTaskCheckoutRoot, resolveSecureCloudAuthority } from "../../services/secure-execution/SecureExecutionSessionClient";
import type { Env } from "../../types/ai";
import type { ExecuteRunPayload } from "../parsing/ExecuteRunPayloadSchema";
import type { NativePreparationCleanupReceipt } from "../RetainedNativeAttempt";
import { WorkspaceBootstrapService } from "../services/WorkspaceBootstrapService";
import type { CloudCheckoutPin } from "./CloudCheckout";
import { hostedWorkerCapabilities, hostedWorkerExecutor, WorkerCheckoutAuthority } from "./HostedWorkerExecutor";
import { nativeCheckoutBootstrapIntent } from "./NativeCheckoutBootstrap";
import type { TaskCheckoutExecutionOrchestrator } from "./TaskCheckoutExecutionOrchestrator";
import type { IssuedTaskCheckout, TaskCheckoutIssuer } from "./TaskCheckoutIssuer";

export interface HostedWorkerLease {
  readonly executor: RuntimeExecutionService;
  bindAssignment(assignment: HostedWorkerAssignment): void;
  readonly capabilities: ReturnType<typeof hostedWorkerCapabilities>;
  close(): Promise<void>;
}

// The physical attempt is a one-shot checkout key, never a provider admission
// or lifecycle identity. Replaying a spawn hits the same durable reservation.
export async function workerCheckoutAttempt(parent: TaskCheckout, delegationId: string) {
  const input = JSON.stringify(["worker", parent.workspaceId, parent.runAttemptId,
    parent.checkoutId, DelegationIdSchema.parse(delegationId)]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return RunAttemptIdSchema.parse("attempt_worker_" +
    Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join(""));
}

function sameCheckout(current: TaskCheckout, issued: TaskCheckout) {
  return current.status === "active" && current.checkoutId === issued.checkoutId &&
    current.workspaceId === issued.workspaceId && current.threadId === issued.threadId && current.turnId === issued.turnId &&
    current.gitDir === issued.gitDir && current.indexFile === issued.indexFile &&
    current.runAttemptId === issued.runAttemptId && current.snapshotId === issued.snapshotId &&
    current.startTreeId === issued.startTreeId && current.filesystemRoot === issued.filesystemRoot &&
    current.secureSessionId === issued.secureSessionId && current.workingBranch === issued.workingBranch;
}

function matches(current: TaskCheckout, issued: TaskCheckout) {
  return sameCheckout(current, issued) && current.leaseId === issued.leaseId &&
    current.generation === issued.generation && current.sandboxId === issued.sandboxId;
}

/** One instance per admitted parent. Retain opening promises through shutdown,
 * including a late secure acquire after Stop. */
export class HostedWorkerLeases {
  // Each direct worker may open its own terminal children. Keep
  // completed and failed opens in the attempt limit through final drain.
  private static readonly maxCheckouts = MAX_DIRECT_WORKERS * (1 + MAX_NESTED_WORKERS);
  private readonly opening = new Map<string, Promise<HostedWorkerLease | undefined>>();
  // Retain physical identities through drain, even after a sibling closes.
  private readonly reserved = new Set<string>();
  private readonly authorities = new Map<string, WorkerCheckoutAuthority>();
  private readonly shutdown = new AbortController();
  private draining?: Promise<void>;

  constructor(
    private readonly env: Env,
    private readonly payload: ExecuteRunPayload,
    private readonly parent: IssuedTaskCheckout,
    private readonly issuer: TaskCheckoutIssuer,
    private readonly orchestrator: TaskCheckoutExecutionOrchestrator,
    private readonly attemptSignal: AbortSignal,
    private readonly selection: CloudCheckoutPin,
    private readonly authority: "signed" | "workspace",
    private readonly permissionsCurrent: () => boolean,
  ) {}

  get capabilities() {
    return hostedWorkerCapabilities(this.payload.input.mode === "build" && this.payload.input.agentType === "coding");
  }

  readonly openWorker = async (id: string, signal: AbortSignal): Promise<HostedWorkerLease> => {
    const delegation = DelegationIdSchema.parse(id);
    const lifetime = AbortSignal.any([this.attemptSignal, this.shutdown.signal, signal]);
    lifetime.throwIfAborted();
    if (this.opening.has(delegation) || this.opening.size >= HostedWorkerLeases.maxCheckouts)
      throw new Error("WORKER_CHECKOUT_UNAVAILABLE");
    const ownership = { uncertain: false };
    const original = this.provision(delegation, lifetime, ownership);
    const retained = original.catch(error => {
      // A failed spawn remains visible to its caller. Only outstanding
      // custody or an unknown release should block parent settlement.
      if (!ownership.uncertain) return undefined;
      throw error;
    });
    this.opening.set(delegation, retained);
    // Retain the result for drain even if it rejects before parent shutdown.
    void retained.catch(() => undefined);
    return await original;
  };

  private boundCheckout(id: string) {
    const authority = this.authorities.get(DelegationIdSchema.parse(id));
    if (!authority) throw new Error("WORKER_CHECKOUT_UNAVAILABLE");
    return authority;
  }

  assertWorkerLease(id: string, generation: number, checkoutId = id) {
    return this.boundCheckout(checkoutId).assertAssignment(id, generation);
  }

  assertReportLease(id: string, generation: number) {
    return this.boundCheckout(id).assertReportLease(generation);
  }

  drain(): Promise<void> {
    this.shutdown.abort();
    return this.draining ??= this.finish();
  }

  private async finish() {
    const results = await Promise.allSettled([...this.opening.values()].map(async pending => {
      const lease = await pending;
      await lease?.close();
    }));
    if (results.some(result => result.status === "rejected"))
      throw new Error("WORKER_CHECKOUT_DRAIN_UNCONFIRMED");
  }

  private async provision(delegation: string, signal: AbortSignal, ownership: { uncertain: boolean }): Promise<HostedWorkerLease> {
    const expired = new AbortController();
    const lifetime = AbortSignal.any([signal, expired.signal]);
    const { payload, parent, orchestrator } = this;
    const { userId, sessionId, runId, correlationId } = payload;
    const signed = this.authority === "signed";
    // Workspace recovery can rotate the lease once without changing the
    // authorized checkout. A signed parent must retain its original lease.
    const source = signed ? parent.checkout :
      await orchestrator.resolveActiveCheckout(parent.workspaceScope, correlationId);
    if (!signed && !matches(source, parent.checkout) &&
        !(sameCheckout(source, parent.checkout) && source.generation === parent.checkout.generation + 1 &&
          source.leaseId !== parent.checkout.leaseId && source.sandboxId !== parent.checkout.sandboxId))
      throw new Error("WORKER_PARENT_MISMATCH");
    const check = () => lifetime.throwIfAborted();
    if (!userId || source.status !== "active" || parent.workspaceScope.runId !== runId)
      throw new Error("WORKER_PARENT_UNAVAILABLE");
    const runAttemptId = await workerCheckoutAttempt(source, delegation);
    check();
    const original = await parent.executionSession.acquire();
    const leaseExpiry = "expiresAt" in original.lease ? original.lease.expiresAt : undefined;
    if (signed !== Boolean(original.nativeSandboxBinding) || signed !== Boolean(original.lease.executionDomainDigest) ||
        original.sessionId !== source.secureSessionId || original.lease.leaseId !== source.leaseId ||
        original.lease.sandboxId !== source.sandboxId || original.lease.generation !== source.generation ||
        typeof leaseExpiry !== "number" || !Number.isFinite(leaseExpiry) || !Number.isFinite(original.expiresAt) ||
        leaseExpiry <= Date.now() || original.expiresAt <= Date.now()) throw new Error("WORKER_PARENT_UNAVAILABLE");
    check();
    const assertCanStart = () => {
      check();
      if (!this.permissionsCurrent()) throw new Error("WORKER_PERMISSIONS_CHANGED");
      if (leaseExpiry <= Date.now() || original.expiresAt <= Date.now())
        throw new Error("WORKER_PARENT_UNAVAILABLE");
    };
    const parentObject = original.nativeSandboxBinding?.sandboxObjectId;
    let intent: ReturnType<typeof nativeCheckoutBootstrapIntent> | undefined;
    ownership.uncertain = true;
    const admission = {
      selection: this.selection,
      workerRetired: () => { ownership.uncertain = false; },
      failureCleanup: (receipt: NativePreparationCleanupReceipt) => {
        if (receipt.kind === "no_exposure") ownership.uncertain = false;
      },
      beforeNewCheckout: async () => {
        check();
        if (await resolveSecureCloudAuthority(this.env) !== this.authority)
          throw new Error("WORKER_CHECKOUT_AUTHORITY_CHANGED");
        assertCanStart();
        return assertCanStart;
      },
    };
    const issued = await this.issuer.issueWorker(payload, source, runAttemptId, !signed
      ? { ...admission, authority: "workspace" }
      : {
          ...admission, authority: "signed",
          beforeSessionAcquire: async ({ snapshot, checkoutId, workspaceScope }) => {
            check();
            if (snapshot.authorizedCommitId !== parent.authorizedCommitId || snapshot.snapshotId !== source.snapshotId ||
                workspaceScope.runAttemptId !== runAttemptId || workspaceScope.root === source.filesystemRoot)
              throw new Error("WORKER_BASE_MISMATCH");
            intent = nativeCheckoutBootstrapIntent(snapshot, checkoutId, workspaceScope.root, this.selection.snapshot);
            // TaskCheckoutIssuer validates and freezes the binding before acquisition.
            return { version: 1, domain: "legioncode_native", scope: {
              userId, brainSessionId: sessionId, runId, workspaceId: source.workspaceId,
              threadId: source.threadId, turnId: source.turnId, runAttemptId,
            } };
          },
        });
    const { checkout, executionSession, workspaceScope } = issued;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ready = false;
    let active = false;
    let service: ExecutionService | undefined;
    const stop = new AbortController();
    let closing: Promise<void> | undefined;
    const retire = async () => {
      clearTimeout(timer);
      lifetime.removeEventListener("abort", onAbort);
      stop.abort();
      const release = async () => {
        let drain;
        try {
          drain = service ? await service.drainWorker(source.turnId, 120_000) : "settled";
        } finally {
          await executionSession.release();
        }
        // A signed cancellation always needs native closure. Workspace Stop
        // can instead prove destruction after both original transports drain.
        if (drain === "unknown" || (drain === "cancelled" && (signed || !executionSession.workerRetirementConfirmed)))
          throw new Error("WORKER_EXECUTION_UNSETTLED");
      };
      const [retirement] = await Promise.allSettled([release()]);
      // The settlement transition requires an active row. After confirmed
      // retirement an idempotent claim covers both a lost activation reply
      // and a rolled-back activation. It never reopens the physical lease.
      if (!active) {
        const recovered = retirement.status === "fulfilled"
          ? await orchestrator.claimForExecution(workspaceScope, correlationId)
          : await orchestrator.resolveActiveCheckout(workspaceScope, correlationId);
        if (!matches(recovered, checkout)) throw new Error("WORKER_CLAIM_UNCONFIRMED");
      }
      const failureCode = retirement.status === "rejected" ? "WORKER_CLEANUP_UNKNOWN" :
        !active ? "WORKER_CLAIM_UNCONFIRMED" : lifetime.aborted ? "WORKER_INTERRUPTED" : "WORKER_BOOTSTRAP_FAILED";
      await orchestrator.settleExecution(checkout.checkoutId,
        retirement.status === "fulfilled" && ready && !lifetime.aborted
          ? { status: "settled" } : { status: "failed", failureCode });
      if (retirement.status === "rejected") throw retirement.reason;
    };
    const close = () => closing ??= retire();
    // The parent drain observes this same promise, including any failure.
    const onAbort = () => { void close().catch(() => undefined); };
    try {
      const claimed = await orchestrator.claimForExecution(workspaceScope, correlationId);
      if (!matches(claimed, checkout)) throw new Error("WORKER_CLAIM_MISMATCH");
      active = true;
      assertCanStart();
      if (!issued.fresh || issued.restoreWorkspaceProgress || checkout.checkoutId === source.checkoutId ||
          checkout.filesystemRoot !== canonicalTaskCheckoutRoot(checkout.checkoutId) ||
          checkout.gitDir !== checkout.filesystemRoot + "/.git" || checkout.indexFile !== checkout.gitDir + "/index" ||
          checkout.workingBranch !== "task/" + checkout.checkoutId ||
          issued.authorizedCommitId !== parent.authorizedCommitId || checkout.snapshotId !== source.snapshotId ||
          checkout.startTreeId !== source.startTreeId || checkout.runAttemptId !== runAttemptId ||
          workspaceScope.root !== checkout.filesystemRoot || workspaceScope.runAttemptId !== runAttemptId ||
          checkout.workspaceId !== source.workspaceId || checkout.threadId !== source.threadId || checkout.turnId !== source.turnId ||
          workspaceScope.root === source.filesystemRoot || checkout.workingBranch === source.workingBranch)
        throw new Error("WORKER_BASE_MISMATCH");
      const handle = signed
        ? intent && await executionSession.verifyNativeCheckoutBuildBase?.(intent)
        : await executionSession.acquire();
      if (!handle || !("expiresAt" in handle.lease) || typeof handle.lease.expiresAt !== "number" ||
          handle.lease.expiresAt <= Date.now() || (signed
          ? !handle.nativeSandboxBinding || handle.nativeSandboxBinding.sandboxObjectId === parentObject ||
            !handle.lease.executionDomainDigest || handle.lease.executionDomainDigest === original.lease.executionDomainDigest
          : handle.nativeSandboxBinding || handle.lease.executionDomainDigest) ||
          handle.sessionId !== checkout.secureSessionId || handle.sessionId === source.secureSessionId ||
          handle.lease.leaseId !== checkout.leaseId || handle.lease.leaseId === source.leaseId ||
          handle.lease.sandboxId !== checkout.sandboxId || handle.lease.sandboxId === source.sandboxId ||
          handle.lease.generation !== checkout.generation || handle.expiresAt <= Date.now() || leaseExpiry <= Date.now() ||
          !matches(await orchestrator.resolveActiveCheckout(parent.workspaceScope, correlationId), source))
        throw new Error("WORKER_ORIGINAL_MISMATCH");
      check();
      const identities = [
        "checkout:" + checkout.checkoutId, "session:" + handle.sessionId,
        "lease:" + handle.lease.leaseId, "sandbox:" + handle.lease.sandboxId,
        ...(handle.nativeSandboxBinding ? ["object:" + handle.nativeSandboxBinding.sandboxObjectId] : []),
      ];
      if (identities.some(key => this.reserved.has(key))) throw new Error("WORKER_CHECKOUT_REUSED");
      for (const key of identities) this.reserved.add(key);
      // Bound even an uncollected worker to the earliest original grant.
      // Timers can run late, so check both durable bindings at dispatch too.
      const deadline = Math.min(original.expiresAt, leaseExpiry, handle.expiresAt, handle.lease.expiresAt);
      if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new Error("WORKER_LEASE_EXPIRED");
      timer = setTimeout(() => expired.abort(), Math.min(deadline - Date.now(), 2_147_483_647));
      const assertLease = async () => {
        stop.signal.throwIfAborted();
        check();
        try {
          const [owner, worker] = await Promise.all([
            orchestrator.resolveActiveCheckout(parent.workspaceScope, correlationId),
            orchestrator.resolveActiveCheckout(workspaceScope, correlationId),
          ]);
          if (!matches(owner, source) || !matches(worker, checkout) || deadline <= Date.now())
            throw new Error("WORKER_LEASE_MISMATCH");
        } catch (error) {
          expired.abort();
          throw error;
        }
        check();
        stop.signal.throwIfAborted();
      };
      assertCanStart();
      // Keep the live permission revision and both original deadlines at
      // the final fetch boundary, including workspace bootstrap operations.
      service = new ExecutionService(this.env, sessionId, runId, signed ? undefined : userId,
        workspaceScope, executionSession, undefined, () => {
          stop.signal.throwIfAborted();
          assertCanStart();
          if (deadline <= Date.now()) throw new Error("WORKER_LEASE_EXPIRED");
        });
      if (!signed) {
        // Materialize only the parent's authorized repository revision. Do not
        // copy the live worktree, login, environment secrets or setup scripts.
        const repositoryContext = payload.input.repositoryContext;
        if (!repositoryContext?.owner || !repositoryContext.repo) throw new Error("WORKER_REPOSITORY_REQUIRED");
        const bootstrapper = WorkspaceBootstrapService.fromEnv(this.env, sessionId, runId, userId,
          workspaceScope, service, { authorizedCommitId: parent.authorizedCommitId, workingBranch: checkout.workingBranch }, lifetime);
        const result = await bootstrapper.bootstrap({ runId, repositoryContext, mode: "read_only" });
        if (result.status !== "ready" || !result.clonedDuringBootstrap)
          throw new Error("WORKER_CHECKOUT_UNAVAILABLE");
        // A clone receipt alone does not establish which commit is checked out.
        await assertLease();
        const status = await service.execute("git", "git_status", {}, { scope: workspaceScope, signal: lifetime });
        if (!status.success || !status.output) throw new Error("WORKER_BASE_UNCONFIRMED");
        let state: unknown;
        try { state = JSON.parse(status.output); }
        catch { throw new Error("WORKER_BASE_UNCONFIRMED"); }
        if (!z.object({
          gitAvailable: z.literal(true), branch: z.literal(checkout.workingBranch),
          headSha: z.literal(parent.authorizedCommitId), files: z.array(z.unknown()).length(0),
          hasStaged: z.literal(false), hasUnstaged: z.literal(false),
        }).safeParse(state).success) throw new Error("WORKER_BASE_MISMATCH");
      }
      await assertLease();
      const capabilities = this.capabilities;
      const authority = new WorkerCheckoutAuthority(delegation, capabilities.edit,
        AbortSignal.any([lifetime, stop.signal]), assertLease, this.authorities);
      this.authorities.set(delegation, authority);
      const executor = hostedWorkerExecutor(service, parent.workspaceScope, workspaceScope,
        authority, this.permissionsCurrent);
      assertCanStart();
      ready = true;
      lifetime.addEventListener("abort", onAbort, { once: true });
      return Object.freeze({ executor, capabilities, close,
        bindAssignment: (assignment: HostedWorkerAssignment) => {
          if (!this.permissionsCurrent()) throw new Error("WORKER_PERMISSIONS_CHANGED");
          const generation = authority.bind(assignment);
          // Only direct workers can resume. A terminal child's checkout has
          // no further use once its generation ends, including on owner Stop.
          // Keep the same close promise in the attempt drain for lost replies.
          if (assignment.parent) generation.addEventListener("abort", () => {
            if (!stop.signal.aborted) onAbort();
          }, { once: true });
        },
      });
    } catch (error) {
      await close();
      ownership.uncertain = false;
      throw error;
    }
  }
}
