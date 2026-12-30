import { runDiagnostic, sameConversationScope, type AppServerClient, type ConversationScope } from "@legioncode/sdk";
import { acceptLifecycleReplayPage, createLifecycleOrderingState } from "@legioncode/sdk/platform/lifecycle-ordering";
import { RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { CloudCliError } from "./errors.js";

/** Drain saved pages only. No resubmission, long poll or tool execution. */
export async function diagnose(client: AppServerClient, scope: ConversationScope, signal: AbortSignal, json: boolean) {
  const turnId = TurnIdSchema.parse(scope.turnId);
  const ordering = createLifecycleOrderingState(turnId, 0, {
    threadId: ThreadIdSchema.parse(scope.threadId),
    runAttemptId: RunAttemptIdSchema.parse(scope.runAttemptId),
  });
  let previous = 0;
  let status = "no_events";
  let recovery = false;
  let diagnostic: import("@repo/platform-protocol").RuntimeDiagnostic | undefined;
  let summary = false;
  let cacheActive = false;
  const calls = { started: 0, completed: 0, failed: 0, interrupted: 0, declined: 0 };
  for (;;) {
    const page = acceptLifecycleReplayPage(await client.replayLifecycleEvents({
      turnId, afterSequence: ordering.lastSequence, limit: 100, includeDiagnostics: true,
    }, { signal }), ordering);
    if (page.diagnostic) {
      if (page.diagnostic.turnId !== turnId || page.diagnostic.runAttemptId !== scope.runAttemptId)
        throw new CloudCliError("Diagnostic scope mismatch.");
      diagnostic = page.diagnostic;
    }
    if (page.recovery) {
      if (!sameConversationScope(page.recovery, scope)) throw new CloudCliError("Recovery scope mismatch.");
      recovery = true;
    }
    for (const event of page.events) {
      const time = Date.parse(event.createdAt);
      const gap = previous ? Math.max(0, time - previous) : 0;
      previous = time;
      status = event.type;
      const row = runDiagnostic(event);
      if (gap >= 10_000) {
        const pause = { type: "event_gap", before: event.sequence, milliseconds: gap };
        console.log(json ? JSON.stringify(pause) : "Gap before #" + event.sequence + " · " + gap + " ms");
      }
      if (!row) continue;
      switch (row.type) {
        case "tool_call.started": calls.started++; break;
        case "tool_call.completed": calls.completed++; break;
        case "tool_call.failed": calls.failed++; break;
        case "tool_call.interrupted": calls.interrupted++; break;
        case "tool_call.declined": calls.declined++; break;
        case "reasoning.summary_delta":
          if (summary) continue;
          summary = true;
      }
      console.log(json ? JSON.stringify(row) : [
        row.at, "#" + row.sequence, row.type, "tool" in row && row.tool, "code" in row && row.code,
        "reasoningTokens" in row && row.reasoningTokens != null && row.reasoningTokens + " reasoning tokens",
      ].filter(Boolean).join(" "));
    }
    if (page.nextSequence === null) {
      if (page.runCache) {
        const { legacyJsonBytes, fullPages, tailUnits, recordStatus, recordPages } = page.runCache;
        cacheActive = recordStatus === "RUNNING" || recordStatus === "PLANNING" || recordStatus === "CREATED";
        console.log(json ? JSON.stringify({ type: "run_cache", ...page.runCache })
          : `Run cache · ${fullPages} full pages · ${tailUnits} trailing UTF-16 units · ${legacyJsonBytes} legacy JSON bytes` +
            (recordStatus ? ` · cached status ${recordStatus} (${recordPages ?? 0} record pages)` : ""));
      }
      break;
    }
  }
  if (diagnostic) {
    const { at, phase, cause } = diagnostic;
    console.log(json ? JSON.stringify({ type: "runtime_diagnostic", at, phase, cause }) : [at, phase, cause].join(" "));
  }
  const terminal = ["turn.completed", "turn.failed", "turn.interrupted"].includes(status);
  const result = { type: "diagnosis", events: ordering.lastSequence, last: status, calls,
    publicSummary: summary, recoveryRequired: recovery && !terminal,
    activeCacheAfterTerminal: cacheActive && terminal };
  console.log(json ? JSON.stringify(result) : [
    result.events + " events", "last " + result.last, calls.completed + "/" + calls.started + " calls completed",
    calls.failed + " failed", calls.interrupted + " interrupted", calls.declined + " declined",
    result.activeCacheAfterTerminal && "Turn ended. The cached status may be stale.",
    summary ? "public summary recorded" : "no public summary recorded", result.recoveryRequired && "execution owner lost",
  ].filter(Boolean).join(" · "));
}
