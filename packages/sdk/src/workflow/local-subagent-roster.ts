import { LocalSubagentGraphResultSchema, type LocalSubagentGraphResult } from "@legioncode/app-server/protocol";
import type { WorkflowDelegation } from "./delegations.js";

type Graph = Extract<LocalSubagentGraphResult, { status: "available" }>;
type Member = Graph["children"][number];
type Settlement = { state: "completed" | "failed" | "interrupted"; occurredAt: string };
type Status = WorkflowDelegation["status"];

function running(member: Graph["root"] | Member) {
  return member.executionEvidence === "started" || member.executionEvidence === "bound";
}

export function validLocalRoster(graph: Graph) {
  return graph.status === "available" && LocalSubagentGraphResultSchema.safeParse(graph).success;
}

type CountedAgent = {
  id?: string;
  report: { status: Status; parentEnded?: boolean; attemptEnded?: boolean };
};

export function subagentCounts(agents: readonly CountedAgent[]) {
  const unique = new Map(agents.map((agent, index) => [agent.id ?? index, agent.report]));
  let active = 0;
  for (const report of unique.values()) {
    if (report.status === "working" && !report.parentEnded && !report.attemptEnded) active++;
  }
  return { total: unique.size, active };
}

function directoryId(scope: Member["scope"], id: string) {
  return JSON.stringify([scope.turnId, scope.runAttemptId, id]);
}

/** One direct worker per stable ID. A nested worker belongs to one exact assignment. */
export function projectLocalSubagentRoster(graph: Graph | null, parentEnded = false,
  settled: ReadonlyMap<string, Settlement> = new Map()) {
  if (graph && !validLocalRoster(graph)) graph = null;
  const live = !!graph && !parentEnded && graph.root.seal !== "stopped" && running(graph.root);
  const members = graph?.children.map((member): Member => {
    const terminal = settled.get(member.scope.turnId);
    return terminal && (running(member) || member.executionEvidence === "attempt_terminal")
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
    const active = live && running(member);
    const status: Status = active ? "working" : evidence === "evicted" ? "interrupted" :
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
      const ended = !active || owner !== member ||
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
    return { id, member, previous: group.slice(0, -1), active, status, children, start: group[0]?.startedAt };
  }).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "") || a.id.localeCompare(b.id));
  const nested = roots.flatMap(root => root.children);
  const counts = subagentCounts([...roots, ...nested].map(report => ({ id: report.id, report })));
  return { live, members, roots, ...counts, direct: roots.length, nested: nested.length };
}
