import { AppServerClientError } from "@legioncode/sdk";
import { createHostedAppServerClient } from "./appServerClient";

type ListParams = Parameters<ReturnType<typeof createHostedAppServerClient>["listCheckoutFiles"]>[0];
type ReadParams = Parameters<ReturnType<typeof createHostedAppServerClient>["readCheckoutFile"]>[0];
export type CheckoutTurnIdentity = Pick<ReadParams, "turnId" | "runAttemptId">;

export class CheckoutUnavailableError extends Error {}

function explainCheckoutError(error: unknown): never {
  if (error instanceof AppServerClientError && error.serverError && "operationCode" in error.serverError &&
      error.serverError.operationCode === "CHECKOUT_UNAVAILABLE") {
    throw new CheckoutUnavailableError("The live task checkout is unavailable. Open Changes for saved edits.");
  }
  throw error;
}

export function listCheckoutFiles(params: ListParams, signal: AbortSignal) {
  return createHostedAppServerClient({ signal }).listCheckoutFiles(params).catch(explainCheckoutError);
}
export function readCheckoutFile(params: ReadParams, signal: AbortSignal) {
  return createHostedAppServerClient({ signal }).readCheckoutFile(params).catch(explainCheckoutError);
}
