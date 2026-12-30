import type { createLocalNativeProviderPorts } from "@legioncode/execution-engine/runtime/desktop/LocalNativeProviderPorts";
import type { TurnAdmission } from "@repo/platform-protocol";
import type { DeviceChatRunner } from "./device-chat.js";
import type { LocalWorkspaceNativeTurnBinding } from "./local-workspace.js";
import { orchestratePatchReview } from "./patch-review.js";
import { NativeReviewTargetsSchema } from "./protocol.js";

type Tools = NonNullable<Parameters<typeof createLocalNativeProviderPorts>[0]["patchReview"]>;

// Admission freezes the recipients. Tool calls can specialize a pending task,
// never add an account, send arbitrary text, or start duplicate paid requests.
export function createLocalPatchReview(
  admission: TurnAdmission, binding: LocalWorkspaceNativeTurnBinding, run: DeviceChatRunner | undefined,
) {
  const { runAttemptId, userMessage } = admission;
  if (!run || "folderAnchor" in binding || admission.run.mode !== "auto_edit" ||
      admission.run.harnessSelection?.selection !== null || userMessage.type !== "user_message" ||
      binding.workspace.workspaceId !== admission.run.workspaceId)
    throw new Error("Patch reviews require an admitted local repository build");
  const targets = NativeReviewTargetsSchema.parse(userMessage.content.reviewTargets);
  const focus = new Map<number, string>();
  const tools: Tools = {
    attempt: runAttemptId,
    list: () => ({ reviewers: targets.map(({ harness, modelId }, index) => ({
      slot: index + 1, harness, modelId, mode: "read_only", scheduled: focus.has(index + 1),
    })) }),
    schedule(input): ReturnType<Tools["schedule"]> {
      binding.assertCurrent();
      const { slot, harness, modelId } = input;
      const target = targets[slot - 1];
      if (!target || target.harness !== harness || target.modelId !== modelId)
        return { status: "rejected", reason: "Choose an exact authorized reviewer from orchestrator_capabilities." };
      const prior = focus.get(slot);
      if (prior && prior !== input.focus)
        return { status: "rejected", reason: "This reviewer already has a different assignment." };
      focus.set(slot, input.focus);
      return { status: "scheduled", slot, harness, modelId, focus: input.focus };
    },
  };
  return {
    tools,
    instructions: [
      "Use orchestrator_capabilities for the authorized reviewers and delegate_task once per slot. Give repeated models distinct review focuses.",
      "Implement the request here. Scheduled reviewers run in parallel on the saved patch when your edits finish.",
      "Finish with your implementation summary. The runtime will attach the real reviews. Never simulate them.",
    ].join(" "),
    dispatch: orchestratePatchReview(run, targets, focus, binding, admission),
  };
}
