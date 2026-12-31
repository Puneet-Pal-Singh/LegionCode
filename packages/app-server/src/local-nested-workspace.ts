import type { CheckoutReservation } from "./local-worker-capacity.js";
import type { LocalPersistence } from "@repo/event-store/local";
import { WorkerInbox } from "@legioncode/execution-engine/runtime/engine/WorkerMailbox";
import { z } from "zod";
import { ItemIdSchema, ToolCallItemContentSchema, type TurnAdmission } from "@repo/platform-protocol";
import { isLocalChildTool } from "@legioncode/execution-engine/runtime/desktop/LocalChildTools";
import { createNativeReadExecutionService } from "@legioncode/execution-engine/runtime/desktop/LocalNativeReadExecutionService";
import type { CloudChildWorkspace, createChildCommands } from "@legioncode/execution-engine/runtime/engine/CloudChildWorkspace";
import type { WorkerEditor } from "@legioncode/execution-engine/runtime/engine/WorkerEdits";
import { codingToolRegistry } from "@legioncode/execution-engine/runtime/tools/CodingToolRegistry";
import type { createChildPolicy } from "./local-subagent-policy.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { openWorkerCheckout, type WorkerCheckout } from "./local-worker-checkout.js";

type Delivery = LocalPersistence["childResults"]["workerDeliveryForNested"];
type Policy = ReturnType<typeof createChildPolicy>;
export type NestedCheckout = { checkout: WorkerCheckout; permits: Policy["permits"]; editor?: WorkerEditor };
const windowSchema = z.object({
  output: z.string(),
  metadata: z.object({ success: z.boolean().optional() }).optional(),
});

// One terminal worker per lease. Its lifetime is contained by the direct
// child's turn. The supervisor retains failed releases for the root drain.
export function localNestedWorkspace(input: {
  tools: CloudChildWorkspace["tools"];
  editor?: WorkerEditor;
  policy: Policy;
  child: TurnAdmission;
  owner: Parameters<Delivery>[0]["owner"];
  deliver: Delivery;
  ownerActive: () => boolean;
  binding: LocalWorkspaceExecutionBinding;
  reservation: CheckoutReservation | undefined;
  lifetime: AbortSignal;
  checkouts: Set<WorkerCheckout>;
  active: Map<string, NestedCheckout>;
  commands: ReturnType<typeof createChildCommands>;
}): CloudChildWorkspace & { localInbox: CloudChildWorkspace["mailbox"]["inbox"] } {
  const { tools, editor, policy, binding, lifetime, active, checkouts } = input;
  const reservation = input.reservation;
  if (!reservation) throw new Error("Missing nested checkout reservation");
  const { run, turn, runAttemptId } = input.child;
  const attempt = { userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
    runId: run.id, turnId: turn.id, runAttemptId };
  let registration: { id: string; turn: string; controller: AbortController } | undefined;
  let lease: NestedCheckout | undefined;
  let reads: ReturnType<typeof createNativeReadExecutionService> | undefined;
  return {
    tools,
    ...input.commands,
    localInbox(workerId, childTurnId, signal, record) {
      const recipient = { workerId, childTurnId };
      return new WorkerInbox(async command => {
        // Registration outlives cancellation until closeInbox settles the journal.
        if (registration?.id !== workerId || registration.turn !== childTurnId)
          throw new Error("Inactive nested registration");
        if (command.type !== "closeInbox") {
          lifetime.throwIfAborted();
          signal.throwIfAborted();
          registration.controller.signal.throwIfAborted();
          if (!input.ownerActive()) throw new Error("Inactive nested owner");
        }
        return input.deliver({ owner: input.owner, ...recipient }, command);
      }, recipient, signal, record);
    },
    register(id, turn, controller, enqueue, nested) {
      if (!nested || nested.parent !== input.owner.worker?.id || input.owner.child.turnId !== attempt.turnId ||
          turn !== id + "_1" || !input.ownerActive()) throw new Error("Invalid nested registration");
      if (registration || lease || active.has(id)) throw new Error("Duplicate nested worker");
      const unregister = input.commands.register(id, turn, controller, enqueue, nested);
      registration = { id, turn, controller };
      return () => {
        unregister();
        registration = undefined;
        return lease && active.get(id) === lease ? active.delete(id) : false;
      };
    },
    async open(id, signal) {
      if (registration?.id !== id || lease) throw new Error("Unknown nested worker");
      const bound = AbortSignal.any([signal, lifetime, registration.controller.signal]);
      const checkout = await openWorkerCheckout(binding, bound, policy.permits, Boolean(editor?.shell), reservation);
      checkouts.add(checkout);
      lease = { checkout, editor, permits: policy.permits };
      bound.throwIfAborted();
      if (active.has(id)) throw new Error("Duplicate checkout");
      reads = createNativeReadExecutionService({
        attempt, childInspection: true, ...checkout.reader(policy.permits),
        binding: {
          workspace: { workspaceId: run.workspaceId }, filesystemRoot: checkout.filesystemRoot,
          signal: bound, async assertCurrent() {
            bound.throwIfAborted();
            await binding.assertReadCurrent();
            await checkout.assertCurrent();
            bound.throwIfAborted();
          },
        },
      });
      active.set(id, lease);
    },
    async close() {
      reservation.cancel();
      if (!lease) return;
      await lease.checkout.close();
      checkouts.delete(lease.checkout);
    },
    async inspect(child, id, name, args, signal, observe, onRead) {
      signal.throwIfAborted();
      if (!reads || !lease || active.get(child.delegationId) !== lease || !isLocalChildTool(name) ||
          !Object.hasOwn(tools, name)) throw new Error("Unauthorized nested read");
      const record = (state: "running" | "completed" | "denied" | "failed" | "interrupted") =>
        observe({ ...child, inspection: { id, tool: name, state } });
      const definition = codingToolRegistry.getDefinition(name);
      const parsed = ToolCallItemContentSchema.safeParse({ toolCallId: id, toolName: name, input: args });
      const decision = parsed.success && definition?.inputSchema.safeParse(parsed.data.input).success
        ? await policy.authorization.authorize({
            run, itemId: ItemIdSchema.parse("itm_" + id.slice(9)), toolCall: parsed.data,
          }) : undefined;
      if (!definition || decision?.status !== "authorized" ||
          !definition.inputSchema.safeParse(decision.toolCall.input).success) {
        await record("denied");
        return "Inspection denied. Do not retry.";
      }
      await record("running");
      let completed = false;
      try {
        const { plugin, action } = definition.route;
        const result = windowSchema.parse(await reads.execute(plugin, action, decision.toolCall.input, {
          signal, scope: { ...attempt, root: lease.checkout.filesystemRoot },
        }));
        signal.throwIfAborted();
        if (result.metadata?.success === false) return "Inspection failed. Report the limitation.";
        if (name === "read_file" && typeof decision.toolCall.input.path === "string")
          onRead?.(decision.toolCall.input.path);
        completed = true;
        return result.output.slice(0, 18000);
      } finally {
        await record(signal.aborted ? "interrupted" : completed ? "completed" : "failed");
      }
    },
  };
}
