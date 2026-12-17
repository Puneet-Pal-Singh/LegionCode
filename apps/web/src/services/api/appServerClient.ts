import {
  createAppServerClient,
  createAppServerHttpTransport,
  GitMutationError,
  type AppServerHttpTransportOptions,
} from "@legioncode/sdk";
import { getBrainHttpBase } from "../../lib/platform-endpoints";

// Bind the document to one verified account. A different owner gets a fresh
// document so that queued work can never acquire the next session's identity.
let owner: string | undefined;
export function bindHostedAccount(id: string) {
  if (owner && owner !== id) throw new Error("Account changed");
  owner = id;
}

export function getHostedAccountId() {
  if (!owner) throw new Error("Sign in before connecting GitHub repositories.");
  return owner;
}

export function isGitMutationError(error: unknown): error is GitMutationError {
  return error instanceof GitMutationError;
}

export function initializeHostedAppServer() {
  return createHostedAppServerClient().initialize();
}

/** Cookie authorization and cancellation are host transport bindings. */
export function createHostedAppServerClient(
  options: Pick<AppServerHttpTransportOptions, "signal" | "timeoutMs" | "maxResponseBytes" | "requestHeaders" | "prepareRequest"> = {},
) {
  return createAppServerClient({
    clientId: "legioncode-web",
    clientVersion: import.meta.env.VITE_GIT_SHA || "0.1.0",
    transport: createAppServerHttpTransport({
      baseUrl: getBrainHttpBase(), credentials: "include", ...options,
      requestHeaders: async envelope => {
        const headers = await options.requestHeaders?.(envelope);
        return owner ? { ...headers, "X-LegionCode-Account": owner } : headers ?? {};
      },
    }),
  });
}
