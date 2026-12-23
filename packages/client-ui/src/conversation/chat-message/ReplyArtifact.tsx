import type { Components } from "react-markdown";
import { useMemo, useState } from "react";
import { Download, FileText } from "lucide-react";
import { DEFAULT_CHAT_IMAGE_SETTINGS } from "@repo/chat-media/settings";
import { decodeAndValidateImage, validateImageDimensions } from "@repo/chat-media/validation";
import { HtmlPreview } from "../../files/HtmlPreview.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";
import { ChatImageGallery } from "../ChatImageGallery.js";

function readImage(src: string, name: string) {
  const { bytes, mediaType } = decodeAndValidateImage({ image: src });
  validateImageDimensions(bytes, mediaType, DEFAULT_CHAT_IMAGE_SETTINGS.maxDecodedPixels);
  return { id: name, name, src, mediaType, byteSize: bytes.length };
}

function media(kind: string, source: string) {
  if (source.length > 16_000_000) return null;
  const content = source.trim();
  try {
    if (kind === "video") {
      if (!/^data:video\/(?:mp4|webm);base64,[a-zA-Z0-9+/]+=*$/u.test(content)) return null;
      return { video: content };
    }
    if (kind === "comparison") {
      const pair = content.split(/\r?\n/);
      if (pair.length !== 2) return null;
      return { images: [readImage(pair[0]!, "Before"), readImage(pair[1]!, "After")] };
    }
    return { images: [readImage(content, "Image")] };
  } catch {
    return null;
  }
}

function ReplyMedia({ kind, source }: { kind: string; source: string }) {
  const result = useMemo(() => media(kind, source), [kind, source]);
  const [failed, setFailed] = useState<string>();
  if (!result || (result.video && failed === result.video)) {
    return <p role="status">Media unavailable. Attach a valid image or video to preview it here.</p>;
  }
  if (result.video) return (
    <video controls playsInline preload="metadata" aria-label="Attached video" className="max-h-96 w-full rounded-lg"
      src={result.video} onError={() => setFailed(result.video)} />
  );
  return result.images ? <ChatImageGallery images={result.images} viewed /> : null;
}

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Use parsed fences only, so quoted syntax inside a larger patch stays intact.
// Saved content is bound to the answer and never refreshed from a workspace path.
export function replyBlock(open?: ArtifactOpenHandler): NonNullable<Components["pre"]> {
  return function ReplyBlock({ node, children }) {
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
    const text = code.children[0];
    if (text?.type !== "text") return <pre>{children}</pre>;
    const kind = String(code.properties.className ?? "").replace(/^language-/, "");
    const source = text.value;
    if (["image", "comparison", "video"].includes(kind) && source.trimStart().startsWith("data:")) {
      return <ReplyMedia kind={kind} source={source} />;
    }
    if (!["artifact-html", "html-preview", "artifact-md", "diff", "patch"].includes(kind)) {
      return <pre>{children}</pre>;
    }
    const patch = kind === "diff" || kind === "patch";
    const extension = patch ? "patch" : kind === "artifact-md" ? "md" : "html";
    const name = (patch ? "Changes" : "Report") + "-" + (node?.position?.start.line ?? 1) + "." + extension;
    // Preserve the exact source without launching model-supplied scripts
    // outside the isolated preview when the download is opened.
    const downloadName = extension === "html" ? name + ".txt" : name;
    return (
      <section className="overflow-hidden rounded-xl border border-[var(--lc-color-border-subtle)]">
        <div className="flex items-center gap-3 px-3 py-2 text-sm">
          <button type="button" disabled={!open} onClick={() => open?.(name, source)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left enabled:hover:underline">
            <FileText size={16} />{name}{open && " ↗"}
          </button>
          <button type="button" aria-label={`Download ${downloadName}`} title={`Download ${downloadName}`}
            onClick={() => download(downloadName, source)}><Download size={16} /></button>
        </div>
        {kind === "html-preview" && <HtmlPreview content={source} title={name} />}
        {(!open || patch) && <details open={source.length < 800}>
          <summary className="cursor-pointer px-3 pb-2 text-xs">View source</summary>
          <pre>{children}</pre>
        </details>}
      </section>
    );
  };
}
