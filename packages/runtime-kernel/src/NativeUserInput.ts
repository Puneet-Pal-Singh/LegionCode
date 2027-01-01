import { claimChat, openChat, type ChatOwner } from "./PrivateChat.js";
import { openCloudReview, accessCloudReview, matchesCloudReview } from "./PrivateCloudReview.js";
import {
  normalizeUserInputResponse, publicUserInputResponse,
  UserInputRequestSchema, PublicUserInputRequestSchema,
  type ItemId,
  type JsonRecord,
  type UserId,
  type UserInputRequest,
  type UserInputResponse,
} from "@repo/platform-protocol";
import { RuntimeKernelError } from "./errors.js";
import type { RuntimeLifecycleCoordinator } from "./RuntimeLifecycleCoordinator.js";

/** One live model question per turn. The lifecycle receipt must precede the next model step. */
export class NativeUserInput {
  static readonly claimChat = claimChat;
  static readonly matchesCloudReview = matchesCloudReview;
  static readonly cloudReview = accessCloudReview;
  private pending?: {
    requestId: string;
    form: UserInputRequest;
    resolve: (response: UserInputResponse) => void;
    responding: boolean;
    chat?: ReturnType<typeof openChat>;
    review?: ReturnType<typeof openCloudReview>;
  };

  constructor(
    private readonly lifecycle: RuntimeLifecycleCoordinator,
    private readonly signal: AbortSignal,
    private readonly owner: ChatOwner,
  ) {}

  async ask(itemId: ItemId, requestId: string, input: UserInputRequest,
    proposal?: { owner: Parameters<typeof openCloudReview>[0]; assignments: unknown }): Promise<UserInputResponse> {
    this.signal.throwIfAborted();
    if (this.pending) throw new RuntimeKernelError("invalid_tool_input", "A question is already pending");
    const parsed = UserInputRequestSchema.parse(input);
    let resolve!: (response: UserInputResponse) => void;
    const answer = new Promise<UserInputResponse>((accept) => { resolve = accept; });
    if (!!parsed.cloudAssignments !== !!proposal)
      throw new RuntimeKernelError("invalid_tool_input", "Missing private proposal scope");
    const chat = openChat(this.owner, requestId, itemId, parsed, this.signal);
    const form = chat?.form ?? parsed;
    const review = proposal && form.cloudAssignments
      ? openCloudReview(proposal.owner, requestId, form.cloudAssignments, proposal.assignments, this.signal) : undefined;
    this.pending = { requestId, form, resolve, responding: false, chat, review };
    try {
      await this.lifecycle.requestUserInput(itemId, requestId, PublicUserInputRequestSchema.parse(form));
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
      chat?.close();
      review?.close();
      this.pending = undefined;
    }
  }

  async respond(requestId: string, input: JsonRecord, respondedBy: UserId | null, claimToken?: string): Promise<void> {
    const pending = this.pending;
    if (!pending || pending.requestId !== requestId || pending.responding || this.signal.aborted) {
      throw new RuntimeKernelError("turn_not_active", "This question is no longer waiting for an answer");
    }
    if (pending.chat ? !pending.chat.accepts(claimToken) : claimToken !== undefined)
      throw new RuntimeKernelError("invalid_tool_input", "Chat claim mismatch");
    const response = normalizeUserInputResponse(pending.form, input);
    if (pending.review && !pending.review.accepts(response.answers.cloudDispatch?.answers[0]))
      throw new RuntimeKernelError("invalid_tool_input", "Cloud review receipt mismatch");
    pending.responding = true;
    try {
      const receipt = await publicUserInputResponse(pending.form, response);
      this.signal.throwIfAborted();
      await this.lifecycle.respondUserInput(requestId, receipt, respondedBy);
      pending.resolve(response);
    } catch (error) {
      pending.responding = false;
      throw error;
    }
  }
}
