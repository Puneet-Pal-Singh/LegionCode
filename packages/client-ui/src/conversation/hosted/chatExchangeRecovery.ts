import type { LocalPeer } from "./cloudDispatch.js";

export const unconfirmed = "Chat operation unconfirmed. Check the destination and permissions. Do not resend automatically.";

interface WriteScope {
  identity: string;
  threadId: string | undefined;
  owner: string | undefined;
  workspace: string | null | undefined;
  source: string | undefined;
  kind: string | undefined;
  local: string | undefined;
  client: object;
  hostedClient: object | undefined;
  lifecycle: object | undefined;
  ticket: object | undefined;
  action: string;
  target: string;
  message: string | undefined;
}

interface Receipt {
  scope: WriteScope;
  admitted: boolean;
  value?: string;
}

// A different account or destination must still hit the same duplicate fence.
// Only the original response client and matching authority may read a receipt.
interface Claim {
  receipts: WeakMap<object, Receipt>;
  retire: () => void;
}
const pending = new Map<string, Claim>();
const limit = 128;
const retention = 10 * 60_000;

// Keep only lifecycle timestamps after confirmation or expiry. A fixed table
// bounds replay protection without keeping IDs or relying on the client clock.
// A collision can conservatively suppress an older request, never rearm one.
const retiredThrough = new Float64Array(16384).fill(-Infinity);
function slot(identity: string) {
  let hash = 0;
  for (let i = 0; i < identity.length; i++) hash = Math.imul(hash, 31) + identity.charCodeAt(i);
  return hash & (retiredThrough.length - 1);
}

function matches(a: WriteScope, b: WriteScope) {
  return a.threadId === b.threadId && a.owner === b.owner && a.workspace === b.workspace &&
    a.source === b.source && a.kind === b.kind && a.local === b.local &&
    a.hostedClient === b.hostedClient && a.lifecycle === b.lifecycle && a.ticket === b.ticket &&
    a.action === b.action && a.target === b.target && a.message === b.message;
}

function retain(identity: string, requestedAt: number, receipt: Receipt) {
  const receipts = new WeakMap<object, Receipt>([[receipt.scope.client, receipt]]);
  function retire() {
    if (pending.get(identity) !== claim) return;
    clearTimeout(timer);
    pending.delete(identity);
    const index = slot(identity);
    retiredThrough[index] = Math.max(retiredThrough[index]!, requestedAt);
  }
  const timer = setTimeout(retire, retention);
  const claim: Claim = { receipts, retire };
  pending.set(identity, claim);
  return claim;
}

export function retireChatWrite(identity: string) {
  pending.get(identity)?.retire();
}

export function recoverChatWrite(scope: WriteScope, requestedAt: number, active: () => boolean) {
  const { identity, client } = scope;
  let claim = pending.get(identity);
  const previous = claim?.receipts.get(client);
  const original = previous && matches(previous.scope, scope) ? previous : undefined;
  const receipt: Receipt = original ?? { scope, admitted: false };
  const available = () => requestedAt > retiredThrough[slot(identity)]! &&
    pending.size < limit && !pending.has(identity);
  const observeOnly = !!original && scope.action === "start_child_chats" && !!scope.ticket;
  function recover() {
    if (original?.value !== undefined) return original.value;
    if (original?.admitted)
      return "Message admitted. No verified answer yet. Do not resend. Use wait_for_chat with the same target.";
    if (observeOnly || (!claim && available())) return undefined;
    return unconfirmed;
  }

  // Lookup and busy waits hold no claim. Check again synchronously at the
  // first possible mutation in case another dock won during resolution.
  function beforeWrite() {
    if (!active() || (claim ? pending.get(identity) !== claim : !available()))
      throw new Error("Chat write no longer available");
    claim ??= retain(identity, requestedAt, receipt);
  }
  function admitted() {
    if (!claim) beforeWrite();
    receipt.admitted = true;
  }
  function trackPeer(peer: LocalPeer | undefined): LocalPeer | undefined {
    if (!peer) return undefined;
    if (observeOnly && peer.children) return { ...peer, children: { ...peer.children, observeOnly: true } };
    return { ...peer, async send(...args) {
      beforeWrite();
      const result = await peer.send(...args);
      admitted();
      return result;
    } };
  }
  return {
    saved: recover(), observeOnly, trackPeer,
    active: Object.assign(() => active(), { beforeWrite, admitted }),
    beforeWrite,
    save(value: string) {
      if (!claim && available()) claim = retain(identity, requestedAt, receipt);
      receipt.value = value;
    },
    settled() { claim?.retire(); },
  };
}
