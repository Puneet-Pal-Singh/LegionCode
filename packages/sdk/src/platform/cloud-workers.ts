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
  /** Only the separate, user-authored Local + Cloud launch can omit review. */
  pairedLaunch?: true;
  /** Indexed by the original assignment so skipping one never renumbers a retry. */
  routes?: readonly ("skip" | "local" | "build" | "explore")[];
  destinations?: readonly (Dispatch["destination"] | null)[];
};
export function planCloudWorkers(host: CloudParent, project: HostedWorkspaceConfiguration, instructions: string[], proposal?: CloudProposal, environmentId?: string) {
  if (!host.owner || !host.workspaceId || project.workspaceId !== host.workspaceId || !project.checkoutAuthority)
    throw new Error("Verify the Cloud account, linked project and checkout authorization.");
  const routes = proposal?.routes;
  const destinations = proposal?.destinations;
  if (proposal && (!proposal.proposalId?.trim() || (proposal.pairedLaunch
    ? routes !== undefined || instructions.length !== 1 || host.source.kind !== "local" || environmentId !== undefined
    : !routes))) throw new Error("Missing assignment review.");
  if (instructions.length < 1 || instructions.length > (routes ? 4 : 2) ||
      (routes && (routes.length !== instructions.length ||
        destinations?.length !== routes.length || environmentId !== undefined)) || (!routes && destinations))
    throw new Error("Review each assignment and its destination.");
  const eligible = routes ? planCloudWorkers.destinations(project) : [];
  const selected = instructions.flatMap((instruction, index) => {
    const route = routes ? routes[index] : host.cloudRole ?? "build";
    const choice = destinations?.[index];
    if (route === "skip" || route === "local") {
      if (choice !== null || (route === "local" && host.source.kind !== "local"))
        throw new Error("Local work requires its original local parent.");
      return [];
    }
    if ((route !== "build" && route !== "explore") || (host.cloudRole === "explore" && route !== "explore"))
      throw new Error("Choose an available Cloud role for each assignment.");
    const destination = routes ? eligible.find(target => choice && target.environmentId === choice.environmentId &&
      target.snapshotId === choice.snapshotId && target.branch === choice.branch && target.revision === choice.revision &&
      target.repositoryId === choice.repositoryId && target.authority === choice.authority)
      : cloudDestination(project, environmentId);
    if (!destination) throw new Error("Review the destination for each Cloud assignment.");
    const text = instruction.trim();
    if (!text || (routes && text.length > 4096)) throw new Error("Check the Cloud assignment length.");
    const sessionId: HostedSession["id"] = crypto.randomUUID();
    return [{ text, worker: index + 1, destination, sessionId, requestId: crypto.randomUUID(),
      role: route === "explore" ? "explore" as const : undefined }];
  });
  if ((!routes && !selected.length) || new Set(selected.map(task => task.text)).size !== selected.length)
    throw new Error("Give each worker a distinct task.");
  const review: Dispatch["review"] = routes?.map((route, index) => {
    if (route === "skip" || route === "local") return { route };
    const job = selected.find(task => task.worker === index + 1);
    if (!job) throw new Error("Missing Cloud assignment.");
    return { route, sessionId: job.sessionId, requestId: job.requestId };
  });
  const turnId = proposal?.turnId ?? createTurnId();
  const attemptId = proposal?.attemptId ?? createRunAttemptId();
  return selected.map(({ text, worker, role, sessionId, requestId, destination }) => {
    const dispatch = CloudDispatchSchema.parse({
      owner: host.owner, source: host.source, turnId, attemptId, destination, proposalId: proposal?.proposalId,
      requestId, runId: createCloudWorkerRunId(role, !!review), review,
      worker, permission: "ask_always",
    });
    const prompt = cloudWorkerPrompt(text, dispatch);
    return { sessionId, dispatch, prompt, project, ...(host.selection && { selection: host.selection }) };
  });
}

// Explicit fresh checkout bypasses a saved default only when selected in review.
planCloudWorkers.destinations = (project: HostedWorkspaceConfiguration) => {
  const { catalog, checkoutAuthority, repository } = project;
  if (!catalog || !checkoutAuthority || !repository.providerRepoId) return [];
  const fresh = cloudDestination({ ...project, catalog: { ...catalog, defaults: {} } });
  const published = catalog.environments.filter(entry => entry.published &&
    entry.snapshot?.repositories[0]?.id === repository.providerRepoId &&
    catalog.environments.filter(other => other.id === entry.id).length === 1);
  return [fresh, ...published.map(entry => cloudDestination(project, entry.id))];
};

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
