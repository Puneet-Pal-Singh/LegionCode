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
export async function createLocalPatchReview(
  admission: TurnAdmission, binding: LocalWorkspaceNativeTurnBinding, run: DeviceChatRunner | undefined, children: ReviewChildren, signal: AbortSignal,
) {
  const { runAttemptId, userMessage } = admission;
  if (!run || "folderAnchor" in binding || admission.run.mode !== "auto_edit" ||
      admission.run.harnessSelection?.selection !== null || userMessage.type !== "user_message" ||
      binding.workspace.workspaceId !== admission.run.workspaceId)
    throw new Error("Patch reviews require an admitted local repository build");
  const targets = NativeReviewTargetsSchema.parse(userMessage.content.reviewTargets);
  const focus = new Map<string, string>();
  // Capture private account identities before the writer sees the prompt.
  // Keep each failure local to its reviewer. No fingerprint enters a tool,
  // admission, event, or diagnostic, and recovery never redelivers a patch.
  const controls = await Promise.all(targets.map(async target => {
    const controller = new AbortController();
    const taskId = reviewTaskId(admission, target);
    let account: string | undefined;
    let launch: RunPatchReview;
    try {
      const expectedAccount = await run(target, "", binding, signal, { expectedAccount: null });
      account = JSON.stringify([expectedAccount, binding.workspace.grantedAt, binding.metadataIdentity]);
      launch = (prompt, active, started) => run(target, prompt, binding, active, { expectedAccount }, started);
    } catch (error) {
      launch = async () => { throw error; };
    }
    return { target, taskId, controller, run: launch, ...(account ? { account } : {}) };
  }));
  let dispatched = false;
  function assertPending() {
    signal.throwIfAborted();
    binding.assertCurrent();
    if (dispatched) throw new Error("Review assignments are closed");
  }
  assertPending();

  function describe({ target, taskId, controller }: typeof controls[number]) {
    return {
      harness: target.harness, modelId: target.modelId, taskId, mode: "read_only",
      focus: focus.get(target.harness) ?? "general",
      status: controller.signal.aborted ? "cancelled" : "scheduled",
    };
  }
  const tools: Tools = {
    attempt: runAttemptId,
    list() {
      assertPending();
      return { reviewers: controls.map(describe) };
    },
    control(action, taskId): ReturnType<Tools["control"]> {
      signal.throwIfAborted();
      binding.assertCurrent();
      const task = controls.find(entry => entry.taskId === taskId);
      if (!task) return { status: "unknown" };
      if (dispatched) return { ...describe(task),
        status: children.control(admission, task.target.harness, action === "task_cancel") };
      if (action === "task_cancel") task.controller.abort();
      return describe(task);
    },
    schedule({ additional, followUp, ...first }): ReturnType<Tools["schedule"]> {
      assertPending();
      if (additional && followUp)
        return { status: "rejected", reason: "A follow-up must address one pending review." };
      // Validate the entire proposal before changing any pending assignment.
      // The original prompt already authorized one review per distinct harness.
      const changes = new Map<typeof controls[number], string>();
      for (const { harness, modelId, focus: next } of [first, ...(additional ?? [])]) {
        const task = controls.find(({ target }) => target.harness === harness && target.modelId === modelId);
        if (!task || changes.has(task) || (followUp && followUp.taskId !== task.taskId))
          return { status: "rejected", reason: "Choose distinct, exact reviewers from orchestrator_capabilities." };
        if (task.controller.signal.aborted)
          return additional ? { status: "rejected", reason: "A reviewer in this batch was cancelled." } : describe(task);
        const prior = focus.get(harness);
        const current = prior ?? "general";
        if (next !== current && (followUp ? followUp.previousFocus !== current : prior !== undefined))
          return { status: "rejected", reason: "Read task_status before changing a pending focus with followUp." };
        changes.set(task, next);
      }
      for (const [task, next] of changes) focus.set(task.target.harness, next);
      const receipts = [...changes.keys()].map(describe);
      return additional ? { status: "scheduled", reviewers: receipts } : receipts[0]!;
    },
  };
  const review = orchestratePatchReview(controls, focus, binding, admission, children);
  return {
    tools,
    instructions: [
      "Use orchestrator_capabilities to find the authorized reviewers. Assign them with delegate_task in one batch.",
      "Use task_status and followUp only to refine a pending review before dispatch.",
      "Implement the request here. Scheduled reviewers run in parallel on the saved patch when your edits finish.",
      "Finish with your implementation summary. The runtime will attach the real reviews. Never simulate them.",
    ].join(" "),
    dispatch(input: Parameters<typeof review>[0]) {
      assertPending();
      dispatched = true;
      return review(input);
    },
  };
}
