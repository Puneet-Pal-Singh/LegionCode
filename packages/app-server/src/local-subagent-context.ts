import type { TurnAdmission } from "@repo/platform-protocol";
import { contextAction } from "./local-context-history.js";
import { safeChildSource } from "./local-subagent-workspace.js";

// An exact first-line instruction on this turn only. Tool arguments, earlier
// messages, project rules and generated reports cannot grant consent.
const consent = "Share prior user messages with local workers.";
const sensitive = /password|passphrase|secret|credential|token|cookie|authorization|bearer|(?:api|private|access)[ _-]?key|:\/\/|[\w+/=-]{24,}|[\p{Cf}]/iu;

function userText({ clientRequestId, userMessage, run, turn }: TurnAdmission) {
  if (/^(?:agent-report-|toolcall_)/u.test(clientRequestId) || run.harnessSelection?.selection != null ||
      userMessage.type !== "user_message" || userMessage.role !== "user" || userMessage.status !== "completed" ||
      userMessage.threadId !== run.threadId || userMessage.runId !== run.id || userMessage.turnId !== turn.id ||
      userMessage.content.harnessSelection || typeof userMessage.content.text !== "string") return;
  return userMessage.content.text;
}

export function localWorkerHistory(history: readonly TurnAdmission[], current: TurnAdmission): string | undefined {
  if (userText(current)?.split(/\r?\n/u, 1)[0] !== consent || contextAction(current)) return;
  const { threadId, workspaceId, userId } = current.run;
  if (history.at(-1) !== current) return;
  const excerpts: string[] = [];
  // Canonical admissions end at current. Never copy provider messages, media,
  // applied inputs, summaries, child results or lifecycle events.
  for (const prior of history.slice(-5, -1).reverse()) {
    if (prior.run.userId !== userId || prior.run.workspaceId !== workspaceId ||
        prior.run.threadId !== threadId || prior.turn.id === current.turn.id || contextAction(prior)) break;
    const text = userText(prior);
    if (!text || sensitive.test(text) || !safeChildSource(text, "")) continue;
    const excerpt = text.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 320);
    if (excerpt) excerpts.unshift(excerpt);
  }
  if (excerpts.length) return JSON.stringify({ untrustedPriorUserExcerpts: excerpts });
}
