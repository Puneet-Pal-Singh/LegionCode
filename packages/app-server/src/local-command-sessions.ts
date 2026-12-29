import { randomUUID } from "node:crypto";
import type { WorkerProtocolPort, WorkerToolResult } from "@repo/runtime-kernel";
import { SHELL_SESSION_TOOL_INPUT_SCHEMA } from "@legioncode/execution-engine/runtime/tools/CodingToolRegistry";

type Input = Parameters<WorkerProtocolPort["executeTool"]>[0];
type Launch = (input: Input, onLaunch: () => void) => Promise<WorkerToolResult>;

function invalid(message: string): WorkerToolResult {
  return { kind: "failed", disposition: "recoverable", failure: {
    code: "validation_failed", message, retryable: false, correlationId: null, details: null,
  } };
}

class Session {
  readonly id = randomUUID();
  readonly stop = new AbortController();
  output = "";
  foreground = true;
  result?: WorkerToolResult;
  private readonly listeners = new Set<() => void>();

  constructor(readonly bash: boolean) {}

  notify(): void {
    for (const wake of this.listeners) wake();
  }

  async wait(ms: number, signal?: AbortSignal): Promise<void> {
    if (!ms || this.result || signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.listeners.delete(wake);
        signal?.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.listeners.add(wake);
      signal?.addEventListener("abort", wake, { once: true });
    });
  }

  page(cursor: number): WorkerToolResult {
    const done = this.result;
    if (done && done.kind !== "completed" && done.kind !== "cancelled") return done;
    const status = !done ? (this.stop.signal.aborted ? "stopping" : "running")
      : done.kind === "cancelled" ? "stopped" : "exited";
    const metadata = done?.kind === "completed" ? done.output.metadata : undefined;
    const session = { sessionId: this.id, status, cursor: this.output.length };
    const content = this.output.slice(cursor);
    const message = !done ? "Use shell_session to poll or stop."
      : status === "stopped" && this.bash ? "Bash is closed for this turn." : "";
    return { kind: "completed", output: {
      content, ...(message ? { instructions: message } : {}),
      metadata: { ...(metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {}), ...session },
    } };
  }
}

/**
 * One owner per admitted attempt. Only the original workers launch processes
 * and prove closure. Detach the output sink when the foreground call settles,
 * leaving the process under its original authorization, signal and lease.
 */
export class LocalCommandSessions {
  private readonly sessions = new Map<string, Session>();
  private sealed = false;
  private bashClosed = false;

  close(): void {
    this.sealed = true;
    for (const session of this.sessions.values()) {
      if (!session.result) session.stop.abort();
      session.notify();
    }
  }

  guard(tool: string): WorkerToolResult | undefined {
    if (this.sealed) return { kind: "cancelled", reason: "Command intake closed" };
    if (tool === "bash" && this.bashClosed) return invalid("Bash stopped for this turn.");
    for (const job of this.sessions.values()) {
      if (job.result?.kind === "failed" && job.result.disposition === "terminal") return job.result;
      // Collecting an already attached child result reads the supervisor
      // journal only. It cannot launch work or change the checkout.
      if (!job.result && !["shell_session", "subagent_wait", "read_file", "list_files", "glob", "grep", "web_search", "tool_discover"].includes(tool)) {
        return invalid("Use shell_session to finish or stop " + job.id + " before starting more workspace operations.");
      }
    }
  }

  async start(input: Input, launch: Launch): Promise<WorkerToolResult> {
    const blocked = this.guard(input.toolCall.toolName);
    if (blocked) return blocked;
    const job = new Session(input.toolCall.toolName === "bash");
    this.sessions.set(job.id, job);
    if (this.sessions.size > 8) this.sessions.delete(this.sessions.keys().next().value!);
    const signal = input.signal ? AbortSignal.any([input.signal, job.stop.signal]) : job.stop.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onLaunch!: () => void;
    const yielded = new Promise<void>((resolve) => {
      // Never complete an approval item while the worker is still verifying it.
      onLaunch = () => {
        // A worker cannot poll an interactive parent session. Retain the
        // approval, signal and output sink until the command actually exits.
        if (!input.awaitCommandExit) timer = setTimeout(resolve, 5_000);
      };
    });
    const execute = async () => {
      try {
        job.result = await launch({ ...input, signal, onOutput: async (delta) => {
          // Both workers deliver only bounded, already-redacted CommandProgress.
          if (delta) {
            job.output += delta;
            job.notify();
          }
          if (job.foreground) await input.onOutput?.(delta);
        } }, onLaunch);
      } catch {
        job.result = { kind: "failed", disposition: "terminal", failure: {
          code: "internal_error", message: "Command execution could not be confirmed.",
          retryable: false, correlationId: null, details: null,
        } };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        job.notify();
      }
    };
    await Promise.race([execute(), yielded]);
    job.foreground = false;
    if (job.result) {
      this.sessions.delete(job.id);
      return job.result;
    }
    return job.page(0);
  }

  async control(input: Input): Promise<WorkerToolResult> {
    const parsed = SHELL_SESSION_TOOL_INPUT_SCHEMA.safeParse(input.toolCall.input);
    if (!parsed.success) return invalid("Invalid command session input.");
    const { sessionId, action, cursor = 0, waitMs = 10_000 } = parsed.data;
    const job = this.sessions.get(sessionId);
    if (!job || job.foreground || this.sealed) return invalid("Unknown or expired command session in this turn.");
    if (cursor > job.output.length || /^[\uDC00-\uDFFF]/u.test(job.output.slice(cursor))) {
      return invalid("Use a cursor returned by this command session.");
    }
    input.signal?.throwIfAborted();
    if (action === "stop" && !job.result) {
      if (job.bash) this.bashClosed = true;
      job.stop.abort();
    }
    if (action === "stop" || cursor === job.output.length) await job.wait(waitMs, input.signal);
    input.signal?.throwIfAborted();
    if (job.result?.kind === "failed") {
      // Failure payloads never carry arbitrary unverified stderr. Use the
      // same bounded lifecycle channel as a foreground command.
      const tail = job.output.slice(cursor);
      if (tail) await input.onOutput?.(tail);
    }
    return job.page(cursor);
  }
}
