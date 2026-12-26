import { visibleStreamPrefix } from "../llm/TranscriptPartNormalizer.js";
import type { GenerationParams, GenerationResult, ProviderAdapter } from "./base/ProviderAdapter.js";

export type VisibleDeltaSink = (delta: string) => Promise<void>;

const PREVIEW_LIMIT = 128 * 1024;
const DELTA_LIMIT = 4_000;

/** Keep the adapter's return value. Tool calls, usage and finish reason
 * are authoritative only there, never in partial stream notifications. */
export async function generateWithVisibleDeltas(
  adapter: ProviderAdapter,
  params: GenerationParams,
  publish?: VisibleDeltaSink,
): Promise<GenerationResult> {
  if (!publish) return adapter.generate(params);
  params.signal?.throwIfAborted();
  const stream = adapter.generateStream(params);
  let prefix = "";
  let sent = 0;
  let lastWrite = -Infinity;
  let done = false;
  let stopped = false;
  let typed = true;
  const flush = async () => {
    const visible = visibleStreamPrefix(prefix, typed);
    while (sent < visible.length) {
      params.signal?.throwIfAborted();
      let end = Math.min(visible.length, sent + DELTA_LIMIT);
      if (end < visible.length && /[\uD800-\uDBFF]/u.test(visible.charAt(end - 1))) end--;
      await publish(visible.slice(sent, end));
      sent = end;
    }
    // A slow durable write can outlast the coalescing interval. Start the
    // next window after it settles so buffered tokens drain together.
    lastWrite = performance.now();
  };
  try {
    while (true) {
      const next = await stream.next();
      params.signal?.throwIfAborted();
      if (next.done) {
        done = true;
        if (next.value.finishReason === "error") throw new Error("Provider stream failed");
        if (!stopped) await flush();
        return next.value;
      }
      const chunk = next.value;
      if (stopped) continue;
      if (chunk.type === "tool-call") {
        await flush();
        stopped = true;
        continue;
      }
      if (chunk.type !== "text" || !chunk.content) continue;
      typed &&= chunk.visibility === "visible_text";
      prefix += chunk.content.slice(0, PREVIEW_LIMIT - prefix.length);
      stopped = prefix.length === PREVIEW_LIMIT || (!typed && prefix.includes("<"));
      if (stopped || performance.now() - lastWrite >= 100) await flush();
    }
  } finally {
    if (!done) {
      // Closing a generator supplies no synthetic terminal result.
      const iterator: AsyncIterator<unknown, unknown> = stream;
      await iterator.return?.();
    }
  }
}
