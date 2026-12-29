import { z } from "zod";
import { CloudFilesystemSnapshotSchema, type CloudFilesystemSnapshot, type ResumeWorkspaceSnapshotRef, type WorkspaceSnapshot } from "@repo/platform-protocol";
import { AppServerOperationError } from "@legioncode/app-server/server";
import type { WorkspaceBootstrapper } from "@legioncode/execution-engine/runtime";
import { DomainError } from "../../domain/errors";
import { chatSnapshotKey, cloudSecretValues, readCloudEnvironments, verifyCloudSecretReferences } from "../../services/workspaces/CloudEnvironments";
import { authorizeSnapshotRepositories, repositoryAccessMessage } from "../../services/workspaces/CloudFilesystem";
import { filesystemOperation, resolveSecureCloudAuthority, SecureExecutionSessionClient, type SecureExecutionSessionHandle } from "../../services/secure-execution/SecureExecutionSessionClient";
import type { Env } from "../../types/ai";
import type { RuntimeRunMode } from "../../services/chat/RuntimeRunMode";
import type { PreparedRestoreAuthority } from "../../services/edit-artifacts/SecureGitArtifactClient";
import type { IssuedTaskCheckout } from "./TaskCheckoutIssuer";

type Project = { owner: string; repo: string; branch?: string; baseUrl?: string };
type Scope = { userId: string; sessionId: string; runId: string; correlationId: string; project: Project };
export type CloudCheckoutPhase = "environment-pin" | "environment-revision" | "environment-access" |
  "environment-session" | "environment-network" | "environment-bootstrap" | "environment-secrets" | "environment-restore";

type Checkout = IssuedTaskCheckout["checkout"];
type CheckoutGuards = {
  issuedCheckout: Checkout;
  resolveActiveCheckout(): Promise<Checkout>;
  assertCanDispatch(): void;
  verifyResumedPlan?(): Promise<void>;
  restoreBuildSignal?: AbortSignal;
};

export function sameCheckout(row: Checkout, expected: Checkout) {
  return row.workspaceId === expected.workspaceId && row.threadId === expected.threadId &&
    row.turnId === expected.turnId && row.runAttemptId === expected.runAttemptId &&
    row.checkoutId === expected.checkoutId && row.snapshotId === expected.snapshotId &&
    row.secureSessionId === expected.secureSessionId && row.leaseId === expected.leaseId &&
    row.sandboxId === expected.sandboxId && row.generation === expected.generation &&
    row.filesystemRoot === expected.filesystemRoot && row.gitDir === expected.gitDir &&
    row.indexFile === expected.indexFile && row.workingBranch === expected.workingBranch &&
    row.startTreeId === expected.startTreeId;
}

export function checkoutAuthority(env: Env, sessionId: string, runId: string, issued: IssuedTaskCheckout,
  unavailable: () => DomainError, policy: "serialized" | "prepared") {
  const { workspaceScope: scope, checkout } = issued;
  if (checkout.status !== "active" || scope.runId !== runId || scope.root !== checkout.filesystemRoot ||
      scope.workspaceId !== checkout.workspaceId || scope.threadId !== checkout.threadId ||
      scope.turnId !== checkout.turnId || scope.runAttemptId !== checkout.runAttemptId) throw unavailable();
  const { secureSessionId, leaseId, sandboxId, generation } = checkout;
  const schema = z.object({
    expiresAt: z.number().int().safe().positive(),
    owner: z.literal(secureSessionId),
    correlationId: z.string().optional(),
    mutationMode: policy === "serialized" ? z.literal("serialized") : z.enum(["serialized", "read_only"]),
    workspaceScope: z.object({
      runId: z.literal(scope.runId), workspaceId: z.literal(scope.workspaceId),
      threadId: z.literal(scope.threadId), turnId: z.literal(scope.turnId),
      runAttemptId: z.literal(scope.runAttemptId), root: z.literal(scope.root),
    }),
  });
  return {
    verify(session: SecureExecutionSessionHandle, now: number) {
      const lease = session.lease;
      const binding = schema.safeParse(lease);
      if (session.nativeSandboxBinding || lease.executionDomainDigest !== undefined ||
          !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= now ||
          !binding.success || binding.data.expiresAt <= now ||
          session.sessionId !== secureSessionId || lease.leaseId !== leaseId ||
          lease.sandboxId !== sandboxId || lease.generation !== generation) throw unavailable();
      return binding.data;
    },
    // Each client memoizes its first borrow. Never reuse it as proof of liveness.
    borrow: () => new SecureExecutionSessionClient(env, sessionId, scope.runId, scope,
      { secureSessionId, leaseId, sandboxId, generation }).borrowOriginal(),
  };
}

export async function readChatPin(env: Env, userId: string, sessionId: string) {
  return (await readCloudCheckoutPin(env, userId, sessionId))?.snapshot;
}

export function matchesResumeBase(base: WorkspaceSnapshot, ref: ResumeWorkspaceSnapshotRef) {
  return base.provenance.kind === "authorized_repository" && base.provenance.authorizedByUserId === ref.userId &&
    base.workspaceId === ref.workspaceId && base.snapshotId === ref.baseSnapshotId &&
    base.authorizedCommitId === ref.baseCommitSha;
}

export function matchesResumeRepository(base: WorkspaceSnapshot, owner: string, name: string) {
  return base.repository.owner?.toLowerCase() === owner.toLowerCase() &&
    base.repository.name.toLowerCase() === name.toLowerCase();
}

// A fresh signed or prepared checkout can only reproduce the authorized base.
// Existing checkouts instead require live evidence and may already contain edits.
export function matchesFreshPlanBase(base: WorkspaceSnapshot, ref: ResumeWorkspaceSnapshotRef,
  signed: boolean, prepared: CloudFilesystemSnapshot | null | undefined) {
  const primary = prepared?.repositories[0];
  return base.authorizedTreeId === ref.terminalTreeSha &&
    (!prepared || (!signed && primary?.commit === ref.baseCommitSha && primary.tree === ref.terminalTreeSha &&
      matchesResumeRepository(base, primary.owner, primary.name)));
}

async function defaultEnvironment(env: Env, userId: string, project: Project) {
  const catalog = await readCloudEnvironments(env, userId);
  return catalog.environments.find(entry => {
    const primary = entry.snapshot?.repositories[0];
    return primary && catalog.defaults?.[primary.id] === entry.id &&
      primary.owner.toLowerCase() === project.owner.toLowerCase() &&
      primary.name.toLowerCase() === project.repo.toLowerCase();
  });
}

export async function verifyResumeEnvironment(env: Env, mode: RuntimeRunMode, userId: string, sessionId: string, project: Project,
  base: WorkspaceSnapshot, ref: ResumeWorkspaceSnapshotRef) {
  // A stored null snapshot explicitly selects the ordinary checkout.
  const pinned = await readCloudCheckoutPin(env, userId, sessionId);
  const authority = await resolveSecureCloudAuthority(env);
  if (pinned?.authority && pinned.authority !== authority) return false;
  const signed = authority === "signed";
  if (mode === "build" && (signed || (pinned?.branch && project.branch && pinned.branch !== project.branch) ||
      (ref.byteLength === 0) !== (ref.terminalTreeSha === base.authorizedTreeId))) return false;
  const selection = pinned ?? await defaultEnvironment(env, userId, project);
  const prepared = selection?.snapshot;
  if (mode === "build") {
    // Build restores the patch on the authorized base before attaching the environment.
    const primary = prepared?.repositories[0];
    if (prepared && (!primary || primary.commit !== base.authorizedCommitId ||
        primary.tree !== base.authorizedTreeId || !matchesResumeRepository(base, primary.owner, primary.name))) return false;
  } else if ((signed || prepared) && !matchesFreshPlanBase(base, ref, signed, prepared)) return false;
  if (prepared) {
    await authorizeSnapshotRepositories(env, userId, prepared.repositories);
    await verifyCloudSecretReferences(env, userId, pinned?.environmentId ?? ("id" in selection ? selection.id : undefined), prepared.access);
  }
  return true;
}

export type CloudCheckoutPin = {
  snapshot: CloudFilesystemSnapshot | null;
  environmentId?: string;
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
  const choice = await defaultEnvironment(env, scope.userId, scope.project);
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

export function describeCloudCheckout(scope: Scope, issued: IssuedTaskCheckout, selection: CloudCheckoutPin) {
  const snapshot = selection.snapshot;
  if (!snapshot) return;
  const fail = (message: string) => new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", message, 409, false, scope.correlationId);
  if (issued.savedPlan) throw fail("This checkout policy does not support prepared environments.");
  const primary = snapshot.repositories[0]!;
  if (primary.commit !== issued.authorizedCommitId || primary.tree !== issued.checkout.startTreeId)
    throw fail("This checkout differs from the pinned snapshot. Rebuild it for the selected branch and start a new chat.");
  const paths = snapshot.repositories.slice(1).map(repo => "cloud-repos/" + repo.owner + "/" + repo.name);
  return [
    "The private Cloud workspace is pinned to a verified snapshot.",
    paths.length ? "Additional checkouts relative to the main project: " + paths.join(", ") : "",
    snapshot.startInstructions ? "Saved startup guidance (subject to current permissions and request):\n" + snapshot.startInstructions : "",
  ].filter(Boolean).join("\n");
}

export async function prepareCloudCheckout(env: Env, scope: Scope, issued: IssuedTaskCheckout,
  bootstrapper: WorkspaceBootstrapper | undefined, signed: boolean, selection: CloudCheckoutPin, guards: CheckoutGuards,
  onPhase?: (phase: CloudCheckoutPhase) => void): Promise<{ bootstrapper?: WorkspaceBootstrapper; context: string;
    inspectRestoredBuild?: PreparedRestoreAuthority; verifyReady?: () => Promise<void> } | undefined> {
  const snapshot = selection.snapshot;
  const context = describeCloudCheckout(scope, issued, selection);
  if (!snapshot || !context) return;
  const fail = (message: string) => new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", message, 409, false, scope.correlationId);
  // The signed bootstrap already restored and attested the filesystem.
  // The legacy restore transport cannot act on a signed workspace.
  if (signed) return { context };
  if (!bootstrapper) throw fail("The workspace bootstrapper is unavailable.");
  onPhase?.("environment-session");
  const { checkout } = issued;
  const unavailable = () => fail("The prepared checkout lease is no longer available.");
  if (!sameCheckout(guards.issuedCheckout, checkout)) throw unavailable();
  const { verify, borrow } = checkoutAuthority(env, scope.sessionId, scope.runId, issued, unavailable, "prepared");
  const request = { runId: scope.runId, repositoryContext: scope.project, mode: "read_only" as const };
  const { assertCanDispatch, resolveActiveCheckout } = guards;
  const readOriginal = async () => {
    assertCanDispatch();
    try {
      const current = await resolveActiveCheckout();
      assertCanDispatch();
      if (current.status !== "active" || !sameCheckout(current, checkout)) throw unavailable();
      return await borrow();
    } catch {
      assertCanDispatch();
      throw unavailable();
    }
  };
  const session = await readOriginal();
  assertCanDispatch();
  const original = verify(session, Date.now());
  const verifyReady = async () => {
    const live = await readOriginal();
    assertCanDispatch();
    const lease = verify(live, Date.now());
    if (live.token !== session.token || live.expiresAt !== session.expiresAt ||
        lease.expiresAt !== original.expiresAt || lease.mutationMode !== original.mutationMode ||
        lease.correlationId !== original.correlationId) throw unavailable();
  };
  if (guards.verifyResumedPlan && issued.issuance.kind === "existing") {
    // Never bootstrap or merge a prepared layer into an unverified original.
    await guards.verifyResumedPlan();
    await verifyReady();
    assertCanDispatch();
  }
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
  assertCanDispatch();
  onPhase?.("environment-bootstrap");
  const ready = await bootstrapper.bootstrap(request);
  if (ready.status !== "ready") throw fail("Could not prepare the primary repository for the snapshot.");
  assertCanDispatch();
  if (guards.verifyResumedPlan && issued.issuance.kind === "new") {
    await guards.verifyResumedPlan();
    await verifyReady();
    assertCanDispatch();
  }
  onPhase?.("environment-secrets");
  const pinId = selection.environmentId;
  const access = policy ? { policy, values: await cloudSecretValues(env, scope.userId, pinId || "", policy) } : undefined;
  assertCanDispatch();
  let inspectRestoredBuild: PreparedRestoreAuthority | undefined;
  if (guards.restoreBuildSignal) {
    // Restore against the clean primary before the layer adds ignored files.
    // The layer merge refuses collisions and never replaces checkout files.
    if (!issued.restoreWorkspaceProgress || original.mutationMode !== "serialized") throw unavailable();
    await verifyReady();
    const authority: PreparedRestoreAuthority = {
      signal: guards.restoreBuildSignal,
      prepared: { id: snapshot.id, sha256: snapshot.sha256,
        network: policy ? (policy.unrestricted ? "open" : "restricted") : null },
    };
    await issued.restoreWorkspaceProgress(assertCanDispatch, authority);
    inspectRestoredBuild = { ...authority, inspectOnly: true };
    await verifyReady();
    assertCanDispatch();
  }
  onPhase?.("environment-restore");
  const result = await filesystemOperation(env, { ...operation, action: "restore", access }, auth);
  if (result.restored !== snapshot.id) throw fail("Snapshot verification failed.");
  // Do not pull, reset, or install again when the engine probes this same checkout.
  await verifyReady();
  return { context, verifyReady, inspectRestoredBuild, bootstrapper: { async bootstrap(input) {
    const repo = input?.repositoryContext;
    if (!repo || input.runId !== scope.runId || repo.owner !== scope.project.owner || repo.repo !== scope.project.repo ||
        repo.branch !== scope.project.branch || repo.baseUrl !== scope.project.baseUrl) return { status: "invalid-context" };
    if (input.mode !== "read_only" && input.mode !== "mutation" && input.mode !== "git_write")
      return { status: "invalid-context" };
    if (original.mutationMode === "read_only" && input.mode !== "read_only") return { status: "invalid-context" };
    try {
      await verifyReady();
      return ready;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return { status: "sync-failed", message: error.message };
    }
  } } };
}
