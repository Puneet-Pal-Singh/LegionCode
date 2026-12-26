import type { Message } from "@ai-sdk/react";
import type { ArtifactOpenHandler } from "./artifactOpen.js";
import { useDevicePreference } from "../settings/devicePreferences.js";
import { memo, useState, type ReactNode } from "react";
import { cn } from "../classnames.js";
import { OutputMessage, StoredOutput } from "./StoredOutput.js";
import { MessageContent } from "./chat-message/MessageContent.js";
import { MessageActions } from "./chat-message/MessageActions.js";
import type { ChatMessageMetadata } from "./chat-message/types.js";
import { ChangedFilesCard } from "./chat-message/ChangedFilesCard.js";
import { MessageArtifacts } from "./chat-message/MessageArtifacts.js";
import type { ChangedFilesSummary } from "./chat-message/changed-files-types.js";
import { useMessageDisplayContent } from "./chat-message/useMessageDisplayContent.js";
import type { HookInvocationAuditEvent } from "@legioncode/sdk";
import { ChatImageGallery, type ChatImagePreview } from "./ChatImageGallery.js";
import { isChatImageMimeType } from "./chatImageAttachments.js";
import {
  stripRedactedImageMarkers,
} from "./chatMessageImagePresentation.js";

export interface ChatMessageProps {
  message: Message;
  streaming?: boolean;
  chatLinks?: ReactNode;
  metadata?: ChatMessageMetadata;
  onArtifactOpen?: ArtifactOpenHandler;
  onReviewOpen?: () => void;
  changedFilesSummary?: ChangedFilesSummary;
  hookAudits?: readonly HookInvocationAuditEvent[];
  onEdit?: (content: string) => Promise<boolean>;
  resolveHydratedImageSource?: (source: string) => string | undefined;
  loadArtifactContent?: (key: string, signal?: AbortSignal) => Promise<string>;
  historyStatus?: "revised" | "edited";
}

export const ChatMessage = memo(function ChatMessage({
  message,
  streaming,
  chatLinks,
  metadata,
  onArtifactOpen,
  onReviewOpen,
  changedFilesSummary,
  hookAudits = [],
  onEdit,
  resolveHydratedImageSource,
  loadArtifactContent,
  historyStatus,
}: ChatMessageProps) {
  const showChangedFiles = useDevicePreference("showChangedFiles");
  const spellcheck = useDevicePreference("spellcheck");
  const isUser = message.role === "user";
  const [isEditing, setIsEditing] = useState(false);
  const [editedContent, setEditedContent] = useState("");
  const displayContent = useMessageDisplayContent(
    message,
    isUser,
    changedFilesSummary,
  );
  const imagePreviews = readMessageImagePreviews(message, resolveHydratedImageSource);
  const visibleContent =
    isUser && imagePreviews.length > 0
      ? stripRedactedImageMarkers(displayContent)
      : displayContent;

  const editableContent = imagePreviews.length || typeof message.content !== "string"
    ? visibleContent : message.content;

  return (
    <OutputMessage.Provider value={streaming ? undefined : message.id}>
    <div
      data-history-status={historyStatus}
      className={cn(
        "group flex gap-4 w-full",
        isUser ? "flex-row-reverse" : "flex-row",
      )}
    >
      <div
        className={cn(
          isUser
            ? "flex min-w-0 w-fit max-w-[92%] flex-col items-end sm:max-w-[62%]"
            : "lc-chat-width min-w-0 flex-1",
        )}
      >
        {isEditing ? (
          <div className="w-full max-w-xl space-y-2">
            {imagePreviews.length > 0 ? (
              <ChatImageGallery images={imagePreviews} />
            ) : null}
            <textarea
              spellCheck={spellcheck}
              value={editedContent}
              onChange={(event) => setEditedContent(event.target.value)}
              className="min-h-24 w-full rounded-2xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm text-zinc-100 outline-none focus:border-zinc-400"
              aria-label="Edit prompt"
            />
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setEditedContent("");
                  setIsEditing(false);
                }}
                className="rounded-md px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!editedContent.trim()}
                onClick={async () => {
                  if (!onEdit) return;
                  const accepted = await onEdit(editedContent);
                  if (accepted) setIsEditing(false);
                }}
                className="rounded-md bg-zinc-100 px-2.5 py-1.5 font-medium text-zinc-950 disabled:opacity-50"
              >
                {editedContent === editableContent ? "Run again" : "Send"}
              </button>
            </div>
          </div>
        ) : (
          <>
            {imagePreviews.length > 0 ? (
              <ChatImageGallery
                images={imagePreviews}
                viewed={!isUser}
                className={isUser ? "mb-2 justify-end" : "mb-2"}
              />
            ) : null}
            {imagePreviews.map(image => image.src?.startsWith("data:image/") &&
              <StoredOutput key={image.id} name={image.name} content={image.src}
                kind={isUser ? "attachment" : "visualization"} automatic={!isUser} />)}
            <MessageContent content={visibleContent} isUser={isUser} final={!streaming && !isUser} onArtifactOpen={onArtifactOpen} />
          </>
        )}
        {!isUser && (
          <MessageArtifacts message={message} onArtifactOpen={onArtifactOpen} loadArtifactContent={loadArtifactContent} />
        )}
        {!isUser &&
          showChangedFiles &&
          changedFilesSummary &&
          changedFilesSummary.files.length > 0 && (
            <ChangedFilesCard
              files={changedFilesSummary.files}
              loadFileDiff={changedFilesSummary.loadFileDiff}
              onReviewOpen={changedFilesSummary.onReviewOpen ?? onReviewOpen}
            />
          )}
        {!isUser && chatLinks}
        <MessageActions
          content={visibleContent}
          metadata={metadata}
          isUser={isUser}
          hookAudits={hookAudits}
          onEdit={onEdit ? () => {
            // Optimistic messages contain typed parts and saved messages can
            // include storage markers. Only the caption belongs in a revision.
            setEditedContent(editableContent);
            setIsEditing(true);
          } : undefined}
        />
      </div>
    </div>
    </OutputMessage.Provider>
  );
});

export function readMessageImagePreviews(
  message: Message,
  resolveHydratedImageSource?: (source: string) => string | undefined,
): ChatImagePreview[] {
  const metadata = readMessageMetadata(message);
  const metadataImages = Array.isArray(metadata?.imageAttachments)
    ? metadata.imageAttachments.flatMap((value, index) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          return [];
        }
        const record = value as Record<string, unknown>;
        const name =
          typeof record.name === "string" ? record.name : `image-${index + 1}`;
        const mediaType =
          typeof record.mediaType === "string" ? record.mediaType : "";
        const id =
          typeof record.attachmentId === "string"
            ? record.attachmentId
            : typeof record.id === "string"
              ? record.id
              : `image-${index + 1}`;
        const src =
          typeof record.src === "string"
            ? resolveHydratedImageSource?.(record.src)
            : undefined;
        return [
          {
            id,
            name,
            mediaType,
            byteSize:
              typeof record.byteSize === "number" ? record.byteSize : undefined,
            src,
            sourceId: typeof record.src === "string" && resolveHydratedImageSource ? record.src : undefined,
          },
        ];
      })
    : [];
  const parts = Array.isArray(message.content) ? message.content : [];
  let imageIndex = 0;
  const typedImageParts = parts.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const record = value as Record<string, unknown>;
    if (record.type !== "image") return [];
    const index = imageIndex++;
    if (typeof record.image !== "string") return [];
    const mediaType =
      typeof record.mimeType === "string"
        ? record.mimeType
        : typeof record.mediaType === "string"
          ? record.mediaType
          : "";
    if (
      !isChatImageMimeType(mediaType) ||
      !isSafeImagePartSource(record.image, mediaType)
    ) {
      return [];
    }
    return [
      {
        id:
          typeof record.id === "string"
            ? record.id
            : (metadataImages[index]?.id ?? `image-${index + 1}`),
        name:
          typeof record.name === "string"
            ? record.name
            : (metadataImages[index]?.name ?? `image-${index + 1}`),
        mediaType,
        byteSize: metadataImages[index]?.byteSize,
        src: record.image,
      },
    ];
  });
  return typedImageParts.length > 0 ? typedImageParts : metadataImages;
}

function readMessageMetadata(message: Message): Record<string, unknown> | null {
  const data = (message as Message & { data?: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const metadata = (data as Record<string, unknown>).metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : null;
}

function isSafeImagePartSource(source: string, mediaType: string): boolean {
  return source.startsWith(`data:${mediaType};base64,`);
}
