import { AppServerOperationError, type AppServerComposition } from "@legioncode/app-server/server";
import {
  cloudReviewDigest, CloudFilesystemSnapshotSchema, CloudInspectionResultSchema,
  CloudRecoveryPageSchema, RECOVERY_PAGE_BYTES, workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import { readFailedWorkspaceRecovery } from "../../services/edit-artifacts/FailedWorkspaceRecovery";
import { BrainLifecycleEventStore } from "../../services/lifecycle/BrainLifecycleEventStore";
import { resolveHostedResourceProof } from "./HostedResourceScope";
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
    if (operation.kind === "recovery") {
      // Historical evidence is independent of the current checkout and its lease.
      const unavailable = new AppServerOperationError(404, "not_found", "Recovery unavailable.");
      try {
        if (!runId || !session.repository || session.threadId !== operation.threadId) throw unavailable;
        const { scope, run } = await resolveHostedResourceProof(request, env, owner, crypto.randomUUID(), runId, sessionId);
        if (!run || run.workspaceId !== scope.workspaceId || session.workspaceId !== scope.workspaceId)
          throw unavailable;
        const saved = await readFailedWorkspaceRecovery(env, new BrainLifecycleEventStore(env), owner, operation.turnId);
        if (!saved || saved.sessionId !== sessionId || saved.runId !== runId ||
            saved.workspaceId !== workspaceIdFromExternalId(scope.workspaceId) ||
            saved.threadId !== operation.threadId || saved.turnId !== operation.turnId ||
            saved.runAttemptId !== operation.runAttemptId || !(Date.parse(saved.expiresAt) > Date.now()))
          throw unavailable;
        const { edition, offset } = operation;
        const { treeSha, patch, byteLength: totalBytes, sha256 } = saved.editions[edition];
        if ((offset !== 0 || operation.sha256 !== undefined) && operation.sha256 !== sha256) throw unavailable;
        const bytes = new TextEncoder().encode(patch);
        const end = Math.min(offset + RECOVERY_PAGE_BYTES, totalBytes);
        let binary = "";
        for (const byte of bytes.subarray(offset, end)) binary += String.fromCharCode(byte);
        return CloudRecoveryPageSchema.parse({
          kind: "recovery", sessionId, runId, workspaceId: scope.workspaceId, threadId: saved.threadId,
          turnId: saved.turnId, runAttemptId: saved.runAttemptId, checkoutId: saved.checkoutId,
          baseCommitSha: saved.baseCommitSha, observedHeadSha: saved.observedHeadSha,
          capturedAt: saved.capturedAt, expiresAt: saved.expiresAt, edition, treeSha, sha256,
          totalBytes, offset, byteLength: end - offset, dataBase64: btoa(binary),
          nextOffset: end < totalBytes ? end : null,
        });
      } catch {
        throw unavailable;
      }
    }
    if (operation.kind === "review") {
      if (!runId) throw new AppServerOperationError(409, "conflict", "Start a Cloud task before drafting a PR.");
      const key = chatSnapshotKey(owner, sessionId) + ".review-" + encodeURIComponent(runId) + "-" + operation.index;
      if (!operation.create) {
        const object = await env.EDIT_ARTIFACTS.get(key);
        return CloudInspectionResultSchema.parse({ kind: "review", draft: object ? await object.json() : null });
      }
      // Fetch an authorized live diff again. Clients only submit review text and a fingerprint.
      const changes = await composeCloudInspection(request, env, owner)({
        sessionId, runId, operation: { kind: "changes", index: operation.index, base: "start" },
      });
      if (changes.kind !== "changes" || !changes.patch || changes.truncated ||
          await cloudReviewDigest(changes) !== operation.create.digest)
        throw new AppServerOperationError(409, "conflict", "Refresh Changes and review the complete diff before saving.");
      const draft = { ...operation.create, changes, createdAt: Date.now() };
      const written = await env.EDIT_ARTIFACTS.put(key, JSON.stringify(draft), { onlyIf: { etagDoesNotMatch: "*" } });
      if (!written) throw new AppServerOperationError(409, "conflict", "A draft already exists. Reopen Changes to view it.");
      return { kind: "review", draft };
    }
    const pinned = await env.EDIT_ARTIFACTS.get(chatSnapshotKey(owner, sessionId));
    const snapshot = pinned ? CloudFilesystemSnapshotSchema.nullable().parse(await pinned.json()) : null;
    if (operation.kind === "describe") {
      const entries = snapshot ? (await readCloudEnvironments(env, owner)).environments : [];
      const publication = snapshot && entries.find(item => item.snapshot?.id === snapshot.id);
      const setup = entries.find(item => item.id === pinned?.customMetadata?.setupEnvironmentId);
      const metadata = pinned?.customMetadata;
      const name = metadata?.name ? decodeURIComponent(metadata.name) : setup?.draft.name ?? publication?.published?.name;
      return { kind: "describe", name, setupEnvironmentId: setup?.id,
        ...(operation.details && runId && metadata?.authority === "signed" && { changesOnly: true }),
        ...(operation.details && snapshot && {
          environmentId: metadata?.environmentId ?? publication?.id,
          snapshotId: snapshot.id, ports: snapshot.access?.ports,
          ssh: Boolean(snapshot.access?.ssh && env.CLOUD_SSH_GATEWAY && runId),
          revisions: snapshot.repositories.map(repo => repo.commit),
        }),
        repositories: snapshot?.repositories.map(repo => repo.owner + "/" + repo.name) ?? [] };
    }
    if (operation.kind === "changes" && operation.index && !snapshot?.repositories[operation.index])
      throw new AppServerOperationError(404, "not_found", "Repository unavailable.");
    if (operation.kind === "http" && !snapshot?.access?.ports.includes(operation.port))
      throw new AppServerOperationError(409, "conflict", "This port is not enabled for this chat.");
    if (operation.kind === "ssh" && (!snapshot?.access?.ssh || !env.CLOUD_SSH_GATEWAY || !runId))
      throw new AppServerOperationError(409, "conflict", "This chat does not have an active SSH gateway.");
    const opening = operation.kind !== "desktop" || operation.action === "open";
    const access = opening && snapshot ? await authorizeSnapshotRepositories(env, owner, snapshot.repositories) : null;
    const saved = snapshot ? { ...snapshot, startInstructions: undefined } : null;
    if (runId) {
      // The original attached checkout is the only valid target for an existing run.
      const execution = await resolveOwnedCheckoutExecution(request, env, owner, { sessionId, runId });
      if ((execution.nativeGitIdentity || execution.session.lease.executionDomainDigest) && operation.kind !== "changes")
        throw new AppServerOperationError(409, "conflict", "This isolated checkout only supports Changes. Desktop, SSH and port access are unavailable.");
      const { lease, token } = execution.session;
      if (operation.kind === "ssh") {
        if (!env.CLOUD_SSH_GATEWAY || execution.session.expiresAt <= Date.now())
          throw new AppServerOperationError(409, "conflict", "SSH is unavailable.");
        // Only an owner-authenticated control plane may issue the short-lived
        // public-key-only target. Never send GitHub credentials or task tokens.
        const response = await env.CLOUD_SSH_GATEWAY.fetch("https://gateway.internal/profiles", {
          method: "POST", redirect: "manual", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner, sessionId, runId, profile: operation.profile, sandboxId: lease.sandboxId,
            leaseId: lease.leaseId, generation: lease.generation, expiresAt: Math.min(Date.now() + 300000, execution.session.expiresAt) }),
        });
        const profile = response.ok && CloudInspectionResultSchema.parse(await response.json());
        if (!profile || profile.kind !== "ssh") throw new AppServerOperationError(409, "conflict", "SSH profile creation failed.");
        return profile;
      }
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
