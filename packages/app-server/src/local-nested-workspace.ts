import type { LocalPersistence } from "@repo/event-store/local";
import { WorkerInbox } from "@legioncode/execution-engine/runtime/engine/WorkerMailbox";
import { z } from "zod";
import { DelegationIdSchema, ItemIdSchema, ToolCallItemContentSchema, type JsonRecord, type TurnAdmission } from "@repo/platform-protocol";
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
export type NestedCheckout = {
  checkout: WorkerCheckout;
  permits: Policy["permits"];
  editor?: WorkerEditor;
  bindingId: string;
  parent: string;
  signal: AbortSignal;
  tools: CloudChildWorkspace["tools"];
};
const windowSchema = z.object({
  output: z.string(),
  metadata: z.object({ success: z.boolean().optional() }).optional(),
});

// One worker per lease. Its lifetime is contained by the direct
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
  lifetime: AbortSignal;
  checkouts: Set<WorkerCheckout>;
  active: Map<string, NestedCheckout>;
  commands: ReturnType<typeof createChildCommands>;
}): CloudChildWorkspace & { localInbox: CloudChildWorkspace["mailbox"]["inbox"] } {
  const { tools, editor, policy, binding, lifetime, active, checkouts } = input;
  const { run, turn, runAttemptId } = input.child;
  const attempt = { userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
    runId: run.id, turnId: turn.id, runAttemptId };
  const { owner } = input;
  const parent = owner.worker?.id;
  if (!parent || owner.child.userId !== attempt.userId || owner.child.workspaceId !== attempt.workspaceId ||
      owner.child.threadId !== attempt.threadId || owner.child.runId !== attempt.runId ||
      owner.child.turnId !== attempt.turnId || owner.child.runAttemptId !== attempt.runAttemptId)
    throw new Error("Invalid nested owner scope");
  let registration: {
    id: string; turn: string; controller: AbortController; parent: string; intermediate?: NestedCheckout;
  } | undefined;
  const released = new AbortController();
  let lease: NestedCheckout | undefined;
  let reads: ReturnType<typeof createNativeReadExecutionService> | undefined;
  function current(id: string) {
    return registration?.id === id && !registration.controller.signal.aborted &&
      !released.signal.aborted && !lifetime.aborted && input.ownerActive() &&
      (!registration.intermediate || (active.get(registration.parent) === registration.intermediate &&
        !registration.intermediate.signal.aborted));
  }
  // Keep the root sender scoped when the host supplies the #1381 command set.
  type Send = { input: unknown; callId: string; active: () => boolean };
  const commands: typeof input.commands & {
    sendActive?: (id: string, turn: string, request: Send) => Promise<JsonRecord>;
  } = input.commands;
  const sender = {
    async sendActive(id: string, turn: string, request: Send): Promise<JsonRecord> {
      if (!commands.sendActive || !current(id) || registration?.turn !== turn)
        return { error: "Inactive worker generation." };
      return commands.sendActive(id, turn, { ...request, active: () => current(id) && request.active() });
    },
  };
  return {
    ...sender,
    tools,
    mailbox: input.commands.mailbox,
    listNested: () => input.commands.listNested().filter(worker =>
      worker.parent === registration?.parent && current(worker.agent_id)),
    message: (id, turn, message, text) => current(id) && input.commands.message(id, turn, message, text),
    interrupt: (id, turn) => registration?.id === id && input.commands.interrupt(id, turn),
    controlNested: (...args: Parameters<typeof input.commands.controlNested>) => args[1] && current(args[1])
      ? input.commands.controlNested(...args) : undefined,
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
          if (!current(workerId)) throw new Error("Inactive nested owner");
        }
        return input.deliver({ owner: input.owner, ...recipient }, command);
      }, recipient, signal, record);
    },
    register(id, turn, controller, enqueue, nested) {
      lifetime.throwIfAborted();
      if (!nested || released.signal.aborted || id === nested.parent || id === parent || id === owner.delegationId ||
          !DelegationIdSchema.safeParse(id).success || turn !== id + "_1" || !input.ownerActive()) throw new Error("Invalid nested registration");
      if (registration || lease || active.has(id)) throw new Error("Duplicate nested worker");
      // The host's live checkout, not a claimed parent ID or a replayed
      // observation, proves the intermediate belongs to this exact assignment.
      const intermediate = nested.parent === parent ? undefined : active.get(nested.parent);
      if (nested.parent !== parent && (!intermediate || intermediate.parent !== parent ||
          intermediate.bindingId !== owner.bindingId || intermediate.signal.aborted ||
          Object.keys(tools).some(name => !Object.hasOwn(intermediate.tools, name)) ||
          (editor && (!intermediate.editor || editor === intermediate.editor || editor.verification ||
            (editor.shell && !intermediate.editor.shell) ||
            editor.paths.some(path => !intermediate.editor?.paths.includes(path))))))
        throw new Error("Invalid intermediate checkout");
      const unregister = input.commands.register(id, turn, controller, enqueue, nested);
      registration = { id, turn, controller, parent: nested.parent, intermediate };
      const stop = () => controller.abort();
      intermediate?.signal.addEventListener("abort", stop, { once: true });
      return () => {
        intermediate?.signal.removeEventListener("abort", stop);
        released.abort();
        unregister();
        registration = undefined;
        return lease && active.get(id) === lease ? active.delete(id) : false;
      };
    },
    async open(id, signal) {
      if (!registration || !current(id) || lease) throw new Error("Unknown nested worker");
      const immediate = registration.parent;
      const bound = AbortSignal.any([signal, lifetime, registration.controller.signal, released.signal]);
      const checkout = await openWorkerCheckout(binding, bound, policy.permits, Boolean(editor?.shell));
      checkouts.add(checkout);
      lease = { checkout, editor, permits: policy.permits, bindingId: owner.bindingId,
        parent: immediate, signal: bound, tools };
      bound.throwIfAborted();
      if (!current(id) || active.has(id)) throw new Error("Invalid nested checkout");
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
      released.abort();
      if (!lease) return;
      await lease.checkout.close();
      checkouts.delete(lease.checkout);
    },
    async inspect(child, id, name, args, signal, observe, onRead) {
      signal.throwIfAborted();
      if (!current(child.delegationId) || child.provider !== "native" || child.parentDelegationId !== registration?.parent ||
          child.childTurnId !== registration?.turn || !reads || !lease || active.get(child.delegationId) !== lease || !isLocalChildTool(name) ||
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
          decision.toolCall.toolName !== name || decision.toolCall.toolCallId !== id ||
          !definition.inputSchema.safeParse(decision.toolCall.input).success) {
        await record("denied");
        return "Inspection denied. Do not retry.";
      }
      await record("running");
      let completed = false;
      try {
        signal.throwIfAborted();
        if (!current(child.delegationId)) throw new Error("Inactive nested owner");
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
