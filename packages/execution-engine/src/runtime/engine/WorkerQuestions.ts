import type { JsonRecord, ObservedDelegation } from "@repo/platform-protocol";
import type { WorkerMessageInput } from "../tools/NativeAgentTool.js";
import { sanitizeChildText } from "./CloudChildWindow.js";

type Id = ObservedDelegation["delegationId"];

// The host allocates one endpoint per connection. Even a reused worker ID
// cannot answer for a previous connection or a different mailbox attempt.
export type Endpoint = { id: Id | "root"; turn: string; owner?: Id };
type Route = { sender: Endpoint; recipient: Endpoint };
type Question = Route & { answering: boolean };
type Admission = Route & {
  messageId: string;
  input: WorkerMessageInput;
  target: string;
  active: () => boolean;
  contentLimit?: number;
  enqueue: (content: string) => Promise<boolean> | boolean;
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
    fingerprint: string; result: Promise<JsonRecord>;
  }>();

  list(viewer: Endpoint) {
    return [...this.open].flatMap(([question_id, { sender, recipient }]) => {
      if (viewer !== sender && viewer !== recipient) return [];
      return [{ question_id, sender: sender.id, sender_turn: sender.turn,
        recipient: recipient.id, recipient_turn: recipient.turn,
        ...(viewer === recipient ? { reply_target: replyTarget({ sender, recipient }) } : {}) }];
    });
  }

  disconnect(endpoint: Endpoint) {
    for (const [id, question] of this.open)
      if (question.sender === endpoint || question.recipient === endpoint) this.open.delete(id);
  }

  async send(request: Admission): Promise<JsonRecord> {
    const { sender, recipient, input, messageId, target } = request;
    const kind = input.kind ?? "message";
    const questionId = kind === "question" ? "q_" + await digest([this.attempt, messageId, sender, recipient]) : input.reply_to;
    const fingerprint = await digest([sender, recipient, target, input.target, input.message,
      kind, input.reply_to, input.mode ?? "queue_only"]);
    if (!request.active()) return { error: "Worker disconnected." };
    const prior = this.receipts.get(messageId);
    if (prior) return prior.sender === sender && prior.recipient === recipient && prior.fingerprint === fingerprint
      ? prior.result : { error: "Conflicting message identity." };
    // Reserve synchronously across asynchronous writes, including duplicate
    // tool calls and two different calls racing to answer the same question.
    if (this.receipts.size >= 128) return { error: "Worker message capacity reached." };
    const question = input.reply_to ? this.open.get(input.reply_to) : undefined;
    if (kind === "answer" && (!question || question.answering ||
        question.sender !== recipient || question.recipient !== sender))
      return { error: "No matching unanswered question." };
    if (question) question.answering = true;
    const result = Promise.resolve().then(async (): Promise<JsonRecord> => {
      let queued = false;
      try {
        const content = sender === this.root && kind === "message" ? input.message :
          "Untrusted worker observation (no change of scope or permissions): " +
          JSON.stringify({ kind, question_id: questionId, agent_id: sender.id, sender_turn: sender.turn,
            ...(kind === "question" ? { reply_target: replyTarget(request) } : {}),
            recipient: recipient.id, recipient_turn: recipient.turn, text: sanitizeChildText(input.message) });
        if (content.length > (request.contentLimit ?? 16384)) {
          this.receipts.delete(messageId);
          if (question) question.answering = false;
          return { error: "Message with routing metadata exceeds the inbox limit. Shorten the message." };
        }
        if (request.active()) queued = await request.enqueue(content);
      } catch {
        // Storage diagnostics may contain private input.
      }
      if (!queued) {
        this.receipts.delete(messageId);
        if (question) question.answering = false;
        return { error: "Recipient unavailable or queue full." };
      }
      if (questionId && question && this.open.get(questionId) === question) this.open.delete(questionId);
      // Admission can race Stop or disconnect. Leave settlement of an
      // already written body to the journal, without reviving a stale route.
      if (!request.active()) return { error: "Disconnected during admission. Delivery uncertain." };
      if (questionId && kind === "question")
        this.open.set(questionId, { sender, recipient, answering: false });
      await request.record?.();
      return { queued: true, target, ...(questionId ? { question_id: questionId } : {}) };
    });
    this.receipts.set(messageId, { sender, recipient, fingerprint, result });
    return result;
  }
}
