import { RUN_EVENT_TYPES, type RunEvent } from "@repo/shared-types";
import type { RuntimeDurableObjectState } from "../types.js";

// RECONSTRUCTABILITY: Run events are an ephemeral DO cache. The canonical
// event history is in Postgres via PostgresRunRepository.appendEvent.
// Deleting this DO storage loses only in-flight runtime coordination state.
// Retain the original array as a read-only prefix for pre-upgrade runs.
// 32K UTF-16 units fit below 128 KiB even with three UTF-8 bytes per unit.
const PAGE_UNITS = 32 * 1024;
type Tail = { pages: number; text: string };

function pagePrefix(runId: string) {
  return `run_event_pages:${encodeURIComponent(runId)}:`;
}

export class RunEventRepository {
  constructor(private readonly ctx: RuntimeDurableObjectState) {}

  // A rejected blockConcurrencyWhile callback resets the entire Durable Object.
  // Release the lock first so the runner can report and settle a failed write.
  private async locked<T>(operation: () => Promise<T>): Promise<T> {
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        return { ok: true, value: await operation() } as const;
      } catch (error) {
        return { ok: false, error } as const;
      }
    });
    if (!result.ok) throw result.error;
    return result.value;
  }

  async append(runId: string, event: RunEvent): Promise<void> {
    await this.locked(() => this.appendLocked(runId, event));
  }

  private async appendLocked(runId: string, event: RunEvent): Promise<void> {
    const prefix = pagePrefix(runId);
    const tail = await this.ctx.storage.get<Tail>(prefix + "tail");
    let pages = tail?.pages ?? 0;
    let text = (tail?.text ?? "") + JSON.stringify(event) + "\n";
    // Only the tail publishes a new length. Interrupted writes leave the
    // previous tail readable and the next append overwrites unpublished pages.
    while (text.length > PAGE_UNITS) {
      const last = text.charCodeAt(PAGE_UNITS - 1);
      const end = last >= 0xd800 && last <= 0xdbff ? PAGE_UNITS - 1 : PAGE_UNITS;
      await this.ctx.storage.put(prefix + pages, text.slice(0, end));
      pages++;
      text = text.slice(end);
    }
    await this.ctx.storage.put(prefix + "tail", { pages, text });
  }

  async appendApprovalResolvedIfMissing(
    runId: string,
    event: Extract<RunEvent, { type: typeof RUN_EVENT_TYPES.APPROVAL_RESOLVED }>,
  ): Promise<boolean> {
    return this.locked(async () => {
      const events = await this.getByRun(runId);
      const alreadyExists = events.some(
        (existingEvent) =>
          existingEvent.type === RUN_EVENT_TYPES.APPROVAL_RESOLVED &&
          existingEvent.payload.requestId === event.payload.requestId,
      );
      if (alreadyExists) {
        return false;
      }
      await this.appendLocked(runId, event);
      return true;
    });
  }

  async getByRun(runId: string): Promise<RunEvent[]> {
    const storage = this.ctx.storage;
    const legacy = await storage.get<RunEvent[]>("run_events:" + runId) ?? [];
    const prefix = pagePrefix(runId);
    const tail = await storage.get<Tail>(prefix + "tail");
    if (!tail) return legacy;
    const events = [...legacy];
    let partial = "";
    for (let i = 0; i <= tail.pages; i++) {
      const page = i === tail.pages ? tail.text : await storage.get<string>(prefix + i);
      if (typeof page !== "string") throw new Error("Missing run event page");
      const lines = (partial + page).split("\n");
      partial = lines.pop()!;
      for (const line of lines) events.push(JSON.parse(line) as RunEvent);
    }
    if (partial) throw new Error("Incomplete run event");
    return events;
  }

  /** Size telemetry for development diagnostics. Never return cached content. */
  async inspectSize(runId: string) {
    const legacy = await this.ctx.storage.get<RunEvent[]>("run_events:" + runId);
    const tail = await this.ctx.storage.get<Tail>(pagePrefix(runId) + "tail");
    return {
      legacyJsonBytes: legacy ? new TextEncoder().encode(JSON.stringify(legacy)).length : 0,
      fullPages: tail?.pages ?? 0,
      tailUnits: tail?.text.length ?? 0,
    };
  }

  async clear(runId: string): Promise<void> {
    await this.locked(async () => {
      const prefix = pagePrefix(runId);
      const storage = this.ctx.storage;
      await storage.delete(["run_events:" + runId, prefix + "tail"]);
      for (;;) {
        const pages = await storage.list({ prefix, limit: 100 });
        if (!pages.size) return;
        await storage.delete([...pages.keys()]);
      }
    });
  }
}
