import { GitHubSessionResponseSchema } from "@repo/shared-types";
import type { Session } from "electron";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

const MAX_SESSION_BYTES = 64 * 1024;

export async function readHostedSession(session: Session, signal: AbortSignal) {
  const response = await session.fetch(`${DESKTOP_HOSTED_TARGET.brainOrigin}/auth/session`, {
    credentials: "include", redirect: "error", cache: "no-store", signal,
  });
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    return { authenticated: false } as const;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Hosted account is unavailable");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Hosted account response is unavailable");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MAX_SESSION_BYTES) throw new Error("Hosted account response is too large");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return GitHubSessionResponseSchema.parse(JSON.parse(new TextDecoder().decode(body)));
}
