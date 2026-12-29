import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  MAX_TEAM_PAGE_SIZE, type HarnessTeamDetail, type HarnessTeamDetailRequest,
  type HarnessTeamScope, type HarnessTeamSnapshot, type HarnessTeamSnapshotRequest,
} from "@repo/platform-protocol";
import { sha256Hex } from "../../edit-artifacts/EditArtifactStorageBackend";
import { executionReceipt, visibleParentTasks, type Entry, type TeamStore } from "./TeamStore";

async function detail(entry: Entry, identity: string) {
  const run = executionReceipt(entry);
  return { run, revision: await sha256Hex(JSON.stringify([identity, run])) };
}

async function summarize(entries: Entry[], identity: string) {
  const runs = await Promise.all(entries.map(async entry => {
    const { run, revision } = await detail(entry, identity);
    return {
      id: run.id, createdAt: run.createdAt, sourceStatus: run.sourceStatus, revision,
      execution: "execution" in run ? run.execution : undefined,
      children: run.children.map(({ id, role, state }) => ({ id, role, state })),
    };
  }));
  const revision = await sha256Hex(JSON.stringify([identity, runs.map(run => run.revision)]));
  return { revision, runs };
}

// Keep only the public status projection. Always authorize and revalidate
// against storage, even when fetching the next page in the same isolate.
type Summary = Awaited<ReturnType<typeof summarize>>;
const recent = new Map<string, { etag: string; expires: number; summary: Summary }>();

export function teamViews(
  authorize: (scope: HarnessTeamScope) => Promise<TeamStore>, userId: string, threadId?: string,
) {
  const visible = (entries: Entry[]) => threadId === undefined ? entries : visibleParentTasks(entries, threadId);
  const identityFor = (scope: HarnessTeamScope) => sha256Hex(JSON.stringify([
    userId, scope.workspaceId, scope.environmentId, scope.sessionId, threadId,
  ]));

  async function status(scope: HarnessTeamScope) {
    const store = await authorize(scope);
    const identity = await identityFor(scope);
    const previous = recent.get(identity);
    const current = await store.readSnapshot(previous);
    if (!current) {
      if (!previous) throw new Error("Missing team snapshot");
      return previous.summary;
    }
    const { entries, etag, expires } = current;
    const summary = await summarize(visible(entries), identity);
    if (etag) {
      recent.delete(identity);
      if (recent.size >= 64) recent.delete(recent.keys().next().value!);
      recent.set(identity, { etag, expires, summary });
    }
    return summary;
  }

  async function snapshot({ view, cursor, limit = MAX_TEAM_PAGE_SIZE, ...scope }: HarnessTeamSnapshotRequest):
    Promise<HarnessTeamSnapshot> {
    const { revision, runs } = await status(scope);
    const reset = !!cursor && (cursor.revision !== revision || cursor.offset >= runs.length);
    const offset = reset ? 0 : cursor?.offset ?? 0;
    const end = offset + limit;
    return {
      ...scope, view, revision, reset, runs: runs.slice(offset, end),
      nextCursor: end < runs.length ? { revision, offset: end } : undefined,
    };
  }

  async function selected({ view, runIds, ...scope }: HarnessTeamDetailRequest): Promise<HarnessTeamDetail> {
    const store = await authorize(scope);
    const entries = visible(await store.update());
    const identity = await identityFor(scope);
    const runs = await Promise.all(runIds.map(id => {
      const entry = entries.find(item => item.run.id === id);
      if (!entry) throw new AppServerOperationError(404, "not_found", "Team run unavailable.");
      return detail(entry, identity);
    }));
    return { ...scope, view, runs };
  }
  return { snapshot, detail: selected };
}
