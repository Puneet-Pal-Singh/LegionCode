import { agentControls, type NativeAssignment } from "../tools/NativeAgentTool.js";
import type { CloudChildControls } from "./CloudChildLoop.js";
import type { ObservedDelegation } from "@repo/platform-protocol";

export const hostedSpawn = {
  parameters: agentControls.spawn_agent.parameters,
  description: "Only when explicitly authorized, call alone to get a completed report from an independent checkout. " +
    "Supply scope, rules and acceptance criteria. A worker may edit only a subset of your owned_paths. " +
    "No verification commands or further delegation. All work spends your remaining budget.",
};

/** A serial child borrows the caller's counters, never its history, inbox or editor. */
export function hostedNestedWorker(
  parent: CloudChildControls, owner: ObservedDelegation, input: unknown, steps: number,
): { task: NativeAssignment; cloud: CloudChildControls } | null {
  const { name, role, task, evidence, budget, owned_paths, verification } = hostedSpawn.parameters.parse(input);
  if (parent.local || parent.parentDelegationId !== undefined || verification || budget?.max_delegations ||
      (role === "worker" ? !parent.editor || !owned_paths : owned_paths !== undefined))
    throw new Error("Invalid nested worker authority");
  const remaining = parent.budget.remaining;
  // Leave one synthesis response for the caller, including on a failed child start.
  const available = Math.min(steps, remaining.steps - 1, budget?.max_steps ?? steps);
  const output = Math.min(remaining.output_tokens - 256, budget?.max_output_tokens ?? remaining.output_tokens);
  const tools = Math.min(remaining.tools, budget?.max_tools ?? remaining.tools);
  // The spawn response may itself have spent the remaining allowance.
  if (available < 2 || output < 512 || tools < 1 || !parent.canInspect(1)) return null;
  const editor = owned_paths && parent.editor?.fork(owned_paths);
  parent.budget.takeDelegation();
  return {
    task: { name, task: role ? role + ": " + task : task, evidence: evidence ?? "none" },
    cloud: {
      parentDelegationId: owner.delegationId, generation: 1, editor, inbox: [],
      workspace: parent.workspace, budget: parent.budget, reserve: parent.reserve,
      canInspect: parent.canInspect, admit: parent.admit, countStep: parent.countStep, steps: available,
      limits: { output, tools },
    },
  };
}
