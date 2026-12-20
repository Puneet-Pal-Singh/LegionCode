import { AppServerClientError } from "@legioncode/sdk";
import { createHostedAppServerClient } from "./appServerClient";

type ListParams = Parameters<ReturnType<typeof createHostedAppServerClient>["listCheckoutFiles"]>[0];
type ReadParams = Parameters<ReturnType<typeof createHostedAppServerClient>["readCheckoutFile"]>[0];
export type CheckoutTurnIdentity = Pick<ReadParams, "turnId" | "runAttemptId">;

function explainCheckoutError(error: unknown): never {
  if (error instanceof AppServerClientError && error.serverError && "operationCode" in error.serverError &&
      error.serverError.operationCode === "CHECKOUT_UNAVAILABLE") {
    throw new Error("The live task checkout is unavailable. Open Changes for saved edits, or choose Repository to browse the branch without task edits.");
  }
  throw error;
}

export function listCheckoutFiles(params: ListParams, signal: AbortSignal) {
  return createHostedAppServerClient({ signal }).listCheckoutFiles(params).catch(explainCheckoutError);
}
export function readCheckoutFile(params: ReadParams, signal: AbortSignal) {
  return createHostedAppServerClient({ signal }).readCheckoutFile(params).catch(explainCheckoutError);
}
