import { PairedDraft, type DraftReview } from "./PairedDraft.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import {
  publicUserInputResponse, UserInputResponseSchema, type ItemId, type PrivateChatResult, type UserInputRequest,
} from "@repo/platform-protocol";
import type { CloudHost, LocalPeer } from "./cloudDispatch.js";
import { startChildChats } from "./startChildChats.js";
import { exchangeChat } from "./chatExchange.js";
import { deliverChatAnswer, pinDestination, recoverChatWrite, sharedAnswer } from "./chatExchangeRecovery.js";

export function ChatExchangeRequest(props: {
  host: CloudHost | null; peer?: LocalPeer;
  client: Pick<AppServerClient, "submitUserInputResponse" | "claimChat">;
  projection: LifecycleProjection; requestId: string; itemId: ItemId;
  form: UserInputRequest;
  exchange: NonNullable<UserInputRequest["chatExchange"]>;
  canRespond: () => boolean;
  onStop?: () => void | Promise<void>;
}) {
  const { projection, requestId, itemId, exchange, host, peer, client } = props;
  const { turnId, runtimeAttempt } = projection;
  const identity = JSON.stringify([turnId, runtimeAttempt?.runAttemptId, requestId, itemId]);
  const { action, target, launchedPair, privateRef } = exchange;
  const ticket = launchedPair || action === "start_child_chats" ? peer?.children?.ticket : undefined;
  const launchAllowed = !!ticket && !peer?.children?.observeOnly;
  const scope = useMemo(() => ({
    identity, threadId: runtimeAttempt?.threadId, action, target, privateRef, launchedPair, ticket, launchAllowed,
    client, hostedClient: host?.client, owner: host?.owner, workspace: host?.workspaceId,
    source: host?.source.id, kind: host?.source.kind, local: peer?.sourceId, lifecycle: peer?.lifecycle,
  }), [identity, runtimeAttempt?.threadId, action, target, privateRef, launchedPair, ticket, launchAllowed, client,
    host?.client, host?.owner, host?.workspaceId, host?.source.id, host?.source.kind, peer?.sourceId, peer?.lifecycle]);
  const latest = useRef({ scope, props });
  useLayoutEffect(() => { latest.current = { scope, props }; });
  const read = useRef<{ scope: typeof scope; value: string } | undefined>(undefined);
  const [review, setReview] = useState<{ scope: typeof scope; draft: DraftReview }>();
  const [failure, setFailure] = useState<{ scope: typeof scope; retry?: () => void; preflight?: () => void; stopFailed?: boolean }>();
  const ready = !projection.terminal && props.canRespond();
  useLayoutEffect(() => {
    setReview(undefined);
    setFailure(undefined);
    if (!ready) return;
    const controller = new AbortController();
    const current = latest.current.props;
    const { turnId, runtimeAttempt } = current.projection;
    const { client, requestId, itemId, host, peer, exchange, form } = current;
    const { identity, action, launchedPair, privateRef } = scope;
    const attempt = JSON.stringify([turnId, runtimeAttempt?.runAttemptId]);
    let write: ReturnType<typeof recoverChatWrite> | undefined;
    const attached = () => !controller.signal.aborted && latest.current.scope === scope && latest.current.props.canRespond();
    const active = () => attached() && !write?.controller.signal.aborted;

    async function deliver(value: string, claimToken?: PrivateChatResult["claimToken"]) {
      if (!active()) return;
      setFailure(undefined);
      const send = async () => {
        const response = { answers: { chatExchange: { answers: [value] } } };
        const event = await client.submitUserInputResponse({
          turnId, requestId, respondedBy: null, response, ...(claimToken && { claimToken }),
        });
        if (event.type !== "user_input.responded" || event.turnId !== turnId ||
            event.requestId !== requestId || event.itemId !== itemId || !runtimeAttempt ||
            event.threadId !== runtimeAttempt.threadId || event.runAttemptId !== runtimeAttempt.runAttemptId ||
            JSON.stringify(UserInputResponseSchema.parse(event.payload.response)) !==
              JSON.stringify(await publicUserInputResponse(form, response)))
          throw new Error("Unconfirmed chat reply");
      };
      try {
        await (write ? deliverChatAnswer(write, send) : send());
      } catch {
        if (active()) setFailure({ scope, retry: () => void deliver(value, claimToken) });
      }
    }

    async function run() {
      await Promise.resolve();
      if (!active()) return;
      if (!runtimeAttempt) throw new Error("Missing chat attempt");
      if (action === "send_message_to_chat" || action === "start_child_chats") {
        if (!privateRef) throw new Error("Missing private chat reference");
        const entry = recoverChatWrite(client, {
          review: "chat", threadId: runtimeAttempt.threadId, turnId, runAttemptId: runtimeAttempt.runAttemptId,
          requestId, itemId, action, privateRef,
        }, scope);
        write = entry;
        entry.controller.signal.addEventListener("abort", () => {
          if (attached() && entry.controller.signal.reason === "expired") setFailure({ scope });
        }, { once: true, signal: controller.signal });
        const signal = AbortSignal.any([controller.signal, entry.controller.signal]);
        const claim = await entry.claim;
        if (!claim || !active()) return;
        const execute = async (beforeWrite: () => void) => {
          if (action === "start_child_chats") {
            // Only a retained original launch can resume a cancelled preflight
            // with the very same ticket. A fresh observer cannot start a pair.
            const original = entry.authority.launchAllowed && peer?.children?.observeOnly
              ? { ...peer, children: { ...peer.children, observeOnly: false } } : peer;
            return startChildChats(host, original, current.projection, requestId, signal, active,
              "start_child_chats", () => undefined, beforeWrite);
          }
          if (!("message" in claim) || typeof claim.message !== "string") throw new Error("Missing private message");
          let admitted = false;
          const resolved = (id: string) => pinDestination(entry, id);
          const guard = Object.assign(() => active(), {
            cloud: entry.cloud, resolved, admitted: () => { admitted = true; },
          });
          const local: LocalPeer | undefined = peer && { ...peer, async send(id, text, key, cancel) {
            if (entry.cloud.binding) throw new Error("Cloud destination changed");
            resolved(id);
            const receipt = await peer.send(id, text, key, cancel, beforeWrite);
            admitted = true;
            return receipt;
          } };
          const request = { ...exchange, message: claim.message };
          try {
            const result = await exchangeChat(host, local, request, identity, signal, guard, attempt);
            // A busy timeout or failed lookup cannot settle a retained reservation.
            if (entry.cloud.reservation && !admitted) throw new Error("Cloud reservation not reconciled");
            return result;
          } catch (error) {
            if (admitted) return "Message admitted. No verified answer yet. Do not resend. Use wait_for_chat with the same target.";
            throw error;
          }
        };
        const attemptWrite = async () => {
          if (!active()) return;
          const pending = sharedAnswer(entry, active, execute);
          const value = await pending;
          if (!active()) return;
          if (value !== undefined) return deliver(value, claim.claimToken);
          setFailure({ scope, preflight: () => {
            if (!active()) return;
            // A stale retry button can join a newer attempt, never clear it.
            if (entry.answer === pending) delete entry.answer;
            setFailure(undefined);
            void attemptWrite().catch(() => { if (active()) setFailure({ scope }); });
          } });
        };
        return attemptWrite();
      }
      if (read.current?.scope === scope) return deliver(read.current.value);
      const value = await (launchedPair
        ? startChildChats(host, peer, current.projection, requestId, controller.signal, active, "wait_for_chat", draft => {
          if (active()) setReview(draft && { scope, draft });
        })
        : exchangeChat(host, peer, exchange, identity, controller.signal, active, attempt))
        .catch(() => "Chat operation unconfirmed. Check the destination and permissions. Do not resend automatically.");
      if (!active()) return;
      read.current = { scope, value };
      return deliver(value);
    }
    void run().catch(() => { if (attached()) setFailure({ scope }); });
    return () => controller.abort();
  }, [scope, ready]);
  if (ready && review?.scope === scope) return <PairedDraft review={review.draft} />;
  if (ready && failure?.scope === scope) return <div className="px-3 py-1 text-sm text-zinc-400" role="status">
    {failure.retry
      ? <button type="button" onClick={failure.retry}>Retry returning the saved result</button>
      : failure.preflight ? <button type="button" onClick={failure.preflight}>Retry chat preflight</button>
      : "Chat operation unconfirmed. Check the destination before sending again."}
    {failure.stopFailed && " Stop unconfirmed."}
    {props.onStop && <button type="button" className="ml-2" onClick={() => {
      if (!props.canRespond()) return;
      void Promise.resolve().then(props.onStop).catch(() => {
        if (latest.current.scope === scope) setFailure({ ...failure, stopFailed: true });
      });
    }}>Stop</button>}
  </div>;
  const label = { start_child_chats: "Starting", read_chat: "Reading", wait_for_chat: "Waiting for", send_message_to_chat: "Messaging" }[action];
  return <div className="px-3 py-1 text-sm text-zinc-400" role="status">{label + " " + target + "…"}</div>;
}
