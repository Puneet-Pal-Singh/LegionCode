/** Expected pre-dispatch restrictions. Infrastructure and lease errors stay fatal. */
export class WorkerActionRefused extends Error {
  constructor(readonly code: "conflict" | "validation_failed" | "policy_denied" | "tool_unavailable_in_backend") {
    super("Private worker action refused");
  }
}
