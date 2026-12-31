import { PairedDraft, type DraftReview } from "./PairedDraft.js";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import type { ItemId, UserInputRequest } from "@repo/platform-protocol";
import type { CloudHost, LocalPeer } from "./cloudDispatch.js";
import { startChildChats } from "./startChildChats.js";
import { exchangeChat } from "./chatExchange.js";

// Persist the request and its receipt in the initiating turn. Replay of a
// settled item never mounts a sender. A reconnect reuses the same message ID.
export function ChatExchangeRequest(props: {
  host: CloudHost | null; peer?: LocalPeer;
  client: Pick<AppServerClient, "submitUserInputResponse">;
  projection: LifecycleProjection; requestId: string; itemId: ItemId;
  exchange: NonNullable<UserInputRequest["chatExchange"]>;
  canRespond: () => boolean;
}) {
  const latest = useRef(props);
  latest.current = props;
  const [review, setReview] = useState<DraftReview>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const { projection, requestId, itemId, exchange } = props;
  const { turnId, runtimeAttempt } = projection;
  const identity = JSON.stringify([turnId, runtimeAttempt?.runAttemptId, requestId, itemId]);
  const waitHost = exchange.launchedPair ? props.host : null;
  const ticket = exchange.launchedPair ? props.peer?.children?.ticket : undefined;
  const waitClient = waitHost?.client;
  const waitOwner = waitHost?.owner;
  const waitWorkspace = waitHost?.workspaceId;
  const waitScope = useMemo(() => ({ identity, ticket, waitClient, waitOwner, waitWorkspace }),
    [identity, ticket, waitClient, waitOwner, waitWorkspace]);
  const reply = useRef<{ scope: typeof waitScope; value: string } | undefined>(undefined);
  const ready = props.canRespond();
  useEffect(() => {
    setReview(undefined);
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = latest.current;
    const active = () => !signal.aborted && latest.current.canRespond() &&
      (!exchange.launchedPair || latest.current.host?.client === waitClient) &&
      latest.current.host?.owner === current.host?.owner && latest.current.host?.source.id === current.host?.source.id &&
      latest.current.peer?.sourceId === current.peer?.sourceId &&
      latest.current.host?.workspaceId === current.host?.workspaceId &&
      latest.current.peer?.children?.ticket === current.peer?.children?.ticket;
    async function run() {
      if (!active()) return;
      await Promise.resolve();
      if (!active()) return;
      const saved = reply.current?.scope === waitScope ? reply.current.value : undefined;
      const value = saved ?? await (exchange.action === "start_child_chats" || exchange.launchedPair
        ? startChildChats(current.host, current.peer, projection, requestId, signal, active, exchange.launchedPair ? "wait_for_chat" : "start_child_chats", setReview)
        : exchangeChat(current.host, current.peer, current.exchange, identity, signal, active,
          JSON.stringify([turnId, runtimeAttempt?.runAttemptId])))
        .catch(() => "Chat operation unconfirmed. Check the destination and permissions. Do not resend automatically.");
      if (!active()) return;
      reply.current = { scope: waitScope, value };
      const event = await current.client.submitUserInputResponse({
        turnId, requestId, respondedBy: null, response: { answers: { chatExchange: { answers: [value] } } },
      });
      if (event.type !== "user_input.responded" || event.turnId !== turnId ||
          event.requestId !== requestId || event.itemId !== itemId ||
          (runtimeAttempt && (event.threadId !== runtimeAttempt.threadId || event.runAttemptId !== runtimeAttempt.runAttemptId)))
        throw new Error("Unconfirmed chat reply");
    }
    void run().catch(() => { if (active()) setError(true); });
    return () => controller.abort();
  }, [identity, waitScope, waitClient, ready, retry, turnId, requestId, itemId, runtimeAttempt?.threadId, runtimeAttempt?.runAttemptId]);
  if (ready && review) return <PairedDraft review={review} />;
  const label = { start_child_chats: "Starting", read_chat: "Reading", wait_for_chat: "Waiting for", send_message_to_chat: "Messaging" }[exchange.action];
  return <div className="px-3 py-1 text-sm text-zinc-400" role="status">
    {error ? <button type="button" onClick={() => { setError(false); setRetry(n => n + 1); }}>Retry returning the saved result</button>
      : label + " " + exchange.target + "…"}
  </div>;
}
