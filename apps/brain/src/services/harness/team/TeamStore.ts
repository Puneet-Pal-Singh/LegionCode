import type { R2Bucket } from "@cloudflare/workers-types";
import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  canSynthesizeTeam, HarnessTeamRunSchema, MAX_HARNESS_TEAM_RUNS,
  type HarnessTeamChild, type HarnessTeamCommand, type HarnessTeamScope,
} from "@repo/platform-protocol";
import { z } from "zod";

const entrySchema = z.object({
  run: HarnessTeamRunSchema,
  context: z.string().max(31_000).optional(),
  attempts: z.array(z.object({ commandId: z.string(), childId: z.string() }).strict()).max(64),
  lease: z.object({ owner: z.string(), expires: z.number() }).strict().optional(),
}).strict();
const history = z.array(entrySchema).max(MAX_HARNESS_TEAM_RUNS);
export type Entry = z.infer<typeof entrySchema>;
export const active = (child: HarnessTeamChild) => child.state === "running" || child.state === "queued";
const conflict = (message: string) => new AppServerOperationError(409, "conflict", message, undefined, false);
const lease = (owner: string) => ({ owner, expires: Date.now() + 90_000 });

function reconcile(entry: Entry) {
  const lead = entry.run.children.find(child => child.role === "lead");
  for (const child of entry.run.children) {
    if (!active(child)) continue;
    if (lead && !active(lead) && lead.state !== "completed") {
      child.state = "stopped";
      child.error = "Lead proposal unavailable.";
    } else if (!entry.lease || entry.lease.expires <= Date.now()) {
      child.state = "interrupted";
      child.error = "Execution lost contact. This request will not be repeated.";
    }
  }
  if (!entry.run.children.some(active)) delete entry.lease;
}

export function admit(entries: Entry[], command: HarnessTeamCommand, owner: string) {
  const entry = entries.find(item => item.run.id === command.runId);
  if (command.type === "stop") {
    const selected = entry?.run.children.filter(child => !command.childId || child.id === command.childId);
    if (!selected?.length) throw conflict("Team run or child not found.");
    for (const child of selected) if (active(child)) child.state = "stopped";
    return;
  }
  if (command.type === "start" && entry) {
    const { run, context } = entry;
    const original = {
      type: "start", runId: run.id, prompt: run.prompt, context, sourceTurnId: run.sourceTurnId, replyTo: run.replyTo,
      lead: run.children.find(child => child.role === "lead")?.target,
      reviewers: run.children.filter(child => child.role === "reviewer").map(child => child.target),
      synthesis: run.children.find(child => child.role === "synthesis")?.target,
    };
    if (JSON.stringify(command) !== JSON.stringify(original)) throw conflict("Team run ID already used.");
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
  if (entries.some(item => item.lease)) throw conflict("A team is already running in this conversation.");
  if (command.type === "retry") {
    const child = entry?.run.children.find(item => item.id === command.childId);
    if (!entry || !child || child.role === "lead" || child.state !== "failed")
      throw conflict("Only a failed reviewer or synthesis can be retried.");
    if (child.role === "synthesis" && !canSynthesizeTeam(entry.run))
      throw conflict("Synthesis requires a complete proposal (if selected) and all reviews.");
    if (entry.attempts.length >= 64) throw conflict("Team retry limit reached.");
    entry.attempts.push({ commandId: command.commandId, childId: child.id });
    child.state = "queued";
    delete child.error;
    entry.lease = lease(owner);
    return;
  }
  // Never evict a receipt and accidentally authorize the same spend again.
  if (entries.length >= MAX_HARNESS_TEAM_RUNS) throw conflict("Team history full. Start a new conversation.");
  const { runId, prompt, sourceTurnId, replyTo, context, lead, reviewers, synthesis } = command;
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
    run: { id: runId, prompt, sourceTurnId, replyTo, createdAt: new Date().toISOString(), children },
    context, attempts: [], lease: lease(owner),
  });
}

export async function openTeamStore(bucket: R2Bucket, userId: string, scope: HarnessTeamScope) {
  const identity = [userId, scope.workspaceId, scope.environmentId, scope.sessionId];
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(identity)));
  const key = "harness-teams/v1/" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");

  // Only pure state transitions may be retried here. External calls happen
  // after a successful write and are fenced by a unique execution owner.
  async function update(change?: (entries: Entry[]) => void) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const object = await bucket.get(key);
      const entries = object ? history.parse(await object.json()) : [];
      const before = JSON.stringify(entries);
      entries.forEach(reconcile);
      change?.(entries);
      entries.forEach(reconcile);
      const after = JSON.stringify(entries);
      if (before === after || await bucket.put(key, after, {
        onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
      })) return entries;
    }
    throw conflict("Team state changed concurrently. Read the conversation again.");
  }

  async function owned(owner: string, change?: (entry: Entry) => void) {
    const entries = await update(items => {
      const entry = items.find(item => item.lease?.owner === owner);
      if (!entry) return;
      if (entry.lease && entry.lease.expires - Date.now() < 45_000) entry.lease = lease(owner);
      change?.(entry);
    });
    return entries.find(entry => entry.lease?.owner === owner);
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
    renewAt = (entry?.lease?.expires ?? 0) - 45_000;
    return entry;
  }
  return { update, owned, observe };
}
export type TeamStore = Awaited<ReturnType<typeof openTeamStore>>;
