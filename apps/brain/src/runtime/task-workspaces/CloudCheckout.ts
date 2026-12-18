import { CloudFilesystemSnapshotSchema } from "@repo/platform-protocol";
import type { WorkspaceBootstrapper } from "@legioncode/execution-engine/runtime";
import { DomainError } from "../../domain/errors";
import { readCloudEnvironments } from "../../services/workspaces/CloudEnvironments";
import { authorizeSnapshotRepositories } from "../../services/workspaces/CloudFilesystem";
import { filesystemOperation } from "../../services/secure-execution/SecureExecutionSessionClient";
import type { Env } from "../../types/ai";
import type { IssuedTaskCheckout } from "./TaskCheckoutIssuer";

type Project = { owner: string; repo: string; branch?: string; baseUrl?: string };
type Scope = { userId: string; sessionId: string; runId: string; correlationId: string; project: Project };

// First writer pins even the default. A later publication or another client
// changing the project selection must never redirect an existing conversation.
async function pin(env: Env, scope: Scope) {
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) throw new Error("Cloud storage unavailable");
  const key = "cloud-environments/" + encodeURIComponent(scope.userId) + "/chats/" + encodeURIComponent(scope.sessionId) + ".json";
  const read = async () => {
    const object = await bucket.get(key);
    return object ? CloudFilesystemSnapshotSchema.nullable().parse(await object.json()) : undefined;
  };
  const previous = await read();
  if (previous !== undefined) return previous;
  const catalog = await readCloudEnvironments(env, scope.userId);
  const choice = catalog.environments.find(entry => {
    const primary = entry.snapshot?.repositories[0];
    return primary && catalog.defaults?.[primary.id] === entry.id &&
      primary.owner.toLowerCase() === scope.project.owner.toLowerCase() &&
      primary.name.toLowerCase() === scope.project.repo.toLowerCase();
  });
  const snapshot = choice?.snapshot ?? null;
  const saved = await bucket.put(key, JSON.stringify(snapshot), { onlyIf: { etagDoesNotMatch: "*" } });
  if (saved) return snapshot;
  const winner = await read();
  if (winner === undefined) throw new Error("No confirmed environment selection");
  return winner;
}

export async function prepareCloudCheckout(env: Env, scope: Scope, issued: IssuedTaskCheckout,
  bootstrapper: WorkspaceBootstrapper | undefined, signed: boolean): Promise<WorkspaceBootstrapper | undefined> {
  const snapshot = await pin(env, scope);
  if (!snapshot) return;
  const fail = (message: string) => new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", message, 409, false, scope.correlationId);
  if (signed || !bootstrapper) throw fail("This checkout policy does not support prepared environments.");
  const primary = snapshot.repositories[0]!;
  if (primary.commit !== issued.authorizedCommitId || primary.tree !== issued.checkout.startTreeId ||
      primary.owner.toLowerCase() !== scope.project.owner.toLowerCase() || primary.name.toLowerCase() !== scope.project.repo.toLowerCase())
    throw fail("This checkout differs from the published snapshot. Rebuild it for the selected branch and start a new chat.");
  await authorizeSnapshotRepositories(env, scope.userId, snapshot.repositories);
  const { checkout, executionSession } = issued;
  const request = { runId: scope.runId, repositoryContext: scope.project, mode: "read_only" as const };
  const ready = await bootstrapper.bootstrap(request);
  if (ready.status !== "ready") throw fail("Could not prepare the primary repository for the snapshot.");
  const session = await executionSession.acquire();
  if (session.sessionId !== checkout.secureSessionId || session.lease.leaseId !== checkout.leaseId ||
      session.lease.generation !== checkout.generation || session.lease.sandboxId !== checkout.sandboxId)
    throw fail("The checkout lease changed during environment setup.");
  const result = await filesystemOperation(env, {
    action: "restore", owner: scope.userId, snapshot, runId: scope.runId, sessionId: session.sessionId,
    leaseId: checkout.leaseId, generation: checkout.generation, root: checkout.filesystemRoot,
  }, { id: scope.sessionId, token: session.token });
  if (result.restored !== snapshot.id) throw fail("Snapshot verification failed.");
  // Do not pull, reset, or install again when the engine probes this same checkout.
  return { async bootstrap(input) {
    const repo = input.repositoryContext;
    if (input.runId !== scope.runId || repo.owner !== scope.project.owner || repo.repo !== scope.project.repo ||
        repo.branch !== scope.project.branch || repo.baseUrl !== scope.project.baseUrl) return { status: "invalid-context" };
    return ready;
  } };
}
