import {
  cloudReviewHeader as reviewHeader, retainedReviewHeader as localHeader, uncertainReview as uncertain,
  CloudDispatchSchema, PrivateReviewRequestSchema,
  isCloudExploreRun, isReviewedCloudRun, turnIdFromRunId, ThreadIdSchema, TurnScopeBootstrapSchema, type HostedSession,
} from "@repo/platform-protocol";
export { reviewedAnswer as cloudReviewReceipt } from "@repo/platform-protocol";
import { z } from "zod";
import { ConversationScopeHttpError } from "../platform/conversation-scope-error.js";
import type { AppServerClient } from "../platform/app-server-client.js";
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

// Only persisted answers to launch requests can contribute links. Keep the
// original receipt format readable when replaying older conversations.
export function startedChats(request?: WorkflowRequest) {
  if (!request?.form || request.state !== "answered" || request.answers.length !== 1) return [];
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
  const legacy = /^Admitted workers ([\da-f-]+(?:, [\da-f-]+)*)(?:\. Unconfirmed requests ([\da-f-]+(?:, [\da-f-]+)*)\. Check Recents before retrying\. Do not start additional work\.)?$/iu.exec(answer ?? "");
  if (!legacy?.[1]) return [];
  const ids = legacy[1].split(", ");
  const all = [...ids, ...(legacy[2]?.split(", ") ?? [])];
  if (all.length > cloudAssignments.length || new Set(all).size !== all.length ||
      !z.array(sessionId).max(2).safeParse(all).success) return [];
  return ids.map(id => ({ id, local: false }));
}

function reviewRows(request: WorkflowRequest) {
  const tasks = request.form?.cloudAssignments;
  const answer = request.answers[0];
  if (!tasks || request.state !== "answered" || request.answers.length !== 1 || answer?.questionId !== "cloudDispatch") return;
  return startedChats.reviewReceipt(answer.value, tasks.length);
}

startedChats.reviewReceipt = (value: string, count: number) => {
  const [header, json, extra] = value.split("\n");
  if (!json || extra !== undefined) return;
  try {
    const rows = decisions.parse(JSON.parse(json));
    const expected = rows.some(row => row.status === "retained") ? localHeader : reviewHeader;
    const warning = rows.some(row => row.status === "unconfirmed") ? uncertain : "";
    if (rows.length === count && header === expected + warning) return rows;
  } catch { return; }
};

// Closing a question releases its private decision. The original runtime
// request still identifies the proposal, but cannot prove any child started.
function unansweredWorkers(request: WorkflowRequest, sessions: Iterable<HostedSession>) {
  const launch = request.launch;
  const refs = launch?.reviewRefs;
  if (!launch || !refs || request.answers.length ||
      !["pending", "cancelled", "timed_out", "resolved"].includes(request.state) ||
      JSON.stringify(refs) !== JSON.stringify(request.form?.cloudAssignments)) return [];
  if (!PrivateReviewRequestSchema.safeParse({
    review: "cloud", requestId: request.requestId, refs,
    threadId: launch.threadId, turnId: launch.turnId, runAttemptId: launch.runAttemptId,
  }).success) return [];
  const workers = new Map<number, string>();
  const runs = new Set<string>();
  let manifest: string | undefined;
  for (const session of sessions) {
    const d = session.dispatch;
    if (!d || d.proposalId !== request.requestId || d.turnId !== launch.turnId ||
        d.attemptId !== launch.runAttemptId || !isReviewedCloudRun(d.runId)) continue;
    const parsed = CloudDispatchSchema.safeParse(d);
    if (!parsed.success || parsed.data.review?.length !== refs.length) return [];
    const slot = parsed.data.review[d.worker - 1];
    if (!slot || !("sessionId" in slot) || slot.sessionId !== session.id) return [];
    const batch = JSON.stringify(parsed.data.review);
    if ((manifest && batch !== manifest) || workers.has(d.worker) || runs.has(d.runId)) return [];
    manifest = batch;
    runs.add(d.runId);
    workers.set(d.worker, session.id);
  }
  return [...workers.values()];
}

// Roster consumers supply the authenticated parent scope. A receipt alone
// cannot establish ownership, and a saved session alone cannot prove launch.
type Dispatch = NonNullable<HostedSession["dispatch"]>;
startedChats.roster = (request: WorkflowRequest, parent: Pick<Dispatch, "owner" | "source" | "turnId" | "attemptId"> &
  { workspaceId: string; threadId?: string; sessions: readonly HostedSession[] }) => {
  const review = reviewRows(request);
  const paired = request.form?.chatExchange?.action === "start_child_chats";
  const historical = request.launch && "historicalCount" in request.launch &&
    request.launch.historicalCount === request.form?.cloudAssignments?.length;
  const verify: string[] = [];
  const launch = request.launch;
  if (request.state !== "answered" && launch?.reviewRefs && launch.threadId === parent.threadId &&
      launch.turnId === parent.turnId && launch.runAttemptId === parent.attemptId &&
      (parent.source.kind !== "local" || parent.source.id === launch.threadId)) {
    const scoped = parent.sessions.filter(session => !session.archivedAt && session.userId === parent.owner &&
      session.workspaceId === parent.workspaceId && session.dispatch?.owner === parent.owner &&
      session.dispatch.source.kind === parent.source.kind && session.dispatch.source.id === parent.source.id);
    for (const id of unansweredWorkers(request, scoped)) {
      const matches = scoped.filter(session => session.id === id);
      if (matches.length === 1 && matches[0]?.threadId) verify.push(id);
    }
  }
  // Historical IDs were recorded in completion order, including partial
  // success. Only the original dispatch can identify their slot and role.
  const rows = review ?? startedChats(request).flatMap(({ id, local }) => {
    if (local || (!paired && !historical)) return [];
    const dispatch = parent.sessions.find(session => session.id === id)?.dispatch;
    const count = paired ? 1 : request.form?.cloudAssignments?.length ?? 0;
    if (!dispatch || dispatch.worker > count) return [];
    const route = isCloudExploreRun(dispatch.runId) ? "explore" as const : "build" as const;
    return [{ assignment: dispatch.worker, sessionId: id, status: "admitted" as const, route }];
  });
  const remote = rows.flatMap(row => {
    if (row.status !== "admitted" && row.status !== "unconfirmed") return [];
    if (rows.some(other => other !== row && other.assignment === row.assignment)) return [];
    if (!launch || launch.turnId !== parent.turnId || launch.runAttemptId !== parent.attemptId ||
        (parent.source.kind === "local" && launch.threadId !== parent.source.id)) return [];
    const matches = parent.sessions.filter(item => item.id === row.sessionId);
    const session = matches.length === 1 ? matches[0] : undefined;
    const dispatch = session?.dispatch;
    if (!session || session.archivedAt || session.userId !== parent.owner || session.workspaceId !== parent.workspaceId ||
        !dispatch || dispatch.owner !== parent.owner || dispatch.source.kind !== parent.source.kind ||
        dispatch.source.id !== parent.source.id || dispatch.turnId !== parent.turnId || dispatch.attemptId !== parent.attemptId ||
        dispatch.proposalId !== request.requestId || dispatch.worker !== row.assignment) return [];
    const manifest = dispatch.review;
    const role = isCloudExploreRun(dispatch.runId) ? "explore" as const : "build" as const;
    if (role !== row.route || (paired && parent.source.kind !== "local")) return [];
    if (paired || historical) {
      if (manifest || isReviewedCloudRun(dispatch.runId)) return [];
    } else if (!manifest || !isReviewedCloudRun(dispatch.runId)) return [];
    if (manifest && (manifest.length !== rows.length || manifest.some((slot, i) => {
      const decision = rows[i];
      if (!decision || decision.route !== slot.route) return true;
      return "sessionId" in slot && (!("sessionId" in decision) || slot.sessionId !== decision.sessionId);
    }))) return [];
    if (row.status === "unconfirmed" && !manifest) return [];
    // Keep an independently proven live admission visible across a pending
    // request becoming an unconfirmed receipt. Neither that receipt nor a
    // device answer alone attests that the original Cloud turn was admitted.
    if (parent.source.kind === "local" ||
        (row.status === "unconfirmed" && (!session.threadId || !originalTerminal(session, dispatch)))) {
      if (session.threadId) verify.push(session.id);
      return [];
    }
    return [{ id: session.id, assignment: row.assignment, role, runId: dispatch.runId }];
  });
  return {
    remote, verify, admitted: remote.length,
    unconfirmed: rows.filter(row => row.status === "unconfirmed" &&
      !remote.some(worker => worker.assignment === row.assignment)).length,
    skipped: rows.filter(row => row.status === "skipped").length,
    retained: parent.source.kind === "local" ? rows.filter(row => row.status === "retained").length : 0,
  };
};

// Keep startedChats(request) as the saved receipt. Navigation may also
// include reconciled slots, but only from the verified parent roster.
startedChats.links = (request: WorkflowRequest, verified: ReadonlyMap<string, HostedSession>,
  threadId: string | null | undefined) => {
  const launch = request.launch;
  const review = reviewRows(request);
  const candidates = review
    ? review.flatMap(row => "sessionId" in row ? [{ id: row.sessionId, local: false }] : [])
    : launch?.reviewRefs && request.state !== "answered"
      ? unansweredWorkers(request, verified.values()).map(id => ({ id, local: false }))
      : startedChats(request);
  const links = candidates.filter(({ id, local }) => {
    if (local) return !!launch?.runAttemptId && launch.threadId === threadId && id !== threadId;
    const session = verified.get(id);
    const dispatch = session?.dispatch;
    if (!session || session.id !== id || session.archivedAt || !dispatch || dispatch.owner !== session.userId ||
        !launch?.runAttemptId || threadId !== launch.threadId || dispatch.proposalId !== request.requestId ||
        dispatch.turnId !== launch.turnId || dispatch.attemptId !== launch.runAttemptId ||
        (dispatch.source.kind === "local" && dispatch.source.id !== threadId)) return false;
    if (!review) return true;
    const slot = review[dispatch.worker - 1];
    return !!slot && "sessionId" in slot && slot.sessionId === id &&
      slot.route === (isCloudExploreRun(dispatch.runId) ? "explore" : "build");
  });
  const unconfirmed = review
    ? review.some(row => row.status === "unconfirmed" && !links.some(link => link.id === row.sessionId))
    : !!request.answers[0]?.value.includes("Unconfirmed requests");
  return { links, unconfirmed };
};

function originalTerminal(session: HostedSession, dispatch: Dispatch) {
  try {
    return session.lastTerminalTurnId === turnIdFromRunId(dispatch.runId, dispatch.requestId);
  } catch { return false; }
}

// turn/scope returns only durable admissions for the signed-in session
// and run. Follow-ups change latestRunId, never the dispatch identity.
// null means evidence is unavailable. A mismatched identity is final.
startedChats.verifyOriginal = async (client: Pick<AppServerClient, "getTurnScope">, session: HostedSession,
  signal: AbortSignal): Promise<boolean | null> => {
  const d = session.dispatch;
  if (!d || d.owner !== session.userId || session.archivedAt || !session.workspaceId || !session.threadId ||
      (!d.proposalId && (d.review || isReviewedCloudRun(d.runId)))) return false;
  let turn;
  try { turn = turnIdFromRunId(d.runId, d.requestId); }
  catch { return false; }
  try {
    const result = await client.getTurnScope({ sessionId: session.id, runId: d.runId, originalRequestId: d.requestId }, signal);
    if (result === null || signal.aborted) return null;
    const scope = TurnScopeBootstrapSchema.safeParse(result);
    return scope.success && scope.data.workspaceId === session.workspaceId &&
      scope.data.threadId === session.threadId && scope.data.turnId === turn &&
      !scope.data.revisionOfTurnId && !scope.data.continuationOfTurnId && !scope.data.originalPromptId;
  } catch (error) {
    if (error instanceof ConversationScopeHttpError && !error.retryable) {
      return error.status === 409 && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED" ? null : false;
    }
    return null;
  }
};
