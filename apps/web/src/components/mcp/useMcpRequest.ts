import { useLayoutEffect, useRef, useState } from "react";
import { McpNotice, type McpServer } from "./endpoint";

export function notice(error: unknown) {
  return error instanceof McpNotice ? error.message :
    "Request failed. Check the endpoint, browser network permissions, CORS and authentication.";
}

// One cancellation scope covers discovery, the open SSE connection and the call.
// Never automatically retry a call whose effects may already have happened.
export function useMcpRequest(server: McpServer) {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<McpServer>();
  const busy = pending === server;
  const [error, setError] = useState("");
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, [server]);

  function cancel(message = "Cancelled. A request already sent may still finish on the server.") {
    active.current?.abort();
    active.current = null;
    setPending(undefined);
    setError(message);
  }

  async function run<T>(work: (signal: AbortSignal) => Promise<T>, done: (value: T) => void, keepOpen = false) {
    if (busy) return;
    const controller = active.current ?? new AbortController();
    active.current = controller;
    setPending(server);
    setError("");
    const timer = window.setTimeout(() => {
      if (active.current === controller) cancel("Request timed out. Check the server before retrying.");
    }, 35000);
    try {
      const value = await work(controller.signal);
      if (controller.signal.aborted) return;
      if (!keepOpen) cancel("");
      else setPending(undefined);
      done(value);
    } catch (cause) {
      if (!controller.signal.aborted) cancel(notice(cause));
    } finally {
      window.clearTimeout(timer);
    }
  }
  return { busy, error, cancel, run };
}
