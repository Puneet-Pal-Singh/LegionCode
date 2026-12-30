import type { HarnessSelectionResponse } from "@legioncode/sdk";
import type { ChatSubmitAttachments } from "@legioncode/client-ui";

declare const initialPromptSubmissionIdBrand: unique symbol;

export type InitialPromptSubmissionId = string & {
  readonly [initialPromptSubmissionIdBrand]: true;
};

export type InitialPromptSubmissionStatus = "queued" | "submitting" | "failed";

export interface InitialPromptSubmission {
  id: InitialPromptSubmissionId;
  prompt: string;
  expectedLead?: HarnessSelectionResponse | null;
  attachments?: ChatSubmitAttachments;
  status: InitialPromptSubmissionStatus;
  stoppedBeforeSend?: boolean;
}

export function createInitialPromptSubmissionId(
  value: string,
): InitialPromptSubmissionId {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error("Initial prompt submission id cannot be empty");
  }
  return normalized as InitialPromptSubmissionId;
}
