import {
  workerHistory, workerHistoryTurnLimit, type WorkerHistoryScope, type WorkerHistoryTurn,
} from "@legioncode/execution-engine/runtime/engine/WorkerHistory";
import { LocalTurnConfigurationSchema, type LifecycleEvent, type TurnAdmission } from "@repo/platform-protocol";

function nativePrompt({ clientRequestId, userMessage, run, turn }: TurnAdmission) {
  if (/^(?:agent-report-|local-child-|toolcall_)/u.test(clientRequestId) || run.harnessSelection?.selection != null ||
      turn.runId !== run.id || turn.threadId !== run.threadId ||
      userMessage.type !== "user_message" || userMessage.role !== "user" || userMessage.status !== "completed" ||
      userMessage.threadId !== run.threadId || userMessage.runId !== run.id || userMessage.turnId !== turn.id ||
      userMessage.content.harnessSelection !== undefined || typeof userMessage.content.text !== "string") return;
  const parsed = LocalTurnConfigurationSchema.safeParse(userMessage.content.configuration);
  if (!parsed.success || parsed.data.contextAction) return;
  return { text: userMessage.content.text, configuration: parsed.data };
}

function scope({ run, turn, runAttemptId }: TurnAdmission, position: number): WorkerHistoryScope {
  return { userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
    runId: run.id, turnId: turn.id, runAttemptId, position, source: "root_user" };
}

export interface LocalWorkerTerminal {
  readonly admission: TurnAdmission;
  readonly finalAnswer?: string;
  readonly completedToolCalls: number;
}

/** Project an already authorized, complete replay. Never retain events or
 * read applied inputs, approval bodies, worker results or tool payloads. */
export function localWorkerTerminal(
  admission: TurnAdmission, events: readonly LifecycleEvent[],
): LocalWorkerTerminal | undefined {
  if (events.length > 1024 || events[0]?.type !== "turn.queued" || events[1]?.type !== "turn.started" ||
      events[2]?.type !== "run_attempt.started" || events.at(-2)?.type !== "run_attempt.succeeded" ||
      events.at(-1)?.type !== "turn.completed" || !nativePrompt(admission)) return;
  const answer = events.at(-3);
  let opened = false;
  let completedToolCalls = 0;
  for (const [index, event] of events.entries()) {
    if (event.sequence !== index + 1 || event.threadId !== admission.run.threadId ||
        event.turnId !== admission.turn.id || event.runAttemptId !== admission.runAttemptId ||
        event.producer.kind !== "runtime_kernel" || event.producer.id !== admission.run.workerId) return;
    if (index < events.length - 2 && (event.type === "turn.completed" || event.type === "turn.failed" ||
        event.type === "turn.interrupted" || event.type === "run_attempt.failed" ||
        event.type === "run_attempt.interrupted" || event.type === "run_attempt.succeeded")) return;
    if (event.type === "tool_call.completed") completedToolCalls++;
    if (event.type === "item.started" && answer?.type === "item.completed" && event.itemId === answer.itemId)
      opened = event.payload.kind === "assistant_message";
  }
  const output = opened && answer?.type === "item.completed" ? answer.payload.result.output : undefined;
  return { admission, completedToolCalls, finalAnswer: typeof output === "string" ? output : undefined };
}

export function localWorkerHistory(
  history: readonly TurnAdmission[],
  current: TurnAdmission,
  approved?: ReadonlyMap<TurnAdmission, LocalWorkerTerminal>,
): string | undefined {
  if (!approved || history.at(-1) !== current) return;
  const configuration = nativePrompt(current)?.configuration;
  if (!configuration || !("shareParentHistory" in configuration) || configuration.shareParentHistory !== true) return;

  const prior: WorkerHistoryTurn[] = [];
  let parent = current.turn.parentTurnId;
  for (let position = history.length - 2; position >= Math.max(0, history.length - 1 - workerHistoryTurnLimit); position--) {
    const admission = history[position];
    if (!admission || admission.turn.id !== parent || admission.userMessage.branchId !== current.userMessage.branchId ||
        admission.run.userId !== current.run.userId || admission.run.workspaceId !== current.run.workspaceId ||
        admission.run.threadId !== current.run.threadId) break;
    const prompt = nativePrompt(admission);
    if (!prompt) break;
    parent = admission.turn.parentTurnId;
    const terminal = approved.get(admission);
    if (!terminal || terminal.admission !== admission) continue;
    prior.unshift({ ...scope(admission, position), status: "completed", user: prompt.text,
      finalAnswer: terminal.finalAnswer, completedToolCalls: terminal.completedToolCalls });
  }
  return workerHistory({ ...scope(current, history.length - 1), shareParentHistory: true }, prior);
}
