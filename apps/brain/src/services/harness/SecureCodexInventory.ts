import type { AbortSignal as WorkerSignal } from "@cloudflare/workers-types";
import { inventoryProbe, type VerifiedCodexInventory } from "../../runtime/SecureHarnessExecutionPort";
import type { Env } from "../../types/ai";

export type HostedCodexInventory = VerifiedCodexInventory & { readonly tokenMaterialVersion: number };

/** A missing or unverified protected host cannot qualify repository execution.
 * Draft discovery has its own authorization and remains independently usable. */
export async function requestCodexInventory(
  env: Env, signal: AbortSignal, scope: VerifiedCodexInventory["scope"],
): Promise<VerifiedCodexInventory | null> {
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!secret || !env.SECURE_API || scope.environmentId !== env.APP_SERVER_ENVIRONMENT_ID) return null;
  signal.throwIfAborted();
  try {
    const probe = inventoryProbe(scope);
    const response = await env.SECURE_API.fetch("http://internal" + probe.path, {
      method: "POST", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]) as unknown as WorkerSignal,
      headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": secret },
      body: probe.body,
    });
    if (response.status !== 200) return null;
    return probe.verify(await response.json());
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
