import { DurableObject } from "cloudflare:workers";
import type { Env } from "../index";
import { MAX_SANDBOX_LEASE_TTL_MS } from "../ports/SandboxExecutionLease";

const buildSlot = "build:";
const metadata = "~";

/** One coordinator per Worker namespace, shared by checkout and draft sandboxes. */
export class SandboxCapacity extends DurableObject<Env> {
  async reserve(id: string): Promise<string> {
    return this.#reserve(id);
  }

  async reserveBuild(id: string, generation: string, expiresAt: number) {
    if (!Number.isSafeInteger(expiresAt) || expiresAt > Date.now() + MAX_SANDBOX_LEASE_TTL_MS)
      throw new Error("Invalid Build capacity deadline");
    return this.#reserve(id, { generation, expiresAt });
  }

  #fence(id: string, generation: string) {
    if (!id || id >= metadata || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(generation))
      throw new Error("Invalid Build capacity identity");
    return metadata + "closed:" + id + ":" + generation;
  }

  releaseBuild(id: string, generation: string): string {
    const slots = this.ctx.storage.kv;
    const fence = this.#fence(id, generation);
    // Every dispatched reserve expires within one lease interval. Keep a
    // release fence through that interval, even if release arrived first.
    const now = Date.now();
    for (const [key, retired] of slots.list<string>({ prefix: "~gc:", limit: 8 })) {
      const until = Number(key.split(":")[1]);
      if (!Number.isSafeInteger(until) || until > now || !retired.startsWith("~closed:") ||
          key !== "~gc:" + until + ":" + retired) break;
      slots.delete(retired);
      slots.delete(key);
    }
    if (!slots.get(fence)) {
      slots.put(fence, true);
      slots.put("~gc:" + (now + MAX_SANDBOX_LEASE_TTL_MS) + ":" + fence, fence);
    }
    if (slots.get(id) === buildSlot + generation) slots.delete(id);
    return generation;
  }

  async #reserve(id: string, build?: { generation: string; expiresAt: number }): Promise<string> {
    if (!id || id >= metadata) throw new Error("Invalid capacity owner");
    const limit = Number(this.env.SANDBOX_MAX_INSTANCES);
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error("Sandbox capacity is not configured");
    }
    const slots = this.ctx.storage.kv;
    const active = () => Array.from(slots.list<string>({ end: metadata })).filter(([key]) => key < metadata);
    const occupied = active();
    if (!slots.get(id) && occupied.length >= limit) {
      // Inactivity and crashes can stop a container without calling destroy().
      // Only reclaim a confirmed stop, and never a newer reservation of that ID.
      const checks = await Promise.allSettled(
        // A Build may still be starting. Its own alarm performs exact cleanup.
        occupied.map(([owner, slot]) => slot.startsWith(buildSlot) ? true :
          this.env.Sandbox.get(
            this.env.Sandbox.idFromString(owner),
          ).isRunning(),
        ),
      );
      for (const [i, [owner, generation]] of occupied.entries()) {
        const check = checks[i];
        if (
          check?.status === "fulfilled" &&
          !check.value &&
          slots.get(owner) === generation
        ) {
          slots.delete(owner);
        }
      }
    }
    // No await between the final count and reservation. Other starts may have
    // consumed the free slots while the probes were in flight.
    const current = slots.get<string>(id);
    if (build && (build.expiresAt <= Date.now() || slots.get(this.#fence(id, build.generation))))
      throw new Error("Build capacity retired");
    if (current && (build || current.startsWith(buildSlot))) {
      if (build && current === buildSlot + build.generation) return build.generation;
      throw new Error("Sandbox capacity already owned");
    }
    if (!current && active().length >= limit) {
      throw new Error("Sandbox capacity exhausted");
    }
    const generation = build?.generation ?? crypto.randomUUID();
    slots.put(id, build ? buildSlot + generation : generation);
    return generation;
  }

  release(id: string, generation: string): void {
    const slots = this.ctx.storage.kv;
    if (id < metadata && !generation.startsWith(buildSlot) && slots.get(id) === generation) slots.delete(id);
  }
}
