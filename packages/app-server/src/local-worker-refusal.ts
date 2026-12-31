import { AsyncLocalStorage } from "node:async_hooks";

// The supervisor queues work and composes signals. Carry only the live
// revision check across those awaits, scoped to this one dispatch.
const permission = new AsyncLocalStorage<() => boolean>();

export function withWorkerPermission<T>(current: () => boolean, dispatch: () => Promise<T>) {
  return permission.run(current, dispatch);
}

export function assertWorkerPermission() {
  if (!permission.getStore()?.()) throw new WorkerActionRefused("policy_denied");
}

/** Expected pre-dispatch restrictions. Infrastructure and lease errors stay fatal. */
export class WorkerActionRefused extends Error {
  constructor(readonly code: "conflict" | "validation_failed" | "policy_denied" | "tool_unavailable_in_backend") {
    super("Private worker action refused");
  }
}
