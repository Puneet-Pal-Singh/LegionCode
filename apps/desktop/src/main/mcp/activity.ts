import type { McpActivity } from "../../shared/mcp";

type Event = McpActivity["events"][number];
export type OperationName = Event["operation"];

// Process-local only. Never retain arguments, results, URLs or server errors.
export class ActivityLog {
  private readonly entries = new Map<string, Omit<McpActivity, "connected" | "busy">>();

  retain(servers: { name: string }[]) {
    for (const name of this.entries.keys()) {
      if (!servers.some(server => server.name === name)) this.entries.delete(name);
    }
  }

  read(name: string, connected: boolean, busy: boolean): McpActivity {
    return { connected, busy, calls: 0, events: [], ...this.entries.get(name) };
  }

  async record<T>(name: string, operation: OperationName, signal: AbortSignal,
    run: (signal: AbortSignal) => Promise<T>) {
    const entry: Omit<McpActivity, "connected" | "busy"> = this.entries.get(name) ?? { calls: 0, events: [] };
    this.entries.set(name, entry);
    if (operation === "call") entry.calls++;
    let status: Event["status"] = "success";
    try {
      return await run(signal);
    } catch (error) {
      status = signal.aborted || (error instanceof Error && error.name === "AbortError") ? "cancelled" : "failed";
      throw error;
    } finally {
      const at = new Date().toISOString();
      entry.lastUsed = at;
      entry.lastError = status === "failed" ? "MCP operation failed." : undefined;
      entry.events.unshift({ at, operation, status });
      entry.events.splice(20);
    }
  }
}
