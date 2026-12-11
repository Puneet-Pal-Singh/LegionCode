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

  const opening = useRef(false);
  async function start(source?: Parameters<OpenSideChat>) {
    const signal = owner.current?.signal;
    if (!signal || signal.aborted || side || opening.current) return;
    opening.current = true;
    const images: ChatImageAttachment[] = [];
    let moved = false;
    try {
      const item = source?.[0];
      const configuration = item ? parseLocalQueuedInputConfiguration(item.configuration).configuration : undefined;
      if (source) for (const reference of source[0].mediaRefs) {
        const [item, turnId] = source;
        const { bytes, mediaType } = await readChatImage(client, { turnId, queuedItemId: item.itemId, reference }, { signal });
        images.push(await createChatImageAttachment(new File([bytes], reference.name, { type: mediaType }), "upload"));
      }
      signal.throwIfAborted();
      const workspaceId = thread.workspaceId;
      const created = await client.createThread("Side chat",
        { workspaceId, grantedAt: workspaceGrantAt });
      signal.throwIfAborted();
      if (created.workspaceId !== workspaceId || created.id === thread.id || created.status !== "active") {
        throw new Error("The side chat is unavailable in this project.");
      }
      setSide({ thread: created, images, releaseSource: source?.[2], handoff: {
        id: item?.version ?? 0, workspaceId, threadId: created.id,
        value: { ...createDesktopComposerDraft(configuration), input: item?.text ?? "" },
        consume() {},
      } });
      moved = true;
      onThreadsChanged?.();
    } finally {
      opening.current = false;
      if (!moved) for (const image of images) URL.revokeObjectURL(image.previewUrl);
    }
  }
  const open: OpenSideChat = (...source) => start(source);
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
  return { side, open, startEmpty: () => start(), imageDraft, beforeSend, moving, close: () => setSide(null) };
}
