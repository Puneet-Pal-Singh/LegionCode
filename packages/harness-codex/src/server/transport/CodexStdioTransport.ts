import type { Readable, Writable } from "node:stream";
import type { RequestId } from "../protocol/generated/RequestId.js";

export class CodexTransportError extends Error {
  constructor(
    readonly reason:
      | "closed"
      | "invalid_frame"
      | "overflow"
      | "timeout"
      | "io"
      | "input_io"
      | "remote_error",
    /** Once written, a lost response cannot establish whether an operation ran. */
    readonly outcome: "unknown" | "rejected" = "unknown",
    readonly remoteCode?: number,
  ) {
    // Never include upstream errors, frames, prompts, paths or credentials.
    super(`Codex transport ${reason}`);
    this.name = "CodexTransportError";
  }
}

/** Read-side framing evidence only. Driver observation/ACK drain and real process
 * scope quiescence remain separate requirements before canonical settlement. */
export type CodexOutputClosure =
  | { readonly kind: "natural_eof"; readonly frameComplete: true }
  | {
      readonly kind: "unknown";
      readonly reason:
        | "timeout"
        | "local_close"
        | "io"
        | "framed_eof_after_input_error"
        | "incomplete_frame"
        | "output_closed_early"
        | "unresolved_requests"
        | "invalid_frame"
        | "overflow";
    };

export interface CodexServerRequest {
  readonly id: RequestId;
  readonly method: string;
  readonly params: unknown;
  /** Recheck after asynchronous work before acting on a native request. */
  isPending?(): boolean;
  /** Single-use capability for this exact transport. Never reconnects or retries. */
  reply(result: unknown): void;
  reject(code: number): void;
}

export interface CodexTransportOptions {
  readonly input: Writable;
  readonly output: Readable;
  readonly maxFrameBytes?: number;
  readonly maxPendingRequests?: number;
  readonly requestTimeoutMs?: number;
  /** Handlers synchronously deliver to the host's bounded observation/request ingress. */
  readonly onNotification: (method: string, params: unknown) => void;
  readonly onRequest: (request: CodexServerRequest) => void;
  readonly onClose: (error: CodexTransportError) => void;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: CodexTransportError): void;
  timer: ReturnType<typeof setTimeout>;
}

/** Newline-delimited private stdio RPC. Owns no subprocess, credentials or lifecycle. */
export class CodexStdioTransport {
  private readonly maxFrameBytes: number;
  private readonly maxPendingRequests: number;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<string, Pending>();
  private readonly replies = new Map<
    string,
    { readonly threadId: string | null }
  >();
  private frameBuffer: Buffer;
  private frameBytes = 0;
  private nextId = 0;
  private closed = false;
  private inputClosed = false;
  private inputDrainDeadline: ReturnType<typeof setTimeout> | undefined;
  private pendingWrites = 0;
  private outputClosure: CodexOutputClosure | undefined;
  private readonly outputClosed: Promise<CodexOutputClosure>;
  private resolveOutputClosed!: (closure: CodexOutputClosure) => void;

  constructor(private readonly options: CodexTransportOptions) {
    this.maxFrameBytes = positiveLimit(
      options.maxFrameBytes ?? 4 * 1024 * 1024,
    );
    this.frameBuffer = Buffer.alloc(this.maxFrameBytes);
    this.maxPendingRequests = positiveLimit(options.maxPendingRequests ?? 64);
    this.requestTimeoutMs = positiveLimit(options.requestTimeoutMs ?? 30_000);
    this.outputClosed = new Promise((resolve) => {
      this.resolveOutputClosed = resolve;
    });
    options.output.on("data", this.onData);
    options.output.on("end", this.onOutputEnd);
    options.output.on("close", this.onOutputClose);
    options.output.on("error", this.onOutputError);
    options.input.on("error", this.onInputError);
    options.input.on("close", this.onInputClose);
  }

  get inputFailed(): boolean {
    return this.inputDrainDeadline !== undefined;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.writingClosed) return Promise.reject(this.closedWriteError());
    if (this.pending.size >= this.maxPendingRequests) {
      return Promise.reject(new CodexTransportError("overflow", "rejected"));
    }
    const id = `legioncode:${++this.nextId}`;
    let bytes: Buffer;
    try {
      bytes = this.serialize({ id, method, params });
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(new CodexTransportError("timeout")),
        this.requestTimeoutMs,
      );
      timer.unref();
      this.pending.set(idKey(id), { resolve, reject, timer });
      try {
        this.write(bytes);
      } catch (error) {
        // An attempted write can still have a response on the independent read pipe.
        if (error instanceof CodexTransportError && error.reason === "input_io")
          return;
        this.fail(
          error instanceof CodexTransportError
            ? error
            : new CodexTransportError("io"),
        );
      }
    });
  }

  notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { method } : { method, params });
  }

  /** Wait without closing or resuming either stream. A timeout is not evidence
   * of loss by itself and does not discard a later natural EOF receipt. */
  async awaitOutputClosure(input: {
    readonly timeoutMs: number;
  }): Promise<CodexOutputClosure> {
    if (
      !Number.isSafeInteger(input.timeoutMs) ||
      input.timeoutMs < 0 ||
      input.timeoutMs > 60_000
    )
      throw new CodexTransportError("invalid_frame", "rejected");
    if (this.outputClosure) return this.outputClosure;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.outputClosed,
        new Promise<CodexOutputClosure>((resolve) => {
          timer = setTimeout(
            () => resolve({ kind: "unknown", reason: "timeout" }),
            input.timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  close(): void {
    this.recordOutputClosure({ kind: "unknown", reason: "local_close" });
    this.fail(
      new CodexTransportError(this.frameBytes > 0 ? "invalid_frame" : "closed"),
    );
  }

  private get writingClosed(): boolean {
    return (
      this.closed ||
      this.inputClosed ||
      this.options.input.destroyed ||
      this.options.input.writableEnded
    );
  }

  private closedWriteError(): CodexTransportError {
    return new CodexTransportError(
      this.inputFailed ? "input_io" : "closed",
      "rejected",
    );
  }

  private send(message: unknown): void {
    if (this.writingClosed) throw this.closedWriteError();
    this.write(this.serialize(message));
  }

  private serialize(message: unknown): Buffer {
    let bytes: Buffer;
    try {
      const encoded = JSON.stringify(message);
      const envelope: unknown = JSON.parse(encoded);
      if (
        !isRecord(envelope) ||
        (!("method" in envelope) &&
          !("result" in envelope) &&
          !("error" in envelope))
      ) {
        throw new Error("Incomplete RPC envelope");
      }
      bytes = Buffer.from(encoded + "\n", "utf8");
    } catch {
      throw new CodexTransportError("invalid_frame", "rejected");
    }
    if (bytes.length > this.maxFrameBytes)
      throw new CodexTransportError("overflow", "rejected");
    return bytes;
  }

  private write(bytes: Buffer): void {
    if (this.writingClosed) throw this.closedWriteError();
    if (this.options.input.writableLength + bytes.length > this.maxFrameBytes) {
      const error = new CodexTransportError("overflow");
      this.fail(error);
      throw error;
    }
    this.pendingWrites++;
    try {
      this.options.input.write(bytes, (error: Error | null | undefined) => {
        this.pendingWrites--;
        if (error) this.onInputError();
      });
    } catch {
      this.pendingWrites--;
      this.onInputError();
      throw new CodexTransportError("input_io");
    }
  }

  private readonly onData = (chunk: unknown): void => {
    if (this.closed) return;
    if (!Buffer.isBuffer(chunk)) {
      this.fail(new CodexTransportError("invalid_frame"));
      return;
    }
    let offset = 0;
    while (offset < chunk.length && !this.closed) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(offset, end);
      if (this.frameBytes + part.length > this.maxFrameBytes) {
        this.fail(new CodexTransportError("overflow"));
        return;
      }
      part.copy(this.frameBuffer, this.frameBytes);
      this.frameBytes += part.length;
      if (newline === -1) return;
      const frame = this.frameBuffer.subarray(0, this.frameBytes);
      this.frameBytes = 0;
      try {
        const value: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(frame),
        );
        this.receive(value);
      } catch {
        this.fail(new CodexTransportError("invalid_frame"));
      }
      offset = end + 1;
    }
  };

  private receive(value: unknown): void {
    if (!isRecord(value)) throw new CodexTransportError("invalid_frame");
    const hasId = Object.hasOwn(value, "id");
    const hasMethod = Object.hasOwn(value, "method");
    const hasResult = Object.hasOwn(value, "result");
    const hasError = Object.hasOwn(value, "error");
    if (hasMethod) {
      if (typeof value.method !== "string" || hasResult || hasError)
        throw new CodexTransportError("invalid_frame");
      if (!hasId) {
        if (value.method === "serverRequest/resolved") {
          const { threadId, requestId } = parseCodexRequestResolution(
            value.params,
          );
          const key = idKey(requestId);
          const reply = this.replies.get(key);
          if (reply) {
            if (reply.threadId !== threadId)
              throw new CodexTransportError("invalid_frame");
            // Revoke the native capability before handing off to the asynchronous
            // canonical observation queue. A stale reply must never reach stdin.
            this.replies.delete(key);
          }
        }
        this.options.onNotification(value.method, value.params);
        return;
      }
      if (!isId(value.id)) throw new CodexTransportError("invalid_frame");
      const id = value.id;
      const key = idKey(id);
      if (this.replies.has(key) || this.replies.size >= this.maxPendingRequests)
        throw new CodexTransportError("overflow");
      const threadId = isRecord(value.params) ? value.params.threadId : null;
      const reply = { threadId: typeof threadId === "string" ? threadId : null };
      this.replies.set(key, reply);
      const settle = (payload: Record<string, unknown>): void => {
        if (this.replies.get(key) !== reply)
          throw new CodexTransportError("closed", "rejected");
        if (this.writingClosed) throw this.closedWriteError();
        const bytes = this.serialize({ id, ...payload });
        this.replies.delete(key);
        this.write(bytes);
      };
      try {
        this.options.onRequest(
          Object.freeze({
            id,
            method: value.method,
            params: value.params,
            isPending: () => !this.writingClosed && this.replies.get(key) === reply,
            reply: (result: unknown) => settle({ result }),
            reject: (code: number) => {
              if (!Number.isSafeInteger(code))
                throw new CodexTransportError("invalid_frame", "rejected");
              settle({ error: { code, message: "Request rejected" } });
            },
          }),
        );
      } catch (error) {
        // An immediate reply can encounter a half-closed stdin. Subsequent
        // stdout frames, including withdrawal of this request, still belong here.
        if (
          !this.writingClosed ||
          !(error instanceof CodexTransportError) ||
          (error.reason !== "closed" && error.reason !== "input_io")
        )
          throw error;
      }
      return;
    }
    if (!hasId || !isId(value.id) || hasResult === hasError)
      throw new CodexTransportError("invalid_frame");
    const entry = this.pending.get(idKey(value.id));
    if (!entry) throw new CodexTransportError("invalid_frame");
    if (
      hasError &&
      (!isRecord(value.error) ||
        !Number.isSafeInteger(value.error.code) ||
        typeof value.error.message !== "string")
    ) {
      throw new CodexTransportError("invalid_frame");
    }
    this.pending.delete(idKey(value.id));
    clearTimeout(entry.timer);
    if (hasError && isRecord(value.error)) {
      // RPC errors do not prove that provider execution never began.
      entry.reject(
        new CodexTransportError(
          "remote_error",
          "unknown",
          value.error.code as number,
        ),
      );
    } else entry.resolve(value.result);
  }

  private readonly onInputClose = (): void => {
    // stdin can close before already-buffered stdout responses/observations drain.
    // Fence new writes, but retain the read-side parser until its own EOF.
    this.inputClosed = true;
  };

  private readonly onInputError = (): void => {
    this.onInputClose();
    if (this.closed || this.inputDrainDeadline) return;
    // A write failure fences the outbound half permanently. Keep parsing stdout
    // within the existing RPC budget, even when there are no pending RPC timers.
    this.inputDrainDeadline = setTimeout(
      () => this.fail(new CodexTransportError("input_io")),
      this.requestTimeoutMs,
    );
    this.inputDrainDeadline.unref();
  };

  private readonly onOutputEnd = (): void => {
    const inputFailed = this.inputFailed;
    const unresolved =
      this.pending.size > 0 || this.replies.size > 0 || this.pendingWrites > 0;
    this.recordOutputClosure(
      this.frameBytes > 0
        ? { kind: "unknown", reason: "incomplete_frame" }
        : inputFailed
          ? { kind: "unknown", reason: "framed_eof_after_input_error" }
          : unresolved
            ? { kind: "unknown", reason: "unresolved_requests" }
            : { kind: "natural_eof", frameComplete: true },
    );
    this.fail(
      new CodexTransportError(
        this.frameBytes > 0
          ? "invalid_frame"
          : inputFailed
            ? "input_io"
            : "closed",
      ),
    );
  };

  private readonly onOutputClose = (): void => {
    // close/destroy without end cannot certify complete framing, even on exit 0.
    if (!this.options.output.readableEnded)
      this.recordOutputClosure({
        kind: "unknown",
        reason: "output_closed_early",
      });
    this.fail(new CodexTransportError("closed"));
  };

  private readonly onOutputError = (): void => {
    this.recordOutputClosure({ kind: "unknown", reason: "io" });
    this.fail(new CodexTransportError("io"));
  };

  private recordOutputClosure(closure: CodexOutputClosure): void {
    if (this.outputClosure) return;
    this.outputClosure = Object.freeze(closure);
    this.resolveOutputClosed(this.outputClosure);
  }

  private fail(error: CodexTransportError): void {
    if (this.closed) return;
    this.closed = true;
    if (this.inputDrainDeadline) clearTimeout(this.inputDrainDeadline);
    this.recordOutputClosure({
      kind: "unknown",
      reason:
        error.reason === "invalid_frame" || error.reason === "overflow"
          ? error.reason
          : "io",
    });
    this.options.output.off("data", this.onData);
    this.options.output.off("end", this.onOutputEnd);
    this.options.output.off("close", this.onOutputClose);
    this.options.input.off("close", this.onInputClose);
    // Keep error handlers until the host disposes streams; a late EPIPE must be handled.
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(
        new CodexTransportError(error.reason, "unknown", error.remoteCode),
      );
    }
    this.pending.clear();
    this.replies.clear();
    this.frameBuffer = Buffer.alloc(0);
    this.frameBytes = 0;
    this.options.onClose(error);
  }
}

function positiveLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error("Invalid Codex transport limit");
  return value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isId(value: unknown): value is RequestId {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isSafeInteger(value))
  );
}

/** Wire shape of ServerRequestResolvedNotification in the pinned app-server. */
export function parseCodexRequestResolution(value: unknown): {
  threadId: string;
  requestId: RequestId;
} {
  if (
    !isRecord(value) ||
    typeof value.threadId !== "string" ||
    value.threadId.length === 0 ||
    !isId(value.requestId)
  )
    throw new CodexTransportError("invalid_frame");
  return { threadId: value.threadId, requestId: value.requestId };
}

function idKey(id: RequestId): string {
  return `${typeof id}:${id}`;
}
