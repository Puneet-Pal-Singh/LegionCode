import type { LifecycleProjection } from "@legioncode/sdk";

export function resumeUnavailableMessage(
  projection: LifecycleProjection | null,
  hasScope: boolean,
): string | null {
  if (projection?.executionCapability === "conversation") return null;
  if (!hasScope || projection?.terminal?.state !== "interrupted") return null;
  if (projection.workspaceSnapshotState === "unavailable") {
    return describeWorkspaceSnapshotUnavailable(
      projection.workspaceSnapshotUnavailableReason,
    );
  }
  if (projection.workspaceSnapshotState === "captured") {
    if (projection.resumeSnapshotAvailable === true) return null;
    return describeResumeUnavailable(projection.resumeUnavailableReason);
  }
  return null;
}

export function workspaceSnapshotNotice(
  projection: LifecycleProjection,
): string | null {
  if (projection.executionCapability === "conversation" || !projection.terminal) return null;
  if (projection.terminal.state === "interrupted") {
    return resumeUnavailableMessage(projection, true);
  }
  // Command completion and snapshot capture are separate receipts. A failed
  // save cannot tell us whether a commit, push or PR creation succeeded.
  if (projection.workspaceSnapshotState !== "unavailable") return null;
  switch (projection.workspaceSnapshotUnavailableReason) {
    case "worker_not_quiescent":
      return "The workspace was still changing when this turn ended. Check the checkout and remote changes before retrying.";
    case "snapshot_too_large":
      return "The final workspace snapshot was too large to save. Check the checkout and remote changes before retrying.";
    default:
      return "The final workspace snapshot could not be saved. Check the checkout and remote changes before retrying.";
  }
}

function describeWorkspaceSnapshotUnavailable(reason: string | null): string | null {
  switch (reason) {
    case "worker_not_quiescent":
      // Stop can record this when the worker is gone and no snapshot can be confirmed.
      // The stopped turn already conveys the outcome. Snapshot checks still gate actions.
      return null;
    case "snapshot_too_large":
      return "The final workspace snapshot was too large to save. Review and Play are unavailable.";
    default:
      return "The final workspace state could not be captured. Review and Play are unavailable.";
  }
}

function describeResumeUnavailable(reason: string | null): string | null {
  switch (reason) {
    case "worker_not_quiescent":
      return null;
    case "snapshot_too_large":
      return "The resume snapshot was too large to save, so this turn cannot be resumed.";
    case "snapshot_unavailable":
      return "No resume snapshot was saved for this turn. You can review the workspace or send a new message.";
    default:
      return "No resume snapshot was saved for this turn. You can review the workspace or send a new message.";
  }
}
