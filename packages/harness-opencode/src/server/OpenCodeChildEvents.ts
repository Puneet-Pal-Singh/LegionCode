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

function childPosition(sessionID: string, event: OpenCodeEvent): number | undefined {
  if (!("durable" in event) || event.durable?.aggregateID !== sessionID) return;
  const { seq } = event.durable;
  if (!Number.isSafeInteger(seq) || seq < 0)
    throw new OpenCodeTransportError("child sequence", true);
  return seq;
}

type BufferedPosition = {
  event?: OpenCodeEvent;
  bytes: number;
  permissions?: OpenCodeEvent[];
};

// Check the full native frame before any request, tool or terminal side
// effect. Versions and event IDs are evidence, not separate sequence slots.
export class OpenCodeChildEvents {
  private readonly positions = new Map<string, string>();
  private readonly ids = new Map<string, string>();

  duplicate(sessionID: string, event: OpenCodeEvent): boolean {
    const seq = childPosition(sessionID, event);
    if (seq === undefined) return false;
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

  private readonly streams = new Map<string, {
    position: number;
    pending: Map<number, BufferedPosition>;
  }>();
  private positionsWaiting = 0;
  private bytesWaiting = 0;
  private repliesWaiting = 0;
  private permissionsWaiting = 0;

  get pendingPermissions(): number {
    return this.permissionsWaiting;
  }

  order(sessionID: string, event: OpenCodeEvent): OpenCodeEvent[] {
    const ordered = requiresOrder(event);
    const seq = childPosition(sessionID, event);
    if (seq === undefined) {
      // Some permissions are outside the durable session aggregate. Only
      // defer one behind its exact buffered call, never a guessed parent.
      if (event.type === "permission.asked" && event.data.source?.type === "tool") {
        const source = event.data.source;
        for (const entry of this.streams.get(sessionID)?.pending.values() ?? []) {
          const call = entry.event;
          if (call?.type !== "session.tool.called" || call.data.id !== source.id ||
              call.data.assistantMessageID !== source.messageID) continue;
          const bytes = Buffer.byteLength(JSON.stringify(event));
          if (this.permissionsWaiting >= 128 || this.bytesWaiting + bytes > 8_388_608)
            throw new OpenCodeTransportError("child permission buffer limit", true);
          (entry.permissions ??= []).push(event);
          entry.bytes += bytes;
          this.bytesWaiting += bytes;
          this.permissionsWaiting++;
          return [];
        }
      }
      if (ordered && event.type !== "permission.asked")
        throw new OpenCodeTransportError("missing child sequence", true);
      return [event];
    }
    if (event.type === "session.created") {
      if (this.streams.has(sessionID))
        throw new OpenCodeTransportError("child creation changed", true);
      this.streams.set(sessionID, { position: seq, pending: new Map() });
      return [event];
    }
    const stream = this.streams.get(sessionID);
    if (!stream || seq <= stream.position || stream.pending.has(seq))
      throw new OpenCodeTransportError("invalid child sequence", true);

    // Policy, account and request settlements are checked on arrival. Only
    // their positions are needed to close gaps in the child aggregate.
    const ready: OpenCodeEvent[] = ordered ? [] : [event];
    if (seq !== stream.position + 1) {
      const bytes = ordered ? Buffer.byteLength(JSON.stringify(event)) : 0;
      if (this.positionsWaiting >= 4096 || this.bytesWaiting + bytes > 8_388_608 ||
          (event.type === "session.text.ended" && this.repliesWaiting >= 256) ||
          (event.type === "permission.asked" && this.permissionsWaiting >= 128))
        throw new OpenCodeTransportError("child observation buffer limit", true);
      stream.pending.set(seq, { event: ordered ? event : undefined, bytes });
      this.positionsWaiting++;
      this.bytesWaiting += bytes;
      if (event.type === "session.text.ended") this.repliesWaiting++;
      if (event.type === "permission.asked") this.permissionsWaiting++;
      return ready;
    }
    stream.position = seq;
    if (ordered) ready.push(event);
    while (stream.pending.has(stream.position + 1)) {
      stream.position++;
      const entry = this.take(stream.pending, stream.position);
      if (entry.event) ready.push(entry.event);
      if (entry.permissions) ready.push(...entry.permissions);
    }
    return ready;
  }

  private take(pending: Map<number, BufferedPosition>, position: number) {
    const entry = pending.get(position);
    if (!entry) throw new OpenCodeTransportError("missing child observation", true);
    pending.delete(position);
    this.positionsWaiting--;
    this.bytesWaiting -= entry.bytes;
    if (entry.event?.type === "session.text.ended") this.repliesWaiting--;
    if (entry.event?.type === "permission.asked") this.permissionsWaiting--;
    this.permissionsWaiting -= entry.permissions?.length ?? 0;
    return entry;
  }

  // Only a sealed stream can prove that sparse positions have no more
  // predecessors. Never register or resurrect a request during shutdown.
  *drainAfterQuiescence(): Generator<OpenCodeEvent> {
    if (this.permissionsWaiting)
      throw new OpenCodeTransportError("unresolved child permission", true);
    for (const stream of this.streams.values()) {
      for (const seq of [...stream.pending.keys()].sort((a, b) => a - b)) {
        const next = this.take(stream.pending, seq);
        if (next.event) yield next.event;
      }
    }
  }
}

function requiresOrder(event: OpenCodeEvent): boolean {
  switch (event.type) {
    case "session.execution.started":
    case "session.execution.succeeded":
    case "session.execution.failed":
    case "session.execution.interrupted":
    case "session.model.selected":
    case "session.step.started":
    case "session.usage.updated":
    case "session.text.ended":
    case "session.tool.input.started":
    case "session.tool.called":
    case "session.tool.success":
    case "session.tool.failed":
    case "permission.asked":
      return true;
    default:
      return false;
  }
}
