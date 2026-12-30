import {
  AppServerClientError,
  iterateLocalThreadHistory,
  type AppServerClient,
  type LocalThreadHistoryParams,
  type LocalThreadHistoryMessagesWindow,
  type LocalTurnStartParams,
  type ConversationHistoryMessage,
} from "@legioncode/sdk";
import type { EventCursor, Thread, TurnAdmission } from "@repo/platform-protocol";

export const DESKTOP_HISTORY_PAGE_SIZE = 25;

/** Recover an existing receipt or confirm that a retry or review still
 * follows the same terminal turn, including an initially empty thread. */
export async function checkDesktopDelivery(
  client: Pick<AppServerClient, "getThreadHistoryPage">,
  thread: Thread,
  latest: TurnAdmission | null,
  request: LocalTurnStartParams,
  signal: AbortSignal,
): Promise<TurnAdmission | null> {
  signal.throwIfAborted();
  if (request.workspaceId !== thread.workspaceId || request.threadId !== thread.id) {
    throw new Error("The draft belongs to another conversation.");
  }
  const readLatest = () => client.getThreadHistoryPage({
    workspaceId: thread.workspaceId, threadId: thread.id, latest: true, limit: 1, messageLimit: 1,
  }, signal);
  const page = await readLatest();
  signal.throwIfAborted();
  const receipt = page.admissions.at(-1);
  if (receipt) {
    assertDesktopAdmissionScope(receipt, thread);
    if (receipt.clientRequestId === request.clientRequestId) return receipt;
  }
  if (receipt?.turn.id !== latest?.turn.id || receipt?.runAttemptId !== latest?.runAttemptId ||
      (!receipt && page.hasEarlier)) {
    throw new Error("New activity arrived. Check saved history before retrying.");
  }
  return null;
}

export async function retryDesktopDelivery(
  client: Pick<AppServerClient, "getThreadHistoryPage" | "startTurn">,
  thread: Thread,
  latest: TurnAdmission | null,
  request: LocalTurnStartParams,
  signal: AbortSignal,
): Promise<TurnAdmission> {
  const receipt = await checkDesktopDelivery(client, thread, latest, request, signal);
  if (receipt) return receipt;
  signal.throwIfAborted();
  try {
    return await client.startTurn(request);
  } catch (error) {
    if (!(error instanceof AppServerClientError && error.code === "transport" && error.method === "turn/start")) {
      throw error;
    }
    // A slow launch can outlive the transport. Recover only its saved receipt,
    // never repeat the start or accept a different turn in the same chat.
    for (const delay of [250, 1000, 2000]) {
      signal.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, delay));
      signal.throwIfAborted();
      const saved = (await client.getThreadHistoryPage({
        workspaceId: thread.workspaceId, threadId: thread.id, latest: true, limit: 1, messageLimit: 1,
      }, signal)).admissions.at(-1);
      signal.throwIfAborted();
      if (saved) {
        assertDesktopAdmissionScope(saved, thread);
        if (saved.clientRequestId === request.clientRequestId) return saved;
        if (saved.turn.id !== latest?.turn.id) break;
      }
    }
    throw error;
  }
}

export interface DesktopHistoryWindow {
  readonly admissions: TurnAdmission[];
  readonly messages: ConversationHistoryMessage[];
  readonly window: LocalThreadHistoryMessagesWindow | null;
  readonly nextCursor: EventCursor | null;
  readonly hasEarlier: boolean;
}

/** One bounded read for the existing conversation owner. Admission cursors and
 * message-window cursors never substitute for one another. */
export async function readDesktopHistoryWindow(
  client: AppServerClient,
  thread: Thread,
  request: LocalThreadHistoryParams,
  previous: DesktopHistoryWindow | null,
  signal: AbortSignal,
): Promise<DesktopHistoryWindow> {
  const assertCurrent = () => { if (signal.aborted) throw new Error("Saved history read was cancelled"); };
  assertCurrent();
  if (request.workspaceId !== thread.workspaceId || request.threadId !== thread.id) throw new Error("Saved history request scope changed");
  const continuation = request.messagesContinuation;
  if (continuation && (!previous?.window || continuation.throughCursor !== previous.window.throughCursor ||
    JSON.stringify(continuation.turnIds) !== JSON.stringify(previous.window.turnIds))) {
    throw new Error("Saved message navigation no longer belongs to this history snapshot");
  }
  const iterator = iterateLocalThreadHistory(client, request, { signal });
  try {
    const first = await iterator.next();
    if (!first.value) throw new Error("Saved history did not return a page");
    const admissionPage = first.value;
    if (!continuation && admissionPage.nextCursor !== null && admissionPage.nextCursor === request.afterCursor) {
      throw new Error("Saved admission history cursor did not make progress");
    }
    // A full admission envelope may reserve all bytes. Follow its explicit
    // body continuation once, never drain the remainder of the transcript.
    const body = admissionPage.messages.length === 0 && admissionPage.messagesContinuation
      ? (await iterator.next()).value : admissionPage;
    if (!body) throw new Error("Saved history did not return its bounded message window");
    const history = continuation ? [...previous!.admissions] : [...admissionPage.admissions];
    if (history.length > DESKTOP_HISTORY_PAGE_SIZE) throw new Error("Invalid admission page size");
    for (const admission of history) assertDesktopAdmissionScope(admission, thread);
    if (continuation && JSON.stringify(body.messagesWindow?.lastUserByTurn) !== JSON.stringify(previous!.window?.lastUserByTurn)) {
      throw new Error("Saved message snapshot changed during navigation");
    }
    const admissionsById = new Map<string, TurnAdmission>(history.map((admission) => [admission.turn.id, admission]));
    for (const message of body.messages) {
      const identity = message.data?.metadata?.canonicalIdentity;
      if (!identity || typeof identity !== "object" || Array.isArray(identity)) throw new Error("Saved message identity is unavailable");
      const facts = identity as Record<string, unknown>;
      const admission = typeof facts.turnId === "string" ? admissionsById.get(facts.turnId) : undefined;
      if (!admission || facts.runAttemptId !== admission.runAttemptId) throw new Error("Saved message belongs to another attempt");
    }
    if (body.messagesWindow && (body.messagesWindow.turnIds.length !== history.length ||
      body.messagesWindow.turnIds.some((turnId) => !admissionsById.has(turnId)))) throw new Error("Saved message Turn selection changed");
    const latest = history.at(-1);
    assertCurrent();
    // A fresh history page already contains complete, authorized admissions.
    // Only a message-only continuation borrows admissions from a prior read.
    // A latest page starts at the newest admission by construction.
    const [restored, lookahead] = await Promise.all([
      continuation && latest ? client.getTurn(latest.turn.id, signal) : null,
      !continuation && !request.latest && admissionPage.nextCursor ? client.getThreadHistoryPage({
        workspaceId: thread.workspaceId, threadId: thread.id, afterCursor: admissionPage.nextCursor, limit: 1, messageLimit: 1,
      }, signal) : null,
    ]);
    assertCurrent();
    if (continuation && latest) {
      if (!restored) throw new Error("Saved history did not restore the latest turn");
      assertDesktopAdmissionScope(restored, thread);
      if (restored.turn.id !== latest.turn.id || restored.run.id !== latest.run.id || restored.runAttemptId !== latest.runAttemptId) {
        throw new Error("Restored turn identity changed");
      }
      history[history.length - 1] = restored;
    }
    for (const admission of lookahead?.admissions ?? []) assertDesktopAdmissionScope(admission, thread);
    return { admissions: history, messages: body.messages, window: body.messagesWindow ?? null,
      nextCursor: continuation ? previous!.nextCursor : lookahead?.admissions.length ? admissionPage.nextCursor : null,
      hasEarlier: continuation ? previous!.hasEarlier : request.latest === true && admissionPage.hasEarlier === true };
  } finally {
    await iterator.return();
  }
}

export function assertDesktopAdmissionScope(admission: TurnAdmission, thread: Thread): void {
  if (admission.run.userId !== thread.userId || admission.run.workspaceId !== thread.workspaceId || admission.run.threadId !== thread.id ||
    admission.turn.threadId !== thread.id || admission.turn.runId !== admission.run.id) {
    throw new Error("Local admission does not belong to the selected thread");
  }
}

export function stopLocalAdmission(client: AppServerClient, latest: TurnAdmission): Promise<void> {
  return client.interruptLocalTurn({
    workspaceId: latest.run.workspaceId, threadId: latest.turn.threadId,
    runId: latest.run.id, turnId: latest.turn.id, runAttemptId: latest.runAttemptId,
    reason: "User stopped the local turn.",
  }).then((receipt) => {
    const terminal = receipt.terminalEvent;
    if (receipt.runId !== latest.run.id || (terminal && (
      terminal.threadId !== latest.turn.threadId || terminal.turnId !== latest.turn.id || terminal.runAttemptId !== latest.runAttemptId
    ))) throw new Error("Stop receipt belongs to another attempt");
    if (!receipt.accepted && receipt.status !== "settled") {
      throw new Error("The active runtime did not accept Stop");
    }
  });
}
