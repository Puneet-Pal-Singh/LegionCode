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
  readonly configuration: Readonly<Pick<ChatRequestBody,
    "harnessSelection" | "providerId" | "modelId" | "mode" | "productMode" | "reasoningEffort" |
    "handoffContext" | "expectedCredentialId">>;
}

/** Capture the original browser draft before provider resolution or admission can yield. */
export function captureHostedNativeDraft(draft: HostedNativeDraft): HostedNativeDraft {
  const configuration = ChatRequestBodySchema.pick({
    harnessSelection: true, providerId: true, modelId: true, mode: true, productMode: true, reasoningEffort: true,
    handoffContext: true, expectedCredentialId: true,
  }).parse(draft.configuration);
  const images = (draft.imageAttachments ?? []).map((image) => Object.freeze({
    id: image.id, name: image.name, mediaType: image.mediaType, dataUrl: image.dataUrl,
    previewUrl: image.previewUrl, byteSize: image.byteSize, source: image.source,
  }));
  let prompt = draft.prompt;
  if ((configuration.handoffContext && !configuration.expectedCredentialId) ||
      (configuration.expectedCredentialId && (images.length || configuration.harnessSelection?.selection))) {
    throw new Error("A handoff needs a verified Native account and a text-only request.");
  }
  if (images.length > 0 && !prompt.trim()) {
    const message = buildChatAppendMessage("", images);
    prompt = typeof message.content === "string" ? message.content : message.content
      .filter((part) => part.type === "text").map((part) => part.text).join("\n");
  }
  if (configuration.harnessSelection?.selection) {
    if (configuration.providerId !== undefined || configuration.modelId !== undefined ||
        configuration.reasoningEffort !== undefined) {
      throw new Error("A delegated turn cannot include Native model settings.");
    }
  } else if (!configuration.providerId?.trim() || !configuration.modelId?.trim()) {
    throw new Error("Choose a Native provider and model before sending.");
  }
  if (!draft.id.trim() || !prompt.trim() ||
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
  const { harnessMode, authMode, ...request } = hostedChatRequest(draft, scope, context, message.content);
  return {
    ...request,
    ...draft.configuration,
    ...(draft.configuration.harnessSelection?.selection ? {} : { harnessMode, authMode }),
  };
}
