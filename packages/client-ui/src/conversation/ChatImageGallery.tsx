import { Image as ImageIcon, X } from "lucide-react";
import { useState } from "react";
import { ChatImageViewer } from "./ChatImageViewer.js";
import { cn } from "../classnames.js";
import { formatAttachmentSize, isChatImageMimeType } from "./chatImageAttachments.js";

export interface ChatImagePreview {
  id: string;
  name: string;
  mediaType: string;
  byteSize?: number;
  /** A URL owned by the current client session. Durable messages may omit it. */
  src?: string;
  /** Opaque client preview key; never a durable file path. */
  sourceId?: string;
}

interface ChatImageGalleryProps {
  images: readonly ChatImagePreview[];
  onRemove?: (imageId: string) => void;
  emptyPreviewLabel?: string;
  className?: string;
  compact?: boolean;
  viewed?: boolean;
}

/**
 * Shared image presentation for the composer and transcript.
 * It only renders typed image parts or server-provided attachment metadata;
 * it never attempts to turn arbitrary text into an image URL.
 */
export function ChatImageGallery({
  images,
  onRemove,
  emptyPreviewLabel = "Preview unavailable",
  className,
  compact = false,
  viewed = false,
}: ChatImageGalleryProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  if (!images.length) return null;
  const available = images.filter((image) => image.src && isChatImageMimeType(image.mediaType));
  const index = available.findIndex((image) => image.id === openId);

  return (
    <>
      <div
        className={cn("flex max-w-full items-start", compact ? "max-w-[34%] flex-wrap gap-1" : "flex-wrap gap-2.5", className)}
        role="group"
        aria-label={viewed ? "Viewed images" : "Attached images"}
      >
        {images.map((image, position) => {
          const hasPreview = available.includes(image);
          const label = [image.name, image.mediaType, image.byteSize && formatAttachmentSize(image.byteSize)]
            .filter(Boolean).join(", ");
          return (
            <figure
              key={image.id}
              data-chat-image-source={image.sourceId ?? image.id}
              data-chat-image-pinned={index >= 0 ? "true" : undefined}
              title={label}
              className={cn("relative min-w-0 max-w-full", viewed ? "w-80" : compact ? "size-7" : "w-20")}
            >
              <button
                type="button"
                disabled={!hasPreview}
                aria-label={hasPreview
                  ? `Open image ${position + 1}: ${label}`
                  : `${label}. ${emptyPreviewLabel}`}
                onClick={() => setOpenId(image.id)}
                className={cn(
                  "flex w-full items-center justify-center overflow-hidden border border-white/10 bg-black/20 enabled:cursor-zoom-in enabled:hover:border-white/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300",
                  viewed ? "rounded-xl" : compact ? "h-full rounded-md" : "aspect-square rounded-xl",
                )}
              >
                {hasPreview ? (
                  <img src={image.src} alt={image.name} className={viewed ? "h-auto max-h-80 w-full object-contain" : "size-full object-cover"} decoding="async" />
                ) : (
                  <span className="flex min-w-0 flex-col items-center gap-1 px-1 text-zinc-400">
                    <ImageIcon size={16} aria-hidden="true" />
                    {!compact && !onRemove && <span className="max-w-full truncate text-xs">{image.name}</span>}
                  </span>
                )}
              </button>
              {viewed && images.length > 1 && <figcaption className="mt-1 text-xs text-zinc-400">{image.name}</figcaption>}
              {onRemove && (
                <>
                  <figcaption className="mt-1 truncate px-0.5 text-[11px] leading-4 text-zinc-400">{image.name}</figcaption>
                  <button
                    type="button"
                    onClick={() => onRemove(image.id)}
                    className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full border border-white/20 bg-zinc-800 text-zinc-100 shadow hover:bg-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    aria-label={`Remove attached image ${position + 1}`}
                    title={`Remove ${image.name}`}
                  >
                    <X size={12} strokeWidth={2.5} aria-hidden="true" />
                  </button>
                </>
              )}
            </figure>
          );
        })}
      </div>
      {index >= 0 && (
        <ChatImageViewer images={available} index={index} onSelect={setOpenId} onClose={() => setOpenId(null)} />
      )}
    </>
  );
}
