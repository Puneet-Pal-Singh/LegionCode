import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  CloudEnvironmentCatalogSchema,
  type CloudEnvironmentCatalog,
  type CloudEnvironmentChange,
} from "@repo/platform-protocol";
import type { GitHubAPIClient } from "@legioncode/github-bridge";
import { archivePrefix } from "../secure-execution/SecureExecutionSessionClient";
import { buildEnvironment } from "./CloudFilesystem";
import type { Env } from "../../types/ai";

function conflict(message = "Cloud environments changed. Reload before saving again.") {
  return new AppServerOperationError(409, "conflict", message);
}

// The authenticated account owns one catalog. Never derive a storage key from a
// client-provided workspace, repository name, or environment ID.
async function readCatalog(env: Env, userId: string) {
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) throw new AppServerOperationError(503, "server_unavailable", "Cloud environment storage is unavailable");
  const key = "cloud-environments/" + encodeURIComponent(userId) + "/catalog.json";
  const object = await bucket.get(key);
  const catalog: CloudEnvironmentCatalog = object
    ? CloudEnvironmentCatalogSchema.parse(await object.json())
    : { revision: null, environments: [] };
  return { bucket, key, etag: object?.etag, catalog };
}

export function chatSnapshotKey(userId: string, sessionId: string) {
  return "cloud-environments/" + encodeURIComponent(userId) + "/chats/" + encodeURIComponent(sessionId) + ".json";
}

export async function readCloudEnvironments(env: Env, userId: string) {
  return (await readCatalog(env, userId)).catalog;
}

export async function changeCloudEnvironment(
  env: Env, userId: string, client: Pick<GitHubAPIClient, "getRepository" | "getBranchSha">,
  change: CloudEnvironmentChange, primaryId: string, branch: string,
) {
  const { bucket, key, etag, catalog } = await readCatalog(env, userId);
  if (catalog.revision !== change.revision) throw conflict();
  const entries = catalog.environments;
  const existing = entries.find(entry => entry.id === change.id);
  if (change.id && !existing) throw conflict();
  const defaults = catalog.defaults ??= {};
  const previousBuild = existing?.prepared?.id;
  let candidate: string | undefined;
  if (change.action === "select") {
    if (!change.id) delete defaults[primaryId];
    else {
      if (!existing?.snapshot || existing.snapshot.repositories[0]?.id !== primaryId)
        throw conflict("Build the environment for this project before selecting it.");
      defaults[primaryId] = change.id;
    }
  } else if (change.action === "delete") {
    for (const [repo, id] of Object.entries(defaults)) if (id === change.id) delete defaults[repo];
    catalog.environments = entries.filter(entry => entry.id !== change.id);
  } else {
    const draft = change.action === "save" ? change.draft : existing?.draft;
    if (!draft) throw conflict();
    if (!existing && entries.length >= 16) throw conflict("You can save up to 16 Cloud environments.");
    if (entries.some(entry => entry !== existing &&
      [entry.draft.name, entry.published?.name].some(name => name?.toLowerCase() === draft.name.toLowerCase()))) {
      throw conflict("Choose a different environment name.");
    }
    // Check every repository again on publish, including previously saved drafts.
    for (const [index, repo] of draft.repositories.entries()) {
      const authorized = await client.getRepository(repo.owner, repo.name);
      if (String(authorized.id) !== repo.id || authorized.owner.login !== repo.owner || authorized.name !== repo.name)
        throw conflict("A selected GitHub repository changed. Select it again.");
      if (change.action === "publish") {
        const pinned = existing?.prepared?.repositories[index];
        const ref = index === 0 ? branch : authorized.default_branch;
        if (!pinned || pinned.id !== repo.id || pinned.commit !== await client.getBranchSha(repo.owner, repo.name, ref))
          throw conflict("The checkout changed. Build and verify this draft again before publishing.");
      }
    }
    if (existing) {
      if (change.action === "setup") {
        if (draft.repositories[0]?.id !== primaryId) throw conflict("Open the primary project before setup.");
        // Pin a clean checkout for this setup chat alone. Never run a proposed installer here.
        const snapshot = await buildEnvironment(env, userId, { ...draft, installScript: "", startInstructions: "" }, branch);
        const sameRevision = (await bucket.head(key))?.etag === etag;
        const written = sameRevision && await bucket.put(chatSnapshotKey(userId, change.sessionId), JSON.stringify(snapshot),
          { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: { setupEnvironmentId: existing.id } });
        if (!written) {
          await bucket.delete(archivePrefix(userId) + snapshot.id + ".tar.zst");
          throw conflict("The draft changed or that chat already has a checkout. Reload to create a new setup chat.");
        }
        return catalog;
      }
      if (change.action === "build") {
        if (draft.repositories[0]?.id !== primaryId) throw conflict("Open the primary project before building.");
        const snapshot = await buildEnvironment(env, userId, draft, branch);
        candidate = archivePrefix(userId) + snapshot.id + ".tar.zst";
        existing.prepared = { ...snapshot, startInstructions: draft.startInstructions };
      } else if (change.action === "publish") {
        const prepared = existing.prepared;
        if (!prepared || draft.repositories[0]?.id !== primaryId || prepared.repositories.length !== draft.repositories.length)
          throw conflict("Open the primary project and verify this draft before publishing.");
        if (!await bucket.head(archivePrefix(userId) + prepared.id + ".tar.zst"))
          throw conflict("The prepared snapshot is unavailable. Build this draft again.");
        existing.published = draft;
        existing.snapshot = prepared;
        delete existing.prepared;
        for (const [repo, id] of Object.entries(defaults)) if (id === existing.id && repo !== primaryId) delete defaults[repo];
      } else if (JSON.stringify(existing.draft) !== JSON.stringify(draft)) {
        delete existing.prepared;
        existing.draft = draft;
      }
    } else {
      entries.unshift({ id: crypto.randomUUID(), draft });
    }
  }
  catalog.revision = crypto.randomUUID();
  const written = await bucket.put(key, JSON.stringify(catalog), {
    onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" },
  });
  if (!written) {
    if (candidate) await bucket.delete(candidate);
    throw conflict();
  }
  // Only unpublished candidates are disposable. Chats can still pin old publications.
  if (previousBuild && change.action !== "publish" && (change.action === "delete" || previousBuild !== existing?.prepared?.id)) {
    await bucket.delete(archivePrefix(userId) + previousBuild + ".tar.zst");
  }
  return catalog;
}
