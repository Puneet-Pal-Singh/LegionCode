import { Globe, Image } from "lucide-react";
import { useState } from "react";
import { ChatImageViewer } from "../conversation/ChatImageViewer.js";
import { formatAttachmentSize, isChatImageMimeType } from "../conversation/chatImageAttachments.js";
import type { EnvironmentSavedSources } from "./EnvironmentSummaryMenu.js";
import { useViewingSources } from "./SummaryContent.js";
import { useSummaryItems } from "./SummaryFiles.js";

const row = "flex w-full items-start gap-3 rounded-lg px-2 py-4 text-left hover:bg-white/5 focus-visible:outline-1";

export function SourcesPanel({ savedSources }: { savedSources?: EnvironmentSavedSources }) {
  useViewingSources();
  const { images, links, loading, error } = useSummaryItems(savedSources);
  const [preview, setPreview] = useState<string>();
  const previews = images.filter(image => image.src && isChatImageMimeType(image.mediaType));
  const index = previews.findIndex(image => image.id === preview);
  return <section aria-label="Sources" className="h-full min-h-0 overflow-y-auto px-4 text-[length:var(--lc-text-body)] text-zinc-100">
    {loading && <p role="status" className="p-3 text-zinc-400">Loading saved sources…</p>}
    {error && <p role="status" className="p-3 text-amber-300">{error}</p>}
    {!loading && !error && !images.length && !links.length &&
      <p className="p-3 text-zinc-400">No sources in this chat.</p>}
    <div className="divide-y divide-white/10">
      {images.map(image => <div key={image.id}>
        <button type="button" className={row} data-chat-image-source={image.sourceId ?? image.id}
          data-chat-image-pinned={index >= 0 || undefined} disabled={!image.src || !isChatImageMimeType(image.mediaType)}
          onClick={() => setPreview(image.id)}>
          <Image size={16} aria-hidden className="mt-1 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="block font-medium">{image.name}</span>
            <span className="block text-zinc-400">{image.mediaType}
              {image.byteSize != null && " · " + formatAttachmentSize(image.byteSize)}</span>
            <span className="mt-3 block text-zinc-400">Attached to the conversation</span>
          </span>
        </button>
      </div>)}
      {links.map(([url, title]) => <div key={url}>
        <a className={row} href={url} target="_blank" data-conversation-link="" rel="noopener noreferrer">
          <Globe size={16} aria-hidden className="mt-1 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="block font-medium">{title || new URL(url).hostname}</span>
            <span className="block text-zinc-400">{url}</span>
          </span>
        </a>
      </div>)}
    </div>
    {index >= 0 && <ChatImageViewer images={previews} index={index} onSelect={setPreview} onClose={() => setPreview(undefined)} />}
  </section>;
}
