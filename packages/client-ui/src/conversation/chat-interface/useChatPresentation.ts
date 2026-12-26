import { useMemo } from "react";
import type { Message } from "@ai-sdk/react";
import { buildLifecycleTerminalViewModel } from "./LifecycleTerminalViewModel.js";
import type { LifecycleProjection } from "@legioncode/sdk";
import type { ConversationTurn } from "@legioncode/sdk";
import { buildChatEntries } from "./chatEntries.js";

interface ChatPresentationInput {
  messages: Message[];
  conversationTurns: ConversationTurn<Message>[];
  hasHydrated: boolean;
  isLoading: boolean;
  hasPendingApproval: boolean;
  hasStartedSession: boolean;
  lifecycleProjection?: LifecycleProjection | null;
  lifecycleProjectionsByTurnId?: Readonly<Record<string, LifecycleProjection>>;
  initialPromptSubmission?: {
    id: string;
    prompt: string;
    status: "queued" | "submitting" | "failed";
  } | null;
  hasImmediateUserSubmission?: boolean;
}

function buildPresentedChatEntries(
  canonicalEntries: ReturnType<typeof buildChatEntries>,
  messages: Message[],
  submission: ChatPresentationInput["initialPromptSubmission"],
  hasImmediateUserSubmission?: boolean,
) {
  const submissionId = submission?.id;
  const initialPrompt = submission?.prompt.trim();
  if (!initialPrompt) return canonicalEntries;
  if (
    submission?.status === "submitting" &&
    hasImmediateUserSubmission
  ) {
    return canonicalEntries;
  }
  const alreadyProjected = messages.some(
    (message) =>
      message.role === "user" && message.id === `client_msg_${submissionId}`,
  );
  if (alreadyProjected) return canonicalEntries;
  return [
    ...canonicalEntries,
    {
      kind: "message" as const,
      message: {
        id: `client_msg_${submissionId}`,
        role: "user" as const,
        content: initialPrompt,
      },
    },
  ];
}

function derivePresentationVisibility(
  input: ChatPresentationInput,
  hasConversation: boolean,
) {
  const showHeroComposer =
    input.hasHydrated &&
    !hasConversation &&
    !input.isLoading &&
    !input.hasPendingApproval &&
    !input.hasStartedSession;
  const isTranscriptHydrating = !input.hasHydrated;
  const hasImmediatePrompt =
    input.hasImmediateUserSubmission ||
    Boolean(input.initialPromptSubmission?.prompt.trim());
  return {
    showHeroComposer,
    isTranscriptHydrating,
    showSessionPlaceholder: isTranscriptHydrating && !hasImmediatePrompt,
  };
}

export function useChatPresentation(input: ChatPresentationInput) {
  const { conversationTurns, lifecycleProjectionsByTurnId, messages, initialPromptSubmission, hasImmediateUserSubmission } = input;
  const activeTurnId = input.lifecycleProjection?.turnId;
  const canonicalEntries = useMemo(
    () => buildChatEntries(conversationTurns, lifecycleProjectionsByTurnId, activeTurnId),
    [conversationTurns, lifecycleProjectionsByTurnId, activeTurnId],
  );
  const chatEntries = useMemo(
    () => buildPresentedChatEntries(canonicalEntries, messages, initialPromptSubmission, hasImmediateUserSubmission),
    [canonicalEntries, messages, initialPromptSubmission, hasImmediateUserSubmission],
  );
  const terminalViewModel = useMemo(
    () => buildLifecycleTerminalViewModel(input.lifecycleProjection ?? null),
    [input.lifecycleProjection],
  );
  const hasConversation = chatEntries.length > 0 || messages.some(
    (message) =>
      message.role === "user" &&
      typeof message.content === "string" &&
      message.content.trim().length > 0,
  );
  const visibility = derivePresentationVisibility(input, hasConversation);

  return {
    chatEntries,
    terminalViewModel,
    ...visibility,
  };
}
