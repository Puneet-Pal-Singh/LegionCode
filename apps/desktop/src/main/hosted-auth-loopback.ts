import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";

const LOOPBACK_HOST = "127.0.0.1";
const CALLBACK_PATH = "/legioncode-auth";
const CALLBACK_QUERY_PREFIX = `${CALLBACK_PATH}?`;
const HANDOFF_CODE = /^[A-Za-z0-9_-]{43,1024}$/u;

type CallbackResult = "signed-in" | "cancelled" | "failed";

export async function listenForHostedAuth(
  expectedState: string,
  signal: AbortSignal,
  redeem: (code: string) => Promise<void>,
): Promise<{ callbackUrl: string; result: Promise<CallbackResult>; close(): void }> {
  signal.throwIfAborted();
  let settle!: (result: CallbackResult) => void;
  const result = new Promise<CallbackResult>((resolve) => { settle = resolve; });
  let callbackUrl: URL;
  let accepted = false;
  const server = createServer({ headersTimeout: 5_000, maxHeaderSize: 4_096 }, (request, response) => {
    const target = request.url;
    if (request.method !== "GET" || request.headers.host !== callbackUrl.host
      || !target?.startsWith(CALLBACK_QUERY_PREFIX)) {
      send(response, 400, "Invalid Desktop sign-in request.");
      return;
    }
    const params = new URLSearchParams(target.slice(CALLBACK_QUERY_PREFIX.length));
    const [state, ...extraStates] = params.getAll("state");
    const [code, ...extraCodes] = params.getAll("code");
    const [error, ...extraErrors] = params.getAll("error");
    const validFailure = (error === "access_denied" || error === "sign_in_failed")
      && extraErrors.length === 0 && code === undefined;
    if (accepted || state !== expectedState || extraStates.length > 0
      || (!validFailure && (!code || !HANDOFF_CODE.test(code) || extraCodes.length > 0 || error !== undefined))) {
      send(response, 400, "Invalid or expired Desktop sign-in request.");
      return;
    }

    accepted = true;
    server.close();
    if (!code) {
      if (error === "access_denied") {
        send(response, 200, "Desktop sign-in was cancelled.");
        settle("cancelled");
      } else {
        send(response, 400, "Desktop sign-in could not be completed. Return to LegionCode to try again.");
        settle("failed");
      }
      return;
    }
    void redeem(code).then(
      () => {
        response.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          "Referrer-Policy": "no-referrer",
        });
        response.end(`<!doctype html><html lang="en"><meta charset="utf-8">
          <meta name="viewport" content="width=device-width,initial-scale=1"><title>Signed in · LegionCode</title>
          <style>body{display:grid;place-items:center;height:100vh;margin:0;background:#101010;color:#aaa;
          font:14px system-ui;text-align:center}h1{color:white;font-size:18px;font-weight:500}
          span{color:#49bd98}a{color:#eee;text-underline-offset:4px}strong{font-size:20px}</style>
          <main><strong>LegionCode</strong><h1><span>✓</span> You’re signed in</h1>
          <p>You can close this tab.</p><a href="legioncode://open">Open LegionCode</a></main></html>`);
        settle("signed-in");
      },
      () => {
        send(response, 400, "Desktop sign-in could not be completed. Return to LegionCode to try again.");
        settle("failed");
      },
    );
  });

  function close(): void {
    signal.removeEventListener("abort", abort);
    server.close();
  }

  function abort(): void {
    close();
    server.closeAllConnections();
    settle("cancelled");
  }

  signal.addEventListener("abort", abort, { once: true });
  try {
    await once(server.listen({ host: LOOPBACK_HOST, port: 0 }), "listening", { signal });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Desktop sign-in callback could not open");
    callbackUrl = new URL(`http://${LOOPBACK_HOST}:${address.port}${CALLBACK_PATH}`);
    return { callbackUrl: callbackUrl.href, result, close };
  } catch (error) {
    close();
    throw error;
  }
}

function send(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    Connection: "close",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Content-Type": "text/plain; charset=utf-8",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(message);
}
