import type { LifecycleEventStore } from "@repo/event-store";
import {
  UserInputRequestSchema, normalizeUserInputResponse, publicUserInputResponse, reviewedAnswer, type PrivateReviewRequest, type PrivateReviewResult,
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
const retryReview = { ok: false, status: 409, message: "Recheck saved admissions and retry the review response." } as const;
const reviewKey = (turnId: TurnId, attempt: Scope["runAttemptId"], requestId: string) =>
  JSON.stringify([turnId, attempt, requestId]);
const unavailable = { ok: false, status: 502, message: "The question response could not be confirmed." } as const;

/** Only the active kernel resumes the tool and writes user_input.responded.
 * Concurrent clients share delivery and compare against that canonical event. */
export class UserInputResponses {
  private readonly owners = new Map<TurnId, ActiveOwner>();
  private readonly pending = new Map<string, Promise<typeof retryReview | undefined>>();
  private readonly publishing = new Map<string, number>();

  // Reserve before the first await. Never wait for a response from inside
  // the publication gate, or hold that gate while resuming the kernel.
  async withWorkerPublication<T>(turnId: TurnId, attempt: Scope["runAttemptId"], requestId: string | undefined,
    publish: () => Promise<T>): Promise<T | false> {
    if (!requestId) return false;
    const key = reviewKey(turnId, attempt, requestId);
    if (this.pending.has(key)) return false;
    this.publishing.set(key, (this.publishing.get(key) ?? 0) + 1);
    try {
      return await publish();
    } finally {
      const remaining = this.publishing.get(key)! - 1;
      if (remaining) this.publishing.set(key, remaining);
      else this.publishing.delete(key);
    }
  }

  async activeProposal(store: LifecycleEventStore, scope: Scope, turnId: TurnId, requestId: string) {
    const state = await readQuestion(store, { turnId, requestId }, scope);
    if (state.question?.type !== "user_input.requested" || state.closed || state.receipt ||
        this.pending.has(reviewKey(turnId, scope.runAttemptId, requestId))) return;
    const refs = UserInputRequestSchema.parse(state.question.payload).cloudAssignments;
    if (!refs) return;
    return { review: "cloud" as const, refs, turnId, requestId,
      threadId: scope.threadId, runAttemptId: scope.runAttemptId };
  }

  register(turnId: TurnId, owner: ActiveOwner): void {
    this.owners.set(turnId, owner);
  }

  unregister(turnId: TurnId): void {
    this.owners.delete(turnId);
  }

  async submit(input: Answer, scope: Scope, store: LifecycleEventStore,
    resolveOwner: () => ActiveOwner | undefined = () => this.owners.get(input.turnId),
    evidence?: (scope: PrivateReviewRequest) => Promise<PrivateReviewResult | undefined>): Promise<Result> {
    const state = await readQuestion(store, input, scope);
    const question = state.question;
    if (!question) return conflict;
    let response: Answer["response"];
    try {
      response = normalizeUserInputResponse(question.payload, input.response);
    } catch {
      return { ok: false, status: 400, message: "The answer does not match the requested form." };
    }

    let receipt = state.receipt;
    if (!receipt) {
      if (state.closed) return conflict;
      const refs = question.type === "user_input.requested" && UserInputRequestSchema.parse(question.payload).cloudAssignments;
      const key = refs ? reviewKey(input.turnId, scope.runAttemptId, input.requestId) : question.eventId;
      // Check and install pending synchronously. It excludes publication
      // through the evidence read, owner delivery and receipt replay.
      if (this.publishing.has(key)) return retryReview;
      let delivery = this.pending.get(key);
      if (!delivery) {
        const owner = resolveOwner();
        if (!owner) return conflict;
        delivery = Promise.resolve().then(async () => {
          if (refs) {
            const review = await evidence?.({ review: "cloud", refs, turnId: input.turnId, requestId: input.requestId,
              threadId: scope.threadId, runAttemptId: scope.runAttemptId });
            if (!review?.decision) return;
            if (reviewedAnswer(review.assignments, review.decision, new Set(review.admitted)) !==
                response.answers.cloudDispatch?.answers[0]) {
              if (review.decision.slots.some(slot => "dispatch" in slot && slot.dispatch.source.kind === "hosted"))
                return retryReview;
              return;
            }
          }
          await owner({ ...input, response });
        });
        this.pending.set(key, delivery);
      }
      try {
        // Delivery can reject after committing the event. Only replay proves the outcome.
        const retry = await delivery.catch(() => undefined);
        const settled = await readQuestion(store, input, scope, question);
        receipt = settled.receipt;
        if (!receipt) return settled.closed ? conflict : retry ?? unavailable;
      } finally {
        if (this.pending.get(key) === delivery) this.pending.delete(key);
      }
    }
    if (receipt.payload.respondedBy !== input.respondedBy) return conflict;
    // Postgres may reorder JSON object keys. Normalize both sides in form order.
    const recorded = normalizeUserInputResponse(question.payload, receipt.payload.response);
    const expected = await publicUserInputResponse(question.payload, response);
    if (JSON.stringify(recorded) !== JSON.stringify(expected)) {
      return { ok: false, status: 409, message: "This question already has a different answer." };
    }
    return { ok: true, event: receipt };
  }
}

async function readQuestion(store: LifecycleEventStore, input: Pick<Answer, "turnId" | "requestId">, scope: Scope, question?: RequestEvent) {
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
