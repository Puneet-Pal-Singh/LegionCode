import { cloudDestination } from "./cloud-destination.js";
import type { CloudModel } from "./cloud-execution.js";
import {
  CloudDispatchSchema, createCloudWorkerRunId, createRunAttemptId, isCloudExploreRun, createTurnId, type HostedSession,
  type HostedWorkspaceConfiguration,
} from "@repo/platform-protocol";

type Dispatch = NonNullable<HostedSession["dispatch"]>;
type CloudParent = {
  owner: string;
  source: Dispatch["source"];
  workspaceId?: string | null;
  selection?: CloudModel;
  cloudRole?: "explore";
};

export type CloudProposal = Pick<Dispatch, "turnId" | "attemptId" | "proposalId">;
export function planCloudWorkers(host: CloudParent, project: HostedWorkspaceConfiguration, instructions: string[], proposal?: CloudProposal, environmentId?: string) {
  if (project.workspaceId !== host.workspaceId || !instructions.length || instructions.length > 2 ||
    instructions.some(text => !text.trim()) || new Set(instructions.map(text => text.trim())).size !== instructions.length) {
    throw new Error("Confirm the project and give each worker its own assignment.");
  }
  const destination = cloudDestination(project, environmentId);
  const turnId = proposal?.turnId ?? createTurnId();
  const attemptId = proposal?.attemptId ?? createRunAttemptId();
  return instructions.map((text, index) => {
    const sessionId: HostedSession["id"] = crypto.randomUUID();
    const dispatch = CloudDispatchSchema.parse({
      owner: host.owner, source: host.source, turnId, attemptId, destination, proposalId: proposal?.proposalId,
      requestId: crypto.randomUUID(), runId: createCloudWorkerRunId(host.cloudRole),
      worker: index + 1, permission: "ask_always",
    });
    const prompt = cloudWorkerPrompt(text, dispatch);
    return { sessionId, dispatch, prompt, project, ...(host.selection && { selection: host.selection }) };
  });
}

export function cloudWorkerPrompt(text: string, dispatch?: Dispatch) {
  return [
    text.trim(), "",
    ...(dispatch && isCloudExploreRun(dispatch.runId)
      ? ["Explore read-only. Trace the relevant code and cite file paths and lines. Report findings and verification gaps. Do not edit files or run builds."] : []),
    "Work only in this Cloud checkout. Follow the repository instructions and keep to your assigned scope.",
    "Keep the private task branch provided by the runtime. Do not switch branches or move HEAD.",
    "Do not push, publish, merge, deploy or delegate. Report the revision, changes, command results and any blockers.",
  ].join("\n");
}
export type CloudWorkerJob = ReturnType<typeof planCloudWorkers>[number];
