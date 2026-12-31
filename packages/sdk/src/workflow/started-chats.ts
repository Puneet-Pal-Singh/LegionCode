import { isCloudExploreRun, ThreadIdSchema, type HostedSession } from "@repo/platform-protocol";
import { z } from "zod";
import type { WorkflowRequest } from "./turn-workflow-projection.js";

const sessionId = z.string().uuid();
const pair = z.tuple([
  z.object({ where: z.literal("Local"), id: ThreadIdSchema.optional(), status: z.string() }),
  z.object({ where: z.literal("Cloud"), id: sessionId.optional(), status: z.string() }),
]);

const assignment = z.number().int().min(1).max(4);
const decisions = z.array(z.union([
  z.object({ assignment, route: z.literal("unknown"), status: z.literal("unknown") }).strict(),
  z.object({ assignment, route: z.literal("local"), status: z.literal("retained") }).strict(),
  z.object({ assignment, route: z.literal("skip"), status: z.literal("skipped") }).strict(),
  z.object({
    assignment, route: z.enum(["build", "explore"]), edited: z.boolean().nullable(),
    status: z.enum(["admitted", "unconfirmed"]), sessionId,
  }).strict(),
])).min(1).max(4).refine(rows => {
  const ids = rows.flatMap(row => "sessionId" in row ? [row.sessionId] : []);
  return new Set(ids).size === ids.length && rows.every((row, i) => row.assignment === i + 1);
});

const reviewHeader = "Cloud review. Do not start additional work or run skipped assignments locally.";
const localHeader = "Cloud review. Only retained original assignments may continue in this local parent under existing permissions. Do not delegate or run other assignments.";
const uncertain = " Unconfirmed requests require checking Recents.";

// Keep the bounded parent answer free of assignment text, including user edits.
export function cloudReviewReceipt(
  original: readonly string[],
  workers: readonly { sessionId: string; dispatch: NonNullable<HostedSession["dispatch"]> }[],
  review?: { tasks?: readonly string[]; admitted: ReadonlySet<string>;
    routes?: readonly ("local" | "skip" | "build" | "explore")[] },
) {
  // A recovered session alone proves neither admission nor the decision for a missing slot.
  const saved = workers[0]?.dispatch.review;
  const consistent = saved?.length === original.length && workers.every(({ sessionId, dispatch }) => {
    const slot = saved[dispatch.worker - 1];
    return slot && "sessionId" in slot && slot.sessionId === sessionId &&
      JSON.stringify(dispatch.review) === JSON.stringify(saved);
  });
  const result = decisions.parse(original.map((text, index) => {
    const assignment = index + 1;
    const worker = workers.find(job => job.dispatch.worker === assignment);
    if (!worker) {
      const slot = consistent ? saved?.[index] : undefined;
      const route = slot?.route ?? review?.routes?.[index];
      if (route === "local") return { assignment, route, status: "retained" };
      if (route === "skip") return { assignment, route, status: "skipped" };
      if (slot && "sessionId" in slot)
        return { assignment, route, edited: null, sessionId: slot.sessionId, status: "unconfirmed" };
      return { assignment, route: "unknown", status: "unknown" };
    }
    return {
      assignment, sessionId: worker.sessionId,
      route: isCloudExploreRun(worker.dispatch.runId) ? "explore" : "build",
      edited: review?.tasks ? review.tasks[index]?.trim() !== text.trim() : null,
      status: review?.admitted.has(worker.sessionId) ? "admitted" : "unconfirmed",
    };
  }));
  const warning = result.some(row => row.status === "unconfirmed") ? uncertain : "";
  return (result.some(row => row.route === "local") ? localHeader : reviewHeader) + warning + "\n" + JSON.stringify(result);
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
  const rows = reviewRows(request);
  if (rows) return rows.flatMap(row => row.status === "admitted" ? [{ id: row.sessionId, local: false }] : []);
  const ids = /^Admitted workers ([\da-f-]+(?:, [\da-f-]+)*)(?:\. Unconfirmed requests |$)/iu.exec(answer ?? "")?.[1];
  if (!ids) return [];
  const parsed = z.array(sessionId).max(2).safeParse(ids.split(", "));
  return parsed.success && parsed.data.length <= cloudAssignments.length && new Set(parsed.data).size === parsed.data.length ? parsed.data.map(id => ({ id, local: false })) : [];
}

function reviewRows(request: WorkflowRequest) {
  const tasks = request.form?.cloudAssignments;
  const answer = request.answers[0];
  if (!tasks || request.state !== "answered" || request.answers.length !== 1 || answer?.questionId !== "cloudDispatch") return;
  const [header, json, extra] = answer.value.split("\n");
  if (!json || extra !== undefined) return;
  try {
    const rows = decisions.parse(JSON.parse(json));
    const expected = rows.some(row => row.status === "retained") ? localHeader : reviewHeader;
    const warning = rows.some(row => row.status === "unconfirmed") ? uncertain : "";
    if (rows.length === tasks.length && header === expected + warning) return rows;
  } catch { return; }
}

// Roster consumers supply the authenticated parent scope. A receipt alone
// cannot establish ownership, and a saved session alone cannot prove launch.
type Dispatch = NonNullable<HostedSession["dispatch"]>;
startedChats.roster = (request: WorkflowRequest, parent: Pick<Dispatch, "owner" | "source" | "turnId" | "attemptId"> &
  { workspaceId: string; sessions: readonly HostedSession[] }) => {
  const rows = reviewRows(request) ?? [];
  const remote = rows.flatMap(row => {
    if (row.status !== "admitted") return [];
    const session = parent.sessions.find(item => item.id === row.sessionId);
    const dispatch = session?.dispatch;
    if (!session || session.archivedAt || session.userId !== parent.owner || session.workspaceId !== parent.workspaceId ||
        !dispatch || dispatch.owner !== parent.owner || dispatch.source.kind !== parent.source.kind ||
        dispatch.source.id !== parent.source.id || dispatch.turnId !== parent.turnId || dispatch.attemptId !== parent.attemptId ||
        dispatch.proposalId !== request.requestId || dispatch.worker !== row.assignment ||
        isCloudExploreRun(dispatch.runId) !== (row.route === "explore")) return [];
    const slot = dispatch.review?.[row.assignment - 1];
    if (dispatch.review && (!slot || !("sessionId" in slot) || slot.sessionId !== session.id)) return [];
    return [{ id: session.id, assignment: row.assignment, role: row.route, runId: dispatch.runId }];
  });
  return {
    remote, admitted: remote.length,
    unconfirmed: rows.filter(row => row.status === "unconfirmed").length,
    skipped: rows.filter(row => row.status === "skipped").length,
    retained: parent.source.kind === "local" ? rows.filter(row => row.status === "retained").length : 0,
  };
};
