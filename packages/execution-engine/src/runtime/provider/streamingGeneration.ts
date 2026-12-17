import { visibleStreamPrefix } from "../llm/TranscriptPartNormalizer.js";
import type { GenerationParams, GenerationResult, ProviderAdapter } from "./base/ProviderAdapter.js";

export type VisibleDeltaSink = (delta: string) => Promise<void>;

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
  let lastWrite = 0;
  let done = false;
  let stopped = false;
  try {
    while (true) {
      const next = await stream.next();
      params.signal?.throwIfAborted();
      if (next.done) {
        done = true;
        if (next.value.finishReason === "error") throw new Error("Provider stream failed");
        return next.value;
      }
      const chunk = next.value;
      if (chunk.type === "tool-call") stopped = true;
      if (stopped || chunk.type !== "text" || !chunk.content) continue;
      // Bound duplicated prefix storage. Never truncate the final answer.
      prefix += chunk.content.slice(0, 4000 - prefix.length);
      stopped = prefix.length === 4000 || prefix.includes("<");
      if (sent && !stopped && performance.now() - lastWrite < 100) continue;
      const visible = visibleStreamPrefix(prefix);
      if (visible.length <= sent) continue;
      await publish(visible.slice(sent));
      lastWrite = performance.now();
      sent = visible.length;
    }
  } finally {
    if (!done) {
      // Closing a generator supplies no synthetic terminal result.
      const iterator: AsyncIterator<unknown, unknown> = stream;
      await iterator.return?.();
    }
  }
}
