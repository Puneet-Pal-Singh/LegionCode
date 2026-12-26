// RECONSTRUCTABILITY: Run state in DO storage is the live runtime source of
// truth during active execution. Completed run records are persisted to
// Postgres via PostgresRunRepository. If DO storage is lost, active runs
// will fail (expected), but completed runs can be reloaded from Postgres.
// Session-run index can be rebuilt from Postgres RunRecord rows.

import { PAGE_UNITS, pageEnd, withStorageLock } from "../state/BoundedStorage.js";
import { Run } from "./Run.js";
import type {
  RunStatus,
  RuntimeDurableObjectState,
  SerializedRun,
} from "../types.js";

type StoredRun = SerializedRun | { id: string; status: RunStatus; slot: number; pages: number };

function recordPage(id: string, slot: number, index: number) {
  return `run_record_pages:${encodeURIComponent(id)}:${slot}:${index}`;
}

export interface IRunRepository {
  create(run: Run): Promise<void>;
  getById(runId: string): Promise<Run | null>;
  getBySession(sessionId: string): Promise<Run[]>;
  update(run: Run): Promise<void>;
  updateUnlessStatus(run: Run, blockedStatuses: RunStatus[]): Promise<boolean>;
  listActiveRuns(): Promise<Run[]>;
}

export class RunRepository implements IRunRepository {
  private readonly RUN_KEY_PREFIX = "run:";
  private readonly SESSION_RUNS_KEY_PREFIX = "session_runs:";

  constructor(private ctx: RuntimeDurableObjectState) {}

  private getRunKey(runId: string): string {
    return `${this.RUN_KEY_PREFIX}${runId}`;
  }

  private getSessionRunsKey(sessionId: string): string {
    return `${this.SESSION_RUNS_KEY_PREFIX}${sessionId}`;
  }

  // Tool output can make the final run record larger than a single KV value.
  // Fill the inactive slot before publishing its head. On interruption, readers
  // keep using the previous slot. Writes and reconstruction share the same lock.
  private async save(run: Run, previous: StoredRun | undefined) {
    const data = run.toJSON();
    const key = this.getRunKey(run.id);
    let text = JSON.stringify(data);
    if (text.length <= PAGE_UNITS) {
      await this.ctx.storage.put(key, data);
    } else {
      const slot = previous && "pages" in previous && previous.slot === 1 ? 0 : 1;
      let pages = 0;
      while (text.length) {
        const end = pageEnd(text);
        await this.ctx.storage.put(recordPage(run.id, slot, pages++), text.slice(0, end));
        text = text.slice(end);
      }
      await this.ctx.storage.put<StoredRun>(key, { id: run.id, status: run.status, slot, pages });
    }
    if (previous && "pages" in previous) {
      for (let start = 0; start < previous.pages; start += 100) {
        await this.ctx.storage.delete(Array.from({ length: Math.min(previous.pages - start, 100) },
          (_, i) => recordPage(run.id, previous.slot, start + i)));
      }
    }
  }

  private async restore(data: StoredRun): Promise<Run> {
    if (!("pages" in data)) return Run.fromJSON(data);
    const parts: string[] = [];
    for (let index = 0; index < data.pages; index++) {
      const part = await this.ctx.storage.get<string>(recordPage(data.id, data.slot, index));
      if (typeof part !== "string") throw new Error("Missing run record page");
      parts.push(part);
    }
    const run = Run.fromJSON(JSON.parse(parts.join("")));
    if (run.id !== data.id || run.status !== data.status) throw new Error("Run record mismatch");
    return run;
  }

  async inspectRecord(runId: string) {
    const data = await this.ctx.storage.get<StoredRun>(this.getRunKey(runId));
    return { recordPages: data && "pages" in data ? data.pages : 0, recordStatus: data?.status };
  }

  async create(run: Run): Promise<void> {
    const runKey = this.getRunKey(run.id);
    const sessionRunsKey = this.getSessionRunsKey(run.sessionId);

    await withStorageLock(this.ctx, async () => {
      await this.save(run, await this.ctx.storage.get<StoredRun>(runKey));

      const existingRunIds =
        (await this.ctx.storage.get<string[]>(sessionRunsKey)) ?? [];
      if (!existingRunIds.includes(run.id)) {
        await this.ctx.storage.put(sessionRunsKey, [...existingRunIds, run.id]);
      }
    });

  }

  async getById(runId: string): Promise<Run | null> {
    return withStorageLock(this.ctx, async () => {
      const data = await this.ctx.storage.get<StoredRun>(this.getRunKey(runId));
      return data ? this.restore(data) : null;
    });
  }

  async getBySession(sessionId: string): Promise<Run[]> {
    const runIds =
      (await this.ctx.storage.get<string[]>(
        this.getSessionRunsKey(sessionId),
      )) ?? [];
    const runs: Run[] = [];

    for (const runId of runIds) {
      const run = await this.getById(runId);
      if (run) {
        runs.push(run);
      }
    }

    return runs;
  }

  async update(run: Run): Promise<void> {
    const runKey = this.getRunKey(run.id);

    await withStorageLock(this.ctx, async () => {
      await this.save(run, await this.ctx.storage.get<StoredRun>(runKey));
    });

  }

  async updateUnlessStatus(
    run: Run,
    blockedStatuses: RunStatus[],
  ): Promise<boolean> {
    const runKey = this.getRunKey(run.id);
    let didUpdate = false;

    await withStorageLock(this.ctx, async () => {
      const current = await this.ctx.storage.get<StoredRun>(runKey);
      if (current && blockedStatuses.includes(current.status)) {
        return;
      }
      await this.save(run, current);
      didUpdate = true;
    });

    return didUpdate;
  }

  async listActiveRuns(): Promise<Run[]> {
    return withStorageLock(this.ctx, async () => {
      const allRuns: Run[] = [];
      const listResult = await this.ctx.storage.list<StoredRun>({ prefix: this.RUN_KEY_PREFIX });
      for (const [key, data] of listResult) {
        // Memory and checkpoint keys also use the run: namespace.
        if (key === this.getRunKey(data.id) && ["CREATED", "PLANNING", "RUNNING"].includes(data.status)) {
          allRuns.push(await this.restore(data));
        }
      }
      return allRuns;
    });
  }
}

export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`[run/repo] Run not found: ${runId}`);
    this.name = "RunNotFoundError";
  }
}
