import { isDeepStrictEqual } from "node:util";
import { ProviderIdSchema, TurnAdmissionSchema, type TurnAdmission } from "@repo/platform-protocol";
import { admitDeviceChat, deviceTaskExecutor } from "./device-chat.js";
import { prepareLocalNativeSettlement } from "./local-native-settlement.js";
import { readLocalTurnArtifactPublication } from "./local-turn-artifact-publication.js";
import type { LocalTurnArtifactReads } from "./local-turn-artifact-reads.js";
import type { LocalTurnPreparation, LocalTurnResources } from "./local-turn-resources.js";
import type { LocalTurnServiceOptions } from "./local-turns.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { orchestratePatchReview, reviewerLabel, type SavedPatch } from "./patch-review.js";
import { NativeReviewTargetsSchema } from "./protocol.js";

async function readPatch(reads: LocalTurnArtifactReads, build: TurnAdmission): Promise<SavedPatch> {
  try {
    const saved = await reads.getTurnDiffArtifact({ turnId: build.turn.id });
    if (!saved || !saved.diff.patch.trim()) return { issue: "No saved patch was available to review." };
    if (isDeepStrictEqual(saved.admission, build)) return { patch: saved.diff.patch };
  } catch {
    // Never substitute a live workspace diff or expose storage diagnostics.
  }
  return { issue: "The saved patch could not be verified. No reviewers were started." };
}

// Only the original build's positive resource release can reach this path.
// Return after publication, never wait for execution under the selection lock.
export async function startPatchReview(
  options: LocalTurnServiceOptions, resources: LocalTurnResources, reads: LocalTurnArtifactReads,
  build: TurnAdmission, released: LocalWorkspaceExecutionBinding, preparation: LocalTurnPreparation,
): Promise<boolean> {
  const { runtime, harnessSelection: guard, persistence, threads, workspaces } = options;
  const { run, turn, userMessage } = build;
  const intent = run.harnessSelection;
  if (run.mode !== "auto_edit" || intent?.selection !== null || userMessage.type !== "user_message" ||
      !userMessage.content.reviewTargets || !guard || !runtime?.runDeviceChat) return false;
  const runDeviceChat = runtime.runDeviceChat;
  const targets = NativeReviewTargetsSchema.parse(userMessage.content.reviewTargets);
  const primary = targets[0]!;
  const { terminal } = await readLocalTurnArtifactPublication(persistence.lifecycleEvents, build);
  if (terminal?.type !== "turn.completed") return false;

  const { workspaceId, threadId } = run;
  const clientRequestId = "patch-review-" + turn.id;
  return guard.operations.withSelection({ workspaceId, threadId, sessionId: threadId,
    environmentId: guard.environmentId }, async (saved, published) => {
    if (saved.selection !== null || saved.environmentId !== intent.environmentId ||
        saved.revision !== intent.selectionRevision) return false;
    const binding = await workspaces.bindForExecution(workspaceId);
    preparation.binding = binding;
    try {
      if (binding.generation !== released.generation || binding.metadataIdentity !== released.metadataIdentity ||
          binding.workspace.workspaceId !== workspaceId || released.workspace.workspaceId !== workspaceId ||
          binding.workspace.grantedAt !== released.workspace.grantedAt ||
          binding.workspace.repositoryIdentity !== released.workspace.repositoryIdentity) return false;
      const source = await readPatch(reads, build);
      const thread = await threads.get(threadId);
      // The projector retains the last item’s run ID even after turn.completed.
      // Reject a different run and still require the exact latest completed build.
      if (thread.id !== threadId || thread.userId !== run.userId || thread.workspaceId !== workspaceId ||
          thread.status !== "active" || thread.lastTerminalTurnId !== turn.id ||
          (thread.activeRunId !== null && thread.activeRunId !== run.id)) return false;
      const latest = await persistence.turnAdmissions.listByThread({ threadId, latest: true, limit: 1, afterCursor: null });
      if (!isDeepStrictEqual(latest.admissions.at(-1), build)) return false;

      // The run has a single device route for controls and crash recovery.
      // Preserve the complete reviewer list on the message and in the answer.
      const prompt = "Review the saved patch with " + targets.map(reviewerLabel).join(" and ") + ".";
      const base = await runtime.createAdmission({
        workspace: binding.workspace, thread, clientRequestId, prompt,
        configuration: { mode: "plan", productMode: "ask_always" },
        providerId: ProviderIdSchema.parse(primary.harness), modelId: primary.modelId,
      });
      const candidate = TurnAdmissionSchema.parse({
        ...base, run: { ...base.run, harnessSelection: { ...intent, selection: primary } },
        userMessage: { ...base.userMessage, content: { ...base.userMessage.content, reviewers: targets } },
      });
      const executor = deviceTaskExecutor(candidate, binding, persistence.lifecycleEvents,
        orchestratePatchReview(runDeviceChat, targets, source, binding, candidate.runAttemptId));
      // The next queued writer must verify this read-only predecessor's closure.
      executor.prepareResourceSettlement = admission => prepareLocalNativeSettlement({
        persistence, admission, binding, artifactCapture: "omitted_read_only", writerFence: { kind: "read_only" },
      });
      await binding.assertReadCurrent();
      await admitDeviceChat(persistence.turnAdmissions, resources, preparation, candidate, executor, published);
      return true;
    } finally {
      await resources.closePreparation(preparation);
    }
  });
}
