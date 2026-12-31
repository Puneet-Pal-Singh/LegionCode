import { createHash } from "node:crypto";
import type { OpenCodeEvent } from "@opencode/client";
import { OpenCodeTransportError } from "./OpenCodeClient.js";

export function eventFingerprint(event: OpenCodeEvent): string {
  return createHash("sha256")
    .update(
      JSON.stringify(event, (_key, value: unknown) =>
        value !== null && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : value,
      ),
    )
    .digest("hex");
}

// Check the full native frame before any request, tool or terminal side
// effect. Versions and event IDs are evidence, not separate sequence slots.
export class OpenCodeChildEvents {
  private readonly positions = new Map<string, string>();
  private readonly ids = new Map<string, string>();

  duplicate(sessionID: string, event: OpenCodeEvent): boolean {
    if (!("durable" in event) || !event.durable) return false;
    const { aggregateID, seq } = event.durable;
    if (aggregateID !== sessionID) return false;
    if (!Number.isSafeInteger(seq) || seq < 0)
      throw new OpenCodeTransportError("child sequence", true);
    const position = createHash("sha256").update(JSON.stringify([sessionID, seq])).digest("hex");
    const id = createHash("sha256").update(event.id).digest("hex");
    const fingerprint = eventFingerprint(event);
    const prior = this.positions.get(position);
    if (prior !== undefined || this.ids.has(id)) {
      if (prior === fingerprint && this.ids.get(id) === position) return true;
      throw new OpenCodeTransportError("conflicting child sequence evidence", true);
    }
    // Never evict a receipt and silently accept a conflicting replay.
    if (this.positions.size >= 65_536)
      throw new OpenCodeTransportError("child receipt limit", true);
    this.positions.set(position, fingerprint);
    this.ids.set(id, position);
    return false;
  }
}
