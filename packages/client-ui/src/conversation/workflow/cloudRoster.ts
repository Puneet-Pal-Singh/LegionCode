import type { useChatDirectory } from "../chat-message/ChatLink.js";
import type { useStartedChats } from "../hosted/StartedChatDirectory.js";
import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { cloudLinkedChat, linkedChatKey, startedChats, type LinkedChat, type LifecycleProjection, type WorkflowRequest } from "@legioncode/sdk";
import type { HostedSession } from "@repo/platform-protocol";
import type { ChatInterfaceEntry } from "../chat-interface/chatEntries.js";
import { cloudChildren, type CloudHost } from "../hosted/cloudDispatch.js";

const empty: ReadonlyMap<string, HostedSession> = new Map();
const Retry = createContext<(() => void) | undefined>(undefined);
export const useRetryCloudRoster = () => useContext(Retry);
const Sessions = createContext(empty);
export const useCloudSessions = () => useContext(Sessions);
export const CloudRoster = { Provider: RosterProvider };

type Roster = {
  client: CloudHost["client"] | undefined;
  admitted: ReadonlyMap<string, HostedSession>;
  checks: ReadonlyMap<string, HostedSession>;
};

const noWorkers: Roster = { client: undefined, admitted: empty, checks: empty };

// One queue per mounted account. Transcript updates can replace every
// session object without starting another read for the same dispatch.
type Proof = { ids: Set<string>; unavailable: Set<string> };
type Check = { controller: AbortController; revision: string; attempts: number; ready: boolean };
const delays = [1000, 4000, 10000];

function proofQueue(client: Roster["client"], publish: (proof: Proof) => void) {
  const checked = new Map<string, Check>();
  const unavailable = new Set<string>();
  const notify = () => publish({ ids: new Set(verified), unavailable: new Set(unavailable) });
  // A newly admitted run can replace an earlier negative lookup. A positive
  // result belongs to the immutable dispatch, independent of later turns.
  const revision = (session: HostedSession) =>
    JSON.stringify([session.activeRunId, session.latestRunId, session.lastTerminalTurnId, session.status]);
  const verified = new Set<string>();
  let candidates = empty;
  let running = 0;

  function drain() {
    if (!client) return;
    for (const [key, session] of candidates) {
      if (running >= 4) break;
      const check = checked.get(key) ?? {
        controller: new AbortController(), revision: revision(session), attempts: 0, ready: true,
      };
      if (!check.ready) continue;
      checked.set(key, check);
      check.ready = false;
      running++;
      const owner = check.controller.signal;
      const signal = AbortSignal.any([owner, AbortSignal.timeout(10_000)]);
      void startedChats.verifyOriginal(client, session, signal).then(valid => {
        if (owner.aborted) return;
        if (valid === true && !signal.aborted) {
          verified.add(key);
          notify();
          return;
        }
        if (valid === false && !signal.aborted) return;
        const delay = delays[check.attempts++];
        if (delay === undefined) {
          unavailable.add(key);
          notify();
          return;
        }
        // Backoff releases the read slot. Re-enter through the same limit.
        const timer = setTimeout(() => {
          owner.removeEventListener("abort", cancel);
          check.ready = true;
          drain();
        }, delay);
        function cancel() { clearTimeout(timer); }
        owner.addEventListener("abort", cancel, { once: true });
      }).finally(() => { running--; drain(); });
    }
  }

  return {
    update(next: Roster["checks"]) {
      candidates = next;
      let removed = false;
      for (const [key, { controller, revision: previous }] of checked) {
        const session = next.get(key);
        if (session && (verified.has(key) || previous === revision(session))) continue;
        controller.abort();
        checked.delete(key);
        if (verified.delete(key) || unavailable.delete(key)) removed = true;
      }
      if (removed) notify();
      drain();
    },
    retry() {
      if (!unavailable.size) return;
      for (const key of unavailable) checked.delete(key);
      unavailable.clear();
      notify();
      drain();
    },
    dispose() {
      candidates = empty;
      for (const { controller } of checked.values()) controller.abort();
      checked.clear();
      verified.clear();
      unavailable.clear();
    },
  };
}

function RosterProvider({ value, children }: { value: Roster; children: ReactNode }) {
  const { client, admitted, checks } = value;
  const [proof, setProof] = useState<Proof & { generation: symbol }>();
  const queue = useMemo(() => {
    const generation = Symbol();
    return { generation, ...proofQueue(client, snapshot => setProof({ generation, ...snapshot })) };
  }, [client]);
  useEffect(() => () => queue.dispose(), [queue]);
  useEffect(() => queue.update(checks), [queue, checks]);
  const sessions = useMemo(() => {
    if (!checks.size || proof?.generation !== queue.generation) return admitted;
    const rows = new Map(admitted);
    for (const [key, session] of checks) if (proof.ids.has(key)) rows.set(session.id, session);
    return rows;
  }, [checks, admitted, queue, proof]);
  const retry = proof?.generation === queue.generation && [...proof.unavailable].some(key => checks.has(key))
    ? queue.retry : undefined;
  return createElement(Retry.Provider, { value: retry }, createElement(Sessions.Provider, { value: sessions }, children));
}

// A related repository is insufficient. The saved dispatch must name this
// exact source. A local source can target a different Cloud project.
function linkedSessions(host: CloudHost | null) {
  if (!host?.workspaceId) return [];
  const source = host.source;
  const parent = host.sessions.find(row => row.id === source.id && !row.archivedAt &&
    row.workspaceId === host.workspaceId && row.userId === host.owner);
  const counts = new Map<string, number>();
  for (const row of host.sessions) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  if (source.kind === "hosted" && (!parent || parent.dispatch || counts.get(source.id) !== 1)) return [];
  return cloudChildren(host).filter(row => row.id !== source.id && counts.get(row.id) === 1 &&
    (source.kind === "local" || (!!parent?.repository && row.repository === parent.repository)));
}

export function launchLinks(request: WorkflowRequest, sessions: ReadonlyMap<string, HostedSession>,
  { host, origin, local }: ReturnType<typeof useChatDirectory>, chats: ReturnType<typeof useStartedChats>) {
  // StartedChatDirectory has already checked the owner, workspace and
  // current parent. Restore navigation only for the exact admitted child.
  let thread: string | null | undefined = host?.source.kind === "hosted" ? origin?.threadId :
    host?.source.id ?? local?.peer.sourceId;
  if (!host && !local && request.form?.chatExchange?.action === "start_child_chats") {
    const child = startedChats(request).find(link => link.local);
    const binding = child && chats.find(row => row.location === "Local" && row.id === child.id)?.linked.binding;
    if (binding?.location === "Local" && binding.id === child?.id) thread = binding.parentThreadId;
  }
  const receipt = startedChats.links(request, sessions, thread);
  const links: { id: string; local: boolean; linked: LinkedChat }[] = [];
  for (const link of receipt.links) {
    const { id } = link;
    if (link.local) {
      if (host?.source.kind === "hosted") continue;
      const peer = local?.rows.find(row => row.id === id && row.parentThreadId === thread)?.linked;
      const saved = chats.find(row => row.id === id && row.linked.binding.location === "Local" &&
        row.linked.binding.parentThreadId === thread)?.linked;
      if (peer && saved && linkedChatKey(peer.binding) !== linkedChatKey(saved.binding)) continue;
      const linked = saved ?? peer;
      if (linked?.binding.location === "Local" && linked.binding.id === id && linked.binding.parentThreadId === thread)
        links.push({ ...link, linked });
    } else {
      const linked = cloudLinkedChat(sessions, id);
      if (!host || !linked || linked.binding.owner !== host.owner || linked.binding.workspaceId !== host.workspaceId) continue;
      const { source } = linked.binding.dispatch;
      if (source.kind === host.source.kind && source.id === host.source.id) links.push({ ...link, linked });
    }
  }
  return { links, unconfirmed: receipt.unconfirmed };
}

export function cloudRoster(host: CloudHost | null, entries: readonly ChatInterfaceEntry[],
  active: LifecycleProjection | null): Roster {
  if (!host?.workspaceId) return noWorkers;
  const sessions = linkedSessions(host);
  if (!sessions.length) return noWorkers;
  const candidates = new Map(sessions.map(session => [session.id, session]));
  const admitted = new Map<string, HostedSession>();
  const checks = new Map<string, HostedSession>();
  function verify(session: HostedSession, launch?: WorkflowRequest["launch"]) {
    if (!session.threadId || !session.dispatch) return;
    const key = JSON.stringify([session.userId, session.workspaceId, session.id, session.threadId, session.dispatch,
      launch?.threadId, launch?.reviewRefs]);
    checks.set(key, session);
  }
  for (const session of sessions) {
    if (!session.dispatch?.proposalId) verify(session);
  }
  const projections = new Map<string, LifecycleProjection>();
  function include(projection: LifecycleProjection) {
    const attempt = projection.runtimeAttempt;
    if (!attempt) return;
    const key = JSON.stringify([attempt.threadId, projection.turnId, attempt.runAttemptId]);
    if (projection.lastSequence >= (projections.get(key)?.lastSequence ?? -1)) projections.set(key, projection);
  }
  for (const { projection } of entries) {
    if (projection) include(projection);
  }
  if (active) include(active);
  const thread = host.source.kind === "local" ? host.source.id :
    host.sessions.find(row => row.id === host.source.id)?.threadId;
  for (const projection of projections.values()) {
    const attempt = projection.runtimeAttempt;
    if (!attempt || attempt.threadId !== thread) continue;
    for (const { kind, request } of projection.items) {
      const launch = request?.launch;
      if (kind !== "user_input_request" || !request || !launch || launch.turnId !== projection.turnId || launch.threadId !== thread ||
          launch.runAttemptId !== attempt.runAttemptId) continue;
      const roster = startedChats.roster(request, {
        owner: host.owner, workspaceId: host.workspaceId, source: host.source, sessions,
        threadId: launch.threadId, turnId: launch.turnId, attemptId: launch.runAttemptId,
      });
      for (const { id } of roster.remote) {
        const session = candidates.get(id);
        if (session) admitted.set(id, session);
      }
      for (const id of roster.verify) {
        const session = candidates.get(id);
        if (session) verify(session, launch);
      }
    }
  }
  return { client: host.client, admitted, checks };
}
