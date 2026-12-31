import { MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS } from "@repo/platform-protocol";
import type { LocalSubagentGraphResult } from "@legioncode/app-server/protocol";
import type { WorkflowDelegation } from "./delegations.js";

type Graph = Extract<LocalSubagentGraphResult, { status: "available" }>;
type Member = Graph["children"][number];
type Settlement = { state: "completed" | "failed" | "interrupted"; occurredAt: string };
type Status = WorkflowDelegation["status"];

function running(member: Graph["root"] | Member) {
  return member.executionEvidence === "started" || member.executionEvidence === "bound";
}

export function validLocalRoster(graph: Graph) {
  const ids = new Set<string>();
  const generations = new Map<string, Set<number>>();
  for (const member of graph.children) {
    const id = member.worker?.id ?? member.delegationId;
    const generation = member.worker?.generation ?? 1;
    const seen = generations.get(id) ?? new Set<number>();
    if (seen.has(generation) || (generation === 1) !== (id === member.delegationId)) return false;
    seen.add(generation);
    generations.set(id, seen);
    ids.add(member.delegationId);
    ids.add(id);
  }
  if (generations.size > MAX_DIRECT_WORKERS || graph.children.length - generations.size > MAX_DIRECT_WORKERS)
    return false;
  const counts = new Map<string, number>();
  for (const entry of graph.nested) {
    const owner = graph.children.find(member => member.scope.turnId === entry.ownerTurnId);
    if (!owner || owner.worker?.id !== entry.parentDelegationId || entry.sequence > owner.sequence ||
        ids.has(entry.delegationId)) return false;
    ids.add(entry.delegationId);
    const count = (counts.get(entry.parentDelegationId) ?? 0) + 1;
    if (count > MAX_NESTED_WORKERS) return false;
    counts.set(entry.parentDelegationId, count);
  }
  return true;
}

export function subagentCounts(agents: readonly { report: { status: Status; parentEnded?: boolean } }[]) {
  return {
    total: agents.length,
    active: agents.filter(({ report }) => report.status === "working" && !report.parentEnded).length,
  };
}

/** One direct worker per stable ID. A nested worker belongs to one exact assignment. */
export function projectLocalSubagentRoster(graph: Graph | null, parentEnded = false,
  settled: ReadonlyMap<string, Settlement> = new Map()) {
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
    const children = (graph?.nested ?? []).filter(entry => entry.parentDelegationId === id).map(entry => {
      const owner = group.find(task => task.scope.turnId === entry.ownerTurnId)!;
      const ended = !active || owner !== member;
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
      return { owner, entry, status, parentEnded, attemptEnded: ended, delivery, inspections };
    });
    return { id, member, previous: group.slice(0, -1), active, status, children, start: group[0]?.startedAt };
  }).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "") || a.id.localeCompare(b.id));
  const nested = roots.flatMap(root => root.children);
  const counts = subagentCounts([...roots, ...nested].map(report => ({ report })));
  return { live, members, roots, ...counts, direct: roots.length, nested: nested.length };
}
