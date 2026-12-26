import type { NativeProviderRequests } from "./NativeProviderRequests.js";

/**
 * A deadline ends the observer and asks the transport to stop. Hosted ownership
 * includes any late receipt write, even when the transport ignores cancellation.
 */
export async function observeProviderRequest<T>(options: {
  onTransport?: (receipt: Promise<unknown>) => void;
  owner?: Pick<NativeProviderRequests, "track">;
  signal?: AbortSignal;
  timeoutMs: number;
  timeoutError: () => Error;
  /** Stop the transport deadline before ledger I/O, which must never trigger inference retries. */
  perform: (signal: AbortSignal, received: () => void) => Promise<T>;
}): Promise<T> {
  options.signal?.throwIfAborted();
  const deadline = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal;
  const timer = setTimeout(() => deadline.abort(options.timeoutError()), options.timeoutMs);
  let stop: () => void;
  const cancellation = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  const operation = async () => {
    signal.throwIfAborted();
    return options.perform(signal, () => clearTimeout(timer));
  };
  try {
    const original = options.owner ? options.owner.track(operation) : operation();
    options.onTransport?.(original);
    return await Promise.race([cancellation, original]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop!);
  }
}
