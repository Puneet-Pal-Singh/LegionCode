import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

// One ephemeral IPv4 listener per user-initiated flow. Unrelated local traffic
// cannot consume the callback or receive the code in an error response.
export async function withCallback<T>(issuer: string, signal: AbortSignal,
  authorize: (redirectUrl: string, state: string) => Promise<T>) {
  signal.throwIfAborted();
  const state = randomBytes(32).toString("base64url");
  const listener = createServer({ maxHeaderSize: 16384, requestTimeout: 5000, headersTimeout: 5000 });
  listener.maxConnections = 8;
  let consumed = false;
  try {
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    signal.throwIfAborted();
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("Loopback unavailable");
    const host = "127.0.0.1:" + address.port;
    const redirectUrl = "http://" + host + "/oauth/callback";
    return await new Promise<{ code: string; redirectUrl: string; proof: T }>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      const proof = authorize(redirectUrl, state);
      proof.catch(reject);
      listener.on("request", (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", "default-src 'none'");
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Connection", "close");
        const [path, query] = (req.url ?? "").split("?", 2);
        const params = new URLSearchParams(query);
        if (consumed || signal.aborted || req.method !== "GET" || req.headers.host !== host ||
            path !== "/oauth/callback" || params.getAll("state").length !== 1 || params.get("state") !== state ||
            (params.has("iss") && (params.getAll("iss").length !== 1 || params.get("iss") !== issuer))) {
          res.writeHead(400).end("Invalid callback.");
          return;
        }
        consumed = true;
        const code = params.get("code");
        if (params.has("error") || !code || params.getAll("code").length !== 1) {
          res.end("Sign-in cancelled. Return to LegionCode.", () => reject(new Error("Access denied")));
          return;
        }
        res.end("Return to LegionCode to finish signing in.", () => {
          proof.then(value => resolve({ code, redirectUrl, proof: value }), reject);
        });
      });
    });
  } finally {
    listener.close();
    listener.closeAllConnections();
  }
}
