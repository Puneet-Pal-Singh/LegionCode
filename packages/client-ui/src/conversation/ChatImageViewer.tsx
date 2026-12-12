import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../classnames.js";
import type { ChatImagePreview } from "./ChatImageGallery.js";
import { formatAttachmentSize } from "./chatImageAttachments.js";

const control = "inline-flex size-9 shrink-0 items-center justify-center rounded-full text-zinc-200 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white";

export function ChatImageViewer({ images, index, onSelect, onClose }: {
  images: readonly ChatImagePreview[];
  index: number;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoomed, setZoomed] = useState(false);
  const [dimensions, setDimensions] = useState("");
  const image = images[index]!;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function step(direction: number) {
    const next = images[(index + direction + images.length) % images.length];
    if (!next || next.id === image.id) return;
    setZoomed(false);
    setDimensions("");
    onSelect(next.id);
  }

  return createPortal(
    <dialog
      ref={dialog}
      aria-label={`Image preview: ${image.name}`}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-zinc-950/95 p-0 text-zinc-100 backdrop:bg-black/60"
      onCancel={onClose}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        step(event.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-1 px-4 py-3 sm:gap-3 sm:px-6">
          <div aria-live="polite" className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{image.name}</p>
            <p className="truncate text-xs tabular-nums text-zinc-400">
              {[image.mediaType.slice(6).toUpperCase(), dimensions,
                image.byteSize && formatAttachmentSize(image.byteSize)].filter(Boolean).join(" · ")}
            </p>
          </div>
          {images.length > 1 && (
            <div className="flex items-center gap-1">
              <button type="button" className={control} onClick={() => step(-1)} aria-label="Previous image">
                <ChevronLeft size={19} />
              </button>
              <span className="text-xs tabular-nums text-zinc-300">{index + 1} / {images.length}</span>
              <button type="button" className={control} onClick={() => step(1)} aria-label="Next image">
                <ChevronRight size={19} />
              </button>
            </div>
          )}
          <button type="button" className={control} onClick={() => setZoomed(!zoomed)}
            aria-label={zoomed ? "Fit image to window" : "View image at actual size"}>
            {zoomed ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
          </button>
          <button type="button" className={control} onClick={onClose} aria-label="Close image preview">
            <X size={19} />
          </button>
        </div>
        <div
          key={image.id}
          className="flex min-h-0 flex-1 overflow-auto overscroll-contain px-4 pb-6 sm:px-6"
          onClick={(event) => { if (event.currentTarget === event.target) onClose(); }}
        >
          <img
            src={image.src}
            alt={image.name}
            onLoad={({ currentTarget }) => setDimensions(`${currentTarget.naturalWidth} × ${currentTarget.naturalHeight}`)}
            onClick={() => setZoomed(!zoomed)}
            className={cn("m-auto shrink-0 rounded-sm", zoomed
              ? "max-w-none cursor-zoom-out"
              : "max-h-full max-w-full cursor-zoom-in object-contain")}
          />
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
