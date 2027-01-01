import { LocalSubagentGraphResultSchema, type LocalSubagentGraphResult } from "@legioncode/app-server/protocol";
import { linkedChatKey, type LinkedChat, type LinkedChatState } from "./linked-chats.js";
import type { WorkflowDelegation } from "./delegations.js";

type Graph = Extract<LocalSubagentGraphResult, { status: "available" }>;
type Member = Graph["children"][number];
type Settlement = { state: "completed" | "failed" | "interrupted"; occurredAt: string };
type Status = WorkflowDelegation["status"] | "queued";

function unsettled(member: Graph["root"] | Member) {
  return member.executionEvidence === "started" || member.executionEvidence === "bound";
}

// Completion and parent consumption are separate receipts for each assignment.
function reportDeliveryFor(member: Member, live: boolean) {
  if (member.executionEvidence !== "completed") return;
  if (member.resultState === "consumed") return "consumed" as const;
  return live && (member.resultState === "pending" || member.resultState === "consuming")
    ? "pending" as const : "unconfirmed" as const;
}

export function validLocalRoster(graph: Graph) {
  return graph.status === "available" && LocalSubagentGraphResultSchema.safeParse(graph).success;
}

type CountedAgent = {
  id?: string;
  chat?: LinkedChat;
  stopping?: boolean;
  activeRequest?: "approval" | "user_input";
  report: { status: Status; parentEnded?: boolean; attemptEnded?: boolean };
};

export type SubagentState = LinkedChatState | "parent_ended";

export const subagentStates = [
  "waiting_for_approval", "waiting_for_user_input", "working", "stopping", "queued", "retry_scheduled",
  "blocked", "completed", "failed", "stopped", "interrupted", "parent_ended", "idle", "unknown",
] as const satisfies readonly SubagentState[];

export function subagentState({ chat, stopping, activeRequest, report }: CountedAgent): SubagentState {
  if (chat) return chat.state;
  if (report.parentEnded) return "parent_ended";
  if (report.status !== "working" && report.status !== "unknown" && report.status !== "queued") return report.status;
  if (report.attemptEnded) return "unknown";
  if (stopping) return "stopping";
  if (activeRequest === "approval") return "waiting_for_approval";
  if (activeRequest === "user_input") return "waiting_for_user_input";
  return report.status;
}

export function subagentCounts(agents: readonly CountedAgent[]) {
  const unique = new Map(agents.map((agent, index) => [
    agent.chat ? linkedChatKey(agent.chat.binding) : agent.id ?? index, agent,
  ] as const));
  const byState = new Map<SubagentState, number>();
  for (const agent of unique.values()) {
    const state = subagentState(agent);
    byState.set(state, (byState.get(state) ?? 0) + 1);
  }
  return { total: unique.size, active: byState.get("working") ?? 0, byState };
}

function directoryId(scope: Member["scope"], id: string) {
  return JSON.stringify([scope.turnId, scope.runAttemptId, id]);
}

/** One direct worker per stable ID. A nested worker belongs to one exact assignment. */
export function projectLocalSubagentRoster(graph: Graph | null, parentEnded = false,
  settled: ReadonlyMap<string, Settlement> = new Map()) {
  if (graph && !validLocalRoster(graph)) graph = null;
  const live = !!graph && !parentEnded && graph.root.seal !== "stopped" && unsettled(graph.root);
  const members = graph?.children.map((member): Member => {
    const terminal = settled.get(member.scope.turnId);
    return terminal && (unsettled(member) || member.executionEvidence === "attempt_terminal")
      ? { ...member, executionEvidence: terminal.state, settledAt: terminal.occurredAt } : member;
  }) ?? [];
  const groups = new Map<string, Member[]>();
  for (const member of members) {
    const id = member.worker?.id ?? member.delegationId;
    const group = groups.get(id) ?? [];
    group.push(member);
    groups.set(id, group);
  }
  const roots = [...groups].map(([id, group]) => {
    group.sort((a, b) => (a.worker?.generation ?? 1) - (b.worker?.generation ?? 1));
    const member = group.at(-1)!;
    const evidence = member.executionEvidence;
    // Attachment enables tracking and Stop before the first attempt starts.
    const tracked = live && unsettled(member);
    const active = live && evidence === "started";
    const status: Status = active ? "working" : tracked ? "queued" : evidence === "evicted" ? "interrupted" :
      evidence === "completed" || evidence === "failed" || evidence === "interrupted" ? evidence : "unknown";
    const scope = graph!.root.scope;
    const assignments = new Map(group.map(task => [task.scope.turnId, task]));
    const entries = graph!.nested.filter(entry => assignments.has(entry.ownerTurnId));
    // Keep the flat list for transcript consumers, with parents before their
    // children even when the graph page arrived in a different order.
    const children = entries.filter(entry => entry.parentDelegationId === id).flatMap(parent => [
      parent, ...entries.filter(entry => entry.parentDelegationId === parent.delegationId),
    ]).map(entry => {
      const owner = assignments.get(entry.ownerTurnId)!;
      const parent = entries.find(candidate => candidate.delegationId === entry.parentDelegationId);
      const ended = !tracked || owner !== member ||
        (parent !== undefined && parent.status !== "working" && parent.status !== "unknown");
      const parentEnded = ended && (entry.status === "working" || entry.status === "unknown");
      const status: Status = parentEnded ? "unknown" : entry.status;
      const settled = ended || (status !== "working" && status !== "unknown");
      const delivery = { ...entry.delivery };
      if (settled) {
        delivery.uncertain += delivery.queued;
        delivery.queued = 0;
      }
      const inspections = entry.inspections.map(item => settled && item.state === "running"
        ? { ...item, state: "interrupted" as const } : item);
      return {
        id: directoryId(owner.scope, entry.delegationId),
        parentId: directoryId(parent ? owner.scope : scope, entry.parentDelegationId),
        owner, entry, status, parentEnded, attemptEnded: ended, delivery, inspections,
      };
    });
    const previous = group.slice(0, -1).map(task => ({ ...task, reportDelivery: reportDeliveryFor(task, live) }));
    return { id, member, previous, tracked, active, status, children, reportDelivery: reportDeliveryFor(member, live), start: group[0]?.startedAt };
  }).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "") || a.id.localeCompare(b.id));
  const nested = roots.flatMap(root => root.children);
  const counts = subagentCounts([...roots, ...nested].map(report => ({ id: report.id, report })));
  return { live, members, roots, ...counts, direct: roots.length, nested: nested.length };
}
