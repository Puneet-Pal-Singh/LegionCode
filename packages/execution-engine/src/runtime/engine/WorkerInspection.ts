import { MAX_NESTED_WORKERS, projectVisibleTranscriptText, type DelegationId, type JsonRecord, type ObservedDelegation } from "@repo/platform-protocol";
import type { LLMTextResponse } from "../llm/types.js";
import { agentControls } from "../tools/NativeAgentTool.js";
import { sanitizeChildText } from "./CloudChildWindow.js";
import { invalidChildFinish } from "./NativeProviderFinalRecoveryPolicy.js";
import { reachedModelOutputLimit } from "./NativeProviderStepBudget.js";

type Excerpt = { text: string; truncated: boolean };
type Checkout = {
  turn: string;
  name: string;
  parent?: DelegationId;
  status: ObservedDelegation["status"];
  activity: JsonRecord[];
  messages: JsonRecord[];
  omitted: boolean;
  pendingMessage?: Excerpt;
  final?: Excerpt;
};

function excerpt(content: string, limit: number, truncated = false): Excerpt {
  const text = sanitizeChildText(content);
  return { text: text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, ""), truncated: truncated || text.length > limit };
}

// One direct generation and its validated checkout descendants. No mailbox
// claims, provider history, raw tool results or public observation payloads.
export class WorkerInspection {
  private readonly checkouts = new Map<DelegationId, Checkout>();

  constructor(readonly attempt: string, readonly root: DelegationId, readonly generation: number) {}

  // Called only after the host acknowledged the tree observation.
  observe(event: ObservedDelegation) {
    const { delegationId: id, childTurnId: turn, parentDelegationId: parent } = event;
    if (!event.cloudTask || !turn) return;
    if (event.childTurnStarted) {
      if (this.checkouts.size >= 1 + MAX_NESTED_WORKERS || this.checkouts.has(id) ||
          (id === this.root ? parent || turn !== id + "_" + this.generation :
            !parent || !this.checkouts.has(parent) || turn !== id + "_1")) return;
      this.checkouts.set(id, { turn, name: event.title, parent, status: event.status, activity: [], messages: [], omitted: false });
      return;
    }
    const view = this.checkouts.get(id);
    if (!view || view.turn !== turn || view.parent !== parent || view.status !== "working") return;
    view.status = event.status;
    const tool = event.inspection ?? event.workerAction;
    if (tool) view.activity.push({ tool: tool.tool, state: tool.state });
    if (event.inboxReceipt) view.activity.push({ inbox: event.inboxReceipt.state, message_id: event.inboxReceipt.messageId });
    if (event.messagesApplied) view.activity.push({ applied: event.messagesApplied });
    if (event.undeliveredMessages) view.activity.push({ undelivered: event.undeliveredMessages });
    if (event.messageTarget) {
      view.activity.push({ send_message: "queued", target: event.messageTarget });
      if (event.messageTarget === "parent" && view.pendingMessage)
        this.message(view, "queued_to_parent", view.pendingMessage);
      delete view.pendingMessage;
    }
    if (view.activity.length > 16) {
      view.activity.splice(0, view.activity.length - 16);
      view.omitted = true;
    }
  }

  private message(view: Checkout, kind: string, value: Excerpt) {
    view.messages.push({ kind, ...value });
    if (view.messages.length > 4) {
      view.messages.shift();
      view.omitted = true;
    }
  }

  response(id: DelegationId, key: string | undefined, response: LLMTextResponse) {
    const view = this.checkouts.get(id);
    // Evidence reviews share the owner's gateway but have their own receipt.
    if (view?.status !== "working" || !key?.startsWith("runtime-kernel-native:child:" + view.turn + ":")) return;
    delete view.pendingMessage;
    // A worker can yield a visible update while waiting for a child.
    // Only the last reply followed by completion is a report.
    if (view.final) this.message(view, "visible", excerpt(view.final.text, 512, view.final.truncated));
    delete view.final;
    const calls = response.toolCalls;
    if (invalidChildFinish(response.finishReason, calls?.length ?? 0)) return;
    const text = projectVisibleTranscriptText(response.parts);
    const truncated = reachedModelOutputLimit(response.finishReason);
    if (!calls?.length) {
      if (text) view.final = excerpt(text, 4096, truncated);
      return;
    }
    if (text) this.message(view, "visible", excerpt(text, 512, truncated));
    // Only the root's own incoming mail, after a matching queue receipt.
    // Peer and descendant-to-owner bodies never cross their route.
    const call = calls.length === 1 && calls[0];
    if (id === this.root && call && call.toolName === "send_message") {
      const parsed = agentControls.send_message.parameters.safeParse(call.args);
      if (parsed.success && parsed.data.target === "parent")
        view.pendingMessage = excerpt(parsed.data.message, 512);
    }
  }

  read(id: DelegationId): JsonRecord | undefined {
    const view = this.checkouts.get(id);
    if (!view) return;
    return {
      agent_id: id, name: view.name, child_turn_id: view.turn, status: view.status, start_confirmed: true,
      ...(view.parent ? { parent_agent_id: view.parent, report_via: view.parent } : {}),
      children: [...this.checkouts].filter(([, child]) => child.parent === id).map(([agent_id, child]) =>
        ({ agent_id, name: child.name, status: child.status })),
      activity: view.activity.map(item => ({ ...item })), messages: view.messages.map(item => ({ ...item })),
      omitted_earlier_entries: view.omitted,
      ...(view.status === "completed" && view.final ? { report: { ...view.final } } : {}),
    };
  }
}
