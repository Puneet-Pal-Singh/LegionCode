type Client = "web" | "desktop" | "desktop-hosted";
interface Timing { client: Client; start: number; ready: number }

const name = "legioncode.prompt-to-first-reply";
const maxAge = 120_000;
const turns = new Map<string, Timing>();
const drafts = new Map<string, number>();

function remember<T>(entries: Map<string, T>, key: string, value: T) {
  entries.delete(key);
  if (entries.size >= 32) entries.delete(entries.keys().next().value!);
  entries.set(key, value);
}

// Hosted desktop resolves the provider before handing off the draft.
// Keep timing out of the persisted draft and the request payload.
export function startHostedReplyTiming(messageId: string) {
  remember(drafts, messageId, performance.now());
}

export function beginReplyTiming(client: Client, messageId?: string) {
  const start = (messageId && drafts.get(messageId)) || performance.now();
  if (messageId) drafts.delete(messageId);
  return (turnId: string) => {
    const ready = performance.now();
    if (ready - start < maxAge) remember(turns, turnId, { client, start, ready });
  };
}

// React ref on assistant text only. Intersection is sampled during the
// browser's rendering update, including clipping by the chat scrollport.
export function observeReplyText(node: HTMLDivElement | null) {
  if (!node || !turns.size || typeof IntersectionObserver === "undefined") return;
  const id = node.closest<HTMLElement>("section[data-turn-id]")?.dataset.turnId;
  if (!id) return;
  const timing = turns.get(id);
  if (!timing) return;
  const { start, ready, client } = timing;
  const remaining = maxAge - (performance.now() - start);
  if (remaining <= 0) {
    turns.delete(id);
    return;
  }

  let mutations: MutationObserver | undefined;
  const visible = new IntersectionObserver(entries => {
    if (!node.isConnected || turns.get(id) !== timing) return dispose();
    const entry = entries.find(item => item.isIntersecting &&
      item.intersectionRect.width > 0 && item.intersectionRect.height > 0);
    if (!entry || !node.textContent?.trim()) return;
    turns.delete(id);
    dispose();
    if (document.hidden || entry.time < ready || typeof performance.measure !== "function") return;
    if (performance.getEntriesByName(name, "measure").length >= 64) performance.clearMeasures(name);
    const measurement = performance.measure(name, {
      start, end: entry.time, detail: { client, scopeReadyMs: ready - start },
    });
    if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
      console.debug(name, client, Math.round(measurement.duration), "ms");
    }
  });
  const timeout = setTimeout(dispose, remaining);
  function dispose() {
    clearTimeout(timeout);
    mutations?.disconnect();
    visible.disconnect();
  }

  // A cold Markdown renderer initially mounts an empty Suspense fallback.
  if (node.textContent?.trim()) visible.observe(node);
  else {
    mutations = new MutationObserver(() => {
      if (!node.textContent?.trim()) return;
      mutations?.disconnect();
      visible.observe(node);
    });
    mutations.observe(node, { subtree: true, childList: true, characterData: true });
  }
  return dispose;
}
