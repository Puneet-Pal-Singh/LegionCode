import { useMemo, useState } from "react";
import { z } from "zod";
import { File, FileSpreadsheet, Globe, Image, Link2, Plus } from "lucide-react";
import { FaGithub } from "react-icons/fa";
import type { LifecycleProjection } from "@legioncode/sdk";
import { cn } from "../classnames.js";
import { readMessageImagePreviews } from "../conversation/ChatMessage.js";
import type { ChatImagePreview } from "../conversation/ChatImageGallery.js";
import { ChatImageViewer } from "../conversation/ChatImageViewer.js";
import { isChatImageMimeType } from "../conversation/chatImageAttachments.js";
import { buildCompletedTurnReview } from "../conversation/chat-interface/useCompletedTurnReview.js";
import type { ChatInterfaceEntry } from "../conversation/chat-interface/chatEntries.js";
import type { EnvironmentSavedSources } from "./EnvironmentSummaryMenu.js";
import { SummaryChats } from "./SummaryChats.js";
import { ArtifactRow, useSummaryArtifacts } from "./SummaryArtifacts.js";
import { useSummaryContent } from "./SummaryContent.js";
import { SummarySection, summaryActionClass, summaryIconClass, summaryRowClass, SummaryLoading } from "./SummaryRows.js";

// Older workflow projections omit structured web results entirely.
const sourceLink = z.object({
  title: z.string().trim().max(240),
  url: z.string().max(2048).url().refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  }),
});

function collectActivity(entries: readonly ChatInterfaceEntry[]) {
  const links = new Map<string, string>();
  const outputs = new Map<string, LifecycleProjection>();
  function collectWorkflow(entry: Extract<ChatInterfaceEntry, { kind: "workflow" }>) {
    if (entry.historyStatus === "revised") return;
    // A continued reply folds previous attempts into the current workflow.
    for (const previous of entry.workflowHistory ?? []) collectWorkflow(previous);
    const { projection } = entry;
    if (projection.turnId !== entry.turnId) return;
    for (const item of projection.items) {
      if (!("webSearchResults" in item) || !Array.isArray(item.webSearchResults)) continue;
      for (const result of item.webSearchResults) {
        const link = sourceLink.safeParse(result);
        if (link.success) links.set(link.data.url, link.data.title);
      }
    }
    if (!projection.terminal || projection.workspaceSnapshotState !== "captured" ||
        projection.executionCapability === "conversation" || projection.turnDiff?.turnId !== projection.turnId) return;
    for (const file of projection.turnDiff.files) {
      if (file.status === "deleted") outputs.delete(file.path);
      if (file.status === "renamed" && file.previousPath && outputs.delete(file.previousPath)) {
        outputs.set(file.path, projection);
      }
      if (file.status === "added" || file.status === "copied" || (file.status === "modified" && outputs.has(file.path))) {
        outputs.set(file.path, projection);
      }
    }
  }
  for (const entry of entries) {
    if (entry.kind === "workflow") collectWorkflow(entry);
  }
  const names = new Map<string, number>();
  const files = Array.from(outputs, ([path, projection]) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    names.set(name, (names.get(name) ?? 0) + 1);
    return { path, name, projection };
  });
  return { links: [...links], outputs: files, names };
}

const action = cn(summaryRowClass, summaryActionClass, "text-neutral-400");
const limit = 3;

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className={cn(summaryActionClass, "-mr-1.5 grid size-[26px] place-items-center")}>
      <Plus size={15} strokeWidth={1.5} />
    </button>
  );
}

function OutputRow({ path, label, projection, onClose }: {
  path: string; label: string; projection: LifecycleProjection; onClose: () => void;
}) {
  const { conversation } = useSummaryContent();
  const sheet = /\.(xlsx?|csv|ods)$/i.test(path);
  const Icon = sheet ? FileSpreadsheet : /\.html?$/i.test(path) ? Globe : File;
  return (
    <button type="button" title={`Review saved changes · ${path}`}
      className={cn(summaryRowClass, summaryActionClass)}
      onClick={() => {
        if (!conversation) return;
        const review = buildCompletedTurnReview(projection, null);
        if (!review.turnId || review.error) return;
        conversation.selectCanonicalTurnReview({ ...review, turnId: review.turnId });
        conversation.onReviewOpen?.();
        onClose();
      }}>
      <Icon size={16} className={cn(summaryIconClass, sheet && "text-emerald-400")} />
      <span className="lc-summary-title" dir="auto">{label}</span>
      {sheet && <span className="text-neutral-400">Sheet</span>}
    </button>
  );
}

function SourceImage({ image, open, pinned, onError }: {
  image: ChatImagePreview;
  open: () => void;
  pinned: boolean;
  onError: (src: string) => void;
}) {
  const src = image.src && isChatImageMimeType(image.mediaType) ? image.src : undefined;
  return (
    <button type="button" disabled={!src} data-chat-image-source={image.sourceId}
      data-chat-image-pinned={pinned ? "true" : undefined}
      title={image.name} className={action} onClick={open}>
      <span className={cn(summaryIconClass, "overflow-hidden rounded border border-white/10 bg-black/20")}>
        {src ? <img src={src} alt="" onError={() => onError(src)} className="size-full object-cover" /> : <Image size={14} />}
      </span>
      <span className="lc-summary-title" dir="auto">{image.name}</span>
    </button>
  );
}

function SourceLink({ url, title }: { url: string; title: string }) {
  const { host, hostname, pathname, search, hash } = new URL(url);
  const Icon = hostname === "github.com" ? FaGithub : Globe;
  return (
    <a href={url} data-conversation-link="" rel="noopener noreferrer" target="_blank"
      className={action} title={title || url}>
      <Icon className={summaryIconClass} />
      <span className="lc-summary-title">{host}{pathname === "/" ? "" : pathname}{search}{hash}</span>
    </a>
  );
}

function ShowAll({ expanded, toggle }: { expanded?: boolean; toggle: () => void }) {
  return (
    <button type="button" className={action} aria-expanded={expanded} onClick={toggle}>
      <Link2 className={summaryIconClass} />
      {expanded ? "Show less" : "View all"}
    </button>
  );
}

export function useSummaryItems(savedSources?: EnvironmentSavedSources) {
  const { conversation } = useSummaryContent();
  const entries = conversation?.chatEntries;
  const resolve = conversation?.resolveHydratedImageSource;
  const { links, outputs, names } = useMemo(() => collectActivity(entries ?? []), [entries]);
  const images = useMemo(() => {
    if (savedSources) return savedSources.images;
    const collected = new Map<string, ChatImagePreview>();
    for (const entry of entries ?? []) {
      if (entry.kind !== "message" || entry.message.role !== "user" || entry.historyStatus === "revised") continue;
      for (const image of readMessageImagePreviews(entry.message, resolve)) {
        const id = image.sourceId ?? `${entry.message.id}:${image.id}`;
        collected.set(id, { ...image, id });
      }
    }
    return [...collected.values()];
  }, [savedSources, entries, resolve]);
  const loading = savedSources?.status === "loading";
  const error = savedSources?.error || (savedSources?.status === "partial" ? "Some sources are unavailable."
    : savedSources?.status === "recovery-required" ? "Saved chat history needs recovery."
    : savedSources?.status === "failed" ? "Sources unavailable." : null);
  return { images, links, outputs, names, loading, error };
}

export function SummaryFiles({ savedSources, onOpenSources, onClose }: {
  savedSources?: EnvironmentSavedSources;
  onOpenSources?: () => void;
  onClose: () => void;
}) {
  const { composer, sourcesTarget } = useSummaryContent();
  const [allSources, setAllSources] = useState(false);
  const [allOutputs, setAllOutputs] = useState(false);
  const artifacts = useSummaryArtifacts();
  const [preview, setPreview] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(() => new Set());
  const { links, outputs, names, images, loading, error } = useSummaryItems(savedSources);
  const previews = images.filter(image => image.src && !failedImages.has(image.src) && isChatImageMimeType(image.mediaType));
  const firstPreview = previews[0];
  const previewIndex = previews.findIndex(image => image.id === preview);
  const count = images.length + links.length;
  const outputCount = artifacts.length + outputs.length;
  const attach = composer?.addSource ? () => { composer.addSource?.(); onClose(); } : undefined;
  const openSources = onOpenSources ?? sourcesTarget?.current;
  const openAll = openSources && (() => {
    openSources();
    // In compact layouts the tools panel replaces the entire conversation.
    if (window.matchMedia("(max-width: 767px)").matches) onClose();
  });
  return (
    <>
      {outputCount ? (
        <SummarySection label="Outputs" count={outputCount}
          action={composer?.addOutput && <AddButton label="Request another output in chat"
            onClick={() => { composer.addOutput?.(); onClose(); }} />}>
          {artifacts.slice(0, allOutputs ? undefined : limit).map(item => (
            <ArtifactRow key={item.id} item={item} close={onClose} />
          ))}
          {outputs.slice(0, allOutputs ? undefined : Math.max(0, limit - artifacts.length)).map(({ path, name, projection }) => (
            <OutputRow key={path} path={path} label={names.get(name) === 1 ? name : path}
              projection={projection} onClose={onClose} />
          ))}
          {outputCount > limit && <ShowAll expanded={allOutputs} toggle={() => setAllOutputs(!allOutputs)} />}
        </SummarySection>
      ) : null}
      <SummaryChats close={onClose} />
      {count || loading || error ? (
        <SummarySection label="Sources" count={count}
          action={loading ? <SummaryLoading label="Loading saved sources" /> : attach && <AddButton label="Attach images" onClick={attach} />}>
          {images.slice(0, allSources ? undefined : limit).map(image => (
            <SourceImage key={image.id}
              image={image.src && failedImages.has(image.src) ? { ...image, src: undefined } : image}
              pinned={previewIndex >= 0}
              onError={src => setFailedImages(previous => new Set(previous).add(src))}
              open={() => setPreview(image.id)}
            />
          ))}
          {links.slice(0, allSources ? undefined : Math.max(0, limit - images.length)).map(([url, title]) => (
            <SourceLink key={url} url={url} title={title} />
          ))}
          {error && <p role="status" className="px-2.5 py-1 text-[length:var(--lc-text-meta)] text-zinc-400">{error}</p>}
          {count > 0 && openAll ? <ShowAll toggle={openAll} /> : count > limit ? (
            <ShowAll expanded={allSources} toggle={() => setAllSources(!allSources)} />
          ) : firstPreview && previews.length === count ? (
            <ShowAll toggle={() => setPreview(firstPreview.id)} />
          ) : null}
          {previewIndex >= 0 && (
            <span onPointerDown={event => event.stopPropagation()}>
              <ChatImageViewer images={previews} index={previewIndex} onSelect={setPreview} onClose={() => setPreview(null)} />
            </span>
          )}
        </SummarySection>
      ) : null}
    </>
  );
}
