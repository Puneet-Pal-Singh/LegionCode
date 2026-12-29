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

export function teamViews(
  authorize: (scope: HarnessTeamScope) => Promise<TeamStore>, userId: string, threadId?: string,
) {
  async function read(scope: HarnessTeamScope) {
    const store = await authorize(scope);
    const entries = await store.update();
    const identity = JSON.stringify([userId, scope.workspaceId, scope.environmentId, scope.sessionId, threadId]);
    return { identity, entries: threadId === undefined ? entries : visibleParentTasks(entries, threadId) };
  }

  async function snapshot({ view, cursor, limit = MAX_TEAM_PAGE_SIZE, ...scope }: HarnessTeamSnapshotRequest):
    Promise<HarnessTeamSnapshot> {
    const { entries, identity } = await read(scope);
    const { revision, runs } = await summarize(entries, identity);
    const reset = !!cursor && (cursor.revision !== revision || cursor.offset >= runs.length);
    const offset = reset ? 0 : cursor?.offset ?? 0;
    const end = offset + limit;
    return {
      ...scope, view, revision, reset, runs: runs.slice(offset, end),
      nextCursor: end < runs.length ? { revision, offset: end } : undefined,
    };
  }

  async function selected({ view, runIds, ...scope }: HarnessTeamDetailRequest): Promise<HarnessTeamDetail> {
    const { entries, identity } = await read(scope);
    const runs = await Promise.all(runIds.map(id => {
      const entry = entries.find(item => item.run.id === id);
      if (!entry) throw new AppServerOperationError(404, "not_found", "Team run unavailable.");
      return detail(entry, identity);
    }));
    return { ...scope, view, runs };
  }
  return { snapshot, detail: selected };
}
