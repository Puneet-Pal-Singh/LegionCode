import { DurableObject } from "cloudflare:workers";
import type { Env } from "../index";

/** One coordinator per Worker namespace, shared by checkout and draft sandboxes. */
export class SandboxCapacity extends DurableObject<Env> {
  async reserve(id: string): Promise<string> {
    const limit = Number(this.env.SANDBOX_MAX_INSTANCES);
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error("Sandbox capacity is not configured");
    }
    const slots = this.ctx.storage.kv;
    const occupied = Array.from(slots.list<string>());
    if (!slots.get(id) && occupied.length >= limit) {
      // Inactivity and crashes can stop a container without calling destroy().
      // Only reclaim a confirmed stop, and never a newer reservation of that ID.
      const checks = await Promise.allSettled(
        occupied.map(([owner]) =>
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
    if (!slots.get(id) && Array.from(slots.list()).length >= limit) {
      throw new Error("Sandbox capacity exhausted");
    }
    const generation = crypto.randomUUID();
    slots.put(id, generation);
    return generation;
  }

  release(id: string, generation: string): void {
    const slots = this.ctx.storage.kv;
    if (slots.get(id) === generation) slots.delete(id);
  }
}
