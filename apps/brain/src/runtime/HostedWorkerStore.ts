import type { HostedWorkerStore } from "@legioncode/execution-engine/runtime/engine/NativeAgentSession";
import { PostgresHostedWorkers, type NativeProviderBinding } from "@repo/persistence";
import { DEFAULT_PRODUCT_MODE, type ProductMode } from "@repo/shared-types";
import { withBrainPersistenceRepository } from "../services/persistence/BrainPersistenceRepositoryFactory";
import type { Env } from "../types/ai";
import type { ExecuteRunPayload } from "./parsing/ExecuteRunPayloadSchema";
import type { HostedWorkerLeases } from "./task-workspaces/HostedWorkerLeases";
import type { CloudCheckoutPin } from "./task-workspaces/CloudCheckout";

export interface HostedWorkerClaim {
  readonly claimId: string;
  readPermissions(): { mode: ProductMode; revision: number } | null | undefined;
}

export async function hostedWorkerStore(
  env: Env, binding: NativeProviderBinding, claim: HostedWorkerClaim, payload: ExecuteRunPayload,
  selection: CloudCheckoutPin, checkoutAuthority: "signed" | "workspace", signal: AbortSignal,
  leases: HostedWorkerLeases,
): Promise<HostedWorkerStore> {
  const { input } = payload;
  const admittedMode = input.metadata?.permissionPolicy?.productMode ?? DEFAULT_PRODUCT_MODE;
  const permissionsCurrent = () => {
    // Repository plans have no mutable permission owner. Build revisions
    // invalidate the original grant even if the mode later changes back.
    const live = claim.readPermissions();
    if (!live) return input.mode === "plan";
    return live.mode === admittedMode && live.revision === 0;
  };
  // The validated provider binding contains private references. Persist only
  // a comparison digest. Turn-specific fields are fenced separately in SQL.
  const authorization = JSON.stringify([
    binding.kind, binding.providerId, binding.modelId,
    binding.kind === "byok" ? [binding.credential, binding.accountDefaultOrigin] : binding.materialFingerprint,
    input.providerTransport, input.providerEndpoint, input.runtimeModelId, input.authMode,
    input.mode, input.agentType, admittedMode,
    input.metadata?.shareParentHistory === true, input.metadata?.proactiveDelegation === true,
    input.metadata?.workflow, Object.keys(payload.tools ?? {}).sort(),
    input.repositoryContext, selection.repositoryId, selection.environmentId, checkoutAuthority,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(authorization));
  const authority = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const owner = Object.freeze({ ...binding.scope, claimId: claim.claimId, authority });
  const run = async <T>(operation: (store: PostgresHostedWorkers) => Promise<T>) => {
    signal.throwIfAborted();
    const result = await withBrainPersistenceRepository(env, undefined,
      client => new PostgresHostedWorkers(client, owner), operation);
    signal.throwIfAborted();
    return result;
  };
  // Recheck after I/O before releasing history or retaining a checkpoint.
  // Retirement still uses the original claim and exact generation.
  const retain = async (id: string, generation: number) => {
    if (permissionsCurrent()) return true;
    await run(store => store.retire(id, generation, "non_resumable"));
    return false;
  };
  return {
    permissionsCurrent,
    list: async () => {
      if (!permissionsCurrent()) return [];
      const saved = await run(store => store.list());
      return permissionsCurrent() ? saved : [];
    },
    create: async (identity, remaining) => {
      if (!permissionsCurrent() || !await run(store => store.create(identity, remaining))) return false;
      return retain(identity.delegationId, 1);
    },
    queue: async (id, generation, entry) => {
      if (!permissionsCurrent()) return "offline";
      const result = await run(store => store.queue(id, generation, entry));
      if (!permissionsCurrent()) throw new Error("Worker permission changed during admission");
      return result;
    },
    resume: async (id, previous, wake) => {
      if (!permissionsCurrent()) return { kind: "rejected" };
      const saved = await run(store => store.resume(id, previous, wake));
      if (saved === "full" || saved === "conflict") return { kind: saved };
      if (!saved) return { kind: "rejected" };
      if (!await retain(id, saved.generation))
        return { kind: "retired", generation: saved.generation };
      return { kind: "resumed", saved };
    },
    confirmHandoff: async (id, generation, entries) => {
      // The durable queue is handed to the newly bound direct checkout only.
      // A stale handle must not clear its successor's pending messages.
      await leases.assertWorkerLease(id, generation);
      if (!permissionsCurrent()) throw new Error("Worker handoff unavailable");
      await run(store => store.confirmHandoff(id, generation, entries));
      if (!permissionsCurrent()) throw new Error("Worker handoff expired");
    },
    check: (id, generation) => run(store => store.check(id, generation)),
    assertLease: async (id, generation, checkoutId) => {
      // Nested checkouts have their own physical lease. The direct worker
      // retains the generation and admission fence for the entire subtree.
      await leases.assertWorkerLease(id, generation, checkoutId);
      await run(store => store.check(id, generation));
      if (!permissionsCurrent()) throw new Error("Hosted worker permissions changed");
    },
    prepareReport: async (...args) => {
      const [id, generation] = args;
      await leases.assertWorkerLease(id, generation);
      if (!await retain(id, generation)) return false;
      await run(store => store.prepareReport(...args));
      // The checkpoint write can outlive the physical lease. Fence publication
      // while this exact generation is still active, before the journal write.
      await leases.assertWorkerLease(id, generation);
      return retain(id, generation);
    },
    confirmReport: async (id, generation) => {
      // The journal may already have committed a ready checkpoint. Revoke
      // that exact generation if its checkout expired during delivery.
      try {
        await leases.assertReportLease(id, generation);
      } catch (error) {
        await run(store => store.retire(id, generation, "non_resumable"));
        throw error;
      }
      if (!await retain(id, generation)) return false;
      const confirmed = await run(store => store.confirmReport(id, generation));
      return await retain(id, generation) && confirmed;
    },
    retire: (...args) => run(store => store.retire(...args)),
  };
}
