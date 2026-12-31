import { AppServerOperationError } from "@legioncode/app-server/server";
import { CloudFilesystemSnapshotSchema, type CloudFilesystemSnapshot, type HostedSessionCreateRequest } from "@repo/platform-protocol";
import type { Env } from "../../types/ai";
import { archivePrefix, resolveSecureCloudAuthority } from "../secure-execution/SecureExecutionSessionClient";
import { withTranscriptRepository } from "../sessions/TranscriptPersistenceFactory";
import { withTurnAdmissionRepository } from "../turn-admissions/TurnAdmissionPersistenceFactory";
import { chatSnapshotKey, readCloudEnvironments } from "./CloudEnvironments";
import { authorizeSnapshotRepositories } from "./CloudFilesystem";
import { withWorkspaceRepository } from "./WorkspacePersistenceFactory";

function changed(message = "Cloud destination changed. Reload the project and confirm the branch and environment.") {
  return new AppServerOperationError(409, "conflict", message, "CLOUD_DESTINATION_CHANGED", false);
}

/** Desktop creates on Send. Web already owns an idle draft before the user chooses a branch. */
export async function pinCloudDestination(env: Env, userId: string, body: HostedSessionCreateRequest, draft = false,
  beforePin?: () => Promise<void>) {
  const { sessionId, workspaceId, destination } = body;
  if (!workspaceId || !destination || !body.repository) throw changed();
  const configuration = await withWorkspaceRepository(env, store => store.findWorkspaceConfiguration(userId, workspaceId));
  const { repositoryId, branch, environmentId, snapshotId, revision } = destination;
  if (!configuration || configuration.workspace.userId !== userId || configuration.workspace.id !== workspaceId ||
      configuration.workspace.status !== "active" || configuration.workspace.repoId !== configuration.repository.id ||
      configuration.repository.provider !== "github" || configuration.repository.providerRepoId !== repositoryId ||
      configuration.repository.fullName !== body.repository) throw changed();

  const session = await withTranscriptRepository(env, store => store.findSessionScope(userId, { sessionId }));
  if (draft && !session || session && (session.userId !== userId || session.id !== sessionId ||
      session.repository !== body.repository || session.workspaceId !== workspaceId ||
      session.threadId || body.runId && session.activeRunId && body.runId !== session.activeRunId)) throw changed();
  const activeRunId = session?.activeRunId;
  if (activeRunId && await withTurnAdmissionRepository(env, store =>
    store.getBySessionAndRunId(sessionId, activeRunId))) throw changed("This chat has already started. Open it to continue.");

  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) throw new AppServerOperationError(503, "server_unavailable", "Cloud environment storage is unavailable.", "CLOUD_DESTINATION_STORAGE", true);
  const authority = await resolveSecureCloudAuthority(env).catch(() => {
    throw new AppServerOperationError(503, "server_unavailable", "Cloud checkout authorization is unavailable. Retry later.",
      "CLOUD_DESTINATION_AUTHORITY", true);
  });
  if (destination.authority && destination.authority !== authority) throw changed("Cloud execution capabilities changed. Reload the destination.");
  const key = chatSnapshotKey(userId, sessionId);
  const { owner, name } = configuration.repository;
  const preflight = async (snapshot: CloudFilesystemSnapshot | null, ref?: string) => {
    if (snapshot && !await bucket.head(archivePrefix(userId) + snapshot.id + ".tar.zst"))
      throw changed("The saved checkout is unavailable. Rebuild it or choose another environment.");
    const repos = snapshot?.repositories ?? [{ id: repositoryId, owner, name }];
    if (repos[0]?.id !== repositoryId || repos[0].owner !== owner || repos[0].name !== name) throw changed();
    try {
      const { repositories } = await authorizeSnapshotRepositories(env, userId, repos, ref);
      return repositories[0];
    } catch (error) {
      if (!(error instanceof AppServerOperationError)) throw error;
      throw new AppServerOperationError(error.statusCode, error.code, error.message, "CLOUD_DESTINATION_ACCESS", error.retryable);
    }
  };
  const matchesPin = async () => {
    const object = await bucket.get(key);
    if (!object) return false;
    const pin = object.customMetadata;
    if (pin?.authority && pin.authority !== authority) throw changed("This checkout requires its original execution policy.");
    const snapshot = CloudFilesystemSnapshotSchema.nullable().parse(await object.json());
    // Setup has its own previously verified, clean checkout. Never replace it with a project default.
    const setup = draft && pin?.setupEnvironmentId && snapshot?.repositories[0]?.id === repositoryId &&
      (!pin.branch || pin.branch === encodeURIComponent(branch));
    if (!setup && (pin?.workspaceId !== workspaceId || pin.repositoryId !== repositoryId || pin.branch !== encodeURIComponent(branch) ||
        (pin.environmentId ?? null) !== environmentId || (snapshot?.id ?? null) !== snapshotId))
      throw changed("This chat already has a different checkout. Start a new chat to change it.");
    // Recheck permissions on retry without resolving a newer branch tip.
    await preflight(snapshot);
    return true;
  };
  if (await matchesPin()) return;
  if (configuration.workspace.lastSelectedBranch !== branch) throw changed();

  const catalog = await readCloudEnvironments(env, userId);
  if (catalog.revision !== revision) throw changed();
  const entry = catalog.environments.find(item => item.id === environmentId);
  const snapshot = entry?.snapshot ?? null;
  if (environmentId && (!entry?.published || snapshot?.id !== snapshotId || snapshot.repositories[0]?.id !== repositoryId))
    throw changed("Rebuild and publish the selected environment for this repository.");
  const primary = await preflight(snapshot, branch);
  if (!primary || snapshot && (primary.commit !== snapshot.repositories[0]?.commit || primary.tree !== snapshot.repositories[0]?.tree))
    throw changed("The selected branch differs from the published checkout. Rebuild it or select the default environment.");

  await beforePin?.();
  const saved = await bucket.put(key, JSON.stringify(snapshot), {
    onlyIf: { etagDoesNotMatch: "*" },
    customMetadata: {
      authority, workspaceId, repositoryId, branch: encodeURIComponent(branch), revision: revision ?? "",
      commit: primary.commit, tree: primary.tree,
      ...(entry?.published ? { environmentId: entry.id, name: encodeURIComponent(entry.published.name) } : {}),
    },
  });
  if (!saved && !await matchesPin()) throw changed();
}
