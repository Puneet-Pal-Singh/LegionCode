import { MAX_NESTED_WORKERS, projectVisibleTranscriptText, type DelegationId, type JsonRecord, type ObservedDelegation } from "@repo/platform-protocol";
import type { LLMTextResponse } from "../llm/types.js";
import { workerMessageId } from "./WorkerMailbox.js";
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
  nextStep: number;
  seen: Set<string>;
  candidate?: { id: string; kind: string; body: Excerpt };
};

function excerpt(content: string, limit: number, truncated = false): Excerpt {
  // Screen the entire field before clipping, including wrapped secrets.
  const normalized = content.normalize("NFKC");
  const compact = normalized.replace(/\s+/gu, "");
  const sensitive = /password|passwd|passphrase|secret|credential|cookie|authorization|bearer|(?:api|private|access|signing|ssh)[_-]?key|-----BEGIN|:\/\/|(?:AKIA|ASIA)[A-Z0-9]{16}|[\p{Cc}\p{Cf}\p{Cs}]|(?:xox[baprs]-|glpat-|eyJ[\w-]+\.|sk_live_|rk_live_|github_pat_|gh[pousr]_|sk-|token|pwd[:=])/iu;
  const text = sanitizeChildText(content);
  if (sensitive.test(compact) || /\bbasic\s+\S{8,}/iu.test(normalized) ||
      /[\w+/=-]{24,}/u.test(normalized.replace(/[\r\n\t]+/gu, "")) ||
      text !== content || sanitizeChildText(compact) !== compact)
    return { text: "[REDACTED]", truncated: false };
  return { text: text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, ""), truncated: truncated || text.length > limit };
}

// One direct generation and its validated checkout descendants. No mailbox
// claims, provider history, raw tool results or public observation payloads.
export class WorkerInspection {
  private readonly checkouts = new Map<DelegationId, Checkout>();

  constructor(readonly attempt: string, readonly root: DelegationId, readonly generation: number) {}

  // Called only after the host acknowledged the tree observation.
  observe(event: ObservedDelegation, outcomes: readonly JsonRecord[] = []) {
    const { delegationId: id, childTurnId: turn, parentDelegationId: parent } = event;
    if (!event.cloudTask || !turn) return;
    if (event.childTurnStarted) {
      if (this.checkouts.size >= 1 + MAX_NESTED_WORKERS || this.checkouts.has(id) ||
          (id === this.root ? parent || turn !== id + "_" + this.generation :
            !parent || !this.checkouts.has(parent) || turn !== id + "_1")) return;
      this.checkouts.set(id, { turn, name: excerpt(event.title, 48).text, parent, status: event.status,
        activity: [], messages: [], omitted: false, nextStep: 0, seen: new Set() });
      return;
    }
    const view = this.checkouts.get(id);
    if (!view || view.turn !== turn || view.parent !== parent || view.status !== "working") return;
    view.status = event.status;
    const tool = event.inspection ?? event.workerAction;
    const record = (key: string, item: JsonRecord) => {
      if (view.seen.has(key)) return;
      if (view.seen.size >= 512) {
        view.omitted = true;
        return;
      }
      view.seen.add(key);
      view.activity.push(item);
    };
    if (tool) record(JSON.stringify([tool.tool, tool.id, tool.state]), { tool: tool.tool, state: tool.state });
    if (event.inboxReceipt) {
      const { messageId, state } = event.inboxReceipt;
      record("inbox:" + messageId + ":" + state, { inbox: state, message_id: messageId });
    }
    if (event.messagesApplied) record("applied:" + view.nextStep, { applied: event.messagesApplied });
    if (event.undeliveredMessages) record("undelivered", { undelivered: event.undeliveredMessages });
    if (event.messageTarget) {
      const candidate = view.candidate;
      delete view.candidate;
      const receipt = candidate && event.messageTarget === "parent" && outcomes.find(item =>
        item.message_id === candidate.id && item.kind === candidate.kind &&
        item.sender === id && item.sender_turn === turn && item.recipient === "root" && item.recipient_turn === "root" &&
        (item.state === "queued" || item.state === "applied"));
      if (candidate && receipt) {
        this.message(view, { kind: "to_parent", message_id: candidate.id, state: receipt.state!, ...candidate.body });
      }
      record("destination:" + event.messageTarget, { message_target: event.messageTarget });
    }
    if (view.activity.length > 16) {
      view.activity.splice(0, view.activity.length - 16);
      view.omitted = true;
    }
  }

  private message(view: Checkout, value: JsonRecord) {
    view.messages.push(value);
    if (view.messages.length > 4) {
      view.messages.shift();
      view.omitted = true;
    }
  }

  async response(id: DelegationId, key: string | undefined, response: LLMTextResponse) {
    const view = this.checkouts.get(id);
    // CloudChildLoop numbers dispatches from zero. Reviews share the gateway
    // but never the checkout's exact turn and step identity.
    if (view?.status !== "working" || key !== "runtime-kernel-native:child:" + view.turn + ":" + view.nextStep) return;
    const step = view.nextStep++;
    delete view.candidate;
    const calls = response.toolCalls;
    if (!calls?.length || invalidChildFinish(response.finishReason, calls.length)) return;
    if (calls.some(call => call.toolName === "send_message")) {
      // The outgoing request is not a receipt. Suppress even accompanying
      // prose until the root mailbox confirms this exact queue admission.
      const call = calls[0];
      if (id !== this.root || calls.length !== 1 || !call?.id) return;
      const parsed = agentControls.send_message.parameters.safeParse(call.args);
      if (!parsed.success || parsed.data.target !== "parent" || (parsed.data.mode ?? "queue_only") !== "queue_only") return;
      const callId = "toolcall_" + view.turn + "_" + step + "_message";
      const messageId = await workerMessageId(id, view.turn, callId).catch(() => undefined);
      if (messageId && view.nextStep === step + 1 && view.status === "working")
        view.candidate = { id: messageId, kind: parsed.data.kind ?? "message", body: excerpt(parsed.data.message, 512) };
      return;
    }
    // Tool-step visible_text is non-final by design. Never include final
    // parts, summaries, tool output or reasoning in these progress excerpts.
    const text = projectVisibleTranscriptText(response.parts.filter(part => part.type === "visible_text"));
    if (text) this.message(view, { kind: "visible", ...excerpt(text, 512, reachedModelOutputLimit(response.finishReason)) });
  }

  read(id: DelegationId, acceptedReport?: Excerpt): JsonRecord | undefined {
    const view = this.checkouts.get(id);
    if (!view) return;
    return {
      agent_id: id, name: view.name, child_turn_id: view.turn, status: view.status, turn_started: true,
      ...(view.parent ? { parent_agent_id: view.parent, report_via: view.parent } : {}),
      children: [...this.checkouts].filter(([, child]) => child.parent === id).map(([agent_id, child]) =>
        ({ agent_id, name: child.name, status: child.status })),
      activity: view.activity.map(item => ({ ...item })), messages: view.messages.map(item => ({ ...item })),
      omitted_earlier_entries: view.omitted,
      ...(id === this.root && view.status === "completed" && acceptedReport
        ? { report: excerpt(acceptedReport.text, 4096, acceptedReport.truncated) } : {}),
    };
  }
}
