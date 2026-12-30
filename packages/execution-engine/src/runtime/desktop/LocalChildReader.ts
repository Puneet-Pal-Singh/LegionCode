import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";
import type { LocalTurnAttemptIdentity } from "./LocalReadOnlyTurnExecutor.js";
import type { NativeFilesystemBridge } from "./NativeFilesystemBridge.js";

type Reader = Pick<NativeFilesystemBridge, "readFile" | "listDirectory">;
type Parent = {
  attempt: LocalTurnAttemptIdentity;
  binding: LocalReadOnlyWorkspaceBinding;
  reader: Reader;
};

/** One holder per admitted parent, shared only with its prepared executor. */
export function createChildReader() {
  let prepared: Parent | undefined;
  return {
    prepare(parent: Parent) {
      if (prepared) throw new Error("Child reader already prepared");
      prepared = parent;
    },
    bind(binding: LocalReadOnlyWorkspaceBinding, attempt: LocalTurnAttemptIdentity) {
      const parent = prepared;
      if (!parent || parent.binding.filesystemRoot !== binding.filesystemRoot ||
          parent.attempt.workspaceId !== binding.workspace.workspaceId ||
          parent.attempt.workspaceId !== attempt.workspaceId ||
          parent.attempt.threadId !== attempt.threadId || parent.attempt.runId !== attempt.runId ||
          parent.attempt.turnId !== attempt.turnId || parent.attempt.runAttemptId !== attempt.runAttemptId)
        throw new Error("Child inspection requires the exact prepared native reader");
      prepared = undefined;
      return {
        ...parent.reader,
        signal: parent.binding.signal,
        assertCurrent: () => parent.binding.assertCurrent(),
      };
    }
  };
}
