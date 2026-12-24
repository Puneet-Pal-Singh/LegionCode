import { stripVTControlCharacters } from "node:util";
import {
  projectConversationHistoryMessages, readConversationHistory, redactIntegrationValue,
  type AppServerClient,
} from "@legioncode/sdk";
import { HostedSessionParamsSchema } from "@repo/platform-protocol";
import { CloudCliError } from "./errors.js";

const recentLimit = 12;
const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY|(?:credentials?|(?:private|api)[-_ ]?key|passphrase|access[-_ ]?token|x-amz-signature)["']?\s*[:=]|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+/iu;

function excerpt(value: string, limit: number): string {
  // Check the complete value before truncation. Titles can be prompt previews.
  const plain = stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
  if (sensitive.test(plain) || redactIntegrationValue("", plain) !== plain) return "[Sensitive message withheld]";
  return plain.length > limit ? plain.slice(0, limit - 1) + "…" : plain;
}

async function recentMessages(client: AppServerClient, session: string, signal: AbortSignal) {
  const history = await readConversationHistory(async (cursor, snapshot) => {
    const page = await client.getConversationHistoryPage({
      session, limit: 100, ...(cursor !== null && { cursor }), ...(snapshot !== null && { snapshot }),
    }, signal);
    // Keep the SDK's snapshot and cursor checks, but don't accumulate raw tool
    // output, attachments or metadata while walking a long transcript.
    const visible = projectConversationHistoryMessages(page.messages).flatMap(({ source, parts }) => {
      if (source.role !== "user" && source.role !== "assistant") return [];
      const metadata = source.data?.metadata;
      if (metadata?.private || metadata?.hidden || metadata?.sensitive || metadata?.internal ||
          metadata?.visibility === "private" || metadata?.visibility === "internal") return [];
      const text = parts.filter(part => part.kind === "text" && !part.inspectable)
        .map(part => part.text).join("");
      return text.trim() ? [{ role: source.role, text }] : [];
    });
    const messages = visible.slice(-recentLimit).map(({ role, text }) => ({ role, text: excerpt(text, 1800) }));
    return { messages, snapshot: page.snapshot, nextCursor: page.nextCursor };
  }, { signal });
  return history.messages.slice(-recentLimit);
}

/** CLI thread IDs are hosted session UUIDs. Runtime thread IDs never authorize history reads. */
export async function inspectChats(
  client: AppServerClient,
  owner: string,
  threadId: string | undefined,
  project: string | undefined,
  emit: (event: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<void> {
  if (threadId !== undefined && !HostedSessionParamsSchema.shape.sessionId.safeParse(threadId).success)
    throw new CloudCliError("Invalid Cloud thread ID.");
  if (!owner.trim() || (project !== undefined && !project.trim()))
    throw new CloudCliError("Invalid account or project filter.");
  try {
    signal.throwIfAborted();
    const sessions = (await client.listSessions({ includeActivity: true })).filter(row =>
      row.userId === owner && row.archivedAt === null && (project === undefined || row.repository === project));
    signal.throwIfAborted();
    if (threadId === undefined) {
      for (const session of sessions) {
        signal.throwIfAborted();
        emit({ type: "thread", thread_id: session.id, title: excerpt(session.title, 160),
          repository: session.repository === null ? null : excerpt(session.repository, 240),
          status: session.waitingForInputTurnId ? "waiting_for_input" : session.status, untrusted: true });
      }
      return;
    }
    const matches = sessions.filter(row => row.id === threadId);
    if (matches.length !== 1) throw new CloudCliError("No matching Cloud chat is available for this account.");
    const messages = await recentMessages(client, threadId, signal);
    signal.throwIfAborted();
    for (const { role, text } of messages) {
      signal.throwIfAborted();
      emit({ type: "chat.message", thread_id: threadId, role, text, untrusted: true, label: "Untrusted chat evidence" });
    }
  } catch (error) {
    if (signal.aborted) throw new CloudCliError("Stopped reading Cloud chats.");
    if (error instanceof CloudCliError) throw error;
    throw new CloudCliError("Could not verify Cloud chats. Check your account and connection before retrying.");
  }
}
