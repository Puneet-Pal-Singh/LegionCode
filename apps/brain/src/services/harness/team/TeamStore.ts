import type { R2Bucket } from "@cloudflare/workers-types";
import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  canSynthesizeTeam, containsTeamCredential, HarnessLeadUsageSchema, HarnessTeamCommandSchema, HarnessTeamRunSchema, MAX_HARNESS_TEAM_RUNS,
  RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema, type HarnessReviewExecution, type HarnessTeamChild,
  type HarnessTeamCommand, type HarnessTeamScope,
} from "@repo/platform-protocol";
import { z } from "zod";
import { sha256Hex } from "../../edit-artifacts/EditArtifactStorageBackend";

const concurrency = 2;
// Private parent identity for tool-requested work. Unlike sourceAttempt this
// grants no permission to read a transcript, wait for a patch or attach files.
export const delegationSchema = z.object({
  turnId: TurnIdSchema, threadId: ThreadIdSchema, runAttemptId: RunAttemptIdSchema,
}).strict();
export type Delegation = z.infer<typeof delegationSchema>;
const entrySchema = z.object({
  delegation: delegationSchema.optional(),
  // Only the approved lead tool can authorize one additional BYOK call.
  // Explicit retries of individual reviewers never renew this permission.
  leadReturn: z.discriminatedUnion("state", [
    z.object({ state: z.literal("waiting") }).strict(),
    z.object({ state: z.literal("dispatched"), until: z.number() }).strict(),
    z.object({ state: z.literal("unknown") }).strict(),
    z.object({ state: z.literal("completed"), output: z.string().min(1).max(16_000),
      usage: HarnessLeadUsageSchema.optional() }).strict(),
  ]).optional(),
  // Private, server-issued delivery intent. It survives the deletion of the
  // execution job, including a crash immediately after the final child CAS.
  delivery: z.object({
    owner: z.string().min(1),
    state: z.enum(["pending", "delivered", "suppressed", "expired"]),
    deadline: z.number(),
  }).strict().optional(),
  run: HarnessTeamRunSchema,
  context: z.string().max(31_000).optional(),
  sourceAttempt: z.object({ threadId: ThreadIdSchema, runAttemptId: RunAttemptIdSchema }).strict().optional(),
  preparedContext: z.string().max(31_000).optional(),
  job: z.object({ id: z.string(), deadline: z.number() }).strict().optional(),
  attempts: z.array(z.object({ commandId: z.string(), childId: z.string() }).strict()).max(64),
  lease: z.object({
    owner: z.string().min(1), expires: z.number(),
    batch: z.object({
      deadline: z.number(), dispatched: z.array(z.string()).max(concurrency),
    }).strict().optional(),
  }).strict().optional(),
}).strict();
const history = z.array(entrySchema).max(MAX_HARNESS_TEAM_RUNS);
export type Entry = z.infer<typeof entrySchema>;

const taskId = z.string().uuid();
export function visibleParentTasks(entries: Entry[], threadId: string) {
  return entries.filter(({ run, sourceAttempt, delegation }) =>
    taskId.safeParse(run.id).success && run.children.every(child => taskId.safeParse(child.id).success) &&
    (!delegation || delegation.threadId === threadId) &&
    (run.sourceTurnId ? sourceAttempt?.threadId === threadId : !sourceAttempt));
}

// Project only the identities required for lost response recovery. Prepared
// evidence, internal job identifiers and execution leases stay on the server.
export function teamReceipt({ run, sourceAttempt, attempts }: Entry) {
  return { ...run, sourceAttempt, retryReceipts: attempts.length ? attempts : undefined };
}

export function executionReceipt(entry: Entry) {
  const receipt = teamReceipt(entry);
  if (!entry.delivery) return receipt;
  const lead = entry.attempts.length ? undefined : entry.leadReturn;
  const closed = entry.delivery.state === "suppressed" || entry.delivery.state === "expired";
  const execution: HarnessReviewExecution = {
    placement: "hosted", capability: "saved_change_text_review",
    generation: entry.attempts.length, delivery: entry.delivery.state,
    leadSynthesis: closed && lead?.state === "waiting" ? "cancelled" :
      closed && lead?.state === "dispatched" ? "unknown" : lead?.state,
    leadUsage: lead?.state === "completed" ? lead.usage : undefined,
    tasks: entry.run.children.map(child => {
      const childId = child.id;
      switch (child.state) {
        case "queued":
          return { childId, state: entry.run.sourceStatus === "waiting" || child.role === "synthesis"
            ? "blocked" : "accepted" };
        case "running":
          return { childId, state: entry.lease?.batch?.dispatched.includes(childId) ? "running" : "preparing" };
        case "interrupted": return { childId, state: "unknown" };
        case "stopped": return { childId, state: "cancelled" };
        case "failed":
        case "completed": return { childId, state: child.state };
      }
    }),
  };
  return { ...receipt, execution };
}

export const active = (child: HarnessTeamChild) => child.state === "running" || child.state === "queued";
const conflict = (message: string) => new AppServerOperationError(409, "conflict", message, undefined, false);
export const jobLifetime = 60 * 60_000;
const sourceWait = 30 * 60_000;
const leaseLifetime = 90_000;
const batchLifetime = 10 * 60_000;
// Each original child and explicit retry authorizes at most one generation.
const generationLimit = 12;

export function unavailable(entry: Entry, error: string) {
  entry.run.sourceStatus = "unavailable";
  for (const child of entry.run.children) {
    if (active(child)) {
      child.state = "failed";
      child.error = error.slice(0, 512);
    }
  }
}

function reconcile(entry: Entry) {
  const expired = entry.job && entry.job.deadline <= Date.now();
  if (entry.run.sourceStatus === "waiting" && (expired || Date.parse(entry.run.createdAt) + sourceWait <= Date.now()))
    unavailable(entry, "Timed out waiting for the original turn. Start a new review.");
  const lease = entry.lease;
  const batch = lease?.batch;
  const timedOut = batch && batch.deadline <= Date.now();
  if (lease && (lease.expires <= Date.now() || timedOut)) {
    // Only a durable record proving generation never started permits replay.
    // An absent dispatch list leaves the outcome uncertain.
    for (const child of entry.run.children) {
      if (child.state === "running" && batch && !timedOut && !expired && !batch.dispatched.includes(child.id))
        child.state = "queued";
    }
    delete entry.lease;
  }
  const lead = entry.run.children.find(child => child.role === "lead");
  for (const child of entry.run.children) {
    if (!active(child)) continue;
    if (child.role === "synthesis" && entry.run.children.some(item =>
      item.role === "reviewer" && (item.state === "stopped" || item.state === "interrupted"))) {
      child.state = "stopped";
      child.error = "A required review was stopped or interrupted.";
    } else if (lead && !active(lead) && lead.state !== "completed") {
      child.state = "stopped";
      child.error = "Lead proposal unavailable.";
    } else if (expired || (!entry.lease && (child.state === "running" || !entry.job))) {
      child.state = "interrupted";
      child.error = expired || timedOut ? "Execution time limit reached. No automatic retry."
        : "Execution lost contact. This request will not be repeated.";
    }
  }
  if (!entry.run.children.some(child => child.state === "running")) delete entry.lease;
  if (!entry.run.children.some(active)) {
    if (entry.run.sourceStatus === "waiting") delete entry.run.sourceStatus;
    delete entry.job;
    if (entry.delivery?.state === "pending" && entry.delivery.deadline <= Date.now())
      entry.delivery.state = "expired";
  }
}

export function stopTeam(entries: Entry[], command: Extract<HarnessTeamCommand, { type: "stop" }>) {
  const entry = entries.find(item => item.run.id === command.runId);
  const selected = entry?.run.children.filter(child => !command.childId || child.id === command.childId);
  if (!selected?.length) throw conflict("Team run or child not found.");
  if (!command.childId && entry?.delivery?.state === "pending")
    entry.delivery.state = "suppressed";
  for (const child of selected) if (active(child)) child.state = "stopped";
}

export function admit(entries: Entry[], command: Exclude<HarnessTeamCommand, { type: "stop" }>, id: string,
  delegation?: Delegation, reviewedBuild = false, returnToLead = false) {
  const job = { id, deadline: Date.now() + jobLifetime };
  const entry = entries.find(item => item.run.id === command.runId);
  if (returnToLead && (!reviewedBuild || command.type !== "start" || command.synthesis))
    throw conflict("Choose one approved synthesis destination.");
  if (reviewedBuild && (delegation || command.type !== "start" || !command.sourceAttempt ||
      !command.sourceTurnId || command.context !== undefined || command.replyTo || command.lead ||
      !command.reviewers.length || command.reviewers.some(target => !target.publicFree) ||
      (command.synthesis && !command.synthesis.publicFree)))
    throw conflict("Invalid saved change review.");
  // One agent-authorized fan-out per attempt across both kinds of tool.
  // A different run ID is a new spend, even if a tool response was lost.
  const attempt = delegation?.runAttemptId ?? (command.type === "start" && command.sourceAttempt?.runAttemptId);
  if (attempt && entries.some(item => item !== entry &&
      (item.delegation?.runAttemptId === attempt ||
        ((reviewedBuild || delegation || item.delivery) && item.sourceAttempt?.runAttemptId === attempt))))
    throw conflict("This attempt already requested a review.");
  if (delegation) {
    if (command.type !== "start" || command.context !== undefined || command.sourceTurnId || command.replyTo ||
        command.lead || command.synthesis || command.reviewers.length !== 1 || !command.reviewers[0]?.publicFree)
      throw conflict("Invalid delegated review.");
  }
  if (command.type === "start" && entry) {
    if (!!entry.delivery !== reviewedBuild || !!entry.leadReturn !== returnToLead ||
        JSON.stringify(entry.delegation) !== JSON.stringify(delegation))
      throw conflict("Review parent changed.");
    const { run, context } = entry;
    const original = HarnessTeamCommandSchema.safeParse({
      type: "start", runId: run.id, prompt: run.prompt, context, sourceTurnId: run.sourceTurnId, sourceAttempt: entry.sourceAttempt, replyTo: run.replyTo,
      lead: run.children.find(child => child.role === "lead")?.target,
      reviewers: run.children.filter(child => child.role === "reviewer").map(child => child.target),
      synthesis: run.children.find(child => child.role === "synthesis")?.target,
    });
    if (!original.success || JSON.stringify(command) !== JSON.stringify(original.data)) throw conflict("Team run ID already used.");
    return;
  }
  if (command.type === "retry") {
    const previous = entries.find(item => item.attempts.some(a => a.commandId === command.commandId));
    if (previous) {
      if (previous !== entry || !previous.attempts.some(a => a.commandId === command.commandId && a.childId === command.childId))
        throw conflict("Retry ID already used.");
      return;
    }
  }
  if (entries.some(item => item.job || item.lease)) throw conflict("A team is already running in this conversation.");
  if (command.type === "retry") {
    const child = entry?.run.children.find(item => item.id === command.childId);
    if (!entry || !child || child.role === "lead" || child.state !== "failed")
      throw conflict("Only a failed reviewer or synthesis can be retried.");
    if (entry.delivery?.state === "pending")
      throw conflict("Wait for the current review result before retrying.");
    if (!child.target.accountRevision)
      throw conflict("Choose the account again in a new review before retrying.");
    if (entry.run.sourceTurnId && (!entry.sourceAttempt || entry.run.sourceStatus !== "ready" || !entry.preparedContext))
      throw conflict("Original turn unavailable. Start a new review.");
    if (child.role === "synthesis" && !canSynthesizeTeam(entry.run))
      throw conflict("Synthesis requires a complete proposal (if selected) and all reviews.");
    if (entry.run.children.length + entry.attempts.length >= generationLimit)
      throw conflict("Team generation limit reached. Start a new run.");
    entry.attempts.push({ commandId: command.commandId, childId: child.id });
    child.state = "queued";
    delete child.error;
    entry.job = job;
    if (entry.delivery) entry.delivery = pendingDelivery(job);
    return;
  }
  // Never evict a receipt and accidentally authorize the same spend again.
  if (entries.length >= MAX_HARNESS_TEAM_RUNS) throw conflict("Team history full. Start a new conversation.");
  const { runId, prompt, sourceTurnId, sourceAttempt, replyTo, context, lead, reviewers, synthesis } = command;
  if ([lead, ...reviewers, synthesis].some(target => target && !target.accountRevision))
    throw conflict("Refresh connected models and confirm each account before starting a review.");
  if (containsTeamCredential(prompt, context ?? ""))
    throw conflict("Possible credentials in shared input. Use safe excerpts.");
  if (replyTo) {
    const parent = entries.find(item => item.run.id === replyTo.runId);
    const source = parent?.run.children.find(child => child.id === replyTo.childId);
    if (source?.state !== "completed" || !source.output || source.output !== context)
      throw conflict("The original agent reply could not be confirmed in this conversation.");
  }
  const children: HarnessTeamChild[] = [];
  if (lead) children.push({ id: crypto.randomUUID(), role: "lead", target: lead, state: "queued" });
  for (const target of reviewers)
    children.push({ id: crypto.randomUUID(), role: "reviewer", target, state: "queued" });
  if (synthesis) children.push({ id: crypto.randomUUID(), role: "synthesis", target: synthesis, state: "queued" });
  entries.unshift({
    run: { id: runId, prompt, sourceTurnId, replyTo, sourceStatus: sourceAttempt ? "waiting" : undefined, createdAt: new Date().toISOString(), children },
    context, sourceAttempt, delegation, attempts: [], job,
    delivery: reviewedBuild ? pendingDelivery(job) : undefined,
    leadReturn: returnToLead ? { state: "waiting" } : undefined,
  });
}

function pendingDelivery(job: { id: string; deadline: number }) {
  return { owner: job.id, state: "pending" as const, deadline: job.deadline + 5 * 60_000 };
}

export async function openTeamStore(bucket: R2Bucket, userId: string, scope: HarnessTeamScope) {
  const identity = [userId, scope.workspaceId, scope.environmentId, scope.sessionId];
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(identity)));
  const key = "harness-teams/v1/" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");

  // Only pure state transitions may be retried here. External calls happen
  // after a successful write and are fenced by a unique execution owner.
  async function transact(change?: (entries: Entry[]) => void) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const object = await bucket.get(key);
      const entries = object ? history.parse(await object.json()) : [];
      const before = JSON.stringify(entries);
      entries.forEach(reconcile);
      change?.(entries);
      entries.forEach(reconcile);
      const after = JSON.stringify(entries);
      if (before === after) return { entries, etag: object?.etag };
      const saved = await bucket.put(key, after, {
        onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
      });
      if (saved) return { entries, etag: saved.etag };
    }
    throw conflict("Team state changed concurrently. Read the conversation again.");
  }

  async function update(change?: (entries: Entry[]) => void) {
    return (await transact(change)).entries;
  }

  // An unchanged object can still need reconciliation when a deadline passes.
  async function readSnapshot(previous?: { etag: string; expires: number }) {
    if (previous && previous.expires > Date.now() &&
        (await bucket.head(key))?.etag === previous.etag && previous.expires > Date.now()) return null;
    const { entries, etag } = await transact();
    let expires = Date.now() + 60_000;
    for (const { run, job, lease, delivery } of entries) {
      if (run.sourceStatus === "waiting") expires = Math.min(expires, Date.parse(run.createdAt) + sourceWait);
      if (job) expires = Math.min(expires, job.deadline);
      if (lease) expires = Math.min(expires, lease.expires, lease.batch?.deadline ?? Infinity);
      if (delivery?.state === "pending") expires = Math.min(expires, delivery.deadline);
    }
    return { entries, etag, expires };
  }

  // Claim one bounded batch. A competing wake cannot inherit this lease,
  // even when it carries the same durable job ID.
  async function claim(jobId: string, owner: string) {
    const entries = await update(items => {
      const entry = items.find(item => item.job?.id === jobId);
      if (!entry?.job || entry.lease || entry.run.sourceStatus === "waiting") return;
      if (entry.run.sourceTurnId && (!entry.sourceAttempt || entry.run.sourceStatus !== "ready" || !entry.preparedContext))
        return unavailable(entry, "Missing original review context. Start a new review.");
      const role = (["lead", "reviewer", "synthesis"] as const).find(role =>
        entry.run.children.some(child => child.role === role && child.state === "queued"));
      if (!role) return;
      const deadline = Math.min(entry.job.deadline, Date.now() + batchLifetime);
      entry.lease = {
        owner, expires: Math.min(deadline, Date.now() + leaseLifetime),
        batch: { deadline, dispatched: [] },
      };
      const queued = entry.run.children.filter(child => child.role === role && child.state === "queued");
      for (const child of queued.slice(0, concurrency)) child.state = "running";
    });
    return entries.find(entry => entry.lease?.owner === owner);
  }

  async function owned(owner: string, change?: (entry: Entry) => void) {
    const entries = await update(items => {
      const entry = items.find(item => item.lease?.owner === owner);
      if (!entry) return;
      if (entry.lease?.batch && entry.lease.expires - Date.now() < leaseLifetime / 2)
        entry.lease.expires = Math.min(entry.lease.batch.deadline, Date.now() + leaseLifetime);
      change?.(entry);
    });
    return entries.find(entry => entry.lease?.owner === owner);
  }
  // Linearize dispatch against stop and lease takeover. Never infer success
  // from an existing marker, including after a lost R2 write response.
  async function reserve(owner: string, childId: string) {
    let reserved = false;
    const entry = await owned(owner, current => {
      const batch = current.lease?.batch;
      reserved = false;
      if (!batch || batch.dispatched.includes(childId) ||
          !current.run.children.some(child => child.id === childId && child.state === "running")) return;
      batch.dispatched.push(childId);
      reserved = true;
    });
    return reserved && !!entry?.lease && entry.lease.expires > Date.now();
  }

  // Poll metadata between heartbeats. Avoid downloading and parsing all
  // prior proposals on every cancellation check in a long-running request.
  let version: string | undefined;
  let renewAt = 0;
  async function observe(owner: string) {
    const current = await bucket.head(key);
    if (!current) throw conflict("Team state unavailable.");
    if (current.etag === version && Date.now() < renewAt) return null;
    version = current.etag;
    const entry = await owned(owner);
    renewAt = (entry?.lease?.expires ?? 0) - leaseLifetime / 2;
    return entry;
  }
  // The parent can stop while admission is crossing the queue. Persist that
  // receipt independently of the children visible at interrupt time.
  async function stopKey({ threadId, turnId, runAttemptId }: Delegation) {
    return "harness-team-stop/v1/" + await sha256Hex(JSON.stringify([...identity, threadId, turnId, runAttemptId]));
  }
  async function recordStop(parent: Delegation) {
    await bucket.put(await stopKey(parent), "stopped");
  }
  async function parentStopped(parent: Delegation) {
    return Boolean(await bucket.head(await stopKey(parent)));
  }
  return { update, readSnapshot, claim, owned, observe, reserve, recordStop, parentStopped };
}
export type TeamStore = Awaited<ReturnType<typeof openTeamStore>>;
