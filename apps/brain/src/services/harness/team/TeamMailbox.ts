import type { R2Bucket } from "@cloudflare/workers-types";
import { MAX_HARNESS_TEAM_RUNS, type HarnessTeamScope } from "@repo/platform-protocol";
import { z } from "zod";
import { sha256Hex } from "../../edit-artifacts/EditArtifactStorageBackend";
import { active, visibleParentTasks, type TeamStore } from "./TeamStore";

const order = z.number().int().positive().safe();
const mailbox = z.object({
  order,
  receipts: z.array(z.object({
    childId: z.string().uuid(),
    attempt: z.number().int().min(0).max(64),
    order,
  }).strict()).max(MAX_HARNESS_TEAM_RUNS * 6),
}).strict();

// The session admission sequence freezes the inbox for retries of the same
// turn. Keep only the last delivery per server-generated child, never its text.
export async function readTeamNotice(
  bucket: R2Bucket, store: TeamStore, userId: string, scope: HarnessTeamScope, threadId: string, admissionOrder: number,
): Promise<string | undefined> {
  const key = "harness-team-mailbox/v1/" + await sha256Hex(JSON.stringify([
    userId, scope.workspaceId, scope.environmentId, scope.sessionId, threadId,
  ]));
  for (let retry = 0; retry < 4; retry++) {
    const object = await bucket.get(key);
    const previous = object ? mailbox.parse(await object.json()) : undefined;
    if (previous && previous.order > admissionOrder) return;
    const entries = visibleParentTasks(await store.update(), threadId);
    // Even an empty inbox must freeze this admission. Otherwise a retry
    // can consume a result that belongs to the next turn.

    const receipts = new Map(previous?.receipts.map(item => [item.childId, item]));
    const counts = new Map<string, number>();
    for (const { run, attempts, delivery } of entries) {
      // Prompt reviews have their own durable result in the transcript.
      // A second notice could prompt the lead to fetch the same report again.
      if (delivery) continue;
      for (const child of run.children) {
        if (active(child)) continue;
        const attempt = attempts.filter(item => item.childId === child.id).length;
        const seen = receipts.get(child.id);
        if (previous?.order === admissionOrder) {
          // A result that arrived after this admission belongs to the next one.
          if (seen?.order !== admissionOrder || seen.attempt !== attempt) continue;
        } else {
          if (seen && seen.attempt >= attempt) continue;
          receipts.set(child.id, { childId: child.id, attempt, order: admissionOrder });
        }
        const status = child.role + " " + child.state;
        counts.set(status, (counts.get(status) ?? 0) + 1);
      }
    }
    if (previous?.order !== admissionOrder) {
      const next = mailbox.parse({ order: admissionOrder, receipts: [...receipts.values()] });
      if (!await bucket.put(key, JSON.stringify(next), {
        onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
      })) continue;
    }
    if (!counts.size) return;
    const summary = Array.from(counts, ([status, count]) => count + " " + status).join(", ");
    return "Team updates. " + summary + ". Use task_status if available to inspect results.";
  }
  throw new Error("Team mailbox changed concurrently.");
}
