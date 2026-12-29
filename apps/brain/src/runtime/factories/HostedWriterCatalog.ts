import type { NativeProviderBindingScope } from "@repo/persistence";
import { containsTeamCredential, ModelIdSchema } from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import type { Env } from "../../types/ai";
import { hasUserCloudAccess } from "../../services/AuthService";
import { createPostgresProviderConfigService } from "../../services/providers/stores/PostgresStoreFactory";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";
import { resolveSessionRepositoryContext } from "../../services/workspaces/SessionRepositoryContext";
import { composeHostedHarnessOperations } from "../../integration/app-server/HostedHarnessOperations";
import { savedReviewReadiness } from "./HostedSavedReview";

type External = "codex" | "claude" | "opencode";
export type WriterQuery = { harness: "native" | External; providerId?: string; modelId?: string };
type Target = {
  harness: "native"; providerId: string; modelId: string; admissionId: string;
} | {
  harness: External; instanceId: string; connectionId: string; accountRevision: string; modelId: string;
};

export type WriterProject = { repository: string; branch: string; environmentId: string; baseCommit: string };
export type WriterOption = { target: Target; revision: string };

async function nativeTargets(env: Env, claim: NativeProviderBindingScope, query: WriterQuery, signal: AbortSignal): Promise<WriterOption[]> {
  const parsed = ProviderIdSchema.safeParse(query.providerId);
  if (!parsed.success || parsed.data === "axis") return [];
  const providerId = parsed.data;
  const config = createPostgresProviderConfigService(env, claim.userId, claim.workspaceId, claim.runId);
  const admissionId = await config.writerAdmission(providerId);
  if (!admissionId) return [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  const options: WriterOption[] = [];
  // Exact model requests must also work beyond the first picker page.
  for (let i = 0; i < 16; i++) {
    signal.throwIfAborted();
    const page = await config.getDiscoveredModels(providerId, { view: "all", surface: "picker", limit: 200, cursor });
    if (page.providerId !== providerId || page.metadata.status !== "available") return [];
    for (const model of page.models) {
      if (model.providerId !== providerId || model.availability !== "available" ||
          (query.modelId && query.modelId !== model.id)) continue;
      options.push({ target: { harness: "native", providerId, modelId: model.id, admissionId }, revision: admissionId });
    }
    if (!page.page.hasMore || options.length >= (query.modelId ? 1 : 24)) return options;
    cursor = page.page.nextCursor;
    if (!cursor || seen.has(cursor)) return [];
    seen.add(cursor);
  }
  return [];
}

async function externalTargets(env: Env, request: Request, claim: NativeProviderBindingScope,
  environmentId: string, harness: External): Promise<WriterOption[]> {
  const scope = { workspaceId: claim.workspaceId, environmentId };
  const operations = composeHostedHarnessOperations(request, env, claim.userId, environmentId);
  const { instances } = await operations.status(scope);
  const matches = instances.filter(item => item.workspaceId === scope.workspaceId &&
    item.environmentId === environmentId && item.harness === harness && item.state === "ready" &&
    item.connectionId && item.capabilities.approvals && item.runtimeVersion && item.protocolVersion);
  const instance = matches[0];
  if (matches.length !== 1 || !instance?.connectionId) return [];
  const { instanceId, connectionId, runtimeVersion, protocolVersion } = instance;
  const result = await operations.models({ ...scope, instanceId, connectionId });
  const { accountRevision } = result;
  if (!accountRevision || result.availability !== "available" || result.workspaceId !== scope.workspaceId ||
      result.environmentId !== environmentId || result.instanceId !== instanceId || result.connectionId !== connectionId) return [];
  const revision = JSON.stringify([runtimeVersion, protocolVersion, accountRevision]);
  return result.models.filter(model => !model.publicFree).map(({ id: modelId }) => ({
    target: { harness, instanceId, connectionId, accountRevision, modelId }, revision,
  }));
}

// The tool can narrow the catalog, never name an account, repository or checkout.
export async function writerOptions(env: Env, claim: NativeProviderBindingScope, project: WriterProject,
  query: WriterQuery, signal: AbortSignal): Promise<WriterOption[]> {
  const { userId, workspaceId, sessionId, threadId, runId } = claim;
  const { repository, branch, environmentId } = project;
  const request = new Request("https://team.internal/writers", { signal });
  if (!branch || branch.length > 200 || !/^[\w./-]+$/u.test(branch) || !/^[\w.-]+\/[\w.-]+$/u.test(repository) ||
      containsTeamCredential(branch, repository) || env.APP_SERVER_ENVIRONMENT_ID !== environmentId ||
      !await hasUserCloudAccess(request, env, userId) ||
      await savedReviewReadiness(env, claim, environmentId) !== "ready") return [];
  const { sessions } = await withTranscriptRepository(env, repo => repo.listSessions(userId, sessionId));
  const parent = sessions.find(row => row.id === sessionId);
  if (!parent || parent.userId !== userId || parent.workspaceId !== workspaceId || parent.threadId !== threadId ||
      parent.activeRunId !== runId || parent.archivedAt || parent.writer || parent.repository !== repository) return [];
  const source = await resolveSessionRepositoryContext({ env, userId, workspaceId, sessionId });
  if (!source || source.repositoryBranch !== branch ||
      (source.repositoryOwner + "/" + source.repositoryName).toLowerCase() !== repository.toLowerCase()) return [];
  signal.throwIfAborted();
  const rows = query.harness === "native" ? await nativeTargets(env, claim, query, signal)
    : query.providerId ? [] : await externalTargets(env, request, claim, environmentId, query.harness);
  signal.throwIfAborted();
  const matches = rows.filter(({ target }) => (!query.modelId || query.modelId === target.modelId) &&
    ModelIdSchema.safeParse(target.modelId).success && !containsTeamCredential(target.modelId));
  if (new Set(matches.map(row => row.target.modelId)).size !== matches.length) return [];
  return matches.slice(0, 24);
}
