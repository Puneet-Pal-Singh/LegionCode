import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";
import type { LocalTurnAttemptIdentity } from "./LocalReadOnlyTurnExecutor.js";
import type { NativeFilesystemBridge } from "./NativeFilesystemBridge.js";

type Reader = Pick<NativeFilesystemBridge, "readFile" | "listDirectory">;
type Parent = {
  attempt: LocalTurnAttemptIdentity;
  binding: LocalReadOnlyWorkspaceBinding;
  reader: Reader;
};

// Plan and captured Build prepare their native reader before kernel ports.
// Both retain the same grant object even when Build wraps the writer lease.
// Do not key authority by a provider-visible id, path or reusable descriptor.
const prepared = new WeakMap<LocalReadOnlyWorkspaceBinding["workspace"], Parent>();

export function prepareChildReader(parent: Parent) {
  prepared.set(parent.binding.workspace, parent);
}

/** Single handoff to the supervisor. Keep the original lease's liveness
 * checks and native execution tracking through the entire child batch. */
export function takeChildReader(
  binding: LocalReadOnlyWorkspaceBinding,
  attempt: LocalTurnAttemptIdentity,
) {
  const parent = prepared.get(binding.workspace);
  if (!parent || parent.binding.filesystemRoot !== binding.filesystemRoot ||
      parent.attempt.workspaceId !== binding.workspace.workspaceId ||
      parent.attempt.workspaceId !== attempt.workspaceId ||
      parent.attempt.threadId !== attempt.threadId || parent.attempt.runId !== attempt.runId ||
      parent.attempt.turnId !== attempt.turnId || parent.attempt.runAttemptId !== attempt.runAttemptId)
    throw new Error("Child inspection requires the exact prepared native reader");
  prepared.delete(binding.workspace);
  return {
    ...parent.reader,
    signal: parent.binding.signal,
    assertCurrent: () => parent.binding.assertCurrent(),
  };
}
