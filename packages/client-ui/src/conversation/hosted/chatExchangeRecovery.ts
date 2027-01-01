import { useLayoutEffect } from "react";
import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import type { PrivateChatRequest, PrivateChatResult } from "@repo/platform-protocol";

interface Authority {
  identity: string;
  owner: string | undefined;
  workspace: string | null | undefined;
  source: string | undefined;
  kind: string | undefined;
  local: string | undefined;
  client: object;
  hostedClient: object | undefined;
  lifecycle: object | undefined;
  ticket: object | undefined;
  target: string;
  launchAllowed: boolean;
}

interface Recovery {
  request: PrivateChatRequest;
  authority: Authority;
  claim: Promise<PrivateChatResult>;
  destination?: string;
  answer?: Promise<string | undefined>;
  delivery?: Promise<void>;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
}

// The host owns the single-use claim. This short-lived cache only joins work
// across dock remounts. Losing an entry requires another host authorization.
const pending = new Map<string, Recovery>();

function retire(entry: Recovery, expired = false) {
  const key = entry.authority.identity;
  if (pending.get(key) !== entry) return;
  pending.delete(key);
  clearTimeout(entry.timer);
  entry.controller.abort(expired ? "expired" : "settled");
}

export function useChatExchangeLifecycle(projection: LifecycleProjection | null | undefined) {
  useLayoutEffect(() => {
    if (!projection?.runtimeAttempt) return;
    const { threadId, runAttemptId } = projection.runtimeAttempt;
    for (const entry of pending.values()) {
      const request = entry.request;
      if (request.turnId !== projection.turnId || request.threadId !== threadId ||
          request.runAttemptId !== runAttemptId) continue;
      const question = projection.items.find(row => row.itemId === request.itemId)?.request;
      if (projection.terminal || (question && question.requestId === request.requestId &&
          question.state !== "pending")) retire(entry);
    }
  }, [projection]);
}

function sameRequest(a: PrivateChatRequest, b: PrivateChatRequest | PrivateChatResult) {
  return a.threadId === b.threadId && a.turnId === b.turnId && a.runAttemptId === b.runAttemptId &&
    a.requestId === b.requestId && a.itemId === b.itemId && a.action === b.action &&
    a.privateRef === b.privateRef && (!("review" in b) || b.review === "chat");
}

function sameAuthority(a: Authority, b: Authority) {
  // Web recreates the question transport on navigation. The worker client
  // and local lifecycle client identify the live authorizations.
  return a.hostedClient === b.hostedClient && a.lifecycle === b.lifecycle && (!a.lifecycle || a.client === b.client) &&
    a.owner === b.owner && a.workspace === b.workspace && a.kind === b.kind &&
    a.source === b.source && a.local === b.local && a.ticket === b.ticket && a.target === b.target;
}

export function recoverChatWrite(client: Pick<AppServerClient, "claimChat">,
  request: PrivateChatRequest, authority: Authority): Recovery {
  const previous = pending.get(authority.identity);
  if (previous) {
    if (!sameRequest(request, previous.request) || !sameAuthority(authority, previous.authority))
      throw new Error("Chat authorization changed");
    return previous;
  }
  if ((!authority.lifecycle && (!authority.hostedClient || !authority.owner || !authority.workspace)) ||
      pending.size >= 128)
    throw new Error("Chat authorization unavailable");
  const controller = new AbortController();
  const claim = client.claimChat(request, controller.signal).then(result => {
    if (!sameRequest(request, result) || !result.claimToken ||
        (request.action === "send_message_to_chat" &&
          (!("message" in result) || typeof result.message !== "string" || !result.message.trim())))
      throw new Error("Unconfirmed chat claim");
    return result;
  });
  const entry: Recovery = { request, authority, claim, controller,
    timer: setTimeout(() => retire(entry, true), 5 * 60_000) };
  pending.set(authority.identity, entry);
  return entry;
}

export function pinDestination(entry: Recovery, id: string) {
  if (entry.destination !== undefined && entry.destination !== id) throw new Error("Chat destination changed");
  entry.destination = id;
}

export async function sharedAnswer(entry: Recovery, active: () => boolean,
  execute: (beforeWrite: () => void) => Promise<string>) {
  while (active()) {
    const answer = entry.answer ??= (async () => {
      let started = false;
      try {
        return await execute(() => {
          if (!active()) throw new Error("Chat changed before dispatch");
          started = true;
        });
      } catch (error) {
        // Only a detached preflight may resume with the original host claim.
        if (!started && !active()) return undefined;
        throw error;
      }
    })();
    const value = await answer;
    if (value !== undefined) return value;
    if (entry.answer === answer) delete entry.answer;
  }
}

export function deliverChatAnswer(entry: Recovery, send: () => Promise<void>) {
  if (!entry.delivery) {
    entry.delivery = send().then(() => retire(entry), error => {
      delete entry.delivery;
      throw error;
    });
  }
  return entry.delivery;
}
