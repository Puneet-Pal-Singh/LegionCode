import type { LifecycleEventStore } from "@repo/event-store";
import { UserInputConfirmationRequired, withAnswerPersistenceDeadline } from "@repo/runtime-kernel/errors";
import {
  normalizeUserInputResponse,
  type LifecycleEvent,
  type SubmitUserInputResponseRequest,
  type TurnId,
} from "@repo/platform-protocol";

type Answer = SubmitUserInputResponseRequest;
type ActiveOwner = (input: Answer) => Promise<void>;
type Scope = Pick<LifecycleEvent, "threadId" | "runAttemptId"> & { producerId?: string };
type RequestEvent = Extract<LifecycleEvent, { requestId: string }>;
type Result =
  | { ok: true; event: LifecycleEvent }
  | { ok: false; status: 400 | 409 | 502; message: string };

const conflict = { ok: false, status: 409, message: "This question is no longer pending." } as const;
const unavailable = { ok: false, status: 502, message: "The question response could not be confirmed." } as const;

/** Only the active kernel resumes the tool and writes user_input.responded.
 * Concurrent clients share delivery and compare against that canonical event. */
export class UserInputResponses {
  private readonly owners = new Map<TurnId, ActiveOwner>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly unconfirmed = new WeakMap<ActiveOwner, Map<string, UserInputConfirmationRequired>>();

  register(turnId: TurnId, owner: ActiveOwner): void {
    this.owners.set(turnId, owner);
  }

  unregister(turnId: TurnId): void {
    this.owners.delete(turnId);
  }

  async submit(input: Answer, scope: Scope, store: LifecycleEventStore,
    resolveOwner: () => ActiveOwner | undefined = () => this.owners.get(input.turnId)): Promise<Result> {
    const state = await withAnswerPersistenceDeadline(readQuestion(store, input, scope)).catch(() => undefined);
    if (!state) return unavailable;
    const question = state.question;
    if (!question) return conflict;
    let response: Answer["response"];
    try {
      response = normalizeUserInputResponse(question.payload, input.response);
    } catch {
      return { ok: false, status: 400, message: "The answer does not match the requested form." };
    }

    const key = JSON.stringify([question.turnId, question.runAttemptId, question.threadId,
      question.eventId, question.itemId, question.requestId, question.producer.id]);
    const owner = resolveOwner();
    let receipt = state.receipt;
    if (!receipt) {
      if (state.closed) return conflict;
      let delivery = this.pending.get(key);
      if (!delivery) {
        if (!owner) return conflict;
        delivery = Promise.resolve().then(async () => {
          if (resolveOwner() !== owner) return;
          const prior = this.unconfirmed.get(owner)?.get(key);
          if (prior && await this.confirm(owner, key, prior, resolveOwner) !== "absent") return;
          if (resolveOwner() !== owner) return;
          await owner({ ...input, response });
        }).catch(error => {
          if (error instanceof UserInputConfirmationRequired) {
            const outstanding = this.unconfirmed.get(owner) ?? new Map<string, UserInputConfirmationRequired>();
            outstanding.set(key, error);
            this.unconfirmed.set(owner, outstanding);
          }
        });
        this.pending.set(key, delivery);
      }
      try {
        // Delivery can reject after committing the event. Only replay proves the outcome.
        await delivery;
        const settled = await withAnswerPersistenceDeadline(readQuestion(store, input, scope, question)).catch(() => undefined);
        if (!settled) return unavailable;
        receipt = settled.receipt;
        if (!receipt) return settled.closed ? conflict : unavailable;
      } finally {
        if (this.pending.get(key) === delivery) this.pending.delete(key);
      }
    }
    if (receipt.payload.respondedBy !== input.respondedBy) return conflict;
    // Postgres may reorder JSON object keys. Normalize both sides in form order.
    const recorded = normalizeUserInputResponse(question.payload, receipt.payload.response);
    if (JSON.stringify(recorded) !== JSON.stringify(response)) {
      return { ok: false, status: 409, message: "This question already has a different answer." };
    }
    // A receipt can become visible before the original append returns.
    await this.pending.get(key);
    const outstanding = owner && this.unconfirmed.get(owner)?.get(key);
    if (owner && outstanding && await this.confirm(owner, key, outstanding, resolveOwner) !== "committed")
      return unavailable;
    return { ok: true, event: receipt };
  }

  private async confirm(owner: ActiveOwner, key: string, delivery: UserInputConfirmationRequired,
    resolveOwner: () => ActiveOwner | undefined): Promise<"committed" | "absent" | "unknown"> {
    if (resolveOwner() !== owner) return "unknown";
    try {
      const outcome = await delivery.confirm(() => resolveOwner() === owner);
      const outstanding = this.unconfirmed.get(owner);
      if (outstanding?.get(key) === delivery) outstanding.delete(key);
      return outcome;
    } catch {
      return "unknown";
    }
  }
}

async function readQuestion(store: LifecycleEventStore, input: Answer, scope: Scope, question?: RequestEvent) {
  let afterSequence = question?.sequence ?? null;
  let receipt: RequestEvent | undefined;
  let closed = false;
  do {
    const page = await store.replay({ turnId: input.turnId, afterSequence, limit: 1_000, endAtTail: true });
    for (const event of page.events) {
      if (event.turnId !== input.turnId || event.threadId !== scope.threadId ||
          event.runAttemptId !== scope.runAttemptId ||
          (scope.producerId !== undefined && event.producer.id !== scope.producerId))
        throw new Error("Question scope mismatch");
      if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted" ||
          event.type === "run_attempt.succeeded" || event.type === "run_attempt.failed" || event.type === "run_attempt.interrupted")
        closed = true;
      if (!("requestId" in event) || event.requestId !== input.requestId) continue;
      if (event.type === "user_input.requested") {
        if (question || closed) throw new Error("Ambiguous question identity");
        question = event;
      } else {
        if (!question || question.itemId !== event.itemId || event.sequence <= question.sequence || closed || receipt)
          throw new Error("Question resolution does not match its request");
        if (event.type === "user_input.responded") receipt = event;
        else closed = true;
      }
    }
    if (receipt || closed || page.nextSequence === null) break;
    if (page.nextSequence <= (afterSequence ?? 0)) throw new Error("Question replay did not advance");
    afterSequence = page.nextSequence;
  } while (true);
  return { question, receipt, closed };
}
