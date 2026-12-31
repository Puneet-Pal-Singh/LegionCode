import type { JsonRecord, ObservedDelegation } from "@repo/platform-protocol";
import type { WorkerMessageInput } from "../tools/NativeAgentTool.js";
import { sanitizeChildText } from "./CloudChildWindow.js";

type Id = ObservedDelegation["delegationId"];

// The host allocates one endpoint per connection. Even a reused worker ID
// cannot answer for a previous connection or a different mailbox attempt.
export type Endpoint = { id: Id | "root"; turn: string; owner?: Id };
type Route = { sender: Endpoint; recipient: Endpoint };
export class WorkerQueueFull extends Error {}

type Question = Route & { answering?: string };
type Admission = Route & {
  messageId: string;
  input: WorkerMessageInput;
  target: string;
  active: () => boolean;
  deferredQuestion?: string;
  enqueue: (content: string, reconcile: boolean) => Promise<boolean> | boolean;
  record?: () => Promise<void>;
};

function replyTarget({ sender, recipient }: Route) {
  return sender.id === "root" || recipient.owner === sender.id ? "parent" : sender.id;
}

async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Private, attempt-local metadata only. Delivery claims and applied receipts
// have no authority to settle questions. Never reconstruct state from bodies.
export class WorkerQuestions {
  readonly root: Endpoint = { id: "root", turn: "root" };
  private readonly attempt = crypto.randomUUID();
  private readonly open = new Map<string, Question>();
  private readonly receipts = new Map<string, Route & {
    fingerprint: string; uncertain: boolean; applied: boolean; expired: boolean;
    recipientExpired: boolean; pending: boolean; answered: boolean; kind: string; questionId?: string; result: Promise<JsonRecord>;
  }>();

  list(viewer: Endpoint) {
    return [...this.open].flatMap(([question_id, { sender, recipient }]) => {
      if (viewer !== sender && viewer !== recipient) return [];
      return [{ question_id, sender: sender.id, sender_turn: sender.turn,
        recipient: recipient.id, recipient_turn: recipient.turn,
        ...(viewer === recipient ? { reply_target: replyTarget({ sender, recipient }) } : {}) }];
    });
  }

  outcomes(viewer: Endpoint): JsonRecord[] {
    return [...this.receipts].flatMap(([message_id, item]) => {
      if (viewer !== item.sender && viewer !== item.recipient) return [];
      return [{ message_id, kind: item.kind, sender: item.sender.id, recipient: item.recipient.id,
        sender_turn: item.sender.turn, recipient_turn: item.recipient.turn,
        state: item.applied ? "applied" : item.uncertain ? "uncertain" : item.pending ? "pending" :
          item.recipientExpired ? "expired" : "queued",
        ...(item.kind === "question" ? { answered: item.answered } : {}),
        ...(item.questionId ? { question_id: item.questionId, route_expired: item.expired } : {}) }];
    });
  }

  applied(recipient: Endpoint, messageId: string) {
    const item = this.receipts.get(messageId);
    if (item?.recipient === recipient) item.applied = true;
  }

  unconfirmed(recipient: Endpoint, messageId: string) {
    const item = this.receipts.get(messageId);
    if (item?.recipient === recipient && !item.applied) item.uncertain = true;
  }

  disconnect(endpoint: Endpoint) {
    for (const item of this.receipts.values()) {
      if (item.sender === endpoint || item.recipient === endpoint) item.expired = true;
      if (item.recipient === endpoint) item.recipientExpired = true;
    }
    for (const [id, question] of this.open)
      if (question.sender === endpoint || question.recipient === endpoint) this.open.delete(id);
  }

  async send(request: Admission): Promise<JsonRecord> {
    const { sender, recipient, input, messageId, target } = request;
    const kind = input.kind ?? "message";
    const questionId = kind === "question"
      ? request.deferredQuestion ?? "q_" + await digest([this.attempt, messageId, sender, recipient]) : input.reply_to;
    const fingerprint = await digest([sender, recipient, target, input.target, input.message,
      kind, questionId, input.mode ?? "queue_only"]);
    if (!request.active()) return { error: "Worker disconnected." };
    const prior = this.receipts.get(messageId);
    if (prior) {
      if (prior.sender !== sender || prior.recipient !== recipient || prior.fingerprint !== fingerprint)
        return { error: "Conflicting message identity." };
      if (!prior.uncertain) return prior.result;
    } else if (this.receipts.size >= 128) return { full: true, error: "Worker message capacity reached." };

    // An ambiguous write still owns its slot. Only an exact retry may
    // reconcile it, even when all receipt slots have been consumed.
    const question = input.reply_to ? this.open.get(input.reply_to) : undefined;
    if (kind === "answer" && (!question || question.sender !== recipient || question.recipient !== sender))
      return { expired: true, error: "No matching live unanswered question." };
    if (question?.answering && question.answering !== messageId)
      return this.receipts.get(question.answering)?.uncertain
        ? { uncertain: true, error: "Previous answer delivery uncertain. Reconcile the original call." }
        : { error: "Answer admission in progress." };
    if (question) question.answering = messageId;
    const result = Promise.resolve().then(async (): Promise<JsonRecord> => {
      let queued = false;
      let uncertain = !!prior;
      let full = false;
      try {
        const content = sender === this.root && kind === "message" ? input.message :
          "Untrusted worker observation (no change of scope or permissions): " +
          JSON.stringify({ kind, question_id: questionId, agent_id: sender.id, sender_turn: sender.turn,
            ...(kind === "question" ? { reply_target: replyTarget(request) } : {}),
            recipient: recipient.id, recipient_turn: recipient.turn, text: sanitizeChildText(input.message) });
        if (content.length > 16384) {
          if (prior) {
            receipt.pending = false;
            receipt.uncertain = true;
            return { uncertain: true, error: "Cannot reconcile with a different inbox limit." };
          }
          this.receipts.delete(messageId);
          if (question) delete question.answering;
          return { error: "Message with routing metadata exceeds the inbox limit. Shorten the message." };
        }
        if (request.active()) queued = await request.enqueue(content, !!prior);
      } catch (error) {
        // Explicit backpressure releases a new reservation. An unknown
        // storage outcome must never authorize a second answer.
        if (error instanceof WorkerQueueFull) full = true;
        else uncertain = true;
      }
      receipt.pending = false;
      if (!queued && uncertain) {
        receipt.uncertain = true;
        return { uncertain: true, error: "Delivery uncertain. Retry only the original call." };
      }
      if (!queued) {
        this.receipts.delete(messageId);
        if (question) delete question.answering;
        return full ? { full: true, error: "Worker queue full." } : { offline: true, error: "Recipient unavailable." };
      }
      if (questionId && question) {
        if (this.open.get(questionId) === question) this.open.delete(questionId);
        for (const item of this.receipts.values())
          if (item.kind === "question" && item.questionId === questionId) item.answered = true;
      }
      // Admission can race Stop or disconnect. Leave settlement of an
      // already written body to the journal, without reviving a stale route.
      if (!request.active()) {
        receipt.uncertain = true;
        return { uncertain: true, error: "Disconnected during admission. Delivery uncertain." };
      }
      if (questionId && kind === "question")
        this.open.set(questionId, { sender, recipient });
      await request.record?.();
      return { queued: true, message_id: messageId, target, ...(question ? { answered: true } : {}), ...(questionId ? { question_id: questionId } : {}) };
    });
    const receipt = { sender, recipient, fingerprint, kind, questionId, uncertain: false,
      pending: true, answered: false, recipientExpired: false, applied: prior?.applied ?? false, expired: false, result };
    this.receipts.set(messageId, receipt);
    return result;
  }
}
