import { hostedChatRequest, type ConversationScope, type HostedTextDraft } from "@legioncode/sdk";
import { ChatRequestBodySchema, type ChatRequestBody, type HostedSessionWorkspaceContext } from "@repo/platform-protocol";
import { buildChatAppendMessage, type ChatImageAttachment } from "../chatImageAttachments.js";

export {
  assertHostedWorkspace, assertHostedFirstTurnRepository, assertHostedFirstTurnRepositoryIdentity,
  hostedConversationIdentity, hostedConversationScope, hostedLifecycleClient, hostedSubmissionClient,
  HostedFirstTurnRepositoryMismatchError, type HostedNativeConversationBinding,
  type HostedNativeConversationOptions, type HostedConversationIdentity,
} from "@legioncode/sdk";

export interface HostedNativeDraft extends HostedTextDraft {
  readonly imageAttachments?: readonly ChatImageAttachment[];
}

/** Capture the original browser draft before provider resolution or admission can yield. */
export function captureHostedNativeDraft(draft: HostedNativeDraft): HostedNativeDraft {
  const configuration = ChatRequestBodySchema.pick({
    providerId: true, modelId: true, mode: true, productMode: true, reasoningEffort: true,
    proactiveDelegation: true,
  }).extend({
    shareParentHistory: ChatRequestBodySchema.shape.shareParentHistory,
  }).parse(draft.configuration);
  const images = (draft.imageAttachments ?? []).map((image) => Object.freeze({
    id: image.id, name: image.name, mediaType: image.mediaType, dataUrl: image.dataUrl,
    previewUrl: image.previewUrl, byteSize: image.byteSize, source: image.source,
  }));
  let prompt = draft.prompt;
  if (images.length > 0 && !prompt.trim()) {
    const message = buildChatAppendMessage("", images);
    prompt = typeof message.content === "string" ? message.content : message.content
      .filter((part) => part.type === "text").map((part) => part.text).join("\n");
  }
  if (!draft.id.trim() || !prompt.trim() || !configuration.providerId || !configuration.modelId ||
    !["build", "plan"].includes(configuration.mode ?? "")) {
    throw new Error("Choose a model and Build or Plan, then enter a prompt.");
  }
  const selected = draft.firstTurnRepository;
  if (selected && (!selected.workspaceId || !selected.repositoryId || !selected.branch || selected.branch !== selected.branch.trim())) {
    throw new Error("Confirm the repository and branch before sending.");
  }
  return Object.freeze({
    id: draft.id, prompt, configuration: Object.freeze(configuration),
    ...(images.length > 0 ? { imageAttachments: Object.freeze(images) } : {}),
    ...(selected ? { firstTurnRepository: Object.freeze({
      workspaceId: selected.workspaceId, repositoryId: selected.repositoryId,
      providerRepoId: selected.providerRepoId, branch: selected.branch,
    }) } : {}),
  });
}

export function hostedNativeRequest(
  draft: HostedNativeDraft,
  scope: ConversationScope,
  context: HostedSessionWorkspaceContext,
): ChatRequestBody {
  const message = buildChatAppendMessage(draft.prompt, [...draft.imageAttachments ?? []]);
  return hostedChatRequest(draft, scope, context, message.content);
}
