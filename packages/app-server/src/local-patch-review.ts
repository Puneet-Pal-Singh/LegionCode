import { reviewTaskId, type ReviewChildren } from "./review-child.js";
import type { createLocalNativeProviderPorts } from "@legioncode/execution-engine/runtime/desktop/LocalNativeProviderPorts";
import type { TurnAdmission } from "@repo/platform-protocol";
import type { DeviceChatRunner } from "./device-chat.js";
import type { LocalWorkspaceNativeTurnBinding } from "./local-workspace.js";
import { orchestratePatchReview, type RunPatchReview } from "./patch-review.js";
import { NativeReviewTargetsSchema } from "./protocol.js";

type Tools = NonNullable<Parameters<typeof createLocalNativeProviderPorts>[0]["patchReview"]>;

// Admission freezes the recipients. Tool calls can specialize a pending task,
// never add an account, send arbitrary text, or start duplicate paid requests.
export function createLocalPatchReview(
  admission: TurnAdmission, binding: LocalWorkspaceNativeTurnBinding, run: DeviceChatRunner | undefined, children: ReviewChildren,
) {
  const { runAttemptId, userMessage } = admission;
  if (!run || "folderAnchor" in binding || admission.run.mode !== "auto_edit" ||
      admission.run.harnessSelection?.selection !== null || userMessage.type !== "user_message" ||
      binding.workspace.workspaceId !== admission.run.workspaceId)
    throw new Error("Patch reviews require an admitted local repository build");
  const targets = NativeReviewTargetsSchema.parse(userMessage.content.reviewTargets);
  const focus = new Map<string, string>();
  const controls = targets.map(target => ({
    run: ((prompt, signal, started) => run(target, prompt, binding, signal, "patch-review", started)) satisfies RunPatchReview,
    target, taskId: reviewTaskId(admission, target), controller: new AbortController(),
  }));
  const tools: Tools = {
    attempt: runAttemptId,
    list: () => ({ reviewers: controls.map(({ target, taskId, controller }) => ({
      harness: target.harness, modelId: target.modelId, taskId, mode: "read_only",
      status: controller.signal.aborted ? "cancelled" : "scheduled",
    })) }),
    control(action, taskId): ReturnType<Tools["control"]> {
      binding.assertCurrent();
      const task = controls.find(entry => entry.taskId === taskId);
      if (!task) return { status: "unknown" };
      if (action === "task_cancel") task.controller.abort();
      return { taskId, status: task.controller.signal.aborted ? "cancelled" : "scheduled" };
    },
    schedule(input): ReturnType<Tools["schedule"]> {
      binding.assertCurrent();
      const { harness, modelId } = input;
      const task = controls.find(({ target }) => target.harness === harness && target.modelId === modelId);
      if (!task)
        return { status: "rejected", reason: "Choose an exact authorized reviewer from orchestrator_capabilities." };
      if (task.controller.signal.aborted) return { taskId: task.taskId, status: "cancelled" };
      const prior = focus.get(harness);
      if (prior && prior !== input.focus)
        return { status: "rejected", reason: "This reviewer already has a different assignment." };
      focus.set(harness, input.focus);
      return { status: "scheduled", taskId: task.taskId, harness, modelId, focus: input.focus };
    },
  };
  return {
    tools,
    instructions: [
      "Use orchestrator_capabilities for the authorized reviewers and delegate_task once per target.",
      "Implement the request here. Scheduled reviewers run in parallel on the saved patch when your edits finish.",
      "Finish with your implementation summary. The runtime will attach the real reviews. Never simulate them.",
    ].join(" "),
    dispatch: orchestratePatchReview(controls, focus, binding, admission, children),
  };
}
