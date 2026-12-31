import { ConversationScopeHttpError } from "@legioncode/sdk";
import { CloudReviewDecisionSchema, turnIdFromRunId, type CloudReviewDecision } from "@repo/platform-protocol";
import { launchWorker, planWorkers, workerPrompt, type CloudHost, type CloudJob, type Proposal } from "./cloudDispatch.js";
import { rememberCloudBatch } from "./cloudSupervision.js";

export async function deliver(host: CloudHost, jobs: CloudJob[], active: () => boolean, launched: Set<string>) {
  const results = await Promise.allSettled(jobs.map(async job => {
    try {
      launched.add(await launchWorker(host, job, active));
    } finally {
      if (active()) await host.refresh(job.sessionId).catch(() => undefined);
    }
  }));
  const failed = jobs.filter((_, i) => results[i]?.status === "rejected");
  const first = results.find(result => result.status === "rejected");
  return { failed, message: first ? "Worker " + failed.map(job => job.dispatch.worker).join(", ") + " · " +
    (first.reason instanceof Error ? first.reason.message : "Check the original request before retrying.") : "" };
}

export function reviewDecision(host: CloudHost, tasks: string[], routes: NonNullable<Proposal["routes"]>,
  jobs: CloudJob[], report: boolean): CloudReviewDecision {
  return CloudReviewDecisionSchema.parse({
    id: crypto.randomUUID(),
    slots: routes.map((route, index) => {
      if (route === "skip" || route === "local") return { route };
      const job = jobs.find(item => item.dispatch.worker === index + 1);
      if (!job) throw new Error("Missing reviewed worker.");
      return { route, text: tasks[index], sessionId: job.sessionId, dispatch: { ...job.dispatch, reportToParent: report || undefined } };
    }),
    target: jobs.length ? { owner: host.owner, workspaceId: host.workspaceId, selection: host.selection, report } : undefined,
  });
}

// Admission reads work even when the session list is stale. Rechecks are
// read-only unless the user explicitly chose to send the saved decision.
export async function reviewedWorkers(host: CloudHost | null, decision: CloudReviewDecision,
  launch: boolean, active: () => boolean, admitted: Set<string>, verifyParent: () => Promise<void>) {
  const { slots, target } = decision;
  if (!target) return true;
  const workers = slots.flatMap(slot => "dispatch" in slot ? [slot] : []);
  if (!host || target.owner !== host.owner || target.workspaceId !== host.workspaceId ||
      workers.some(({ dispatch }) => dispatch.source.id !== host.source.id || dispatch.source.kind !== host.source.kind)) {
    if (launch) throw new Error("Original Cloud project unavailable.");
    return false;
  }
  const retryable = new Set<string>();
  await Promise.allSettled(workers.map(async ({ sessionId, dispatch }) => {
    if (admitted.has(sessionId)) return;
    try {
      const scope = await host.client.getTurnScope({ sessionId, runId: dispatch.runId }, AbortSignal.timeout(10_000));
      if (!scope) retryable.add(sessionId);
      else if (scope.workspaceId === target.workspaceId && scope.turnId === turnIdFromRunId(dispatch.runId, dispatch.requestId))
        admitted.add(sessionId);
    } catch (error) {
      if (error instanceof ConversationScopeHttpError && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED")
        retryable.add(sessionId);
      // A failed read or mismatched scope is never permission to send again.
    }
  }));
  const complete = () => workers.every(slot => admitted.has(slot.sessionId));
  if (active() && target.report && (launch || complete())) rememberCloudBatch(host, workers);
  if (!active() || !launch || !retryable.size) return complete();
  const project = await host.client.readHostedWorkspaceConfiguration({ workspaceId: target.workspaceId, includeEnvironments: true });
  if (!active() || project.workspaceId !== target.workspaceId) return false;
  const choices = planWorkers.destinations(project);
  const jobs = workers.map(({ sessionId, dispatch, text }) => ({
    sessionId, dispatch, project, verifyParent: host.source.kind === "local" ? verifyParent : undefined, prompt: workerPrompt(text, dispatch), selection: target.selection,
  }));
  const missing = jobs.filter(job => retryable.has(job.sessionId));
  if (missing.some(job => !choices.some(choice => {
    const saved = job.dispatch.destination;
    return choice.authority === saved.authority && choice.branch === saved.branch &&
      choice.repositoryId === saved.repositoryId && choice.revision === saved.revision &&
      choice.environmentId === saved.environmentId && choice.snapshotId === saved.snapshotId;
  }))) throw new Error("The reviewed destination changed.");
  await deliver(host, missing, active, admitted);
  return complete();
}
