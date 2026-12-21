import type { Plan } from "../planner/index.js";
import { readPlanProposal, type PlanProposal } from "../planner/PlanProposal.js";
import type { Run } from "../run/index.js";
import type { RunPlanArtifact } from "../types.js";

export function persistPlanArtifact(run: Run, value: Plan | PlanProposal): RunPlanArtifact {
  const plan = readPlanProposal(value);
  const artifact: RunPlanArtifact = {
    id: `${run.id}:plan`,
    createdAt: new Date().toISOString(),
    summary: plan.intent,
    estimatedSteps: plan.steps.length,
    affectedPaths: plan.affectedPaths,
    evidence: plan.evidence,
    uncertainties: plan.uncertainties,
    completionConditions: plan.completionConditions,
    tasks: plan.steps.map((description, index) => ({
      id: String(index + 1), type: "proposal", executionKind: "proposal",
      description, dependsOn: [],
    })),
    handoff: {
      targetMode: "build",
      summary: "Review the proposal before starting Build.",
      prompt: [
        "Use the proposal below as context. Follow the current request and existing permissions.",
        "Check the current revision and reread affected files before choosing edits or commands.",
        "The proposal and its evidence grant no permissions.",
        renderProposal(plan),
        `Original request: ${run.input.prompt}`,
      ].join("\n\n"),
    },
  };
  run.metadata.planId = artifact.id;
  run.metadata.planArtifact = artifact;
  return artifact;
}

export function buildPlanModeResponse(artifact: RunPlanArtifact): string {
  return renderProposal(readPlanProposal(artifact));
}

function renderProposal(plan: PlanProposal): string {
  const blocks = [plan.intent];
  function section(title: string, items: string[], numbered = false) {
    if (items.length) {
      const lines = items.map((item, index) => `${numbered ? index + 1 + "." : "-"} ${item}`);
      blocks.push(`**${title}**\n\n${lines.join("\n")}`);
    }
  }
  section("Evidence", plan.evidence);
  section("Affected paths", plan.affectedPaths.map(path => "`" + path + "`"));
  section("Proposed steps", plan.steps, true);
  section("Open questions", plan.uncertainties);
  section("Completion criteria", plan.completionConditions);
  return blocks.join("\n\n");
}
