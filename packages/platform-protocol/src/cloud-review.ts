import { z } from "zod";
import { ThreadIdSchema, RunAttemptIdSchema, TurnIdSchema } from "./ids.js";
import { type HostedSession, CloudDispatchSchema, isCloudExploreRun, isReviewedCloudRun } from "./hosted-sessions.js";

const privateText = z.string().trim().min(1).max(4096).refine(text =>
  !/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:password|api[_-]?key|token|secret|authorization)\s*[:=]|\b(?:gh[pousr]_|github_pat_|sk-[a-zA-Z0-9])[a-zA-Z0-9_-]{14,}|\bbearer\s+\S+/iu.test(text),
"Remove credentials from the assignment");
export const PrivateAssignments = z.array(privateText).min(1).max(4)
  .refine(tasks => new Set(tasks).size === tasks.length, "Duplicate assignment");
export const AssignmentReferences = z.array(z.string().uuid()).min(1).max(4)
  .refine(ids => new Set(ids).size === ids.length);

const remote = z.object({
  route: z.enum(["explore", "build"]), text: privateText,
  sessionId: z.string().uuid(), dispatch: CloudDispatchSchema,
}).strict();
export const CloudReviewDecisionSchema = z.object({
  id: z.string().uuid(),
  slots: z.array(z.union([z.object({ route: z.enum(["local", "skip"]) }).strict(), remote])).min(1).max(4),
  target: z.object({
    owner: z.string().min(1).max(128), workspaceId: z.string().uuid(), report: z.boolean(),
    selection: z.object({ providerId: z.string().optional(), modelId: z.string().optional() }).strict().optional(),
  }).strict().optional(),
}).strict().refine(({ slots, target }) => {
  const jobs = slots.flatMap(slot => "dispatch" in slot ? [slot] : []);
  if (!!jobs.length !== !!target || new Set(jobs.map(job => job.text)).size !== jobs.length) return false;
  const manifest = slots.map(slot => "dispatch" in slot
    ? { route: slot.route, sessionId: slot.sessionId, requestId: slot.dispatch.requestId,
        environmentId: slot.dispatch.destination.environmentId, snapshotId: slot.dispatch.destination.snapshotId } : slot);
  return slots.every((slot, index) => {
    if (!("dispatch" in slot)) return true;
    const { dispatch } = slot;
    return isReviewedCloudRun(dispatch.runId) && !!dispatch.reportToParent === target?.report && dispatch.worker === index + 1 && dispatch.owner === target?.owner &&
      isCloudExploreRun(dispatch.runId) === (slot.route === "explore") &&
      JSON.stringify(dispatch.review) === JSON.stringify(manifest);
  });
}, "Inconsistent review slots");
export type CloudReviewDecision = z.infer<typeof CloudReviewDecisionSchema>;

// Private request and reply on the authenticated question channel. Neither
// shape is a lifecycle payload. Reads never grant permission to launch.
const scope = z.object({
  turnId: TurnIdSchema, threadId: ThreadIdSchema, runAttemptId: RunAttemptIdSchema,
  requestId: z.string().min(1).max(160), refs: AssignmentReferences,
}).strict();
export const PrivateReviewRequestSchema = scope.extend({
  review: z.literal("cloud"), finalizeDeviceReview: z.string().uuid().optional(), reserve: CloudReviewDecisionSchema.optional(),
}).strict().refine(input => !(input.reserve && input.finalizeDeviceReview) && new TextEncoder().encode(JSON.stringify(input)).length <= 65536);
export const PrivateReviewResultSchema = scope.extend({
  deviceClosure: z.enum(["closing", "closed"]).optional(),
  assignments: PrivateAssignments, admitted: z.array(z.string().uuid()).max(4).optional(), decision: CloudReviewDecisionSchema.optional(),
}).strict();
export type PrivateReviewRequest = z.infer<typeof PrivateReviewRequestSchema>;
export type PrivateReviewResult = z.infer<typeof PrivateReviewResultSchema>;

export const cloudReviewHeader = "Cloud review. Do not start additional work or run skipped assignments locally.";
export const retainedReviewHeader = "Cloud review. Only retained original assignments may continue in this local parent under existing permissions. Do not delegate or run other assignments.";
export const uncertainReview = " Unconfirmed requests require checking Recents.";

export function reviewedAnswer(original: readonly string[], decision: CloudReviewDecision, admitted: ReadonlySet<string>) {
  const rows = decision.slots.map((slot, i) => {
    const assignment = i + 1;
    if (!("dispatch" in slot)) return { assignment, route: slot.route, status: slot.route === "local" ? "retained" : "skipped" };
    return { assignment, sessionId: slot.sessionId, route: slot.route, edited: slot.text !== original[i],
      status: admitted.has(slot.sessionId) ? "admitted" : "unconfirmed" };
  });
  return (rows.some(row => row.route === "local") ? retainedReviewHeader : cloudReviewHeader) +
    (rows.some(row => row.status === "unconfirmed") ? uncertainReview : "") + "\n" + JSON.stringify(rows);
}

export function cloudWorkerPrompt(text: string, dispatch?: HostedSession["dispatch"]) {
  return [
    text.trim(), "",
    ...(dispatch && isCloudExploreRun(dispatch.runId)
      ? ["Explore read-only. Trace the relevant code and cite file paths and lines. Report findings and verification gaps. Do not edit files or run builds."] : []),
    "Work only in this Cloud checkout. Follow the repository instructions and keep to your assigned scope.",
    "Keep the private task branch provided by the runtime. Do not switch branches or move HEAD.",
    "Do not push, publish, merge, deploy or delegate. Report the revision, changes, command results and any blockers.",
  ].join("\n");
}

// A device can only close a specific reviewed slot. This carries no prompt,
// supplies no execution authority and never interrupts an admitted worker.
export const CloseDeviceSlotSchema = z.object({
  review: z.literal("close-device-slot"),
  workspaceId: z.string().uuid(), sessionId: z.string().uuid(), dispatch: CloudDispatchSchema,
}).strict().refine(({ dispatch, sessionId }) => {
  const slot = dispatch.review?.[dispatch.worker - 1];
  return dispatch.source.kind === "local" && isReviewedCloudRun(dispatch.runId) &&
    !!slot && "sessionId" in slot && slot.sessionId === sessionId;
});
export type CloseDeviceSlot = z.infer<typeof CloseDeviceSlotSchema>;
export const DeviceSlotReceiptSchema = z.object({
  slot: CloseDeviceSlotSchema, admitted: z.boolean(),
}).strict();
export type DeviceSlotReceipt = z.infer<typeof DeviceSlotReceiptSchema>;
