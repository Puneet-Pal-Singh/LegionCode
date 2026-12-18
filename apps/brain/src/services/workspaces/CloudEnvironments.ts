import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  CloudEnvironmentCatalogSchema,
  type CloudEnvironmentCatalog,
  type CloudEnvironmentChange,
} from "@repo/platform-protocol";
import type { GitHubAPIClient } from "@legioncode/github-bridge";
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

export async function readCloudEnvironments(env: Env, userId: string) {
  return (await readCatalog(env, userId)).catalog;
}

export async function changeCloudEnvironment(
  env: Env, userId: string, client: Pick<GitHubAPIClient, "getRepository">,
  change: CloudEnvironmentChange,
) {
  const { bucket, key, etag, catalog } = await readCatalog(env, userId);
  if (catalog.revision !== change.revision) throw conflict();
  const entries = catalog.environments;
  const existing = entries.find(entry => entry.id === change.id);
  if (change.id && !existing) throw conflict();
  if (change.action === "delete") {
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
    for (const repo of draft.repositories) {
      const authorized = await client.getRepository(repo.owner, repo.name);
      if (String(authorized.id) !== repo.id) throw conflict("A selected GitHub repository changed. Select it again.");
    }
    if (existing) {
      if (change.action === "publish") existing.published = draft;
      else existing.draft = draft;
    } else {
      entries.unshift({ id: crypto.randomUUID(), draft });
    }
  }
  catalog.revision = crypto.randomUUID();
  const written = await bucket.put(key, JSON.stringify(catalog), {
    onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" },
  });
  if (!written) throw conflict();
  return catalog;
}
