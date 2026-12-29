import type { AbortSignal as WorkerSignal } from "@cloudflare/workers-types";
import {
  CodexInventoryRequestSchema, CodexInventoryResponseSchema,
  HARNESS_SERVICE_INVENTORY_PATH, matchesCodexInventory, type CodexInventory,
} from "@repo/worker-protocol";
import type { Env } from "../../types/ai";

export type HostedCodexInventory = CodexInventory & { readonly tokenMaterialVersion: number };

/** A missing or unverified protected host cannot qualify repository execution.
 * Draft discovery has its own authorization and remains independently usable. */
export async function requestCodexInventory(
  env: Env, signal: AbortSignal, scope: CodexInventory["scope"],
): Promise<CodexInventory | null> {
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!secret || !env.SECURE_API || scope.environmentId !== env.APP_SERVER_ENVIRONMENT_ID) return null;
  const request = CodexInventoryRequestSchema.safeParse({ challenge: crypto.randomUUID(), scope });
  if (!request.success) return null;
  signal.throwIfAborted();
  try {
    const response = await env.SECURE_API.fetch("http://internal" + HARNESS_SERVICE_INVENTORY_PATH, {
      method: "POST", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]) as unknown as WorkerSignal,
      headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": secret },
      body: JSON.stringify(request.data),
    });
    if (response.status !== 200) return null;
    const result = CodexInventoryResponseSchema.parse(await response.json());
    return matchesCodexInventory(request.data, result) ? result.inventory : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
