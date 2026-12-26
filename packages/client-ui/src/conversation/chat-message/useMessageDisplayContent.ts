import { useMemo } from "react";
import type { Message } from "@ai-sdk/react";
import { getVisibleMessageContent } from "../AssistantMessageParts.js";
import { stripAssistantChangeCounts } from "./markdownTransforms.js";
import type { ChangedFilesSummary } from "./changed-files-types.js";

export function useMessageDisplayContent(
  message: Message,
  isUser: boolean,
  changedFilesSummary?: ChangedFilesSummary,
): string {
  const content = useMemo(
    () =>
      getVisibleMessageContent({
        role: message.role,
        content: message.content,
      }),
    [message.content, message.role],
  );

  const hasChangedFiles = Boolean(changedFilesSummary);
  return useMemo(
    () =>
      !isUser && hasChangedFiles && content && !/(?:^|\n) {0,3}(?:```|~~~)/.test(content)
        ? stripAssistantChangeCounts(content)
        : content,
    [hasChangedFiles, content, isUser],
  );
}
