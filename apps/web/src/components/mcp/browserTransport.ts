import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { endpointUrl, McpNotice, validBearer } from "./endpoint";


// Apply the same constraints to SDK-initiated SSE requests and JSON POSTs.
// Bound decoded bytes even when a server omits Content-Length or keeps streaming.
export function browserTransport(endpoint: string, bearer: string, lifetime: AbortSignal) {
  const url = endpointUrl(endpoint);
  if (!validBearer(bearer)) throw new McpNotice("Check the bearer token.");
  let remaining = 4 * 1024 * 1024;
  return new StreamableHTTPClientTransport(url, {
    requestInit: { redirect: "error" },
    reconnectionOptions: {
      maxRetries: 0, initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1,
    },
    fetch: async (target, init) => {
      if (new URL(target).href !== url.href) throw new McpNotice("Endpoint changed.");
      const headers = new Headers(init?.headers);
      if (bearer) headers.set("Authorization", "Bearer " + bearer);
      // Cleanup follows cancellation. Only the SDK's session DELETE gets a
      // separate short deadline. Reads and calls stay tied to the dialog.
      const signal = init?.method === "DELETE" ? AbortSignal.timeout(3000)
        : init?.signal ? AbortSignal.any([lifetime, init.signal]) : lifetime;
      const response = await fetch(url, {
        ...init, headers, mode: "cors", credentials: "omit", redirect: "error",
        cache: "no-store", referrerPolicy: "no-referrer",
        signal,
      });
      if (!response.ok && !(init?.method === "GET" && response.status === 405)) {
        await response.body?.cancel();
        throw new McpNotice(response.status === 401 || response.status === 403
          ? "Access denied. Check the bearer token in Settings."
          : "Server returned HTTP " + response.status + ".");
      }
      if (!response.body) return response;
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          remaining -= chunk.byteLength;
          if (remaining < 0) throw new McpNotice("Server response exceeded the 4 MiB limit.");
          controller.enqueue(chunk);
        },
      }));
      return new Response(body, { headers: response.headers, status: response.status });
    },
  });
}
