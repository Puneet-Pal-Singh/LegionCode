import type { LocalCapturedDelegation } from "@legioncode/execution-engine/runtime/desktop/LocalTurnExecutionCapability";
import { takeChildReader } from "@legioncode/execution-engine/runtime/desktop/LocalChildReader";

/** Plan and captured Build still notify this port after parent reads.
 * Retain no source bytes. Only the admitted reader supplies child evidence. */
export function createSubagentSnapshot() {
  return {
    remember(..._window: Parameters<LocalCapturedDelegation["remember"]>) {},
    bind: takeChildReader,
  };
}
