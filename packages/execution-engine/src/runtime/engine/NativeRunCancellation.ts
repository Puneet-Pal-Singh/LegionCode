import { RuntimeKernelError } from "@repo/runtime-kernel";

const NATIVE_CANCELLATION_POLL_INTERVAL_MS = 2_000;

export class NativeRunCancelledError extends RuntimeKernelError {
  constructor() {
    super("turn_cancelled", "Run was cancelled");
    this.name = "NativeRunCancelledError";
  }
}

export async function assertNativeRunNotCancelled(
  isRunCancelled: () => Promise<boolean>,
): Promise<void> {
  if (await isRunCancelled()) {
    throw new NativeRunCancelledError();
  }
}

export function assertSignalNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new NativeRunCancelledError();
  }
}

type CancellationCheck = () => Promise<boolean>;
type Poll = {
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
  reject: (error: unknown) => void;
  batch?: Set<Poll>;
};

const scheduled = new WeakMap<CancellationCheck, Set<Poll>>();

function schedule(check: CancellationCheck, poll: Poll) {
  const queue = scheduled.get(check) ?? new Set<Poll>();
  scheduled.set(check, queue);
  queue.add(poll);
  poll.deadline = performance.now() + NATIVE_CANCELLATION_POLL_INTERVAL_MS;
  poll.timer = setTimeout(() => void checkDue(check, queue, poll), NATIVE_CANCELLATION_POLL_INTERVAL_MS);
}

async function checkDue(check: CancellationCheck, queue: Set<Poll>, trigger: Poll) {
  if (!queue.delete(trigger)) return;
  // Freeze membership before invoking the authorized callback. A later deadline
  // always starts a fresh read, even while this one is still in flight.
  const now = performance.now();
  const batch = new Set([trigger]);
  trigger.batch = batch;
  // Equal intervals and a monotonic clock keep insertion order in deadline order.
  for (const poll of queue) {
    if (poll.deadline > now) break;
    clearTimeout(poll.timer);
    queue.delete(poll);
    poll.batch = batch;
    batch.add(poll);
  }
  try {
    await assertNativeRunNotCancelled(check);
  } catch (error) {
    for (const poll of batch) poll.reject(error);
    return;
  }
  for (const poll of batch) {
    delete poll.batch;
    schedule(check, poll);
  }
}

export async function runWithNativeCancellationPolling<T>(
  operation: Promise<T>,
  isRunCancelled: CancellationCheck,
): Promise<T> {
  let poll!: Poll;
  const cancellation = new Promise<never>((_, reject) => {
    poll = { deadline: 0, reject };
    schedule(isRunCancelled, poll);
  });
  try {
    return await Promise.race([operation, cancellation]);
  } finally {
    clearTimeout(poll.timer);
    scheduled.get(isRunCancelled)?.delete(poll);
    poll.batch?.delete(poll);
  }
}
