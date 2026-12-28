import {
  normalizeUserInputResponse,
  UserInputRequestSchema,
  type ItemId,
  type JsonRecord,
  type UserId,
  type UserInputRequest,
  type UserInputResponse,
} from "@repo/platform-protocol";
import { RuntimeKernelError, UserInputConfirmationRequired } from "./errors.js";
import type { RuntimeLifecycleCoordinator } from "./RuntimeLifecycleCoordinator.js";

/** One live model question per turn. The lifecycle receipt must precede the next model step. */
export class NativeUserInput {
  private pending?: {
    requestId: string;
    form: UserInputRequest;
    resolve: (response: UserInputResponse) => void;
    responding: boolean;
    confirmation?: {
      readonly response: UserInputResponse;
      readonly respondedBy: UserId | null;
      readonly delivery: UserInputConfirmationRequired;
    };
  };

  constructor(
    private readonly lifecycle: RuntimeLifecycleCoordinator,
    private readonly signal: AbortSignal,
  ) {}

  async ask(itemId: ItemId, requestId: string, input: UserInputRequest): Promise<UserInputResponse> {
    this.signal.throwIfAborted();
    if (this.pending) throw new RuntimeKernelError("invalid_tool_input", "A question is already pending");
    const form = UserInputRequestSchema.parse(input);
    let resolve!: (response: UserInputResponse) => void;
    const answer = new Promise<UserInputResponse>((accept) => { resolve = accept; });
    this.pending = { requestId, form, resolve, responding: false };
    try {
      await this.lifecycle.requestUserInput(itemId, requestId, form);
      this.signal.throwIfAborted();
      return await new Promise<UserInputResponse>((accept, reject) => {
        const abort = () => reject(new RuntimeKernelError("turn_cancelled", "Question interrupted"));
        this.signal.addEventListener("abort", abort, { once: true });
        void answer.then((response) => {
          this.signal.removeEventListener("abort", abort);
          accept(response);
        });
      });
    } finally {
      this.pending = undefined;
    }
  }

  async respond(requestId: string, input: JsonRecord, respondedBy: UserId | null): Promise<void> {
    const pending = this.pending;
    if (!pending || pending.requestId !== requestId || pending.responding || this.signal.aborted) {
      throw new RuntimeKernelError("turn_not_active", "This question is no longer waiting for an answer");
    }
    const response = normalizeUserInputResponse(pending.form, input);
    pending.responding = true;
    const active = () => !this.signal.aborted && this.pending === pending;
    const finish = () => {
      if (!active())
        throw new RuntimeKernelError("turn_not_active", "This question is no longer waiting for an answer");
      pending.resolve(response);
    };
    try {
      const prior = pending.confirmation;
      if (prior) {
        if (prior.respondedBy !== respondedBy || JSON.stringify(prior.response) !== JSON.stringify(response))
          throw new RuntimeKernelError("invalid_tool_input", "Another answer awaits confirmation");
        if (await prior.delivery.confirm(active) === "committed") return;
        this.signal.throwIfAborted();
      }
      await this.lifecycle.respondUserInput(requestId, response, respondedBy);
      finish();
    } catch (error) {
      pending.responding = false;
      if (!(error instanceof UserInputConfirmationRequired)) throw error;
      if (pending.confirmation) throw pending.confirmation.delivery;
      // Keep the original normalized answer bound to this wait. Reconciliation
      // never uses a later submission as the answer or starts a new delivery.
      const confirmation = new UserInputConfirmationRequired(async stillOwned => {
        const outcome = await error.confirm(stillOwned);
        if (pending.confirmation?.delivery === confirmation) {
          if (!stillOwned() || !active()) throw new RuntimeKernelError("turn_not_active", "Question owner changed");
          pending.confirmation = undefined;
          if (outcome === "committed") finish();
        }
        return outcome;
      });
      pending.confirmation = { response, respondedBy, delivery: confirmation };
      throw confirmation;
    }
  }
}
