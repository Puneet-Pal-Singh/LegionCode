import type { HostedWorkerStore } from "@legioncode/execution-engine/runtime/engine/NativeAgentSession";
import { PostgresHostedWorkers, type NativeProviderBinding } from "@repo/persistence";
import { DEFAULT_PRODUCT_MODE } from "@repo/shared-types";
import { withBrainPersistenceRepository } from "../services/persistence/BrainPersistenceRepositoryFactory";
import type { Env } from "../types/ai";
import type { ExecuteRunPayload } from "./parsing/ExecuteRunPayloadSchema";
import type { HostedWorkerLeases } from "./task-workspaces/HostedWorkerLeases";
import type { CloudCheckoutPin } from "./task-workspaces/CloudCheckout";

export async function hostedWorkerStore(
  env: Env, binding: NativeProviderBinding, claimId: string, payload: ExecuteRunPayload,
  selection: CloudCheckoutPin, checkoutAuthority: "signed" | "workspace", signal: AbortSignal,
  leases: HostedWorkerLeases,
): Promise<HostedWorkerStore> {
  const { input } = payload;
  // The validated provider binding contains private references. Persist only
  // a comparison digest. Turn-specific fields are fenced separately in SQL.
  const authorization = JSON.stringify([
    binding.kind, binding.providerId, binding.modelId,
    binding.kind === "byok" ? [binding.credential, binding.accountDefaultOrigin] : binding.materialFingerprint,
    input.providerTransport, input.providerEndpoint, input.runtimeModelId, input.authMode,
    input.mode, input.agentType, input.metadata?.permissionPolicy?.productMode ?? DEFAULT_PRODUCT_MODE,
    input.metadata?.workflow, Object.keys(payload.tools ?? {}).sort(),
    input.repositoryContext, selection.repositoryId, selection.environmentId, checkoutAuthority,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(authorization));
  const authority = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const owner = Object.freeze({ ...binding.scope, claimId, authority });
  const run = async <T>(operation: (store: PostgresHostedWorkers) => Promise<T>) => {
    signal.throwIfAborted();
    const result = await withBrainPersistenceRepository(env, undefined,
      client => new PostgresHostedWorkers(client, owner), operation);
    signal.throwIfAborted();
    return result;
  };
  return {
    list: () => run(store => store.list()),
    create: (identity, remaining) => run(store => store.create(identity, remaining)),
    resume: (id, previous) => run(store => store.resume(id, previous)),
    check: (id, generation) => run(store => store.check(id, generation)),
    assertLease: async (id, generation, checkoutId) => {
      // Nested checkouts have their own physical lease. The direct worker
      // retains the generation and admission fence for the entire subtree.
      await leases.assertWorkerLease(id);
      if (checkoutId !== id) await leases.assertWorkerLease(checkoutId);
      await run(store => store.check(id, generation));
    },
    finish: async (...args) => {
      await leases.assertWorkerLease(args[0]);
      return run(store => store.finish(...args));
    },
    retire: (...args) => run(store => store.retire(...args)),
  };
}
