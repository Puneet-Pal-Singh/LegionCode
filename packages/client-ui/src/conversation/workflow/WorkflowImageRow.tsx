import { ChevronRight, Images } from "lucide-react";
import { useId, useState } from "react";
import { cn } from "../../classnames.js";
import { ChatImageGallery } from "../ChatImageGallery.js";
import { readMessageImagePreviews, type ChatMessageProps } from "../ChatMessage.js";
import { isChatImageMimeType } from "../chatImageAttachments.js";

export function WorkflowImageRow({
  message,
  resolveHydratedImageSource,
}: Pick<ChatMessageProps, "message" | "resolveHydratedImageSource">) {
  const [expanded, setExpanded] = useState(true);
  const panelId = useId();
  // Keep the row mounted while originals are offscreen. Its gallery must be
  // observable to load previews even when the original message is far above.
  // Optimistic inline parts have no sourceId.
  const images = readMessageImagePreviews(message, resolveHydratedImageSource)
    .filter((image) => image.sourceId && isChatImageMimeType(image.mediaType));
  if (images.length === 0) return null;

  return (
    <div className="mt-3 min-w-0 pb-1">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
        className="flex items-center gap-2 rounded text-[length:var(--lc-text-body)] text-zinc-400 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Images className="size-4" aria-hidden="true" />
        {images.length === 1 ? "Viewed an image" : `Viewed ${images.length} images`}
        <ChevronRight
          className={cn("size-3.5 transition-transform motion-reduce:transition-none", expanded && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      <div id={panelId} hidden={!expanded} className="mt-2 ml-2 border-l border-white/10 pl-4">
        {expanded && <ChatImageGallery images={images} viewed />}
      </div>
    </div>
  );
}
