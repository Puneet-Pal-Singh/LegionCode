import { PairedDraft, type DraftReview } from "./PairedDraft.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import type { ItemId, UserInputRequest } from "@repo/platform-protocol";
import type { CloudHost, LocalPeer } from "./cloudDispatch.js";
import { startChildChats } from "./startChildChats.js";
import { exchangeChat } from "./chatExchange.js";
import { recoverChatWrite, retireChatWrite, unconfirmed } from "./chatExchangeRecovery.js";

export function ChatExchangeRequest(props: {
  host: CloudHost | null; peer?: LocalPeer;
  client: Pick<AppServerClient, "submitUserInputResponse">;
  projection: LifecycleProjection; requestId: string; itemId: ItemId;
  exchange: NonNullable<UserInputRequest["chatExchange"]>;
  canRespond: () => boolean;
}) {
  const { projection, requestId, itemId, exchange, host, peer, client } = props;
  const { turnId, runtimeAttempt } = projection;
  const identity = JSON.stringify([turnId, runtimeAttempt?.runAttemptId, requestId, itemId]);
  const { action, target, message, launchedPair } = exchange;
  const ticket = launchedPair || action === "start_child_chats" ? peer?.children?.ticket : undefined;
  const scope = useMemo(() => ({
    identity, threadId: runtimeAttempt?.threadId, action, target, message, launchedPair, ticket,
    client, hostedClient: host?.client, owner: host?.owner, workspace: host?.workspaceId,
    source: host?.source.id, kind: host?.source.kind, local: peer?.sourceId, lifecycle: peer?.lifecycle,
  }), [identity, runtimeAttempt?.threadId, action, target, message, launchedPair, ticket, client,
    host?.client, host?.owner, host?.workspaceId, host?.source.id, host?.source.kind, peer?.sourceId, peer?.lifecycle]);
  const latest = useRef({ scope, props });
  useLayoutEffect(() => { latest.current = { scope, props }; });
  const reply = useRef<{ scope: typeof scope; value: string } | undefined>(undefined);
  const [review, setReview] = useState<{ scope: typeof scope; draft: DraftReview }>();
  const [failure, setFailure] = useState<{ scope: typeof scope; retry: () => void }>();
  const ready = !projection.terminal && props.canRespond();
  useLayoutEffect(() => {
    setReview(undefined);
    setFailure(undefined);
    if (projection.terminal) {
      retireChatWrite(scope.identity);
      reply.current = undefined;
      return;
    }
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = latest.current.props;
    const { turnId, runtimeAttempt } = current.projection;
    const { client, requestId, itemId } = current;
    const { identity, action, launchedPair } = scope;
    const active = () => !signal.aborted && latest.current.scope === scope && latest.current.props.canRespond();
    const item = current.projection.items.find(row => row.itemId === itemId);
    const write = action === "send_message_to_chat" || action === "start_child_chats"
      ? recoverChatWrite(scope, Date.parse(item?.request?.requestedAt ?? item?.startedAt ?? "") || 0, active)
      : undefined;

    async function deliver(value: string) {
      if (!active()) return;
      setFailure(undefined);
      try {
        const event = await client.submitUserInputResponse({
          turnId, requestId, respondedBy: null, response: { answers: { chatExchange: { answers: [value] } } },
        });
        if (event.type !== "user_input.responded" || event.turnId !== turnId ||
            event.requestId !== requestId || event.itemId !== itemId ||
            (runtimeAttempt && (event.threadId !== runtimeAttempt.threadId || event.runAttemptId !== runtimeAttempt.runAttemptId)))
          throw new Error("Unconfirmed chat reply");
        write?.settled();
      } catch {
        if (active()) setFailure({ scope, retry: () => void deliver(value) });
      }
    }

    async function run() {
      await Promise.resolve();
      if (!active()) return;
      if (reply.current?.scope === scope) return deliver(reply.current.value);
      const peer = write ? write.trackPeer(current.peer) : current.peer;
      async function execute() {
        if (action === "start_child_chats" || launchedPair) {
          if (write && !write.observeOnly) write.beforeWrite();
          return startChildChats(current.host, peer, current.projection, requestId, signal, active,
            launchedPair ? "wait_for_chat" : "start_child_chats", draft => {
              if (active()) setReview(draft && { scope, draft });
            });
        }
        return exchangeChat(current.host, peer, current.exchange, identity, signal, write?.active ?? active,
          JSON.stringify([turnId, runtimeAttempt?.runAttemptId]));
      }
      const value = write?.saved ?? await execute().catch(() => unconfirmed);
      if (!active()) return;
      if (write && write.saved === undefined) write.save(value);
      reply.current = { scope, value };
      return deliver(value);
    }
    void run();
    return () => controller.abort();
  }, [scope, ready, projection.terminal]);
  if (ready && review?.scope === scope) return <PairedDraft review={review.draft} />;
  const label = { start_child_chats: "Starting", read_chat: "Reading", wait_for_chat: "Waiting for", send_message_to_chat: "Messaging" }[action];
  return <div className="px-3 py-1 text-sm text-zinc-400" role="status">
    {ready && failure?.scope === scope
      ? <button type="button" onClick={failure.retry}>Retry returning the saved result</button>
      : label + " " + target + "…"}
  </div>;
}
