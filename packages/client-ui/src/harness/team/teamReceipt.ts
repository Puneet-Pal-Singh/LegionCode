import type { HarnessTeamCommand, HarnessTeamRun, HarnessTeamTarget } from "@legioncode/sdk";

// A refresh can see other commands in the same conversation. Only clear
// an unconfirmed send against its own server-issued run and participants.
export function matchesTeamReceipt(command: HarnessTeamCommand, run: HarnessTeamRun): boolean {
  if (run.id !== command.runId) return false;
  if (command.type === "stop") {
    const selected = run.children.filter(child => !command.childId || child.id === command.childId);
    return selected.length > 0 && selected.every(child => child.state !== "running" && child.state !== "queued");
  }
  if (command.type === "retry") return !!run.retryReceipts?.some(receipt =>
    receipt.commandId === command.commandId && receipt.childId === command.childId);
  if (run.prompt !== command.prompt || run.sourceTurnId !== command.sourceTurnId ||
      command.sourceAttempt?.threadId !== run.sourceAttempt?.threadId ||
      command.sourceAttempt?.runAttemptId !== run.sourceAttempt?.runAttemptId ||
      run.replyTo?.runId !== command.replyTo?.runId || run.replyTo?.childId !== command.replyTo?.childId) return false;
  const targets: { role: "lead" | "reviewer" | "synthesis"; target: HarnessTeamTarget }[] = [];
  if (command.lead) targets.push({ role: "lead", target: command.lead });
  for (const target of command.reviewers) targets.push({ role: "reviewer", target });
  if (command.synthesis) targets.push({ role: "synthesis", target: command.synthesis });
  return targets.length === run.children.length && targets.every(({ role, target }, index) => {
    const child = run.children[index];
    return child?.role === role && child.target.harness === target.harness &&
      child.target.instanceId === target.instanceId && child.target.connectionId === target.connectionId &&
      child.target.accountRevision === target.accountRevision &&
      child.target.modelId === target.modelId && child.target.publicFree === target.publicFree &&
      child.target.focus === target.focus;
  });
}
