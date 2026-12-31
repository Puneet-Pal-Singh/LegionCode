import {
  EnqueueThreadInputCommandSchema, isCloudExploreRun, RunAttemptIdSchema, RunIdSchema,
  ThreadIdSchema, TurnIdSchema, userIdFromExternalId, workspaceIdFromExternalId,
  type LifecycleEvent, type TurnScopeBootstrap,
} from "@repo/platform-protocol";
import type { TranscriptMessageRecord } from "@repo/persistence";
import {
  workerHistory, workerHistoryTerminal, workerHistoryTurnLimit, type WorkerHistoryTurn,
} from "@legioncode/execution-engine/runtime/engine/WorkerHistory";
import { z } from "zod";

const prompt = z.object({
  text: z.string(),
  metadata: z.object({
    canonicalIdentity: z.object({
      threadId: ThreadIdSchema, turnId: TurnIdSchema, runAttemptId: RunAttemptIdSchema,
      workspaceId: z.string().optional(), queuedUser: z.boolean().optional(),
      inputId: z.never().optional(),
    }),
  }),
});

export interface HostedHistoryRequest {
  readonly identity: TurnScopeBootstrap;
  readonly shareParentHistory: true;
  readonly runId: string;
  readonly accept: (history: string) => void;
}

// Only the authenticated assembler supplies this active branch and replay.
// Applied inputs, provider messages, raw parts and report prompts are never sources.
export function captureHostedWorkerHistory(
  request: HostedHistoryRequest, userId: string, sessionId: string,
  transcript: readonly TranscriptMessageRecord[], root: TranscriptMessageRecord,
  lifecycle: ReadonlyMap<string, readonly LifecycleEvent[]>,
): void {
  const { identity } = request;
  const run = RunIdSchema.safeParse(request.runId);
  if (request.shareParentHistory !== true || !run.success || isCloudExploreRun(run.data)) return;
  const owner = { userId: userIdFromExternalId(userId), workspaceId: workspaceIdFromExternalId(identity.workspaceId),
    threadId: identity.threadId, source: "root_user" as const };
  const users = transcript.filter(message => message.role === "user");
  if (users.at(-1) !== root) return;
  const prior: WorkerHistoryTurn[] = [];
  let sequence = Infinity;
  for (let position = users.length - 1; position >= Math.max(0, users.length - 1 - workerHistoryTurnLimit); position--) {
    const record = users[position];
    const part = record?.parts[0];
    if (!record || record.sessionId !== sessionId || record.parts.length !== 1 || part?.type !== "text" ||
        part.sessionId !== sessionId || part.messageId !== record.id || part.runId !== record.runId ||
        !Number.isSafeInteger(part.sessionSequence) || part.sessionSequence >= sequence ||
        !EnqueueThreadInputCommandSchema.shape.clientInputId.safeParse(record.clientMessageId).success) return;
    sequence = part.sessionSequence;
    const parsed = prompt.safeParse(part.content);
    const sourceRun = RunIdSchema.safeParse(record.runId);
    if (!parsed.success || !sourceRun.success || isCloudExploreRun(sourceRun.data)) return;
    const source = parsed.data.metadata.canonicalIdentity;
    if (source.threadId !== identity.threadId ||
        (source.workspaceId !== undefined && source.workspaceId !== identity.workspaceId) ||
        (record.clientMessageId?.startsWith("thread-input:") && source.queuedUser !== true)) return;
    if (record === root) {
      if (identity.originalPromptId
        ? identity.originalPromptId !== record.clientMessageId
        : source.turnId !== identity.turnId || source.runAttemptId !== identity.runAttemptId || sourceRun.data !== run.data) return;
      continue;
    }
    const terminal = workerHistoryTerminal(source, "runtime-kernel-native", lifecycle.get(source.turnId) ?? []);
    if (terminal) prior.unshift({ ...owner, turnId: source.turnId, runAttemptId: source.runAttemptId,
      runId: sourceRun.data, position, status: "completed", user: parsed.data.text, ...terminal });
  }
  const history = workerHistory({ ...owner, runId: run.data, turnId: identity.turnId,
    runAttemptId: identity.runAttemptId, position: users.length - 1, shareParentHistory: request.shareParentHistory }, prior);
  if (history) request.accept(history);
}
