import { ThreadIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import type { WorkflowRequest } from "./turn-workflow-projection.js";

const sessionId = z.string().uuid();
const pair = z.tuple([
  z.object({ where: z.literal("Local"), id: ThreadIdSchema.optional(), status: z.string() }),
  z.object({ where: z.literal("Cloud"), id: sessionId.optional(), status: z.string() }),
]);

// Only persisted answers to launch requests can contribute links. Keep the
// original receipt format readable when replaying older conversations.
export function startedChats(request?: WorkflowRequest) {
  if (!request?.form || request.state !== "answered") return [];
  const { chatExchange, cloudAssignments } = request.form;
  if (chatExchange?.action === "start_child_chats") {
    const answer = request.answers.find(a => a.questionId === "chatExchange")?.value;
    const [header, json, extra] = answer?.split("\n") ?? [];
    if (!header || !/^(Child chats admitted|Incomplete launch)\./u.test(header) || !json || extra !== undefined) return [];
    try {
      return pair.parse(JSON.parse(json)).flatMap(row => row.id && row.status === "Admitted"
        ? [{ id: String(row.id), local: row.where === "Local" }] : []);
    } catch { return []; }
  }
  if (!cloudAssignments) return [];
  const answer = request.answers.find(a => a.questionId === "cloudDispatch")?.value;
  const ids = /^Admitted workers ([\da-f-]+(?:, [\da-f-]+)*)(?:\. Unconfirmed requests |$)/iu.exec(answer ?? "")?.[1];
  if (!ids) return [];
  const parsed = z.array(sessionId).max(cloudAssignments.length).safeParse(ids.split(", "));
  return parsed.success ? parsed.data.map(id => ({ id, local: false })) : [];
}
