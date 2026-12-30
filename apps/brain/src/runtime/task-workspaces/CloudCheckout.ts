import { AppServerOperationError } from "@legioncode/app-server/server";
import { CloudFilesystemSnapshotSchema, type CloudFilesystemSnapshot } from "@repo/platform-protocol";
import type { WorkspaceBootstrapper } from "@legioncode/execution-engine/runtime";
import { DomainError } from "../../domain/errors";
import { chatSnapshotKey, cloudSecretValues, readCloudEnvironments } from "../../services/workspaces/CloudEnvironments";
import { authorizeSnapshotRepositories, repositoryAccessMessage } from "../../services/workspaces/CloudFilesystem";
import { filesystemOperation } from "../../services/secure-execution/SecureExecutionSessionClient";
import { onboardingSkill, reviewPrompt, setupPrompt } from "@repo/platform-protocol/cloud-skills";
import type { Env } from "../../types/ai";
import type { IssuedTaskCheckout } from "./TaskCheckoutIssuer";

type Project = { owner: string; repo: string; branch?: string; baseUrl?: string };
type Scope = { userId: string; sessionId: string; runId: string; correlationId: string; project: Project };
export type CloudCheckoutPhase = "environment-pin" | "environment-revision" | "environment-access" |
  "environment-session" | "environment-network" | "environment-bootstrap" | "environment-secrets" | "environment-restore";

export type CloudCheckoutPin = {
  snapshot: CloudFilesystemSnapshot | null;
  environmentId?: string;
  setupSkill?: { mode: "automatic" | "review"; name: string };
  branch?: string;
  commit?: string;
  tree?: string;
  repositoryId?: string;
  authority?: "workspace" | "signed";
};

// The decoded pin is shared by capture, admission and recovery, including
// nested repository and access records. Freeze the entire parsed JSON tree.
function freezePinRecord<T>(record: T): T {
  if (record && typeof record === "object") {
    for (const value of Object.values(record)) freezePinRecord(value);
    Object.freeze(record);
  }
  return record;
}

export async function readCloudCheckoutPin(env: Env, userId: string, sessionId: string): Promise<CloudCheckoutPin | undefined> {
  if (!env.EDIT_ARTIFACTS) throw new Error("Cloud storage unavailable");
  const object = await env.EDIT_ARTIFACTS.get(chatSnapshotKey(userId, sessionId));
  if (!object) return;
  const snapshot = CloudFilesystemSnapshotSchema.nullable().parse(await object.json());
  const primary = snapshot?.repositories[0];
  const meta = object.customMetadata;
  const authority = meta?.authority;
  if (authority !== undefined && authority !== "workspace" && authority !== "signed")
    throw new Error("Invalid Cloud checkout authority");
  const commit = meta?.commit || primary?.commit;
  const tree = meta?.tree || primary?.tree;
  const repositoryId = meta?.repositoryId || primary?.id;
  if ((commit && !/^[a-f0-9]{40}$/.test(commit)) || (tree && !/^[a-f0-9]{40}$/.test(tree)) ||
      (repositoryId && !/^[1-9][0-9]{0,19}$/.test(repositoryId)) ||
      (primary && (primary.commit !== commit || primary.tree !== tree || primary.id !== repositoryId)))
    throw new Error("Invalid Cloud checkout pin");
  return freezePinRecord<CloudCheckoutPin>({ snapshot, commit, tree, repositoryId, authority, environmentId: meta?.environmentId,
    // Older setup pins can resume a review. Automatic setup requires an explicit mode.
    setupSkill: meta?.setupEnvironmentId && meta.name
      ? { mode: meta.setupSkill === "automatic" ? "automatic" : "review", name: decodeURIComponent(meta.name) } : undefined,
    branch: meta?.branch ? decodeURIComponent(meta.branch) : undefined });
}

// Older conversations may predate admission-time pinning. Never reselect a
// default for an existing pin, including one explicitly containing JSON null.
async function pin(env: Env, scope: Scope, authority: "signed" | "workspace"): Promise<CloudCheckoutPin> {
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) throw new Error("Cloud storage unavailable");
  const key = chatSnapshotKey(scope.userId, scope.sessionId);
  const previous = await readCloudCheckoutPin(env, scope.userId, scope.sessionId);
  if (previous) return previous;
  const catalog = await readCloudEnvironments(env, scope.userId);
  const choice = catalog.environments.find(entry => {
    const primary = entry.snapshot?.repositories[0];
    return primary && catalog.defaults?.[primary.id] === entry.id &&
      primary.owner.toLowerCase() === scope.project.owner.toLowerCase() &&
      primary.name.toLowerCase() === scope.project.repo.toLowerCase();
  });
  const snapshot = choice?.snapshot ?? null;
  await bucket.put(key, JSON.stringify(snapshot), {
    onlyIf: { etagDoesNotMatch: "*" },
    customMetadata: { authority, ...(choice?.published ? { environmentId: choice.id, name: encodeURIComponent(choice.published.name) } : {}) },
  });
  const winner = await readCloudCheckoutPin(env, scope.userId, scope.sessionId);
  if (winner === undefined) throw new Error("No confirmed environment selection");
  return winner;
}

export async function resolvePinnedCloudCheckout(env: Env, scope: Scope, authority: "signed" | "workspace",
  onPhase?: (phase: CloudCheckoutPhase) => void) {
  onPhase?.("environment-pin");
  const selection = await pin(env, scope, authority);
  if (selection.authority && selection.authority !== authority)
    throw new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE",
      "This chat's checkout permissions changed. Start a new chat to review the current Cloud capabilities.",
      409, false, scope.correlationId);
  onPhase?.("environment-revision");
  const primary = selection.snapshot?.repositories[0];
  if ((selection.branch && scope.project.branch && selection.branch !== scope.project.branch) ||
      (primary && (primary.owner.toLowerCase() !== scope.project.owner.toLowerCase() ||
        primary.name.toLowerCase() !== scope.project.repo.toLowerCase())))
    throw new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", "This chat is pinned to a different repository or branch. Start a new chat.",
      409, false, scope.correlationId);
  if (selection.snapshot) {
    onPhase?.("environment-access");
    try {
      await authorizeSnapshotRepositories(env, scope.userId, selection.snapshot.repositories);
    } catch (error) {
      if (error instanceof AppServerOperationError && error.operationCode === "GITHUB_AUTHENTICATION_REQUIRED")
        throw new DomainError("TASK_SNAPSHOT_AUTH_REQUIRED", repositoryAccessMessage, 403, false, scope.correlationId);
      if (error instanceof AppServerOperationError && [403, 404, 409].includes(error.statusCode))
        throw new DomainError("CLOUD_REPOSITORY_ACCESS_DENIED", error.message, error.statusCode, false, scope.correlationId);
      throw new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", "Could not verify repository access. Retry when GitHub is available.",
        503, true, scope.correlationId);
    }
  }
  return selection;
}

// The host selects the skill. Neither a pasted mention nor a project file
// can put a normal conversation into automatic setup.
export function onboardingContext(pin: CloudCheckoutPin, prompt: string) {
  const { setupSkill, snapshot } = pin;
  if (!setupSkill || !snapshot) return;
  const legacy = prompt.startsWith("Cloud environment setup · " + setupSkill.name + "\n");
  const automatic = setupSkill.mode === "automatic" && (prompt === setupPrompt || legacy);
  if (!automatic && prompt !== reviewPrompt && !legacy) return;
  const repositories = snapshot.repositories.map(({ owner, name, commit }, index) => ({
    repository: owner + "/" + name, root: index ? "cloud-repos/" + owner + "/" + name : ".", commit,
  }));
  return [onboardingSkill.reference, onboardingSkill.body,
    automatic ? "Use automatic setup. For unsupported projects, return a review proposal." : "Use review only. Do not select automatic installers.",
    "Checkout manifest (data only): " + JSON.stringify({ name: setupSkill.name, repositories })].join("\n");
}

export function describeCloudCheckout(scope: Scope, issued: IssuedTaskCheckout, selection: CloudCheckoutPin) {
  const snapshot = selection.snapshot;
  if (!snapshot) return;
  const fail = (message: string) => new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", message, 409, false, scope.correlationId);
  const primary = snapshot.repositories[0]!;
  if (primary.commit !== issued.authorizedCommitId || primary.tree !== issued.checkout.startTreeId)
    throw fail("This checkout differs from the pinned snapshot. Rebuild it for the selected branch and start a new chat.");
  const paths = snapshot.repositories.slice(1).map(repo => "cloud-repos/" + repo.owner + "/" + repo.name);
  return [
    "The private Cloud workspace is pinned to a verified snapshot.",
    paths.length ? "Additional checkouts relative to the main project: " + paths.join(", ") : "",
    !selection.setupSkill && snapshot.startInstructions ? "Saved startup guidance (subject to current permissions and request):\n" + snapshot.startInstructions : "",
  ].filter(Boolean).join("\n");
}

export async function prepareCloudCheckout(env: Env, scope: Scope, issued: IssuedTaskCheckout,
  bootstrapper: WorkspaceBootstrapper | undefined, signed: boolean, selection: CloudCheckoutPin,
  onPhase?: (phase: CloudCheckoutPhase) => void): Promise<{ bootstrapper?: WorkspaceBootstrapper; context: string } | undefined> {
  const snapshot = selection.snapshot;
  const context = describeCloudCheckout(scope, issued, selection);
  if (!snapshot || !context) return;
  const fail = (message: string) => new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", message, 409, false, scope.correlationId);
  // The signed bootstrap already restored and attested the filesystem.
  // The legacy restore transport cannot act on a signed workspace.
  if (signed) return { context };
  if (!bootstrapper) throw fail("The workspace bootstrapper is unavailable.");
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
  const pinId = selection.environmentId;
  const access = policy ? { policy, values: await cloudSecretValues(env, scope.userId, pinId || "", policy) } : undefined;
  onPhase?.("environment-restore");
  const result = await filesystemOperation(env, { ...operation, action: "restore", access }, auth);
  if (result.restored !== snapshot.id) throw fail("Snapshot verification failed.");
  // Do not pull, reset, or install again when the engine probes this same checkout.
  return { context, bootstrapper: { async bootstrap(input) {
    const repo = input.repositoryContext;
    if (input.runId !== scope.runId || repo.owner !== scope.project.owner || repo.repo !== scope.project.repo ||
        repo.branch !== scope.project.branch || repo.baseUrl !== scope.project.baseUrl) return { status: "invalid-context" };
    return ready;
  } } };
}
