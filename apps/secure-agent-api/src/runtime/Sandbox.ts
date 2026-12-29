import { failedWorkspaceRunnerArgs } from "@repo/git-service/executor";
import { FailedWorkspaceCaptureSchema } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { lookupHostedReceipt, reviewedCommit } from "../core/ReviewedCommit";
import { SandboxGitCommandExecutor } from "../plugins/git/SandboxGitCommandExecutor";
import { HostedReceiptLookupSchema, ReviewedGitRequestSchema } from "@repo/shared-types";
import { SavedBuildIntentSchema, savedBuildRequestId, savedPlanLeaseId } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { OriginalSearchSchema, type OriginalSearch } from "../schemas/filesystem";
import { type PreparedEnvironment, SavedBuildAccessSchema, type SavedBuildAccess, SavedBuildRequestSchema, validateSavedBuild, type SavedBuildRequest } from "../schemas/http-api";
import { createSandboxId, MAX_SANDBOX_LEASE_TTL_MS, sameWorkspaceScope } from "../ports/SandboxExecutionLease";
import { restoreWorkspaceBuild } from "../plugins/git/WorkspaceRestore";
import type { OriginalRestore } from "../schemas/original-restore";
import { prepareSavedBuild } from "../plugins/git/SavedPlan";
import { RestoreCommandSchema, RestoreIndexId, restoreIndex, type RestoreCommand } from "../schemas/original-restore";
import { parseGitIndexTransactionResult } from "@repo/git-service/executor";
import { CloudFileRequest, CloudFileResult, type CloudFiles } from "../ports/CloudFiles";
import { developmentWorkspace, runCheck, stageCheck } from "./WorkspaceCheck";
import type { Outbound } from "./EnvironmentOutbound";
import { type RuntimeAccess, archivePrefix } from "@repo/worker-protocol/private/cloud-filesystem";
import { DirectoryBackup, Files, type DirectoryBackupRecord } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { Env } from "../index";
import type { Sandbox as SandboxPort } from "../ports/Sandbox";
import type { ToolboxCommandExecutionOptions } from "../toolbox/contracts/ToolboxSession";

export const BuildReviewBindingSchema = z.object({
  intent: SavedBuildIntentSchema,
  access: SavedBuildAccessSchema,
  owner: z.string().min(1),
}).strict();
export type BuildReviewBinding = z.infer<typeof BuildReviewBindingSchema>;

const WORKSPACE_IDLE_MS = 10 * 60_000;
const DRAFT_IDLE_MS = 5 * 60_000;
const physicalGeneration = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Rejection requires exclusive durable ownership, even after physical cleanup.
const buildOwner = z.object({
  build: z.object({
    requestId: z.string().regex(/^[a-f0-9]{64}$/),
    sealed: z.literal(true).optional(),
    access: SavedBuildAccessSchema.optional(),
  }).strict(),
  leaseId: z.string().regex(physicalGeneration),
  root: z.string().regex(/^\/home\/sandbox\/checkouts\/checkout_[a-f0-9]{48}$/),
  expiresAt: z.number().int().positive().safe(),
  phase: z.enum(["issued", "starting", "ready", "published", "quarantined", "closed"]),
  generation: z.string().regex(physicalGeneration).optional(),
}).strict().refine(({ build, phase, generation, root, expiresAt }) =>
  (build.access ? (phase === "published" || phase === "closed") && build.sealed &&
    build.access.receipt.requestId === build.requestId && build.access.receipt.reservationId === generation &&
    build.access.root === root && build.access.receipt.expiresAt === expiresAt : phase !== "published") &&
  (phase !== "issued" || !generation) && (phase !== "ready" || !!generation) &&
  (!build.sealed || (!!generation && phase !== "starting")));

function checkDeadline(deadline: number) {
  const remaining = deadline - Date.now();
  if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 120_000) throw new Error("Check expired");
  return AbortSignal.timeout(remaining);
}

interface Reservation {
  generation: string;
  idleMs: number;
  /** A capacity slot alone is not proof of a finished workspace boot. */
  starting?: true;
}

interface OriginalOperation {
  taskId: string;
  sequence: number;
  commands: number;
  restoreState?: "pending" | "revoked" | "started";
  scratch?: { id: string; directory: string; index: string; file: string };
  outcome?: "success" | "failure";
}

export interface PlanAccess {
  accessId: string;
  leaseId: string;
  generation: string;
}

interface OriginalCheckout {
  build?: z.infer<typeof buildOwner>["build"];
  plan?: { requestId: string; preparation: "verify" | "apply"; accessId?: string };
  leaseId: string;
  root: string;
  expiresAt: number;
  phase: "issued" | "starting" | "ready" | "published" | "quarantined" | "closed";
  generation?: string;
}

export class Sandbox extends DurableObject<Env> implements SandboxPort {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Restore the idle timer only after startup. Retrying a failed timer here
    // would block liveness checks and cleanup on every reload.
    const reservation = this.reservation;
    const owner = this.#original;
    // A new actor cannot inherit an unfinished mutation producer.
    if (owner?.build && !owner.build.sealed && owner.phase !== "closed")
      ctx.storage.kv.put("checkout:original", { ...owner, phase: "quarantined" });
    if (!owner?.plan && !owner?.build && this.container.running && reservation && reservation.starting === undefined) {
      void ctx.blockConcurrencyWhile(() =>
        this.container.setInactivityTimeout(reservation.idleMs),
      );
    }
  }

  private get container(): Container {
    if (!this.ctx.container)
      throw new Error("Sandbox container is not configured");
    return this.ctx.container;
  }

  // Independent physical backstop if the session owner loses cleanup delivery.
  async alarm(): Promise<void> {
    const owner = this.#original;
    if (!owner) return;
    if (owner.expiresAt > Date.now()) return this.ctx.storage.setAlarm(owner.expiresAt);
    try {
      await this.terminateOriginal(owner.leaseId, owner.generation);
    } catch (error) {
      if (owner.build) await this.ctx.storage.setAlarm(Date.now() + 60_000);
      throw error;
    }
  }

  private get reservation(): Reservation | undefined {
    return this.ctx.storage.kv.get<Reservation>("sandbox:reservation");
  }

  #assertBootSettled() {
    if (this.reservation?.starting !== undefined)
      throw new Error("Workspace startup unconfirmed. Cleanup required.");
  }

  private get readyContainer(): Container {
    if (this.#inspectingRestore || this.#workspaceRestore?.state === "pending") throw new Error("Workspace restore unconfirmed");
    return this.#runningContainer;
  }

  get #runningContainer(): Container {
    this.#assertBootSettled();
    const container = this.container;
    if (this.originalOnly) {
      const owner = this.#original;
      if ((owner?.phase !== "ready" && owner?.phase !== "published") || owner.expiresAt <= Date.now() ||
          !owner.generation || owner.generation !== this.reservation?.generation)
        throw new Error("Original checkout unavailable");
    }
    if (!container.running || !this.reservation)
      throw new Error("Container is not running.");
    return container;
  }

  async #release(): Promise<void> {
    const reservation = this.reservation;
    const owner = this.#original;
    if (owner?.build && owner.generation) {
      const generation = owner.generation;
      if (owner.phase !== "closed" || this.container.running ||
          (reservation && reservation.generation !== generation))
        throw new Error("Build capacity cleanup unavailable");
      const release = async () => this.capacity.releaseBuild(this.ctx.id.toString(), generation);
      // Reconcile a lost acknowledgement with a fresh stub and the same fence.
      // On continued uncertainty keep both the durable intent and cleanup alarm.
      const receipt = await release().catch(release);
      if (receipt !== generation || this.reservation?.generation !== reservation?.generation)
        throw new Error("Build capacity release unconfirmed");
    } else {
      if (!reservation) return;
      await this.capacity.release(this.ctx.id.toString(), reservation.generation);
    }
    this.ctx.storage.kv.delete("sandbox:reservation");
  }

  private get capacity() {
    return this.env.SANDBOX_CAPACITY.getByName("instances");
  }

  /** Observe the running workspace with its expected bootstrap network policy. Never start or repair it. */
  observeBuildReservation(sandboxId: string, prepared?: PreparedEnvironment): string {
    const generation = this.reservation?.generation;
    if (this.originalOnly || !/^sb-[a-f0-9]{60}$/.test(sandboxId) ||
        this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString() ||
        this.ctx.storage.kv.get("checkout:ordinary") !== true ||
        this.ctx.storage.kv.get("network:mode") !== (prepared?.network ?? undefined) ||
        typeof generation !== "string" ||
        !physicalGeneration.test(generation) ||
        !this.readyContainer.running)
      throw new Error("Build reservation unavailable");
    return generation;
  }

  #workspaceUsers = 0;
  #inspectingRestore = false;

  get #workspaceRestore() {
    return this.ctx.storage.kv.get<{ binding: string; state: "pending" | "verified"; index?: string }>("workspace:restore");
  }

  // Borrow the same inspection fence as read-only restore verification.
  // No workspace object is started, restored or released by this operation.
  async captureFailedBuild(secret: string, sandboxId: string, generation: string, checkoutId: string,
    baseCommitSha: string, baseTreeSha: string, deadline: number) {
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() ||
        !/^checkout_[A-Za-z0-9_-]{1,128}$/.test(checkoutId)) throw new Error("Capture denied");
    const check = () => {
      if (this.reservation?.generation !== generation || !(deadline > Date.now()))
        throw new Error("Capture reservation unavailable");
    };
    await this.withLifecycleLock(async () => {
      if (this.#workspaceUsers || this.observeBuildReservation(sandboxId) !== generation)
        throw new Error("Build checkout busy");
      check();
      this.#inspectingRestore = true;
    });
    try {
      const result = await this.#executeRunning(["node", ...failedWorkspaceRunnerArgs(baseCommitSha, baseTreeSha)],
        { cwd: "/home/sandbox/checkouts/" + checkoutId, timeoutMs: 27000 }, undefined, undefined, undefined, check);
      check();
      if (result.exitCode !== 0 || result.stderr) throw new Error("Build capture failed");
      return FailedWorkspaceCaptureSchema.parse(JSON.parse(result.stdout));
    } finally {
      this.#inspectingRestore = false;
    }
  }

  async stopWorkspaceRestore(secret: string, proof: string) {
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() || !/^[a-f0-9]{64}$/.test(proof))
      throw new Error("Workspace restore Stop denied");
    // A delayed apply cannot outrun Stop, including after actor restart.
    await this.ctx.storage.put("workspace:stop:" + proof, true);
  }

  // A pending record survives actor loss. Only the original producer can use
  // the container until both Git and the session owner confirm completion.
  async restoreWorkspace(secret: string, sandboxId: string, generation: string, proof: string,
    runId: string, evidence: OriginalRestore, patch: string, deadline: number, confirm: () => Promise<void>,
    prepared?: PreparedEnvironment, inspectOnly?: true) {
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim())
      throw new Error("Workspace restore denied");
    const binding = JSON.stringify([generation, proof, runId, evidence]);
    const storage = this.ctx.storage;
    const key = "workspace:restore";
    let index: string | undefined;
    await this.withLifecycleLock(async () => {
      const previous = this.#workspaceRestore;
      if (this.#workspaceUsers || (inspectOnly && !previous) || storage.kv.get("workspace:stop:" + proof) ||
          this.observeBuildReservation(sandboxId, prepared) !== generation ||
          (previous && (previous.binding !== binding || previous.state !== "verified" || !previous.index)))
        throw new Error("Workspace restore unavailable");
      if (previous) {
        // A read-only replay owns access only for this inspection. A restart
        // or a changed worktree must leave the verified receipt intact.
        index = previous.index;
        this.#inspectingRestore = true;
        return;
      }
      storage.kv.put(key, { binding, state: "pending" });
      await storage.sync();
    });
    const check = () => {
      const receipt = this.#workspaceRestore;
      if (receipt?.binding !== binding || (index
          ? !this.#inspectingRestore || receipt.state !== "verified" || receipt.index !== index
          : receipt.state !== "pending") ||
          storage.kv.get("workspace:stop:" + proof) || this.reservation?.generation !== generation || Date.now() >= deadline)
        throw new Error("Workspace restore custody lost");
    };
    try {
      const verified = await restoreWorkspaceBuild((argv, options, stdin) => {
        check();
        return this.#executeRunning(argv, options ?? {}, undefined, stdin, undefined, check);
      }, runId, evidence, patch, confirm, index);
      await confirm();
      check();
      if (index) return;
      storage.kv.put(key, { binding, state: "verified", index: verified });
      await storage.sync();
    } finally {
      if (index) this.#inspectingRestore = false;
    }
  }

  async #useWorkspace<T>(operation: () => Promise<T>) {
    this.#workspaceUsers++;
    try { return await operation(); }
    finally { this.#workspaceUsers--; }
  }

  isRunning(): boolean {
    return this.container.running;
  }

  // Rejecting blockConcurrencyWhile resets the object and invalidates cached
  // stubs. Surface admission and cleanup failures after unlocking instead.
  private async withLifecycleLock(
    operation: () => Promise<void>,
  ): Promise<void> {
    const failure = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        await operation();
      } catch (error) {
        return { error };
      }
    });
    if (failure) throw failure.error;
  }

  async prepareNetwork(unrestricted: boolean) {
    await this.ensureRunning(this.ctx.id.name?.startsWith("preview-") ? "basic" : "lite", unrestricted);
  }

  async activateNetwork(access: RuntimeAccess) {
    this.#checkAccess();
    this.#assertBootSettled();
    const { policy, values } = access;
    if (!this.container.running || this.ctx.storage.kv.get("network:mode") !== (policy.unrestricted ? "open" : "restricted"))
      throw new Error("Missing environment isolation");
    const binding = this.ctx.exports.EnvironmentOutbound({ props: { policy: {
      packages: policy.packages, domains: policy.domains, unrestricted: policy.unrestricted, secrets: policy.secrets,
    }, values } satisfies Outbound });
    await this.container.interceptAllOutboundHttp(binding);
    await this.container.interceptOutboundHttps("*", binding);
    this.ctx.storage.kv.put("network:variables", policy.variables);
    this.ctx.storage.kv.put("network:ports", policy.ports);
  }

  // A separate name space makes even a never-started checkout ineligible for
  // ordinary provisioning. Keep its single-use record after capacity release.
  private get originalOnly() {
    return this.ctx.id.name?.startsWith("oc-") || !!this.#original;
  }

  get #original() {
    return this.ctx.storage.kv.get<OriginalCheckout>("checkout:original");
  }

  // All ordinary generations register at generation zero before session storage.
  // This tombstone also covers an issued session that never boots.
  async registerOrdinary() {
    await this.withLifecycleLock(async () => {
      if (this.originalOnly) throw new Error("Checkout attempt already claimed");
      if (!this.ctx.storage.kv.get("checkout:ordinary")) {
        this.ctx.storage.kv.put("checkout:ordinary", true);
        await this.ctx.storage.sync();
      }
    });
  }

  // Only the live producer may dispatch after asynchronous storage or filesystem work.
  #confirmBuild?: () => void;

  // This is a physical preparation receipt only. No session or command capability
  // leaves this actor, including on reconciliation after a lost reply.
  async savedBuild(secret: string, input: SavedBuildRequest) {
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim())
      throw new Error("Build admission denied");
    const parsed = SavedBuildRequestSchema.safeParse(input);
    if (!parsed.success) throw new Error("Invalid Build request");
    const request = parsed.data;
    const { intent } = request;
    const { workspaceId, runAttemptId, root } = intent.workspaceScope;
    const { restoration, requestId } = await validateSavedBuild(request);
    const sandboxId = await createSandboxId(workspaceId, runAttemptId);
    if (this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString())
      throw new Error("Build destination mismatch");

    if ("access" in request && request.access) {
      const { receipt, preparation } = request.access;
      if (request.access.sandboxId !== sandboxId || request.access.root !== root ||
          preparation !== (intent.snapshot.byteLength ? "apply" : "verify") ||
          receipt.requestId !== requestId || receipt.headSha !== intent.repository.authorizedCommitId ||
          receipt.treeSha !== intent.snapshot.terminalTreeSha ||
          receipt.reservationId !== this.#original?.generation || receipt.expiresAt !== this.#original.expiresAt)
        throw new Error("Build binding mismatch");
    }
    if (request.action === "publish") {
      const { access } = request;
      await this.withLifecycleLock(async () => {
        const owner = this.#original;
        if (owner?.phase === "published") {
          this.verifyBuild(access);
          await this.ctx.storage.sync();
          return;
        }
        const receipt = this.#buildReceipt(requestId, intent);
        if (!owner?.build || JSON.stringify(access.receipt) !== JSON.stringify(receipt))
          throw new Error("Build publication mismatch");
        this.ctx.storage.kv.put("checkout:original", {
          ...owner, phase: "published", build: { ...owner.build, access },
        } satisfies OriginalCheckout);
        try {
          await this.ctx.storage.sync();
        } catch {
          // Do not serve an optimistic capability after a failed flush.
          this.ctx.storage.kv.put("checkout:original", { ...owner, phase: "quarantined" });
          await this.ctx.storage.sync();
          throw new Error("Build publication unconfirmed");
        }
      });
      this.verifyBuild(access);
      return { state: "published" as const, requestId, reservationId: access.receipt.reservationId };
    }
    if (request.action === "lookup") {
      await this.ctx.storage.sync();
      return this.#buildReceipt(requestId, intent);
    }
    if (request.action === "stop") {
      // Fence even a delayed first delivery. Never terminate the winning
      // ordinary session or another issuer on an admission conflict.
      if (!this.#original) {
        try {
          await this.#issue(sandboxId, crypto.randomUUID(), intent.checkoutId,
            Date.now() + MAX_SANDBOX_LEASE_TTL_MS, { build: { requestId }, stopped: true });
        } catch {
          if (!this.#original) throw new Error("Build cancellation unconfirmed");
        }
      }
      const owner = this.#original;
      if (owner?.build?.requestId !== requestId) throw new Error("Build cancellation mismatch");
      await this.#stopContainer(owner.leaseId, owner.generation, requestId, request.access);
      this.originalTermination(owner.leaseId, owner.generation);
      return { state: "stopped" as const, requestId };
    }

    const custody = crypto.randomUUID();
    const deadline = request.expiresAt;
    if (deadline > Date.now() + MAX_SANDBOX_LEASE_TTL_MS) throw new Error("Invalid Build deadline");
    await this.#issue(sandboxId, custody, intent.checkoutId, deadline, { build: { requestId } });
    try {
      const { generation } = await this.startOriginal(custody);
      const check = () => {
        const owner = this.#original;
        if (owner?.build?.requestId !== requestId || owner.build.sealed || owner.root !== root ||
            owner.phase !== "ready" || owner.leaseId !== custody || owner.generation !== generation ||
            owner.expiresAt !== deadline || !this.readyContainer.running)
          throw new Error("Build custody changed");
      };
      this.#confirmBuild = check;
      const confirm = async () => check();
      await prepareSavedBuild(this, { intent, restoration, patch: request.patch, gitToken: request.gitToken,
        custody, generation, requestId, deadline, confirm, confirmMutation: confirm });
      check();
      const owner = this.#original;
      if (owner?.build?.requestId !== requestId || owner.phase !== "ready" ||
          this.observeOriginal(custody).generation !== generation)
        throw new Error("Build settlement unavailable");
      this.ctx.storage.kv.put("checkout:original", { ...owner, build: { requestId, sealed: true } });
      await this.ctx.storage.sync();
      return this.#buildReceipt(requestId, intent);
    } catch {
      const owner = this.#original;
      if (owner?.leaseId === custody && owner.phase !== "closed") {
        this.ctx.storage.kv.put("checkout:original", { ...owner, phase: "quarantined" });
        await this.ctx.storage.sync();
      }
      throw new Error("Build preparation unconfirmed");
    } finally {
      this.#confirmBuild = undefined;
    }
  }

  #sealedBuild(requestId: string, root: string, applied: boolean, phase: "ready" | "published") {
    const parsed = buildOwner.safeParse(this.#original);
    const seal = this.ctx.storage.kv.get<OriginalOperation>("checkout:operation");
    if (!parsed.success || parsed.data.phase !== phase || !parsed.data.generation ||
        parsed.data.build.requestId !== requestId || !parsed.data.build.sealed || parsed.data.root !== root ||
        this.ctx.storage.kv.get("checkout:ordinary") !== undefined ||
        this.ctx.storage.kv.get("checkout:executing") !== undefined || !this.readyContainer.running ||
        seal?.taskId !== requestId || seal.sequence !== 3 || seal.outcome !== "success" ||
        !Number.isSafeInteger(seal.commands) || seal.commands < 1 ||
        seal.restoreState !== (applied ? "started" : undefined) || seal.scratch !== undefined)
      throw new Error("Build preparation unavailable");
    return { reservationId: parsed.data.generation, expiresAt: parsed.data.expiresAt };
  }

  #buildReceipt(requestId: string, intent: SavedBuildRequest["intent"]) {
    const physical = this.#sealedBuild(requestId, intent.workspaceScope.root, intent.snapshot.byteLength > 0, "ready");
    return { state: "prepared" as const, requestId, ...physical,
      headSha: intent.repository.authorizedCommitId, treeSha: intent.snapshot.terminalTreeSha };
  }

  #matchBuildAccess(input: SavedBuildAccess) {
    const parsed = SavedBuildAccessSchema.safeParse(input);
    const owner = buildOwner.safeParse(this.#original);
    if (!parsed.success || !owner.success || !owner.data.build.access ||
        JSON.stringify(owner.data.build.access) !== JSON.stringify(parsed.data) ||
        this.env.Sandbox.idFromName(parsed.data.sandboxId).toString() !== this.ctx.id.toString())
      throw new Error("Build access mismatch");
    return parsed.data;
  }

  verifyBuild(input: SavedBuildAccess) {
    const access = this.#matchBuildAccess(input);
    this.#sealedBuild(access.receipt.requestId, access.root, access.preparation === "apply", "published");
    return true;
  }

  // Keep the claim, cancellation and receipt together on the original actor.
  // Only the reviewed Git service can construct commands inside this boundary.
  async reviewBuildGit(secret: string, binding: BuildReviewBinding, value: unknown, confirm: () => Promise<void>) {
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim())
      throw new Error("Build review unavailable");
    const { access, intent, owner } = BuildReviewBindingSchema.parse(binding);
    const request = ReviewedGitRequestSchema.or(HostedReceiptLookupSchema).parse(value);
    if (request.actor !== intent.userId || request.owner !== owner || request.checkoutId !== intent.checkoutId ||
        request.generation !== 0 || request.sessionId !== access.sessionId || request.leaseId !== access.leaseId ||
        request.sandboxId !== access.sandboxId || access.root !== request.scope.root ||
        !sameWorkspaceScope(request.scope, intent.workspaceScope) ||
        access.receipt.requestId !== await savedBuildRequestId(intent))
      throw new Error("Build review mismatch");

    const check = async () => {
      await confirm();
      this.verifyBuild(access);
    };
    await check();
    const verify = async (tx: DurableObjectTransaction) => {
      const current = buildOwner.parse(await tx.get("checkout:original"));
      if (current.phase !== "published" || current.expiresAt <= Date.now() ||
          JSON.stringify(current.build.access) !== JSON.stringify(access))
        throw new Error("Build review expired");
      return current.expiresAt;
    };
    if (!("intent" in request)) {
      const receipt = await this.ctx.storage.transaction(async tx => {
        await verify(tx);
        return lookupHostedReceipt(tx, request);
      });
      await check();
      return receipt;
    }

    const deny = async () => { throw new Error("Reviewed Git only"); };
    const executor = (startDispatch?: () => void) => new SandboxGitCommandExecutor({
      exec: deny, readFile: deny, writeFile: deny, destroy: deny,
      execIfRunning: async (argv, options) => {
        if (argv[0] !== "node" || options?.cwd !== access.root || !options.borrowedLease)
          throw new Error("Invalid review command");
        await check();
        const result = await this.#executeRunning(argv, options, undefined, undefined, { access, startDispatch });
        // Publish returns one verified index transaction. Let reviewedCommit persist
        // its outcome before the final session and reservation check below.
        if (request.action.kind !== "publish") await check();
        return result;
      },
    },
      { runId: request.scope.runId, callId: request.toolCallId, borrowedLease: true }, "git.commit");
    const result = await reviewedCommit(this.ctx.storage, executor, request, verify, undefined, intent.branch);
    await check();
    return result;
  }

  async claimPlan(secret: string, sandboxId: string, custody: string, checkoutId: string,
    expiresAt: number, plan: NonNullable<OriginalCheckout["plan"]>) {
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() ||
        !/^sb-[a-f0-9]{60}$/.test(sandboxId) || !/^checkout_[a-f0-9]{48}$/.test(checkoutId) ||
        !custody || !plan?.requestId || !["verify", "apply"].includes(plan.preparation))
      throw new Error("Invalid Plan custody");
    await this.#issue(sandboxId, custody, checkoutId, expiresAt, { plan });
    return "claimed" as const;
  }

  // Both ownership records survive termination. Only a durable competing
  // owner proves rejection. An empty slot cannot rule out delayed delivery.
  async inspectPlanAdmission(secret: string, sandboxId: string, custody: string, requestId: string) {
    if (!secret || secret !== this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() ||
        !/^sb-[a-f0-9]{60}$/.test(sandboxId) || !custody || !requestId ||
        this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString())
      throw new Error("Invalid Plan admission lookup");
    const owner = this.#original;
    const ordinary = this.ctx.storage.kv.get("checkout:ordinary");
    await this.ctx.storage.sync();
    if (owner === undefined && ordinary === true) return "rejected" as const;
    if (ordinary === undefined && owner?.leaseId !== custody && owner?.build?.requestId !== requestId &&
        buildOwner.safeParse(owner).success) return "rejected" as const;
    if (ordinary !== undefined || owner?.build !== undefined || !owner?.plan || !owner.leaseId)
      throw new Error("Plan admission unconfirmed");
    if (owner.leaseId !== custody) return "rejected" as const;
    if (owner.plan.requestId !== requestId) throw new Error("Plan admission mismatch");
    return "owned" as const;
  }

  async publishPlan(custody: string, access: PlanAccess) {
    await this.withLifecycleLock(async () => {
      const owner = this.#original;
      const seal = this.ctx.storage.kv.get<OriginalOperation>("checkout:operation");
      // A lost publication reply can only confirm the same durable capability.
      if (owner?.phase === "published" && owner.leaseId === custody) {
        this.verifyPlan(access);
        await this.ctx.storage.sync();
        return;
      }
      if (!access.accessId || !owner?.plan || savedPlanLeaseId(access.generation) !== access.leaseId || owner.phase !== "ready" ||
          this.observeOriginal(custody).generation !== access.generation ||
          seal?.taskId !== owner.plan.requestId || seal.sequence !== 3 || seal.outcome !== "success" ||
          seal.restoreState !== (owner.plan.preparation === "verify" ? undefined : "started") || seal.scratch)
        throw new Error("Plan restoration unconfirmed");
      // Receipt fields are evidence, never the capability used for ordinary RPC.
      this.ctx.storage.kv.put("checkout:original", {
        ...owner, plan: { ...owner.plan, accessId: access.accessId }, phase: "published",
      });
      await this.ctx.storage.sync();
    });
  }

  verifyPlan(access: PlanAccess) {
    const owner = this.#original;
    if (!owner?.plan?.accessId || owner.plan.accessId !== access.accessId ||
        owner.phase !== "published" || savedPlanLeaseId(access.generation) !== access.leaseId ||
        owner.generation !== access.generation || !this.readyContainer.running)
      throw new Error("Plan checkout unavailable");
    return true;
  }

  #checkAccess(access?: PlanAccess) {
    if (this.#original?.build) throw new Error("Build checkout unavailable");
    if (access) this.verifyPlan(access);
    else if (this.#original?.plan) throw new Error("Private Plan checkout");
  }

  async issueOriginal(sandboxId: string, leaseId: string, checkoutId: string, expiresAt: number) {
    if (!/^oc-[a-f0-9]{60}$/.test(sandboxId)) throw new Error("Original issuance unavailable");
    await this.#issue(sandboxId, leaseId, checkoutId, expiresAt);
  }

  async #issue(sandboxId: string, leaseId: string, checkoutId: string, expiresAt: number,
    binding?: { plan: NonNullable<OriginalCheckout["plan"]> } |
      { build: NonNullable<OriginalCheckout["build"]>; stopped?: true }) {
    await this.withLifecycleLock(async () => {
      if ((binding && this.ctx.storage.kv.get("checkout:ordinary") !== undefined) ||
          this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString() ||
          !/^checkout_[a-zA-Z0-9_-]{1,128}$/.test(checkoutId) || !leaseId ||
          !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
          this.#original || this.reservation || this.container.running)
        throw new Error("Original issuance unavailable");
      this.ctx.storage.kv.put("checkout:original", {
        leaseId, expiresAt, ...(binding && "build" in binding ? { build: binding.build } : binding),
        root: "/home/sandbox/checkouts/" + checkoutId,
        phase: binding && "stopped" in binding && binding.stopped ? "closed" : "issued",
      } satisfies OriginalCheckout);
      await this.ctx.storage.setAlarm(expiresAt);
      await this.ctx.storage.sync();
    });
  }

  async startOriginal(leaseId: string) {
    await this.withLifecycleLock(async () => {
      const owner = this.#original;
      if (owner?.phase !== "issued" || owner.leaseId !== leaseId || owner.expiresAt <= Date.now() ||
          this.container.running || this.reservation) throw new Error("Original start unavailable");
      this.ctx.storage.kv.put("checkout:original", { ...owner, phase: "starting" });
      await this.ctx.storage.sync();
      const generation = await this.#startContainer("lite", undefined, owner.expiresAt);
      if (!generation || owner.expiresAt <= Date.now()) throw new Error("Original start unavailable");
      if (owner.build && (this.ctx.storage.kv.get<Reservation>("sandbox:reservation")?.generation !== generation ||
          this.#original?.generation !== generation || !this.container.running ||
          this.#original?.phase !== "starting" || this.#original.leaseId !== leaseId))
        throw new Error("Build startup changed");
      const process = await this.container.exec(["/bin/mkdir", "-p", "--", owner.root]);
      if ((await process.output()).exitCode !== 0 || !this.container.running ||
          owner.expiresAt <= Date.now()) throw new Error("Original workspace unavailable");
      this.ctx.storage.kv.put("checkout:original", { ...owner, phase: "ready", generation });
      await this.ctx.storage.sync();
    });
    return this.observeOriginal(leaseId);
  }

  observeOriginal(leaseId: string) {
    const owner = this.#original;
    if (!owner || owner.phase !== "ready" || owner.leaseId !== leaseId || !owner.generation || !this.readyContainer.running ||
        this.ctx.storage.kv.get("checkout:executing"))
      throw new Error("Original checkout unavailable");
    return { leaseId, generation: owner.generation, root: owner.root };
  }

  protected async ensureRunning(instance: "basic" | "lite" = "lite", unrestricted?: boolean): Promise<void> {
    if (this.originalOnly) throw new Error("Original checkout requires explicit start");
    if (this.#inspectingRestore || this.#workspaceRestore?.state === "pending") throw new Error("Workspace restore unconfirmed");
    this.#assertBootSettled();
    if (this.container.running && unrestricted === undefined) return;
    await this.withLifecycleLock(async () => {
      if (this.originalOnly) throw new Error("Original checkout requires explicit start");
      await this.#startContainer(instance, unrestricted);
    });
  }

  async #startContainer(instance: "basic" | "lite", unrestricted?: boolean, deadline?: number) {
      this.#assertBootSettled();
      const container = this.container;
      if (container.running) {
        if (unrestricted !== undefined) throw new Error("A new container is required for network isolation");
        return;
      }
      if (unrestricted === undefined && this.ctx.storage.kv.get("network:mode"))
        throw new Error("The controlled environment expired. Start a fresh checkout.");
      const image = container.images.sandbox;
      if (!image) throw new Error("Sandbox image is not configured");
      const id = this.ctx.id.toString();
      // Never let a caller select a different startup protocol by passing
      // "basic". Native uses a separate namespace with the same sb- names.
      const name = this.ctx.id.name;
      const workspace = deadline === undefined && (instance === "lite" || !name ||
        (name.startsWith("sb-") && this.env.Sandbox.idFromName(name).toString() === id));
      const owner = this.#original;
      let generation: string;
      if (owner?.build) {
        if (owner.phase !== "starting" || owner.generation || owner.expiresAt !== deadline || this.reservation)
          throw new Error("Build capacity unavailable");
        generation = crypto.randomUUID();
        // Reserve may commit without returning. Persist the only identity that
        // Stop and the expiry alarm can retire before sending the request.
        this.ctx.storage.kv.put("checkout:original", { ...owner, generation });
        this.ctx.storage.kv.put("sandbox:reservation", {
          generation, idleMs: WORKSPACE_IDLE_MS, starting: true,
        } satisfies Reservation);
        await this.ctx.storage.sync();
        if (this.#original?.phase !== "starting" || this.#original.generation !== generation ||
            this.#original.leaseId !== owner.leaseId || deadline <= Date.now())
          throw new Error("Build capacity revoked");
        const confirmed = await this.capacity.reserveBuild(id, generation, deadline);
        if (confirmed !== generation || this.#original?.generation !== generation ||
            this.#original.phase !== "starting" || this.#original.leaseId !== owner.leaseId ||
            this.ctx.storage.kv.get<Reservation>("sandbox:reservation")?.generation !== generation)
          throw new Error("Build capacity unconfirmed");
      } else {
        generation = await this.capacity.reserve(id);
      }
      try {
        const check = name?.startsWith("check-");
        if (check && (!developmentWorkspace(this.env) || unrestricted !== undefined)) throw new Error("Invalid check");
        const draft = name?.startsWith("draft-");
        const idleMs = check ? 120_000 : draft
          ? DRAFT_IDLE_MS
          : WORKSPACE_IDLE_MS;
        const reservation: Reservation = { generation, idleMs };
        this.ctx.storage.kv.put("sandbox:reservation", workspace
          ? { ...reservation, starting: true }
          : reservation);
        this.ctx.storage.kv.delete("network:variables");
        this.ctx.storage.kv.delete("network:ports");
        this.ctx.storage.kv.delete("network:mode");
        // Survive eviction before any container effect, including network setup.
        if (workspace) {
          if (name?.startsWith("sb-")) this.ctx.storage.kv.put("checkout:ordinary", true);
          await this.ctx.storage.sync();
        }
        // Register HTTPS before startup so the container receives its CA certificate.
        const bootstrap = unrestricted === undefined ? undefined : this.ctx.exports.EnvironmentOutbound({
          props: { policy: { unrestricted: false, packages: false, domains: ["github.com"], secrets: [] }, values: [] },
        });
        if (bootstrap) await container.interceptOutboundHttps("*", bootstrap);
        let profile: ContainerStartupOptions["instance"] = instance;
        if (developmentWorkspace(this.env)) {
          if (draft) profile = "standard-4";
          else if (check || /^sb-[0-9a-f]{60}$/.test(name ?? "")) profile = "standard-2";
        }
        if (deadline !== undefined) {
          await this.ctx.storage.sync();
          if (deadline <= Date.now()) throw new Error("Original checkout expired");
        }
        if (this.#original?.build && (!physicalGeneration.test(generation) ||
            this.reservation?.generation !== generation || this.#original.phase !== "starting"))
          throw new Error("Invalid Build reservation");
        container.start({ image, instance: profile, enableInternet: check ? false : unrestricted ?? true });
        if (bootstrap) {
          // DirectoryBackup needs its own hostname before the HTTP catch-all.
          // Initially deny all requests. Only restore() can grant a scoped read.
          await new DirectoryBackup(container, this.ctx.exports.DirectoryBackupGateway, { binding: "ARTIFACTS" }).intercept();
          await container.interceptAllOutboundHttp(bootstrap);
          const setup = await container.exec(["/bin/sh", "-ec",
            "cp /etc/cloudflare/certs/cloudflare-containers-ca.crt /usr/local/share/ca-certificates/legioncode.crt && update-ca-certificates"]);
          if ((await setup.output()).exitCode !== 0) throw new Error("Environment HTTPS trust unavailable");
          this.ctx.storage.kv.put("network:mode", unrestricted ? "open" : "restricted");
        }
        await container.setInactivityTimeout(idleMs);
        if (workspace) {
          const current = this.reservation;
          if (!container.running || current?.generation !== generation || current.starting !== true)
            throw new Error("Workspace reservation changed during startup");
          this.ctx.storage.kv.put("sandbox:reservation", reservation);
          try {
            await this.ctx.storage.sync();
          } catch {
            // The lifecycle lock catches exceptions to keep this actor alive.
            // Do not expose its optimistic write after an unconfirmed flush.
            this.ctx.storage.kv.put("sandbox:reservation", current);
            await this.ctx.storage.sync();
            throw new Error("Workspace startup publication unconfirmed");
          }
        }
        return generation;
      } catch (error) {
        // A failed reply cannot prove the workspace did not start. Only the
        // normal lifecycle cleanup may retire this reservation.
        if (workspace || this.#original?.build) throw error;
        if (container.running) await container.destroy();
        await this.#release();
        throw error;
      }
  }

  async exec(argv: string[], options?: ToolboxCommandExecutionOptions) {
    const name = this.ctx.id.name;
    // Reserve headroom for package managers and the on-demand X server.
    await this.ensureRunning(name?.startsWith("preview-") || name?.startsWith("draft-") ? "basic" : "lite");
    return this.execIfRunning(argv, options);
  }

  // Borrowed checkouts must never provision, retry or dispatch into a replacement.
  async execIfRunning(
    argv: string[],
    options: ToolboxCommandExecutionOptions = {},
    access?: PlanAccess,
  ) {
    if (access) this.verifyPlan(access);
    else if (this.originalOnly) throw new Error("Original lease required");
    return this.#useWorkspace(() => this.#executeRunning(argv, options));
  }

  private originalOperation(leaseId: string, generation: string, taskId: string, sequence: number) {
    const build = this.#original?.build;
    if (build && (build.sealed || build.requestId !== taskId || sequence > 3))
      throw new Error("Build command unavailable");
    if (this.observeOriginal(leaseId).generation !== generation || !taskId || !Number.isSafeInteger(sequence))
      throw new Error("Original operation unavailable");
    const previous = this.ctx.storage.kv.get<OriginalOperation>("checkout:operation");
    if (previous && !previous.outcome) {
      if (previous.sequence !== sequence || previous.taskId !== taskId)
        throw new Error("Original operation pending");
      return previous;
    }
    if (sequence !== (previous?.sequence ?? 0) + 1) throw new Error("Stale original operation");
    return { taskId, sequence, commands: 0 };
  }

  async revokeOriginalRestore(leaseId: string, generation: string, taskId: string, sequence: number) {
    const { storage } = this.ctx;
    const owner = this.#original;
    if (!owner || owner.leaseId !== leaseId || !generation || owner.generation !== generation ||
        !this.readyContainer.running || !taskId || !Number.isSafeInteger(sequence))
      throw new Error("Original restoration unavailable");
    // Unlike admission, Stop must also reach a command waiting on sync or RPC.
    const active = storage.kv.get<OriginalOperation>("checkout:operation");
    const operation = active && !active.outcome ? active :
      this.originalOperation(leaseId, generation, taskId, sequence);
    if (operation.taskId !== taskId || operation.sequence !== sequence ||
        (operation.commands > 0 && !operation.restoreState))
      throw new Error("Original restoration changed");
    if (operation.restoreState === "started") return "started" as const;
    storage.kv.put("checkout:operation", { ...operation, restoreState: "revoked" });
    await storage.sync();
    return "revoked" as const;
  }

  // The canonical Git runner only accepts alternate indexes beside .git/index.
  // GNU stat does not dereference the final component. Reject linked metadata
  // and retain the private file identity across gaps between commands.
  async #restoreFiles(root: string, id?: string, releasing = false) {
    const options = { cwd: root, timeoutMs: 2_000 };
    if (!id || releasing) {
      const resolved = await this.#executeRunning(["/usr/bin/realpath", "-e", ".git"], options);
      if (resolved.exitCode !== 0 || resolved.stdout !== root + "/.git\n")
        throw new Error("Original Git directory changed");
    }
    const result = await this.#executeRunning([
      "/usr/bin/stat", "-c", "%d:%i:%f:%h:%u:%s:%z", ".git", ".git/index", ...(id ? [restoreIndex(id)] : []),
    ], options);
    const [dir, index, file] = result.stdout.split("\n");
    const directory = dir?.match(/^(\d+:\d+:4[0-9a-f]{3}):/)?.[1];
    const regular = /^\d+:\d+:8[0-9a-f]{3}:1:(\d+):/;
    const uid = index?.match(regular)?.[1];
    if (result.exitCode !== 0 || !directory || !index || !uid ||
        (id && (!file || file.match(regular)?.[1] !== uid)))
      throw new Error("Original index ownership unavailable");
    return { directory, index, file: file ?? "" };
  }

  async #verifyRestoreFiles(root: string, scratch: NonNullable<OriginalOperation["scratch"]>, releasing = false) {
    const observed = await this.#restoreFiles(root, scratch.id, releasing);
    if (observed.directory !== scratch.directory || observed.index !== scratch.index || observed.file !== scratch.file)
      throw new Error("Original index identity changed");
  }

  async execOriginal(leaseId: string, generation: string, taskId: string, sequence: number,
    command: number, input: string[] | OriginalSearch | RestoreCommand, options: ToolboxCommandExecutionOptions = {},
    confirmRestore?: () => Promise<void>, restoreDeadline?: number) {
    const operation = this.originalOperation(leaseId, generation, taskId, sequence);
    if (!options.borrowedLease || command !== operation.commands + 1)
      throw new Error("Original command unavailable");
    const bound = Array.isArray(input) ? undefined : input.action === "restore"
      ? RestoreCommandSchema.parse(input) : OriginalSearchSchema.parse(input);
    const { storage } = this.ctx;
    if (this.#original?.plan?.preparation === "verify" && (restoreDeadline !== undefined || bound))
      throw new Error("Unchanged Plan cannot dispatch restoration");
    if (restoreDeadline !== undefined) {
      storage.kv.put("checkout:operation", { ...operation, restoreState: operation.restoreState ?? "pending" });
    } else if (operation.restoreState || bound?.action === "restore") {
      throw new Error("Missing original restoration deadline");
    }
    storage.kv.put("checkout:executing", { taskId, sequence, command });
    await storage.sync();
    const current = () => {
      if (restoreDeadline === undefined) return operation;
      const live = storage.kv.get<OriginalOperation>("checkout:operation");
      const pending = storage.kv.get<{ taskId: string; sequence: number; command: number }>("checkout:executing");
      if (pending?.taskId !== taskId || pending.sequence !== sequence || pending.command !== command ||
          !live?.restoreState || live.taskId !== taskId || live.sequence !== sequence ||
          live.commands !== command - 1 || live.outcome) throw new Error("Original command changed");
      return live;
    };
    const onExit = async (scratch = operation.scratch) => {
      // Process output proves exit even if delivery subsequently times out.
      storage.kv.put("checkout:operation", { ...current(), commands: command, ...(scratch ? { scratch } : {}) });
      storage.kv.delete("checkout:executing");
      await storage.sync();
    };
    const checkRestore = () => {
      const live = current();
      if (restoreDeadline === undefined || !Number.isSafeInteger(restoreDeadline) || Date.now() >= restoreDeadline ||
          live.restoreState === "revoked" || this.#original?.leaseId !== leaseId ||
          this.#original.generation !== generation || !this.readyContainer.running)
        throw new Error("Original restoration revoked");
      return live;
    };
    const scratch = operation.scratch;
    const root = this.#original?.root;
    if (!root) throw new Error("Original checkout unavailable");
    const gitExit = async () => {
      if (!scratch) return onExit();
      // Git publishes an index by rename. Only adopt a replacement immediately
      // after a confirmed Git exit under this exclusive command slot.
      const observed = await this.#restoreFiles(root, scratch.id);
      if (observed.directory !== scratch.directory || observed.index !== scratch.index)
        throw new Error("Original Git metadata changed");
      await onExit({ ...scratch, file: observed.file });
    };
    if (Array.isArray(input)) {
      if (restoreDeadline !== undefined) {
        if (command === 1) await this.#restoreFiles(root);
        if (scratch) await this.#verifyRestoreFiles(root, scratch);
        try { checkRestore(); } catch (error) { await onExit(); throw error; }
      }
      if (!scratch) return this.#executeRunning(input, options, onExit);
      const result = await this.#executeRunning(input, options);
      if (result.exitCode !== 0 || parseGitIndexTransactionResult(result.stdout).indexPublication === "indeterminate")
        throw new Error("Original Git command exit unconfirmed");
      await gitExit();
      return result;
    }

    const owner = this.#original;
    if (!owner || !bound) throw new Error("Original command unavailable");
    if (bound.action === "restore") {
      // Uncertain ownership leaves the command pending for quarantine. Finish
      // all metadata I/O before asking the live producer to confirm dispatch.
      if (bound.phase === "reserve" ? !!scratch : scratch?.id !== bound.index)
        throw new Error("Original index reservation changed");
      const before = bound.phase === "reserve" ? await this.#restoreFiles(root) : undefined;
      if (scratch) await this.#verifyRestoreFiles(root, scratch);
      try {
        if (!confirmRestore) throw new Error("Missing restoration owner");
        checkRestore();
        await confirmRestore();
        // No await from confirmation through container.exec. Stop either owns
        // the slot already or observes that apply may have started.
        const live = checkRestore();
        if (live.restoreState === "started") throw new Error("Original restoration spent");
        if (bound.phase === "apply") {
          storage.kv.put("checkout:operation", { ...live, restoreState: "started" });
          if (owner.build) {
            await storage.sync();
            if (checkRestore().restoreState !== "started") throw new Error("Build mutation unavailable");
          }
        }
      } catch {
        await onExit();
        throw new Error("Original restoration revoked");
      }
      if (bound.phase === "reserve") {
        const result = await this.#executeRunning(
          ["/usr/bin/mktemp", restoreIndex("X".repeat(24))], { cwd: root, timeoutMs: 2_000 },
        );
        if (result.exitCode !== 0) throw new Error("Original index creation unconfirmed");
        const id = RestoreIndexId.parse(result.stdout.match(/^\.git\/index\.legioncode-restore-([a-zA-Z0-9]+)\n$/)?.[1]);
        const observed = await this.#restoreFiles(root, id);
        // mktemp exclusively created an empty regular file with mode 0600.
        if (before?.directory !== observed.directory || before.index !== observed.index ||
            !/^\d+:\d+:8180:1:\d+:0:/.test(observed.file))
          throw new Error("Original index reservation unavailable");
        await onExit({ id, ...observed });
        return { exitCode: 0, stdout: id, stderr: "" };
      }
      const mode = bound.phase === "preview" ? "--cached" : "--index";
      const result = await this.#executeRunning(
        ["git", "-c", "core.fsmonitor=false", "apply", mode, "--whitespace=nowarn", "-"],
        { cwd: owner.root, timeoutMs: 20_000, env: { GIT_INDEX_FILE: restoreIndex(bound.index) } },
        gitExit, new Response(bound.patch).body!,
      );
      // Git diagnostics can quote patch content.
      return { exitCode: result.exitCode, stdout: "", stderr: "" };
    }
    // The installed helper opens the pinned root and each directory with
    // O_NOFOLLOW, checks .git, then searches from that fd with bounded output.
    const search = bound;
    const request = {
      action: "search", path: search.path, maxResults: search.maxResults,
      ...(search.action === "glob" ? { glob: search.pattern }
        : { pattern: search.pattern, glob: search.glob, caseSensitive: search.caseSensitive }),
    };
    return this.#executeRunning(
      ["/usr/bin/python3", "-I", "/opt/legioncode/checkout-files.py", owner.root],
      { timeoutMs: 5_000 }, onExit, new Response(JSON.stringify(request)).body!,
    );
  }

  // Only the plugin owner can attest quiescence. An individual exit, including
  // the last observed exit before eviction, never seals a multi-command task.
  async settleOriginal(leaseId: string, generation: string, taskId: string, sequence: number,
    commands: number, success: boolean) {
    // A lost acknowledgement can repeat only the exact no-dispatch seal.
    if (!success && commands === 0 && this.observeOriginal(leaseId).generation === generation) {
      const previous = this.ctx.storage.kv.get<OriginalOperation>("checkout:operation");
      if (previous?.sequence === sequence && previous.taskId === taskId &&
          previous.commands === 0 && previous.outcome === "failure") return;
    }
    const operation = this.originalOperation(leaseId, generation, taskId, sequence);
    if (operation.commands !== commands || (success && (!commands || operation.restoreState === "revoked")))
      throw new Error("Original command exits unconfirmed");
    if (operation.scratch) {
      // No pending command and the exact exit count are required above. Keep
      // the slot occupied on any ambiguity so reconciliation quarantines it.
      const { storage } = this.ctx;
      const root = this.#original?.root;
      if (!root) throw new Error("Original checkout unavailable");
      storage.kv.put("checkout:executing", { taskId, sequence, command: commands + 1 });
      await storage.sync();
      await this.#verifyRestoreFiles(root, operation.scratch, true);
      const owner = this.#original;
      if (owner?.leaseId !== leaseId || owner.generation !== generation || owner.root !== root)
        throw new Error("Original cleanup binding changed");
      const removed = await this.#executeRunning(["/usr/bin/unlink", restoreIndex(operation.scratch.id)],
        { cwd: root, timeoutMs: 2_000 });
      if (removed.exitCode !== 0) throw new Error("Original index cleanup unconfirmed");
      storage.kv.delete("checkout:executing");
      delete operation.scratch;
    }
    // Exit and scratch cleanup prove quiescence, not the resulting tree.
    // Fence the destination in the same write turn as the failed receipt.
    if (operation.restoreState === "started" && !success) {
      const owner = this.#original;
      if (!owner || owner.phase !== "ready" || owner.leaseId !== leaseId || owner.generation !== generation)
        throw new Error("Original restoration binding changed");
      this.ctx.storage.kv.put("checkout:original", { ...owner, phase: "quarantined" });
    }
    this.ctx.storage.kv.put("checkout:operation", { ...operation,
      outcome: success ? "success" : "failure" } satisfies OriginalOperation);
    await this.ctx.storage.sync();
  }

  // Called only after the runtime has lost its producer or observed quiescence.
  // Fence delayed commands before reporting an incomplete operation.
  async reconcileOriginal(leaseId: string, generation: string, taskId: string, sequence: number) {
    const owner = this.#original;
    const { storage } = this.ctx;
    if (!owner || owner.leaseId !== leaseId || (owner.phase !== "ready" && owner.phase !== "quarantined") ||
        owner.generation !== generation || this.reservation?.generation !== generation)
      throw new Error("Original reservation unavailable");
    const operation = storage.kv.get<OriginalOperation>("checkout:operation");
    const pending = storage.kv.get<{ taskId: string; sequence: number }>("checkout:executing");
    if (pending && (pending.taskId !== taskId || pending.sequence !== sequence))
      throw new Error("Original command mismatch");
    if (owner.phase === "quarantined") {
      if (!pending && operation?.sequence === sequence && operation.taskId === taskId &&
          operation.restoreState === "started" && operation.outcome === "failure")
        return "quarantined" as const;
      throw new Error("Original reservation unavailable");
    }
    if (!pending && operation?.sequence === sequence && operation.taskId === taskId &&
        operation.outcome && this.container.running) return operation.outcome;
    if (operation && (operation.sequence > sequence ||
        operation.sequence === sequence && operation.taskId !== taskId))
      throw new Error("Original receipt mismatch");
    storage.kv.put("checkout:original", { ...owner, phase: "quarantined" });
    await storage.sync();
    return pending ? "pending" as const : "incomplete" as const;
  }

  async #executeRunning(argv: string[], options: ToolboxCommandExecutionOptions, onExit?: () => Promise<void>, stdin?: ReadableStream,
    review?: { access: SavedBuildAccess; startDispatch?: () => void }, restore?: () => void) {
    restore?.();
    const container = restore ? this.#runningContainer : this.readyContainer;
    const env: Record<string, string> = { HOME: "/root", LANG: "C.UTF-8" };
    // Never inject user variables into Git credential handling or trusted preparation helpers.
    if (argv[0] === "bash" && argv[1] === "-lc") {
      for (const entry of this.ctx.storage.kv.get<RuntimeAccess["policy"]["variables"]>("network:variables") ?? [])
        env[entry.key] = entry.value;
    }
    for (const [name, value] of Object.entries(options.env ?? {})) {
      if (value !== undefined) env[name] = value;
    }
    const signal =
      options.timeoutMs && options.timeoutMs > 0
        ? AbortSignal.timeout(options.timeoutMs)
        : undefined;
    if (review) {
      this.verifyBuild(review.access);
      review.startDispatch?.();
    }
    else if (this.#confirmBuild) this.#confirmBuild();
    else if (this.#original?.build) throw new Error("Build producer unavailable");
    const process = await container.exec(argv, {
      ...(stdin ? { stdin } : {}),
      cwd: options.cwd ?? "/root",
      env,
      signal,
    });
    const { exitCode, stdout, stderr } = await process.output();
    if (onExit) await onExit();
    if (signal?.aborted) throw new Error("Toolbox execution timed out");
    const decoder = new TextDecoder();
    return {
      exitCode,
      stdout: decoder.decode(stdout),
      stderr: decoder.decode(stderr),
    };
  }

  // Only a bounded, read-only response is returned. No cookies, redirects,
  // scripts or response headers from an untrusted origin reach the client.
  async previewHttp(port: number) {
    if (!this.ctx.storage.kv.get<number[]>("network:ports")?.includes(port))
      throw new Error("Port unavailable");
    this.#checkAccess();
    const response = await this.readyContainer.getTcpPort(port).fetch("http://localhost/", {
      redirect: "manual", signal: AbortSignal.timeout(5000),
    });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let remaining = 131072;
    if (reader) try {
      while (remaining > 0) {
        const chunk = await reader.read();
        if (chunk.done) break;
        body += decoder.decode(chunk.value.subarray(0, remaining), { stream: true });
        remaining -= chunk.value.length;
      }
    } finally { await reader.cancel(); }
    return { kind: "http" as const, body: body + decoder.decode(), status: response.status };
  }

  // The original workspace is only an archive source. Do not follow symlinks,
  // include Git internals or start another instance to replace a lost checkout.
  async copyForCheck(sandboxId: string, root: string, target: string, deadline: number) {
    if (this.originalOnly || !developmentWorkspace(this.env) || !/^sb-[0-9a-f]{60}$/.test(sandboxId) ||
        this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString() ||
        !/^\/home\/sandbox\/checkouts\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(root) ||
        !/^check-[a-f0-9-]{36}$/.test(target)) throw new Error("Invalid check source");
    const archive = await this.readyContainer.exec(["/bin/sh", "-ec",
      'test "$(realpath -e "$1")" = "$1"; exec /usr/bin/tar -C "$1" --exclude=.git -cf - .', "export", root],
      { stdout: "pipe", stderr: "ignore", signal: checkDeadline(deadline) });
    if (!archive.stdout) throw new Error("Missing workspace stream");
    const [status] = await Promise.all([archive.exitCode,
      this.env.Sandbox.getByName(target).receiveCheck(archive.stdout, deadline)]);
    if (status !== 0) throw new Error("Workspace changed while preparing check");
  }

  async receiveCheck(archive: ReadableStream, deadline: number) {
    if (!developmentWorkspace(this.env) || !this.ctx.id.name?.startsWith("check-") || this.container.running)
      throw new Error("Fresh check required");
    const signal = checkDeadline(deadline);
    await this.ensureRunning("basic");
    await stageCheck(this.readyContainer, archive, signal);
  }

  async executeCheck(command: string, cwd: string, deadline: number) {
    if (!developmentWorkspace(this.env) || !this.ctx.id.name?.startsWith("check-")) throw new Error("Invalid check");
    return runCheck(this.readyContainer, command, cwd, checkDeadline(deadline));
  }

  /** Only the original running WorkspaceSandbox may service a file request. */
  async checkoutFile(sandboxId: string, root: string, input: Parameters<CloudFiles>[0], access?: PlanAccess | SavedBuildAccess) {
    // Only the bounded file port accepts Build access. No raw file, command
    // or provisioning authority follows from publication.
    if (access && "kind" in access) {
      this.verifyBuild(access);
      if (access.root !== root || access.sandboxId !== sandboxId) throw new Error("Build workspace mismatch");
    } else {
      this.#checkAccess(access);
    }
    if (this.env.ENVIRONMENT !== "development" || !/^sb-[0-9a-f]{60}$/.test(sandboxId) ||
        this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString())
      throw new Error("Cloud checkout unavailable");
    const request = CloudFileRequest.parse(input);
    const result = await this.#useWorkspace(async () => {
      const process = await this.readyContainer.exec(
        ["/usr/bin/python3", "-I", "/opt/legioncode/checkout-files.py", root],
        { stdin: new Response(JSON.stringify(request)).body!, signal: AbortSignal.timeout(10000) },
      );
      return process.output();
    });
    if (access && "kind" in access) this.verifyBuild(access);
    if (result.exitCode !== 0) throw new Error("Cloud file operation failed");
    return CloudFileResult.parse(JSON.parse(new TextDecoder().decode(result.stdout)));
  }

  async readFile(path: string, access?: PlanAccess): Promise<string> {
    this.#checkAccess(access);
    const response = await new Files(this.readyContainer).readFile(path);
    return response.text();
  }

  async writeFile(path: string, content: string, access?: PlanAccess): Promise<void> {
    this.#checkAccess(access);
    // Files only operate on a prepared workspace. A lost draft must fail closed.
    await this.#useWorkspace(() => new Files(this.readyContainer).writeFile(path, content));
  }

  private environmentStorage(owner: string) {
    this.#checkAccess();
    return new DirectoryBackup(this.readyContainer, this.ctx.exports.DirectoryBackupGateway, {
      binding: "ARTIFACTS", prefix: archivePrefix(owner),
    });
  }

  // A preview owns one disposable checkout. Racing viewers cannot clone into
  // a running desktop or supply its GUI processes with a fresh Git credential.
  async claimPreview(): Promise<"busy" | "ready" | "start"> {
    if (!this.ctx.id.name?.startsWith("preview-")) throw new Error("Invalid preview");
    const until = this.ctx.storage.kv.get<number>("preview:starting");
    if (until && until > Date.now()) return "busy";
    if (this.container.running && !until) return "ready";
    // A disconnected client can interrupt restoration. Never reuse a partial tree.
    if (this.container.running) {
      await this.destroy();
      return this.claimPreview();
    }
    this.ctx.storage.kv.put("preview:starting", Date.now() + 300_000);
    return "start";
  }

  async finishPreview() {
    if (!this.ctx.id.name?.startsWith("preview-")) throw new Error("Invalid preview");
    this.ctx.storage.kv.delete("preview:starting");
  }

  async captureEnvironment(owner: string) {
    if (!this.ctx.id.name?.startsWith("draft-")) throw new Error("A disposable builder is required");
    return this.environmentStorage(owner).backup({
      dir: "/opt/legioncode/prepared", signal: AbortSignal.timeout(180_000),
    });
  }

  async restoreEnvironment(owner: string, record: Pick<DirectoryBackupRecord, "id" | "size" | "sha256">) {
    await this.#useWorkspace(() => this.environmentStorage(owner).restore({
      id: record.id, sha256: record.sha256, size: record.size,
      dir: "/opt/legioncode/prepared", format: "tar+zstd/1",
    }, { signal: AbortSignal.timeout(180_000) }));
  }

  async closePlan(access: PlanAccess) {
    const owner = this.#original;
    if (!owner?.plan?.accessId || owner.plan.accessId !== access.accessId ||
        (owner.phase !== "published" && owner.phase !== "closed") ||
        savedPlanLeaseId(access.generation) !== access.leaseId || owner.generation !== access.generation)
      throw new Error("Plan cleanup mismatch");
    await this.#stopContainer(owner.leaseId, access.generation);
  }

  async destroy(): Promise<void> {
    await this.#stopContainer();
  }

  async terminateOriginal(leaseId: string, generation?: string) {
    if (!leaseId) throw new Error("Original lease required");
    await this.#stopContainer(leaseId, generation);
    return this.originalTermination(leaseId, generation);
  }

  // Closure is permanent. A lost termination reply or independent expiry
  // must not erase a task seal, or turn an individual command into one.
  originalTermination(leaseId: string, generation?: string) {
    const owner = this.#original;
    if (!owner || owner.leaseId !== leaseId || (generation !== undefined && owner.generation !== generation) ||
        owner.phase !== "closed" || this.container.running || this.reservation)
      throw new Error("Original termination unconfirmed");
    const operation = this.ctx.storage.kv.get<OriginalOperation>("checkout:operation");
    const sealed = operation?.outcome
      ? { taskId: operation.taskId, sequence: operation.sequence, outcome: operation.outcome }
      : undefined;
    return { leaseId: owner.leaseId, generation: owner.generation, stopped: true as const, sealed };
  }

  async #stopContainer(originalLeaseId?: string, generation?: string, buildRequestId?: string, access?: SavedBuildAccess): Promise<void> {
    await this.withLifecycleLock(async () => {
      const build = this.#original?.build;
      if (buildRequestId !== undefined) {
        // Startup may have pinned its first generation while Stop waited for the lock.
        // Never replace an already observed generation or follow another owner.
        const owner = this.#original;
        if (owner?.build?.requestId !== buildRequestId || owner.leaseId !== originalLeaseId ||
            !buildOwner.safeParse(owner).success || this.ctx.storage.kv.get("checkout:ordinary") !== undefined)
          throw new Error("Build cancellation mismatch");
        if (owner.build.access) {
          if (!access) throw new Error("Published Build requires matching access");
          this.#matchBuildAccess(access);
        }
        generation ??= owner.generation;
      }
      const checkCleanup = () => {
        if (!build) return;
        const owner = this.#original;
        const reservation = this.reservation;
        if (owner?.build?.requestId !== build.requestId || owner.leaseId !== originalLeaseId ||
            owner.generation !== generation || ((reservation || this.container.running) &&
              (!generation || !physicalGeneration.test(generation) || reservation?.generation !== generation)))
          throw new Error("Build cleanup custody unavailable");
      };
      if (this.originalOnly || originalLeaseId !== undefined) {
        const owner = this.#original;
        if (!owner || owner.leaseId !== originalLeaseId ||
            (generation !== undefined && owner.generation !== generation) ||
            (this.reservation && owner.generation && owner.generation !== this.reservation.generation) ||
            (this.ctx.storage.kv.get("checkout:executing") && !generation))
          throw new Error("Original lease required");
        // Revoke before stopping. A retry after a lost destroy response can
        // confirm the stop but cannot reopen the lease or launch a command.
        this.ctx.storage.kv.put("checkout:original", { ...owner, phase: "closed" });
        await this.ctx.storage.sync();
      }
      checkCleanup();
      if (this.container.running) await this.container.destroy();
      checkCleanup();
      if (this.reservation?.starting && this.container.running)
        throw new Error("Workspace startup cleanup unconfirmed");
      if (originalLeaseId !== undefined) {
        if (this.container.running) throw new Error("Original termination unconfirmed");
        this.ctx.storage.kv.delete("checkout:executing");
      }
      this.ctx.storage.kv.delete("network:variables");
      this.ctx.storage.kv.delete("network:ports");
      this.ctx.storage.kv.delete("network:mode");
      await this.#release();
      if (originalLeaseId !== undefined) await this.ctx.storage.deleteAlarm();
    });
  }
}
