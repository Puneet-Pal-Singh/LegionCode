import type { RuntimeDiagnostic } from "@repo/platform-protocol";

/** Inspect only known failure signatures. The original messages and nested
 * causes must never cross the runtime boundary. */
export function runtimeFailureCause(error: unknown): RuntimeDiagnostic["cause"] {
  let category: RuntimeDiagnostic["cause"] = "execution_exception";
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    const code = "code" in error ? error.code : undefined;
    if (code === "lifecycle_settlement_failed") category = "lifecycle_settlement";
    if (code === "40001" || code === "40P01") return "storage_conflict";
    if (code === "ECONNRESET" || code === "EPIPE") return "connection_lost";
    if (code === "08006" || code === "57P01" ||
        /connection terminated unexpectedly|connection terminated due to connection timeout/i.test(error.message))
      return "storage_connection";
    if (/values? cannot be (?:larger|longer|greater) than [\d,]+ bytes/i.test(error.message))
      return "storage_value_limit";
    if (/too many subrequests/i.test(error.message)) return "subrequest_limit";
    if (/durable object.*(?:reset|restart)/i.test(error.message)) return "runtime_reset";
    if (code === "ETIMEDOUT" || error.name === "TimeoutError") return "timeout";
    error = "causeError" in error ? error.causeError : error.cause;
  }
  return category;
}
