import { AppServerOperationError, type AppServerComposition } from "@legioncode/app-server/server";
import { CloudFilesystemSnapshotSchema, CloudInspectionResultSchema } from "@repo/platform-protocol";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";
import { filesystemOperation } from "../../services/secure-execution/SecureExecutionSessionClient";
import { chatSnapshotKey, cloudSecretValues, readCloudEnvironments } from "../../services/workspaces/CloudEnvironments";
import { authorizeSnapshotRepositories } from "../../services/workspaces/CloudFilesystem";
import type { Env } from "../../types/ai";
import { resolveOwnedCheckoutExecution } from "./OwnedCheckoutExecution";

export function composeCloudInspection(request: Request, env: Env, owner: string):
  NonNullable<AppServerComposition["inspectCheckout"]> {
  return async ({ sessionId, runId, operation }) => {
    const session = await withTranscriptRepository(env, store => store.findSessionScope(owner, { sessionId }));
    if (!session || session.id !== sessionId || session.userId !== owner)
      throw new AppServerOperationError(404, "not_found", "Chat unavailable.");
    if (!env.EDIT_ARTIFACTS) throw new AppServerOperationError(503, "server_unavailable", "Cloud storage unavailable.");
    const pinned = await env.EDIT_ARTIFACTS.get(chatSnapshotKey(owner, sessionId));
    const snapshot = pinned ? CloudFilesystemSnapshotSchema.nullable().parse(await pinned.json()) : null;
    if (operation.kind === "describe") {
      const entries = snapshot ? (await readCloudEnvironments(env, owner)).environments : [];
      const publication = snapshot && entries.find(item => item.snapshot?.id === snapshot.id);
      const setup = entries.find(item => item.id === pinned?.customMetadata?.setupEnvironmentId);
      const metadata = pinned?.customMetadata;
      const name = metadata?.name ? decodeURIComponent(metadata.name) : setup?.draft.name ?? publication?.published?.name;
      return { kind: "describe", name, setupEnvironmentId: setup?.id,
        ...(operation.details && snapshot && {
          environmentId: metadata?.environmentId ?? publication?.id,
          snapshotId: snapshot.id,
          revisions: snapshot.repositories.map(repo => repo.commit),
        }),
        repositories: snapshot?.repositories.map(repo => repo.owner + "/" + repo.name) ?? [] };
    }
    if (operation.kind === "changes" && operation.index && !snapshot?.repositories[operation.index])
      throw new AppServerOperationError(404, "not_found", "Repository unavailable.");
    const opening = operation.kind === "changes" || operation.action === "open";
    const access = opening && snapshot ? await authorizeSnapshotRepositories(env, owner, snapshot.repositories) : null;
    const saved = snapshot ? { ...snapshot, startInstructions: undefined } : null;
    if (runId) {
      // The original attached checkout is the only valid target for an existing run.
      const execution = await resolveOwnedCheckoutExecution(request, env, owner, { sessionId, runId });
      if (execution.nativeGitIdentity || execution.session.lease.executionDomainDigest)
        throw new AppServerOperationError(409, "conflict", "Live inspection is unavailable for this execution policy.");
      const { lease, token } = execution.session;
      const data = await filesystemOperation(env, { action: "inspect", owner, operation, target: {
        kind: "checkout", runId, sessionId: execution.session.sessionId, leaseId: lease.leaseId,
        generation: lease.generation, startTree: execution.startTree, snapshot: saved,
      } }, { id: sessionId, token });
      return CloudInspectionResultSchema.parse(data.inspection);
    }
    if (!saved) throw new AppServerOperationError(409, "conflict", "Start a Cloud task or open a prepared setup chat.");
    const policy = saved.access;
    const runtime = policy && access ? { policy, values: await cloudSecretValues(env, owner, pinned?.customMetadata?.environmentId ?? "", policy) } : undefined;
    const data = await filesystemOperation(env, { action: "inspect", owner, operation,
      target: { kind: "preview", snapshot: saved, gitToken: access?.token, access: runtime } });
    return CloudInspectionResultSchema.parse(data.inspection);
  };
}
