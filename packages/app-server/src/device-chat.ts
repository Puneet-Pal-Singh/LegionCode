import { z } from "zod";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { LifecycleTransitionError, publicUserInputResponse, chatLaunchIssues, chatLaunchForm, childChatRequest, ThreadIdSchema, ItemIdSchema, type HarnessNextSelection, type TurnAdmission } from "@repo/platform-protocol";
import { NativeUserInput, RuntimeLifecycleCoordinator, type RuntimeLifecycleEventStore } from "@repo/runtime-kernel";
import type { LocalTurnExecutor } from "./local-turns.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

type Events = Pick<RuntimeLifecycleEventStore, "appendBatch" | "replay">;
export type DeviceChatRunner = (route: HarnessNextSelection, prompt: string,
  binding: LocalWorkspaceExecutionBinding, signal: AbortSignal) => Promise<string>;

const item = () => ItemIdSchema.parse("itm_" + randomUUID().replaceAll("-", ""));
function options({ run, turn, runAttemptId }: TurnAdmission) {
  return {
    producerId: run.workerId, clock: { now: () => new Date().toISOString() },
    threadId: run.threadId, workspaceId: run.workspaceId, turnId: turn.id,
    runAttemptId, executionCapability: run.executionCapability,
  };
}

const outcome = z.object({
  status: z.enum(["Admitted", "Completed", "Stopped", "Failed",
    "No confirmed final answer. Open the chat to check progress."]),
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
// The CLI has already finished. Project only known statuses into its durable
// final item, never child answers, issue descriptions or draft review text.
function describePair(receipt: string, response: string) {
  const launches = parsePair(receipt);
  const replies = parsePair(response);
  if (!launches || !replies || launches.some((row, i) => row.status !== "Admitted" || row.id !== replies[i]?.id))
    return "Could not confirm both replies. Open the linked chats to check progress.";
  return replies.map(row => "**" + row.where + " · " + row.status + "**").join("\n\n");
}

// The CLI receives only its own assignment. Neither CLI output nor replay can
// trigger dispatch. Launch and wait use the same durable questions as Native.
export function deviceChatExecutor(admission: TurnAdmission, binding: LocalWorkspaceExecutionBinding,
  sink: Events, run: DeviceChatRunner, route: HarnessNextSelection, prompt: string, launch: boolean, reportResponse?: string): LocalTurnExecutor {
  const lifecycle = new RuntimeLifecycleCoordinator({ ...options(admission), sink });
  const cancel = new AbortController();
  const signal = AbortSignal.any([binding.signal, cancel.signal, AbortSignal.timeout(15 * 60_000)]);
  const input = new NativeUserInput(lifecycle, signal, {
    userId: admission.run.userId, workspaceId: admission.run.workspaceId, threadId: admission.run.threadId,
    turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
  });
  const pair = launch ? childChatRequest(prompt) : undefined;
  let settled = false;
  async function work() {
    binding.assertCurrent();
    signal.throwIfAborted();
    if (reportResponse !== undefined) return reportResponse;
    if (!pair) return run(route, prompt, binding, signal);
    const form = chatLaunchForm("start_child_chats");
    const receipt = await input.ask(item(), randomUUID(), form);
    const report = (await publicUserInputResponse(form, receipt)).answers.chatExchange?.answers[0] ?? "";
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
  }
  return {
    async execute(actual) {
      if (!isDeepStrictEqual(actual, admission)) throw new Error("Device chat admission changed");
      await lifecycle.start();
      try {
        const answer = await work();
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
    respondUserInput: answer => input.respond(answer.requestId, answer.response, answer.respondedBy, answer.claimToken),
  };
}

// Device chats have at most two questions and one bounded answer. A lost
// process cannot resume a CLI or resend either assignment.
export async function recoverDeviceChat(admission: TurnAdmission, sink: Events) {
  const turnId = admission.turn.id;
  // Request one extra slot so even a full 128-event history proves its tail.
  const { events, nextSequence } = await sink.replay({ turnId, afterSequence: null, limit: 129, endAtTail: true });
  if (events.some(event => event.producer.kind !== "runtime_kernel" ||
      event.turnId !== turnId || event.threadId !== admission.run.threadId ||
      event.runAttemptId !== admission.runAttemptId || event.producer.id !== admission.run.workerId) ||
      nextSequence !== null) return "unsupported" as const;
  if (events.some(event => ["turn.failed", "turn.interrupted", "turn.completed"].includes(event.type)))
    return "already_terminal" as const;
  const batch = await RuntimeLifecycleCoordinator.buildLostDeviceChatSettlement(options(admission), events, {
    code: "worker_unavailable", retryable: false, correlationId: null,
    details: {}, message: "Desktop closed before this local chat finished.",
  }).catch(error => {
    if (error instanceof LifecycleTransitionError || error instanceof z.ZodError) return undefined;
    throw error;
  });
  if (!batch) return "unsupported" as const;
  try {
    const receipt = await sink.appendBatch(batch);
    if (!isDeepStrictEqual(receipt, batch)) throw new Error("Device chat settlement receipt mismatch");
  } catch (error) {
    // A lost append receipt must never cause another launch or a competing outcome.
    const tail = await sink.replay({
      turnId, afterSequence: events.at(-1)?.sequence ?? null, limit: batch.length + 1, endAtTail: true,
    });
    if (tail.nextSequence !== null || !isDeepStrictEqual(tail.events, batch)) throw error;
  }
  return "settled" as const;
}
