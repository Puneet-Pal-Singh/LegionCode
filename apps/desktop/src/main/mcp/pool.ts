import type { Server } from "../../shared/mcp";
import { openServer, type Authorize, type Operation } from "./connection";

type Connection = Awaited<ReturnType<typeof openServer>>;
type Session = { connection: Connection; owner: string; idle?: ReturnType<typeof setTimeout> };

// ServerStore serializes operations per revision. A different workspace,
// provider or manual preview replaces the previous session before use.
export class McpPool {
  private readonly sessions = new Map<string, Session>();

  connected(revision: string) {
    const session = this.sessions.get(revision);
    return !!session && !session.connection.signal.aborted;
  }

  private async drop(revision: string) {
    const session = this.sessions.get(revision);
    if (!session) return;
    this.sessions.delete(revision);
    clearTimeout(session.idle);
    await session.connection.close();
  }

  retain(revisions: Set<string>) {
    for (const revision of this.sessions.keys()) {
      if (!revisions.has(revision)) void this.drop(revision);
    }
  }

  async run<T>(server: Server, owner: string, parent: AbortSignal, authorize: Authorize, run: Operation<T>) {
    const { revision, config } = server;
    const budget = (config.startupTimeoutMs ?? 8000) + (config.toolTimeoutMs ?? 20000) + (config.catalogTimeoutMs ?? 8000) + 10000;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(budget)]);
    signal.throwIfAborted();
    let session = this.sessions.get(revision);
    if (session && (session.owner !== owner || session.connection.signal.aborted)) {
      await this.drop(revision);
      session = undefined;
    }
    if (!session) {
      const connection = await openServer(config, signal, authorize);
      session = { connection, owner };
      this.sessions.set(revision, session);
    }
    clearTimeout(session.idle);
    const { connection } = session;
    signal.addEventListener("abort", connection.abort, { once: true });
    try {
      const active = AbortSignal.any([signal, connection.signal]);
      active.throwIfAborted();
      const value = await run(connection.client, active, connection.redact);
      active.throwIfAborted();
      if (owner === "check" || config.pool === false) await this.drop(revision);
      else session.idle = setTimeout(() => void this.drop(revision), 60_000);
      return value;
    } catch (error) {
      // Reconnect lazily on the next request. Never replay an approved call.
      await this.drop(revision);
      throw error;
    } finally {
      signal.removeEventListener("abort", connection.abort);
    }
  }
}
