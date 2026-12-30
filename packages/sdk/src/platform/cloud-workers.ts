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

export type CloudProposal = Pick<Dispatch, "turnId" | "attemptId" | "proposalId"> & {
  /** Indexed by the original assignment so skipping one never renumbers a retry. */
  routes?: readonly ("skip" | "build" | "explore")[];
};
export function planCloudWorkers(host: CloudParent, project: HostedWorkspaceConfiguration, instructions: string[], proposal?: CloudProposal, environmentId?: string) {
  if (!host.owner || !host.workspaceId || project.workspaceId !== host.workspaceId || !project.checkoutAuthority)
    throw new Error("Verify the Cloud account, linked project and checkout authorization.");
  const routes = proposal?.routes;
  if (instructions.length < 1 || instructions.length > 2 ||
      (routes && (!proposal.proposalId || routes.length !== instructions.length)))
    throw new Error("Review one or two Cloud assignments.");
  const selected = instructions.flatMap((instruction, index) => {
    const route = routes ? routes[index] : host.cloudRole ?? "build";
    if (route === "skip") return [];
    if ((route !== "build" && route !== "explore") || (host.cloudRole === "explore" && route !== "explore"))
      throw new Error("Choose an available Cloud role for each assignment.");
    const text = instruction.trim();
    if (!text || (routes && text.length > 4096)) throw new Error("Check the Cloud assignment length.");
    return [{ text, worker: index + 1, role: route === "explore" ? "explore" as const : undefined }];
  });
  if (!selected.length || new Set(selected.map(task => task.text)).size !== selected.length)
    throw new Error("Select at least one assignment and give each worker a distinct task.");
  const destination = cloudDestination(project, environmentId);
  const turnId = proposal?.turnId ?? createTurnId();
  const attemptId = proposal?.attemptId ?? createRunAttemptId();
  return selected.map(({ text, worker, role }) => {
    const sessionId: HostedSession["id"] = crypto.randomUUID();
    const dispatch = CloudDispatchSchema.parse({
      owner: host.owner, source: host.source, turnId, attemptId, destination, proposalId: proposal?.proposalId,
      requestId: crypto.randomUUID(), runId: createCloudWorkerRunId(role),
      worker, permission: "ask_always",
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
