import type { HarnessNextSelection } from "@repo/platform-protocol";

export class ReviewQueueFullError extends Error {
  constructor() {
    super("The review queue for this account is full. This reviewer was not started.");
  }
}

// Device accounts are shared across workspaces and models. A map entry owns
// one active permit, handed directly to the oldest remaining waiter.
const maxWaiting = 32;
const accounts = new Map<string, Set<() => void>>();

export async function withReviewPermit<T>(
  target: HarnessNextSelection, signal: AbortSignal, launch: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const key = JSON.stringify([target.harness, target.instanceId, target.connectionId]);
  const waiting = accounts.get(key) ?? new Set<() => void>();
  if (!accounts.has(key)) {
    accounts.set(key, waiting);
  } else {
    if (waiting.size >= maxWaiting) throw new ReviewQueueFullError();
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        if (!waiting.delete(grant)) return;
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        if (waiting.delete(grant)) reject(signal.reason);
      };
      waiting.add(grant);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  try {
    // Cancellation can race the handoff before the awaiting caller resumes.
    signal.throwIfAborted();
    return await launch();
  } finally {
    const next = waiting.values().next();
    if (next.done) accounts.delete(key);
    else next.value();
  }
}
