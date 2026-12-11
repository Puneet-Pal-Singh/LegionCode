import { useLayoutEffect, useRef, useState } from "react";
import { createChatImageAttachment, useChatImageAttachmentDraft, type ChatImageAttachment } from "@legioncode/client-ui";
import { readChatImage, type AppServerClient } from "@legioncode/sdk";
import { parseLocalQueuedInputConfiguration, type Thread } from "@repo/platform-protocol";
import { createDesktopComposerDraft, type DesktopComposerDraftHandoff } from "./useDesktopComposerDraft";
import type { OpenSideChat } from "./useDesktopThreadInputs";

interface SideChat {
  thread: Thread;
  handoff: DesktopComposerDraftHandoff;
  images: ChatImageAttachment[];
}

/** The main conversation stays mounted. Only a confirmed removal makes a
 * queued message sendable in the new thread. Opening never invokes the model. */
export function useQueueSideChat({ client, thread, workspaceGrantAt, onThreadsChanged, active = true }: {
  client: AppServerClient;
  thread: Thread;
  workspaceGrantAt: string;
  onThreadsChanged?: () => void;
  active?: boolean;
}) {
  const [side, setSide] = useState<SideChat | null>(null);
  const imageDraft = useChatImageAttachmentDraft(false, side?.images, {
    ownerKey: side?.thread.id, viewActive: active && Boolean(side),
  });
  const owner = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.current = controller;
    if (!active) controller.abort();
    return () => controller.abort();
  }, [client, thread.id, workspaceGrantAt, active]);

  const open: OpenSideChat = async (item, turnId, remove) => {
    const signal = owner.current?.signal;
    if (!signal || signal.aborted || side) return;
    const images: ChatImageAttachment[] = [];
    let moved = false;
    try {
      const { configuration } = parseLocalQueuedInputConfiguration(item.configuration);
      for (const reference of item.mediaRefs) {
        const { bytes, mediaType } = await readChatImage(client, { turnId, queuedItemId: item.itemId, reference }, { signal });
        images.push(await createChatImageAttachment(new File([bytes], reference.name, { type: mediaType }), "upload"));
      }
      signal.throwIfAborted();
      const workspaceId = thread.workspaceId;
      // An explicit name is a user rename and would suppress first-message titling.
      const created = await client.createThread(undefined, { workspaceId, grantedAt: workspaceGrantAt });
      signal.throwIfAborted();
      if (created.workspaceId !== workspaceId || created.id === thread.id || created.status !== "active") {
        throw new Error("The side chat is unavailable in this project.");
      }
      if (!await remove()) throw new Error("Could not move this message. Refresh the queue to check its status.");
      signal.throwIfAborted();
      setSide({ thread: created, images, handoff: {
        id: item.version, workspaceId, threadId: created.id,
        value: { ...createDesktopComposerDraft(configuration), input: item.text },
        consume() {},
      } });
      moved = true;
      onThreadsChanged?.();
    } finally {
      if (!moved) for (const image of images) URL.revokeObjectURL(image.previewUrl);
    }
  };
  return { side, open, imageDraft, close: () => setSide(null) };
}
