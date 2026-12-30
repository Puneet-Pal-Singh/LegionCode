import { isCloudExploreRun, ThreadIdSchema, type HostedSession } from "@repo/platform-protocol";
import { z } from "zod";
import type { WorkflowRequest } from "./turn-workflow-projection.js";

const sessionId = z.string().uuid();
const pair = z.tuple([
  z.object({ where: z.literal("Local"), id: ThreadIdSchema.optional(), status: z.string() }),
  z.object({ where: z.literal("Cloud"), id: sessionId.optional(), status: z.string() }),
]);

const assignment = z.number().int().min(1).max(2);
const decisions = z.array(z.union([
  z.object({ assignment, route: z.literal("unknown"), status: z.literal("unknown") }).strict(),
  z.object({ assignment, route: z.literal("skip"), status: z.literal("skipped") }).strict(),
  z.object({
    assignment, route: z.enum(["build", "explore"]), edited: z.boolean().nullable(),
    status: z.enum(["admitted", "unconfirmed"]), sessionId,
  }).strict(),
])).min(1).max(2).refine(rows => {
  const ids = rows.flatMap(row => "sessionId" in row ? [row.sessionId] : []);
  return new Set(ids).size === ids.length && rows.every((row, i) => row.assignment === i + 1);
});

const reviewHeader = "Cloud review. Do not start additional work or run skipped assignments locally.";
const uncertain = " Unconfirmed requests require checking Recents.";

// Keep the bounded parent answer free of assignment text, including user edits.
export function cloudReviewReceipt(
  original: readonly string[],
  workers: readonly { sessionId: string; dispatch: NonNullable<HostedSession["dispatch"]> }[],
  review?: { tasks: readonly string[]; admitted: ReadonlySet<string> },
) {
  // A recovered session alone proves neither admission nor the decision for a missing slot.
  const result = decisions.parse(original.map((text, index) => {
    const assignment = index + 1;
    const worker = workers.find(job => job.dispatch.worker === assignment);
    if (!worker) return review ? { assignment, route: "skip", status: "skipped" }
      : { assignment, route: "unknown", status: "unknown" };
    return {
      assignment, sessionId: worker.sessionId,
      route: isCloudExploreRun(worker.dispatch.runId) ? "explore" : "build",
      edited: review ? review.tasks[index]?.trim() !== text.trim() : null,
      status: review?.admitted.has(worker.sessionId) ? "admitted" : "unconfirmed",
    };
  }));
  const warning = result.some(row => row.status === "unconfirmed") ? uncertain : "";
  return reviewHeader + warning + "\n" + JSON.stringify(result);
}

// Only persisted answers to launch requests can contribute links. Keep the
// original receipt format readable when replaying older conversations.
export function startedChats(request?: WorkflowRequest) {
  if (!request?.form || request.state !== "answered") return [];
  const { chatExchange, cloudAssignments } = request.form;
  if (chatExchange?.action === "start_child_chats") {
    const answer = request.answers.find(a => a.questionId === "chatExchange")?.value;
    const [header, json, extra] = answer?.split("\n") ?? [];
    if (!header || !/^(Child chats admitted|Incomplete launch)\./u.test(header) || !json || extra !== undefined) return [];
    try {
      return pair.parse(JSON.parse(json)).flatMap(row => row.id && row.status === "Admitted"
        ? [{ id: String(row.id), local: row.where === "Local" }] : []);
    } catch { return []; }
  }
  if (!cloudAssignments) return [];
  const answer = request.answers.find(a => a.questionId === "cloudDispatch")?.value;
  if (answer?.startsWith(reviewHeader)) {
    const [header, json, extra] = answer.split("\n");
    if (!json || extra !== undefined || (header !== reviewHeader && header !== reviewHeader + uncertain)) return [];
    try {
      const rows = decisions.parse(JSON.parse(json));
      if (rows.length !== cloudAssignments.length) return [];
      return rows.flatMap(row => row.status === "admitted" ? [{ id: row.sessionId, local: false }] : []);
    } catch { return []; }
  }
  const ids = /^Admitted workers ([\da-f-]+(?:, [\da-f-]+)*)(?:\. Unconfirmed requests |$)/iu.exec(answer ?? "")?.[1];
  if (!ids) return [];
  const parsed = z.array(sessionId).max(2).safeParse(ids.split(", "));
  return parsed.success ? parsed.data.map(id => ({ id, local: false })) : [];
}
