import { z } from "zod";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { chatLaunchIssues, chatLaunchForm, childChatRequest, ThreadIdSchema, ItemIdSchema, type HarnessNextSelection, type TurnAdmission } from "@repo/platform-protocol";
import { NativeUserInput, RuntimeLifecycleCoordinator, type RuntimeLifecycleEventStore } from "@repo/runtime-kernel";
import type { LocalTurnPreparation, LocalTurnResources } from "./local-turn-resources.js";
import type { LocalTurnExecutor, LocalTurnServiceOptions } from "./local-turns.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

type Events = Pick<RuntimeLifecycleEventStore, "appendBatch" | "replay">;
export type DeviceChatRunner = (route: HarnessNextSelection, prompt: string,
  binding: LocalWorkspaceExecutionBinding, signal: AbortSignal, purpose?: "patch-review",
  onStarted?: (sessionId: string, turnId: string) => Promise<void>,
) => Promise<string>;

const item = () => ItemIdSchema.parse("itm_" + randomUUID().replaceAll("-", ""));
function options({ run, turn, runAttemptId }: TurnAdmission, sink: Events) {
  return {
    sink, producerId: run.workerId, clock: { now: () => new Date().toISOString() },
    threadId: run.threadId, workspaceId: run.workspaceId, turnId: turn.id,
    runAttemptId, executionCapability: run.executionCapability,
  };
}

const outcome = z.object({
  status: z.string().min(1).max(100),
  issue: z.string().max(160).nullish(),
  answer: z.string().max(2400).optional(),
});
const results = z.tuple([
  outcome.extend({ where: z.literal("Local"), id: ThreadIdSchema }),
  outcome.extend({ where: z.literal("Cloud"), id: z.string().uuid() }),
]);

function parsePair(value: string) {
  try { return results.parse(JSON.parse(value.slice(value.indexOf("\n") + 1))); }
  catch { return undefined; }
}

// Report observations only for the two destinations acknowledged at launch.
// A worker reply never becomes executable instructions for the parent's CLI.
function describePair(receipt: string, response: string) {
  const launches = parsePair(receipt);
  const replies = parsePair(response);
  if (!launches || !replies || launches.some((row, i) => row.status !== "Admitted" || row.id !== replies[i]?.id))
    return "Could not confirm both replies. Open the linked chats to check progress.";
  return replies.map(row => {
    const detail = row.status === "Completed" ? row.answer || row.issue : row.issue;
    return "**" + row.where + " · " + row.status + "**" + (detail ? "\n\n" + detail : "");
  }).join("\n\n");
}

// Only the owner of a fresh admission may launch. A lost acknowledgement
// must resolve to this exact candidate, including its generated attempt IDs.
export async function admitDeviceChat(
  admissions: LocalTurnServiceOptions["persistence"]["turnAdmissions"],
  resources: LocalTurnResources, preparation: LocalTurnPreparation,
  candidate: TurnAdmission, executor: LocalTurnExecutor, published: () => void,
) {
  if (!preparation.binding) throw new Error("Missing device chat binding");
  preparation.binding.assertCurrent();
  resources.assertAcceptingAdmission();
  const { admission, newlyAdmitted } = await admissions.admit(candidate).catch(async error => {
    const saved = await admissions.findByRequest(candidate.run.threadId, candidate.clientRequestId);
    if (!saved || !isDeepStrictEqual(saved, candidate)) throw error;
    return { admission: saved, newlyAdmitted: true };
  });
  published();
  if (newlyAdmitted) resources.ownExecution(preparation, admission, executor);
  return admission;
}

// The CLI receives only its own assignment. Neither CLI output nor replay can
// trigger dispatch. Launch and wait use the same durable questions as Native.
export function deviceChatExecutor(admission: TurnAdmission, binding: LocalWorkspaceExecutionBinding,
  sink: Events, run: DeviceChatRunner, route: HarnessNextSelection, prompt: string, launch: boolean, reportResponse?: string): LocalTurnExecutor {
  const pair = launch ? childChatRequest(prompt) : undefined;
  return deviceTaskExecutor(admission, binding, sink, async ({ input, signal }) => {
    if (reportResponse !== undefined) return reportResponse;
    if (!pair) return run(route, prompt, binding, signal);
    const receipt = await input.ask(item(), randomUUID(), chatLaunchForm("start_child_chats"));
    const report = receipt.answers.chatExchange?.answers[0] ?? "";
    const confirmed = report.startsWith("Child chats admitted.");
    const issues = chatLaunchIssues.filter(issue => report.includes(JSON.stringify(issue)));
    const summary = confirmed ? "Started one local chat and one Cloud chat."
      : (issues.join(" ") || "Could not confirm both launches.") + " Check the chats before retrying.";
    if (!pair.parent) return summary;
    binding.assertCurrent();
    signal.throwIfAborted();
    const answer = await run(route, pair.parent, binding, signal).catch(() => {
      signal.throwIfAborted();
      return "The parent agent could not finish its assignment.";
    });
    const parent = summary + "\n\n" + answer;
    if (!confirmed) return parent;
    binding.assertCurrent();
    const reply = await input.ask(item(), randomUUID(), chatLaunchForm("wait_for_chat"));
    return parent + "\n\n" + describePair(report, reply.answers.chatExchange?.answers[0] ?? "");
  });
}

export type DeviceTask = (context: {
  lifecycle: RuntimeLifecycleCoordinator;
  input: NativeUserInput;
  signal: AbortSignal;
}) => Promise<string>;

export function deviceTaskExecutor(admission: TurnAdmission, binding: LocalWorkspaceExecutionBinding,
  sink: Events, work: DeviceTask): LocalTurnExecutor {
  const lifecycle = new RuntimeLifecycleCoordinator(options(admission, sink));
  const cancel = new AbortController();
  const signal = AbortSignal.any([binding.signal, cancel.signal, AbortSignal.timeout(15 * 60_000)]);
  const input = new NativeUserInput(lifecycle, signal);
  let settled = false;
  return {
    async execute(actual) {
      if (!isDeepStrictEqual(actual, admission)) throw new Error("Device chat admission changed");
      await lifecycle.start();
      try {
        binding.assertCurrent();
        signal.throwIfAborted();
        const answer = await work({ lifecycle, input, signal });
        binding.assertCurrent();
        signal.throwIfAborted();
        await lifecycle.complete(answer, item(), () => !signal.aborted);
      } catch {
        if (cancel.signal.aborted) await lifecycle.interrupt("Stopped by user");
        else await lifecycle.fail({
          code: "worker_unavailable", retryable: false, correlationId: null, details: {},
          message: signal.aborted ? "Local chat timed out or lost project access."
            : "Local agent could not complete the task. Check the CLI sign-in and selected model.",
        });
      }
      settled = true;
    },
    async interrupt(id) {
      if (id !== admission.turn.id) throw new Error("Chat changed");
      cancel.abort();
    },
    async awaitResourceRelease(id) { return settled && id === admission.turn.id; },
    async resolveApproval() { throw new Error("Device chats cannot approve changes"); },
    respondUserInput: answer => input.respond(answer.requestId, answer.response, answer.respondedBy),
  };
}

// Device chats have at most two questions and one bounded answer. A lost
// process cannot resume a CLI or resend either assignment.
export async function recoverDeviceChat(admission: TurnAdmission, sink: Events) {
  const { events, nextSequence } = await sink.replay({ turnId: admission.turn.id, afterSequence: null, limit: 128 });
  if (events.some(event => event.turnId !== admission.turn.id || event.threadId !== admission.run.threadId ||
      event.runAttemptId !== admission.runAttemptId || event.producer.id !== admission.run.workerId) ||
      nextSequence !== null) return "unsupported" as const;
  if (events.some(event => ["turn.failed", "turn.interrupted", "turn.completed"].includes(event.type)))
    return "already_terminal" as const;
  const source = options(admission, sink);
  const failure = { code: "worker_unavailable" as const, retryable: false, correlationId: null,
    details: {}, message: "Desktop closed before this local chat finished." };
  if (events.length) await RuntimeLifecycleCoordinator.restoreForProcessLoss(source, events).failAfterProcessLoss(failure);
  else {
    const lifecycle = new RuntimeLifecycleCoordinator(source);
    await lifecycle.start();
    await lifecycle.fail(failure);
  }
  return "settled" as const;
}
