import { useLayoutEffect, useRef, useState } from "react";
import { canResumeConversationTurn, hasSubmissionReceipt, sameConversationScope } from "@legioncode/sdk";
import { turnIdFromRunId, type HostedSession } from "@repo/platform-protocol";
import type { CloudHost } from "./cloudDispatch.js";
import { readWorkerScope, type WorkerScope } from "./cloudWorkerScope.js";
import { captureHostedNativeDraft, type HostedNativeDraft } from "./hostedNativeConversation.js";
import { useHostedNativeConversation } from "./useHostedNativeConversation.js";

interface Props { host: CloudHost; session: HostedSession }
const button = "rounded-full border border-white/15 px-3 py-1 text-xs hover:bg-white/10 disabled:opacity-50";

export function CloudWorkerFollowup({ host, session }: Props) {
  const dispatch = session.dispatch;
  const terminal = session.lastTerminalTurn;
  if (!dispatch || !terminal || !session.threadId || !session.workspaceId || session.archivedAt ||
      session.userId !== host.owner || dispatch.owner !== host.owner ||
      dispatch.source.id !== host.source.id || dispatch.source.kind !== host.source.kind ||
      session.activeRunId || session.waitingForInputTurnId || session.status === "running" ||
      session.status === "waiting_for_approval" || session.lastTerminalTurnId !== terminal.turnId ||
      !session.latestRunId) return null;
  const key = JSON.stringify([host.owner, session.id, session.threadId, dispatch.requestId, terminal.turnId]);
  return <FollowupAction key={key} host={host} session={session} runId={session.latestRunId}
    label={terminal.outcome === "completed" ? "Continue" : "Retry with instructions"} />;
}

function FollowupAction({ host, session, runId, label }: Props & { runId: string; label: string }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className={button} onClick={() => setOpen(true)}>{label}</button>;
  return <Correction host={host} session={session} runId={runId} close={() => setOpen(false)} />;
}

// Open the standard conversation reader only on request. Its authenticated
// history, recovery gates and SDK submission registry also own correction sends.
function Correction({ host, session, runId, close }: Props & { runId: string; close: () => void }) {
  const { client, owner } = host;
  const chat = useHostedNativeConversation({
    client, session, runId, enabled: true,
    binding: { accountId: owner, generation: 0, target: "cloud" },
  });
  const [text, setText] = useState("");
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [request, setRequest] = useState<{ draft: HostedNativeDraft; previous: WorkerScope }>();
  const busy = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setSending(false);
    return () => controller.abort();
  }, [client, owner]);
  const projection = chat.activeProjection;
  const initial = chat.scope && chat.scope.turnId === session.lastTerminalTurnId &&
    projection?.turnId === chat.scope.turnId && projection.terminal &&
    projection.runtimeAttempt?.threadId === chat.scope.threadId &&
    projection.runtimeAttempt.runAttemptId === chat.scope.runAttemptId;
  const confirmed = accepted || Boolean(request && chat.scope &&
    hasSubmissionReceipt(chat.canonicalMessages, request.draft.id, chat.scope));
  const context = chat.workspaceContext;
  const validTarget = context?.workspaceStatus === "active" && context.workspaceId === session.workspaceId &&
    context.threadId === session.threadId && context.repository?.providerRepoId === session.dispatch?.destination.repositoryId &&
    (context.runBranch ?? context.selectedBranch) === session.dispatch?.destination.branch;
  const ready = validTarget && chat.historyReady && !chat.loading && !chat.recoveryRequired &&
    !chat.isStopping && !chat.isSubmitting && !confirmed &&
    (request && chat.pendingDraft ? chat.pendingDraft.id === request.draft.id : initial && chat.canSubmit && !!text.trim());

  async function send() {
    const signal = lifetime.current?.signal;
    if (!ready || !signal || signal.aborted || busy.current || !session.dispatch) return;
    busy.current = true;
    setSending(true);
    setNotice("");
    try {
      let draft = request?.draft;
      if (!draft) {
        const { providerId, modelId } = await client.resolveProviderPreferences(runId, { sessionId: session.id });
        if (signal.aborted) return;
        const prompt = [
          text.trim(), "",
          "Continue only this worker’s assigned scope and private branch. Check the saved revision before editing.",
          "Do not push, publish, merge, deploy or delegate. Report the revision, changes, checks and blockers.",
        ].join("\n");
        draft = captureHostedNativeDraft({ id: crypto.randomUUID(), prompt,
          configuration: { providerId, modelId, mode: "build", productMode: session.dispatch.permission } });
      }
      const current = await readWorkerScope(client, session, signal);
      if (request && current && sameConversationScope(current, chat.scope) &&
          current.turnId === turnIdFromRunId(current.runId, request.draft.id)) {
        setAccepted(true);
        return;
      }
      if (!current || current.turnId !== session.lastTerminalTurnId ||
          !sameConversationScope(current, request?.previous ?? chat.scope)) {
        setNotice("This worker has a newer turn. Review it in the worker chat.");
        return;
      }
      const attempt = request ?? { draft, previous: current };
      // An ambiguous delivery may only retry the frozen ID, text and model.
      const result = await chat.submit(attempt.draft);
      if (signal.aborted) return;
      if (result.status === "accepted" || (result.status === "cancelled" && result.admission === "accepted")) {
        setAccepted(true);
      } else if (result.status === "unconfirmed" || (result.status === "cancelled" && result.admission === "unconfirmed")) {
        setRequest(attempt);
        setNotice("Delivery unconfirmed. Check the worker chat or retry this same request.");
      } else setNotice("The worker changed. Check its saved status before sending.");
    } catch {
      if (!signal.aborted) setNotice("Could not verify the worker or model. Check the worker chat before retrying.");
    } finally {
      busy.current = false;
      if (!signal.aborted) {
        setSending(false);
        void host.refresh(session.id).catch(() => undefined);
      }
    }
  }

  if (confirmed) return <p role="status">Follow-up accepted in this worker’s chat.</p>;
  const unavailable = chat.historyError || chat.scopeRecoveryError || chat.continuationError ||
    (!chat.loading && chat.historyReady && (!validTarget || (!request && projection?.terminal && !initial)));
  return <div className="mt-2 space-y-2 text-xs text-zinc-300">
    <p>Send a new turn to this worker. Its earlier attempts stay in the chat.</p>
    {canResumeConversationTurn(projection, chat.scope) && <p>
      To continue the interrupted attempt from its saved state, choose Resume in the worker chat.
    </p>}
    <textarea aria-label="Instructions for this Cloud worker" rows={3} value={text}
      placeholder="Describe the correction and any failing revision"
      className="w-full rounded-lg border border-white/15 bg-black/30 p-2 text-zinc-100"
      readOnly={sending || !!request} onChange={event => setText(event.currentTarget.value)}
      onKeyDown={event => event.stopPropagation()} />
    {sending ? <p role="status">Confirming submission…</p> : notice || unavailable || chat.deliveryError ?
      <p role="alert" className="text-amber-200">{notice || "Review the worker’s saved status and destination before sending."}</p> : null}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={sending || !ready}
        onClick={() => void send()}>{request ? "Retry same request" : "Send follow-up"}</button>
      <button type="button" className={button} disabled={sending} onClick={close}>{request ? "Dismiss" : "Cancel"}</button>
    </div>
  </div>;
}
