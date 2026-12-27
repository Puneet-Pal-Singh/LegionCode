import { z } from "zod";
import { ConversationScopeHttpError, type AppServerClient, type ConversationScope } from "@legioncode/sdk";
import {
  HarnessTeamScopeSchema, HarnessTeamCommandSchema, runIdFromTurnId, type HarnessTeamScope,
} from "@repo/platform-protocol";
import { scheduledReview } from "./reviewSource.js";
import type { TeamRequest } from "./TeamSession.js";

const ownerSchema = HarnessTeamScopeSchema.extend({ userId: z.string().min(1).refine(id => id.trim() === id) });
type Owner = z.infer<typeof ownerSchema>;
const recordSchema = z.object({ owner: ownerSchema, command: HarnessTeamCommandSchema }).strict();
export type PendingReview = { owner: Owner; command: TeamRequest };

async function authenticatedOwner(client: AppServerClient, scope: HarnessTeamScope): Promise<Owner> {
  const [host, sessions] = await Promise.all([client.initialize(), client.listSessions()]);
  const matches = sessions.filter(row => row.id === scope.sessionId && row.workspaceId === scope.workspaceId && !row.archivedAt);
  if (host.environment !== "hosted" || host.environmentId !== scope.environmentId || matches.length !== 1)
    throw new Error("Review owner unavailable.");
  return ownerSchema.parse({ ...scope, userId: matches[0]?.userId });
}

function key(owner: Owner) {
  return [owner.environmentId, owner.workspaceId, owner.sessionId, owner.userId];
}

// One unacknowledged review per conversation. add() excludes racing tabs,
// and deletion compares the original request inside the same transaction.
type Operation = { action: "read"; client: AppServerClient; scope: HarnessTeamScope }
  | { action: "save" | "remove"; review: PendingReview };

async function access(op: Operation) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("legioncode-pending-reviews", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("requests");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    // Avoid a session-list round trip on every ordinary chat open. Only
    // count candidate keys here. Read contents after verifying ownership.
    if (op.action === "read") {
      const { environmentId, workspaceId, sessionId } = op.scope;
      const prefix = [environmentId, workspaceId, sessionId];
      const count = await new Promise<number>((resolve, reject) => {
        const query = db.transaction("requests").objectStore("requests")
          .count(IDBKeyRange.bound(prefix, [...prefix, []]));
        query.onsuccess = () => resolve(query.result);
        query.onerror = () => reject(query.error);
      });
      if (!count) return;
    }
    const owner = op.action === "read" ? await authenticatedOwner(op.client, op.scope) : op.review.owner;
    return await new Promise<PendingReview | undefined>((resolve, reject) => {
      const tx = db.transaction("requests", op.action === "read" ? "readonly" : "readwrite", { durability: "strict" });
      const store = tx.objectStore("requests");
      const id = key(owner);
      let result: PendingReview | undefined;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(new Error("Review storage failed."));
      if (op.action === "save") {
        store.add(op.review, id);
        return;
      }
      const read = store.get(id);
      read.onsuccess = () => {
        if (read.result === undefined) return;
        const parsed = recordSchema.safeParse(read.result);
        if (!parsed.success || JSON.stringify(key(parsed.data.owner)) !== JSON.stringify(id) ||
            parsed.data.command.type !== "start" || !parsed.data.command.sourceAttempt || !parsed.data.command.sourceTurnId) {
          tx.abort();
          return;
        }
        result = { owner, command: parsed.data.command };
        if (op.action === "remove" && JSON.stringify(result.command) === JSON.stringify(op.review.command)) store.delete(id);
      };
    });
  } finally {
    db.close();
  }
}

export async function saveReview(client: AppServerClient, scope: HarnessTeamScope, request: TeamRequest, turn: ConversationScope) {
  const command = scheduledReview(request, turn);
  if (!command || turn.workspaceId !== scope.workspaceId || turn.sessionId !== scope.sessionId ||
      runIdFromTurnId(turn.turnId) !== turn.runId) throw new Error("Review reservation changed.");
  const review = { owner: await authenticatedOwner(client, scope), command };
  await access({ action: "save", review });
  return review;
}

export function removeReview(review: PendingReview) {
  return access({ action: "remove", review });
}

export function readReview(client: AppServerClient, scope: HarnessTeamScope) {
  return access({ action: "read", client, scope });
}

// A reservation alone is insufficient. Brain returns this scope only for
// an admitted turn, and a later attempt may have reused the same run ID.
export async function confirmedReview(client: AppServerClient, review: PendingReview, signal?: AbortSignal) {
  const { owner, command } = review;
  if (!command.sourceTurnId || !command.sourceAttempt) return false;
  const runId = runIdFromTurnId(command.sourceTurnId);
  const turn = await client.getTurnScope({ sessionId: owner.sessionId, runId }, signal).catch(error => {
    if (error instanceof ConversationScopeHttpError && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED") return null;
    throw error;
  });
  return !!turn && turn.workspaceId === owner.workspaceId && turn.turnId === command.sourceTurnId &&
    turn.threadId === command.sourceAttempt.threadId && turn.runAttemptId === command.sourceAttempt.runAttemptId;
}
