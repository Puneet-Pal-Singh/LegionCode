import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChatMediaImageType } from "@repo/platform-protocol";

export interface ChatImagePreviewSource {
  readonly token: string;
}
export type ChatImageOriginalReader<Source extends ChatImagePreviewSource> = (
  source: Source,
  options: { signal: AbortSignal },
) => Promise<{ readonly bytes: Uint8Array<ArrayBuffer>; readonly mediaType: ChatMediaImageType }>;

const PREVIEW_CONCURRENCY = 2;
const PREVIEW_BYTES = 2 * 1024 * 1024;
const PREVIEW_COUNT = 8;
const IMAGE_SELECTOR = "[data-chat-image-source]";

/** Transient presentation only. The injected reader authenticates immutable originals. */
export function useChatImagePreviews<Source extends ChatImagePreviewSource>({
  sources, readOriginal, invalidMetadata = false,
}: {
  readonly sources: readonly Source[];
  readonly readOriginal: ChatImageOriginalReader<Source>;
  readonly invalidMetadata?: boolean;
}) {
  const [revision, setRevision] = useState(0);
  const scope = useMemo(
    () => ({ sources, readOriginal, revision }),
    [sources, readOriginal, revision],
  );
  const [read, setRead] = useState<{
    scope: typeof scope;
    urls: ReadonlyMap<string, string>;
    failed: boolean;
  } | null>(null);

  useEffect(() => {
    setRead(null);
    if (scope.sources.length === 0) return;
    const controller = new AbortController();
    const urls = new Map<string, string>();
    const sizes = new Map<string, number>();
    const visible = new Map<Element, string>();
    const pinned = new Map<Element, string>();
    let retained = 0;
    const known = new Map(scope.sources.map((source) => [source.token, source]));
    const queued = new Set<string>();
    const failures = new Set<string>();
    const queue: Source[] = [];
    let active = true;
    let loading = 0;
    let suspended = false;
    let idleTimer: number | undefined;
    const withinBudget = () => suspended
      ? urls.size === 0
      : retained <= PREVIEW_BYTES && urls.size <= PREVIEW_COUNT;
    // Keep visible thumbnails and the open viewer usable even if their
    // originals exceed the budget. Evict older offscreen blobs first.
    const trim = (): boolean => {
      if (!observer || withinBudget()) return false;
      const keep = new Set(pinned.values());
      if (!suspended) for (const token of visible.values()) keep.add(token);
      let changed = false;
      for (const [token, url] of urls) {
        if (withinBudget()) break;
        if (keep.has(token)) continue;
        URL.revokeObjectURL(url);
        retained -= sizes.get(token) ?? 0;
        sizes.delete(token);
        urls.delete(token);
        changed = true;
      }
      return changed;
    };
    const publish = () => {
      if (active)
        setRead({ scope, urls: new Map(urls), failed: failures.size > 0 });
    };
    const pump = () => {
      while (active && !suspended && loading < PREVIEW_CONCURRENCY && queue.length) {
        const source = queue.shift()!;
        if (observer && ![...visible.values(), ...pinned.values()].includes(source.token)) {
          queued.delete(source.token);
          continue;
        }
        loading += 1;
        void (async () => {
          try {
            const image = await scope.readOriginal(source, { signal: controller.signal });
            if (!active) return;
            urls.set(
              source.token,
              URL.createObjectURL(new Blob([image.bytes], { type: image.mediaType })),
            );
            sizes.set(source.token, image.bytes.byteLength);
            retained += image.bytes.byteLength;
            trim();
            publish();
          } catch {
            if (active && !controller.signal.aborted) {
              failures.add(source.token);
              publish();
            }
          } finally {
            queued.delete(source.token);
            loading -= 1;
            if (active) pump();
          }
        })();
      }
    };
    const enqueue = (token: string | null) => {
      if (!token || queued.has(token) || urls.has(token) || failures.has(token)) return;
      const source = known.get(token);
      if (!source) return;
      queued.add(token);
      queue.push(source);
      pump();
    };
    const observer: IntersectionObserver | null = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(
      (entries) => {
        if (!active) return;
        for (const entry of entries) {
          const token = observed.get(entry.target);
          if (entry.isIntersecting && token && entry.target.isConnected) {
            visible.set(entry.target, token);
            enqueue(token);
          } else visible.delete(entry.target);
        }
        if (trim()) publish();
      },
      { rootMargin: "160px" },
    );
    const observed = new WeakMap<Element, string>();
    const track = (element: Element) => {
      const token = element.isConnected ? element.getAttribute("data-chat-image-source") : null;
      if (token && known.has(token) && element.hasAttribute("data-chat-image-pinned")) pinned.set(element, token);
      else pinned.delete(element);
      if (token && observed.get(element) === token) return;
      if (observed.delete(element)) {
        observer?.unobserve(element);
        visible.delete(element);
      }
      if (!token || !known.has(token)) return;
      observed.set(element, token);
      if (observer) observer.observe(element);
      else enqueue(token);
    };
    const discover = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (node.matches(IMAGE_SELECTOR)) track(node);
      for (const element of node.querySelectorAll(IMAGE_SELECTOR)) track(element);
    };
    // Streaming text can mutate the DOM hundreds of times per reply. Visit
    // only the changed subtrees after the first discovery pass.
    const mutations = new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.type === "attributes" && change.target instanceof Element) track(change.target);
        else {
          change.removedNodes.forEach(discover);
          change.addedNodes.forEach(discover);
        }
      }
      if (trim()) publish();
    });
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-chat-image-source", "data-chat-image-pinned"],
    });
    // Keep short app switches instant. Long-hidden windows can release blobs
    // without waiting for another intersection event on return.
    const visibilityChanged = () => {
      window.clearTimeout(idleTimer);
      if (document.hidden) {
        idleTimer = window.setTimeout(() => {
          if (!active || !document.hidden) return;
          suspended = true;
          if (trim()) publish();
        }, 30_000);
      } else if (suspended) {
        suspended = false;
        for (const token of pinned.values()) enqueue(token);
        for (const token of visible.values()) enqueue(token);
        pump();
      }
    };
    if (observer) {
      document.addEventListener("visibilitychange", visibilityChanged);
      visibilityChanged();
    }
    discover(document.body);
    return () => {
      active = false;
      window.clearTimeout(idleTimer);
      document.removeEventListener("visibilitychange", visibilityChanged);
      controller.abort();
      observer?.disconnect();
      mutations.disconnect();
      for (const url of urls.values()) URL.revokeObjectURL(url);
    };
  }, [scope]);

  const resolveSource = useCallback(
    (source: string) => read?.scope === scope ? read.urls.get(source) : undefined,
    [read, scope],
  );
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  return {
    resolveSource,
    retry,
    error: invalidMetadata ? "Saved image metadata could not be read."
      : read?.scope === scope && read.failed ? "Some saved image previews could not be loaded." : null,
  };
}
