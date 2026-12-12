/** Apply the limit to the decoded stream, including chunked MCP event streams. */
export async function boundedMcpFetch(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Response> {
  const response = await fetch(input, {
    ...init,
    redirect: "error",
    signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
  });
  if (!response.body) return response;
  let bytes = 0;
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk: Uint8Array, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error("Oversized MCP response");
      controller.enqueue(chunk);
    },
  }));
  return new Response(body, response);
}
