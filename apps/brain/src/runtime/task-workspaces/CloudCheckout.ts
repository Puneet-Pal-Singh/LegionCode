import { CloudFilesystemSnapshotSchema } from "@repo/platform-protocol";
import type { WorkspaceBootstrapper } from "@legioncode/execution-engine/runtime";
import { DomainError } from "../../domain/errors";
import { chatSnapshotKey, cloudSecretValues, readCloudEnvironments } from "../../services/workspaces/CloudEnvironments";
import { authorizeSnapshotRepositories } from "../../services/workspaces/CloudFilesystem";
import { filesystemOperation } from "../../services/secure-execution/SecureExecutionSessionClient";
import type { Env } from "../../types/ai";
import type { IssuedTaskCheckout } from "./TaskCheckoutIssuer";

type Project = { owner: string; repo: string; branch?: string; baseUrl?: string };
type Scope = { userId: string; sessionId: string; runId: string; correlationId: string; project: Project };
export type CloudCheckoutPhase = "environment-pin" | "environment-revision" | "environment-access" |
  "environment-session" | "environment-network" | "environment-bootstrap" | "environment-secrets" | "environment-restore";

// First writer pins even the default. A later publication or another client
// changing the project selection must never redirect an existing conversation.
async function pin(env: Env, scope: Scope) {
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) throw new Error("Cloud storage unavailable");
  const key = chatSnapshotKey(scope.userId, scope.sessionId);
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
  const saved = await bucket.put(key, JSON.stringify(snapshot), {
    onlyIf: { etagDoesNotMatch: "*" },
    customMetadata: choice?.published ? { environmentId: choice.id, name: encodeURIComponent(choice.published.name) } : undefined,
  });
  if (saved) return snapshot;
  const winner = await read();
  if (winner === undefined) throw new Error("No confirmed environment selection");
  return winner;
}

export async function prepareCloudCheckout(env: Env, scope: Scope, issued: IssuedTaskCheckout,
  bootstrapper: WorkspaceBootstrapper | undefined, signed: boolean,
  onPhase?: (phase: CloudCheckoutPhase) => void): Promise<{ bootstrapper: WorkspaceBootstrapper; context: string } | undefined> {
  onPhase?.("environment-pin");
  const snapshot = await pin(env, scope);
  if (!snapshot) return;
  onPhase?.("environment-revision");
  const fail = (message: string) => new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", message, 409, false, scope.correlationId);
  if (signed || !bootstrapper) throw fail("This checkout policy does not support prepared environments.");
  const primary = snapshot.repositories[0]!;
  if (primary.commit !== issued.authorizedCommitId || primary.tree !== issued.checkout.startTreeId ||
      primary.owner.toLowerCase() !== scope.project.owner.toLowerCase() || primary.name.toLowerCase() !== scope.project.repo.toLowerCase())
    throw fail("This checkout differs from the published snapshot. Rebuild it for the selected branch and start a new chat.");
  onPhase?.("environment-access");
  await authorizeSnapshotRepositories(env, scope.userId, snapshot.repositories);
  onPhase?.("environment-session");
  const { checkout, executionSession } = issued;
  const request = { runId: scope.runId, repositoryContext: scope.project, mode: "read_only" as const };
  const session = await executionSession.acquire();
  if (session.sessionId !== checkout.secureSessionId || session.lease.leaseId !== checkout.leaseId ||
      session.lease.generation !== checkout.generation || session.lease.sandboxId !== checkout.sandboxId)
    throw fail("The checkout lease changed during environment setup.");
  const operation = {
    owner: scope.userId, snapshot: { ...snapshot, startInstructions: undefined }, runId: scope.runId, sessionId: session.sessionId,
    leaseId: checkout.leaseId, generation: checkout.generation, root: checkout.filesystemRoot,
  };
  const auth = { id: scope.sessionId, token: session.token };
  const policy = snapshot.access;
  if (policy) {
    onPhase?.("environment-network");
    await filesystemOperation(env, { ...operation, action: "configure" }, auth);
  }
  onPhase?.("environment-bootstrap");
  const ready = await bootstrapper.bootstrap(request);
  if (ready.status !== "ready") throw fail("Could not prepare the primary repository for the snapshot.");
  onPhase?.("environment-secrets");
  const pinId = policy && (await env.EDIT_ARTIFACTS!.head(chatSnapshotKey(scope.userId, scope.sessionId)))?.customMetadata?.environmentId;
  const access = policy ? { policy, values: await cloudSecretValues(env, scope.userId, pinId || "", policy) } : undefined;
  onPhase?.("environment-restore");
  const result = await filesystemOperation(env, { ...operation, action: "restore", access }, auth);
  if (result.restored !== snapshot.id) throw fail("Snapshot verification failed.");
  // Do not pull, reset, or install again when the engine probes this same checkout.
  const paths = snapshot.repositories.slice(1).map(repo => "cloud-repos/" + repo.owner + "/" + repo.name);
  const context = [
    "The private Cloud workspace was restored from a verified snapshot.",
    paths.length ? "Additional checkouts relative to the main project: " + paths.join(", ") : "",
    snapshot.startInstructions ? "Saved startup guidance (subject to current permissions and request):\n" + snapshot.startInstructions : "",
  ].filter(Boolean).join("\n");
  return { context, bootstrapper: { async bootstrap(input) {
    const repo = input.repositoryContext;
    if (input.runId !== scope.runId || repo.owner !== scope.project.owner || repo.repo !== scope.project.repo ||
        repo.branch !== scope.project.branch || repo.baseUrl !== scope.project.baseUrl) return { status: "invalid-context" };
    return ready;
  } } };
}
