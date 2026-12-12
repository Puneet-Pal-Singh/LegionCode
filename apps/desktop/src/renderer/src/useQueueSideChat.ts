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
  releaseSource?: () => Promise<boolean>;
}

/** Opening is a preview. Keep the original in the durable queue until a
 * validated side-chat send wins the version check against auto-advancement. */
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
      setSide({ thread: created, images, releaseSource: remove, handoff: {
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
  const [moving, setMoving] = useState(false);
  const releaseSource = side?.releaseSource;
  const beforeSend = releaseSource ? async () => {
    if (owner.current?.signal.aborted) return false;
    setMoving(true);
    try {
      if (!await releaseSource()) {
        throw new Error("The original message changed or already started. Check the queue before sending again.");
      }
      setSide(current => current === side ? { ...current, releaseSource: undefined } : current);
      return true;
    } finally {
      setMoving(false);
    }
  } : undefined;
  return { side, open, imageDraft, beforeSend, moving, close: () => setSide(null) };
}
