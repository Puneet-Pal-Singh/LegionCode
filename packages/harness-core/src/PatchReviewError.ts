/** Public categories only. Never forward local paths, CLI output or account details. */
export class PatchReviewError extends Error {
  constructor(readonly reason: "disabled" | "hidden" | "runtime" | "account" | "model" | "free_catalog" | "timeout") {
    super(reason);
    this.name = "PatchReviewError";
  }
}
