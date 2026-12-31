import { isDeepStrictEqual } from "node:util";
import { WorkerBudget, type WorkerLimits } from "@legioncode/execution-engine/runtime/engine/WorkerBudget";
import {
  coordination, decideDirectGrants, limitsSchema, normalizeWorkerGrant, transferHeldTools, validWindow, type WorkerWindow,
} from "@legioncode/execution-engine/runtime/engine/WorkerGrants";
import {
  MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS, WorkerBudgetSnapshotSchema,
  type ToolCallId, type WorkerBudgetSnapshot,
} from "@repo/platform-protocol";

export type WorkerGrant = Required<WorkerLimits>;
export type LocalWorkerHost = {
  ceiling: WorkerLimits;
  // Parent-only room after its model response, launch calls and outstanding
  // waits. Include these launches exactly once, even before batch admission.
  available(launches: number): WorkerWindow;
};

type Hold = WorkerWindow & { delegations: number };
type Proposal = {
  grant: WorkerGrant;
  hold: Hold;
  previous?: WorkerBudgetSnapshot;
};

export function matchesGrant(grant: WorkerGrant, owner: WorkerLimits) {
  const bounded = normalizeWorkerGrant(grant, owner);
  return (Object.keys(bounded) as (keyof WorkerGrant)[]).every(key => bounded[key] === grant[key]);
}

function followupRoom(room: WorkerWindow) {
  return {
    steps: Math.max(0, room.steps - coordination.steps),
    tools: Math.max(0, room.tools - coordination.tools),
    output_tokens: Math.max(0, room.output_tokens - coordination.output_tokens),
  };
}

// One ledger per root attempt. Proposed and running windows count in full.
// Only physical release converts a hold to actual spend, including failures.
export function localWorkerQuota(signal: AbortSignal) {
  let host: LocalWorkerHost | undefined;
  let started = 0;
  const pending = new Map<ToolCallId, Proposal>();
  const running = new Map<ToolCallId, WorkerBudget>();
  const charges = new Map<ToolCallId, Hold>();
  function usage() {
    const total = { steps: 0, tools: 0, output_tokens: 0, delegations: 0 };
    for (const charge of charges.values()) {
      total.steps += charge.steps;
      total.tools += charge.tools;
      total.output_tokens += charge.output_tokens;
      total.delegations += charge.delegations;
    }
    return total;
  }

  function free(launches: number) {
    if (!host || signal.aborted) return;
    const room = host.available(launches);
    if (!room || !validWindow(room)) return;
    const used = usage();
    const result = {
      steps: room.steps - used.steps, tools: room.tools - used.tools,
      output_tokens: room.output_tokens - used.output_tokens,
      // The lifetime allowance belongs to one direct branch. Siblings
      // share the execution window without spending one another's grants.
      delegations: Math.min(MAX_NESTED_WORKERS, host.ceiling.max_delegations ?? 0),
    };
    if (validWindow(result) && result.delegations >= 0) return result;
  }

  function direct(admitted: number, requests: readonly (WorkerLimits | undefined)[], slots = requests.length) {
    const room = free(requests.length);
    if (!room || !host) return;
    const owner = host.ceiling;
    const decision = decideDirectGrants(room, admitted, slots, requests.map(request => ({ request, owner })));
    if (!decision.ok || decision.value.some(grant => grant.max_delegations > room.delegations)) return;
    return decision.value;
  }

  function continuation(grant: WorkerGrant, previous: WorkerBudgetSnapshot) {
    const room = free(1);
    if (!host || !room || room.tools < coordination.tools || !matchesGrant(grant, host.ceiling)) return;
    const budget = WorkerBudget.restore(previous, grant);
    const generation = previous.lifetimeGeneration;
    const decision = budget.followupDecision({
      completedGeneration: generation, collectedGeneration: generation, startedThisAttempt: started,
      window: followupRoom(room), signal,
    });
    if (!decision.ok) return;
    return { grant, previous, hold: { ...decision.value, delegations: Math.min(previous.delegations, room.delegations) } };
  }

  function reserve(ids: ToolCallId[], proposals: Proposal[]) {
    if (ids.length !== proposals.length || new Set(ids).size !== ids.length || ids.some(id => charges.has(id)))
      throw new Error("Invalid worker quota reservation");
    ids.forEach((id, index) => {
      const proposal = proposals[index]!;
      pending.set(id, proposal);
      charges.set(id, proposal.hold);
    });
  }

  return {
    bind(hostBudget: LocalWorkerHost) {
      if (host) throw new Error("Worker quota already bound");
      host = { ceiling: limitsSchema.unwrap().parse(hostBudget.ceiling), available: n => hostBudget.available(n) };
      return usage;
    },
    accepts: (grant: WorkerGrant) => !!host && matchesGrant(grant, host.ceiling),
    direct, continuation,
    proposeDirect(ids: ToolCallId[], grants: WorkerGrant[]) {
      reserve(ids, grants.map(grant => ({ grant, hold: {
        steps: grant.max_steps, tools: grant.max_tools, output_tokens: grant.max_output_tokens,
        delegations: grant.max_delegations,
      } })));
    },
    proposeFollowup(id: ToolCallId, proposal: Proposal) {
      reserve([id], [proposal]);
    },
    withdraw(id: ToolCallId) {
      if (pending.delete(id)) charges.delete(id);
    },
    prepare(id: ToolCallId, lifetime: WorkerBudget | undefined, cancellation: AbortSignal) {
      cancellation.throwIfAborted();
      const proposal = pending.get(id);
      const room = free(0);
      if (!host || !proposal || !room || room.steps < coordination.steps || room.tools < coordination.tools ||
          room.output_tokens < coordination.output_tokens) throw new Error("Worker quota unavailable");
      const { grant, previous, hold } = proposal;
      if (!!previous !== !!lifetime) throw new Error("Worker quota mismatch");
      let budget: WorkerBudget;
      if (previous && lifetime) {
        const current = lifetime.snapshot();
        if (!current || !isDeepStrictEqual(current, previous) ||
            started >= MAX_DIRECT_WORKERS) throw new Error("Worker generation unavailable");
        // A smaller root window restricts this generation only. Keep the
        // unoffered lifetime balance outside the dispatchable budget.
        budget = isDeepStrictEqual(hold, lifetime.remaining) ? lifetime : WorkerBudget.restore({
          ...current, ...hold, depth: Math.min(current.depth, hold.delegations),
          fanout: Math.min(current.fanout, hold.delegations),
        }, grant);
      } else budget = new WorkerBudget(grant, host.ceiling);
      return () => {
        cancellation.throwIfAborted();
        signal.throwIfAborted();
        if (pending.get(id) !== proposal) throw new Error("Expired worker reservation");
        if (previous) {
          const generation = previous.lifetimeGeneration;
          const taken = budget.tryTakeFollowup({
            completedGeneration: generation, collectedGeneration: generation,
            startedThisAttempt: started, window: hold, signal: cancellation,
          });
          if (!taken.ok) throw new Error("Worker continuation denied");
          // Fence the old snapshot even if worker setup fails after SQLite
          // registration and the live route has yet to be replaced.
          if (lifetime !== budget) lifetime?.stop();
          started++;
        }
        pending.delete(id);
        running.set(id, budget);
        // Keep the generation grant intact for checkpoint arithmetic. Only
        // the root charge moves when a mediated action enters its tracker.
        const charge = { ...hold };
        charges.set(id, charge);
        const transferAction = (admit: () => boolean) => running.get(id) === budget &&
          !signal.aborted && !cancellation.aborted && !budget.partition.stopped &&
          transferHeldTools(charge, 1, admit);
        return { budget, grant, transferAction, release(completed: boolean) {
          if (!running.delete(id)) throw new Error("Worker already released");
          const unused = budget.balance;
          const spent = {
            steps: hold.steps - unused.steps, tools: hold.tools - unused.tools,
            output_tokens: hold.output_tokens - unused.output_tokens,
            delegations: hold.delegations - unused.delegations,
          };
          const tools = charge.tools - unused.tools;
          if (tools < 0) throw new Error("Worker action exceeded spent tool credit");
          charges.set(id, { ...spent, tools });
          if (!previous || lifetime === budget || !completed || !unused.followups || budget.partition.stopped)
            return budget;
          const steps = previous.steps - spent.steps;
          const output_tokens = previous.output_tokens - spent.output_tokens;
          if (!steps || !output_tokens) return budget;
          const delegations = previous.delegations - spent.delegations;
          return WorkerBudget.restore(WorkerBudgetSnapshotSchema.parse({
            ...unused, steps, output_tokens, tools: previous.tools - spent.tools, delegations,
            depth: Math.min(previous.depth, delegations), fanout: Math.min(previous.fanout, delegations),
          }), grant);
        } };
      };
    },
    stop() {
      for (const budget of running.values()) budget.stop();
    },
  };
}
