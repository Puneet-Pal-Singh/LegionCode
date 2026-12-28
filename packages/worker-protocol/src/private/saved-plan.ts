import { ResumeWorkspaceSnapshotRefSchema, RunAttemptIdSchema, RunIdSchema, TaskCheckoutIdSchema,
  ThreadIdSchema, TurnIdSchema, UserIdSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";

export const SAVED_PLAN_PATH = "/api/v1/session/saved-plan";

const scope = z.object({
  runId: RunIdSchema, workspaceId: WorkspaceIdSchema, threadId: ThreadIdSchema,
  turnId: TurnIdSchema, runAttemptId: RunAttemptIdSchema, root: z.string(),
}).strict();

const savedIntent = <M extends "plan" | "build">(mode: M) => z.object({
  mode: z.literal(mode), environment: z.null(), brainSessionId: z.string().min(1).max(256),
  userId: UserIdSchema, workspaceScope: scope, checkoutId: TaskCheckoutIdSchema,
  repository: z.object({ owner: z.string(), name: z.string(), authorizedCommitId: z.string() }).strict(),
  branch: z.string(), baseTreeSha: z.string(), snapshot: ResumeWorkspaceSnapshotRefSchema,
}).strict().refine(input => input.branch === "task/" + input.checkoutId &&
  input.workspaceScope.root === "/home/sandbox/checkouts/" + input.checkoutId);
export const SavedPlanIntentSchema = savedIntent("plan");
export type SavedPlanIntent = z.infer<typeof SavedPlanIntentSchema>;

export const SavedBuildIntentSchema = savedIntent("build");
export type SavedBuildIntent = z.infer<typeof SavedBuildIntentSchema>;

export function savedBuildRequestId(intent: SavedBuildIntent) {
  return digest(JSON.stringify(SavedBuildIntentSchema.parse(intent)));
}

async function digest(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function savedCheckoutId(workspaceId: string, runAttemptId: string) {
  return TaskCheckoutIdSchema.parse("checkout_" + (await digest(JSON.stringify([workspaceId, runAttemptId]))).slice(0, 48));
}

export const savedPlanCheckoutId = savedCheckoutId;

export function savedPlanRequestId(intent: SavedPlanIntent) {
  return digest(JSON.stringify(SavedPlanIntentSchema.parse(intent)));
}

// The capacity owner supplies a unique UUID at boot. The persisted checkout
// lease therefore pins the physical generation independently of later replies.
export const SavedPlanReservationSchema = z.string().uuid();
export function savedPlanLeaseId(reservationId: string) {
  return "lease_" + reservationId;
}

// No session token travels in a receipt. Only an exact original borrow can obtain one.
export const SavedPlanReceiptSchema = z.object({
  requestId: z.string().regex(/^[a-f0-9]{64}$/),
  reservationId: SavedPlanReservationSchema,
  sessionId: z.string().regex(/^sess_[0-9]+_[a-f0-9]{16}$/),
  leaseId: z.string().regex(/^lease_[a-f0-9-]{36}$/),
  sandboxId: z.string().regex(/^sb-[a-f0-9]{60}$/),
  generation: z.literal(0), expiresAt: z.number().int().positive(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/), treeSha: z.string().regex(/^[a-f0-9]{40}$/),
}).strict().refine(value => value.leaseId === savedPlanLeaseId(value.reservationId), "Plan reservation mismatch");
export type SavedPlanReceipt = z.infer<typeof SavedPlanReceiptSchema>;
