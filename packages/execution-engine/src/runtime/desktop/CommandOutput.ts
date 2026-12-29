import { redactStructuredCommandOutput } from "@repo/shared-types/runtime-events";
import { sanitizeRuntimeEventText } from "../events/RuntimeEventSanitizer.js";
import type { CaptureGap, LocalProcessOutput } from "./NativeProcessOutput.js";

const GAP = "\n[… output omitted …]\n";
const MAX_DISPLAY = 16 * 1024;

/** Keep both ends of a byte stream. Never split the middle of a scalar into
 * two unrelated strings, and never retain an oversized backing buffer. */
export class CommandStream {
  private readonly buffer: Buffer;
  private readonly half: number;
  private cursor = 0;
  private count = 0;

  constructor(private readonly capacity: number) {
    this.buffer = Buffer.alloc(capacity);
    this.half = Math.floor(capacity / 2);
  }

  append(bytes: Buffer): void {
    const first = Math.min(bytes.length, Math.max(0, this.half - this.count));
    if (first) bytes.copy(this.buffer, this.count, 0, first);
    this.count += bytes.length;
    const ringSize = this.capacity - this.half;
    const tail = bytes.subarray(Math.max(first, bytes.length - ringSize));
    const copied = tail.copy(this.buffer, this.half + this.cursor);
    if (copied < tail.length) tail.copy(this.buffer, this.half, copied);
    this.cursor = (this.cursor + tail.length) % ringSize;
  }

  get bytes(): number { return this.count; }
  get truncated(): boolean { return this.count > this.capacity; }

  capture({ marker = GAP, preserveBOM = true } = {}): { text: string; gap: CaptureGap } {
    if (!this.truncated) return { text: this.buffer.toString("utf8", 0, this.count), gap: null };
    const prefix = this.buffer.subarray(0, this.half);
    // Local progress and unclipped buffers retain the BOM. Dropping it here
    // would prevent finish() from recognizing the already emitted prefix.
    const head = new TextDecoder("utf-8", { ignoreBOM: preserveBOM }).decode(prefix, { stream: true });
    // Streaming decode withholds at most three bytes of an unfinished scalar.
    // Re-encoding the decoded head would miscount BOMs and malformed input.
    const end = completePrefixLength(prefix);
    const pivot = this.half + this.cursor;
    const tail = Buffer.concat([this.buffer.subarray(pivot), this.buffer.subarray(this.half, pivot)]);
    let start = 0;
    while (start < tail.length && (tail[start]! & 0xc0) === 0x80) start++;
    return { text: head + marker + tail.toString("utf8", start), gap: [end, this.count - tail.length + start] };
  }
}

function completePrefixLength(bytes: Buffer): number {
  for (let i = Math.max(0, bytes.length - 3); i < bytes.length; i++) {
    if (bytes[i]! < 0xc2) continue;
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    if (!decoder.decode(bytes.subarray(i), { stream: true })) return i;
  }
  return bytes.length;
}

function stripControlSequences(value: string): string {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "");
}

export function redactCommandText(value: string): string {
  const text = stripControlSequences(value)
    .replace(/(https?:\/\/)[^\s/@]+@/giu, "$1[REDACTED]@")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, "[REDACTED]");
  return sanitizeRuntimeEventText(redactStructuredCommandOutput(text));
}

function withoutHome(text: string): string {
  return text.replace(/\/(?:Users|home)\/[^/\s]+/gu, "~");
}

/** Commit only complete, redacted stdout lines inside the guaranteed head of
 * the eventual display. Never send a partial credential, private Git payload,
 * or an unbounded number of tiny appends to the lifecycle owner. */
export class CommandProgress {
  private pending = "";
  private prefix = "";
  private admitted = 0;
  private sealed = false;
  private received = 0;

  get accepting(): boolean { return !this.sealed; }

  append(text: string): string {
    if (this.sealed || !text) return "";
    // Even if most input is stripped, never advance beyond the stable
    // prefix retained by the original producer.
    const bytesLeft = MAX_DISPLAY - this.received;
    const size = Buffer.byteLength(text);
    this.received += size;
    if (size >= bytesLeft) this.sealed = true;
    this.pending += size <= bytesLeft ? text : Buffer.from(text).subarray(0, bytesLeft).toString("utf8");
    const end = this.pending.lastIndexOf("\n") + 1;
    if (!end) return "";
    const lines = stripControlSequences(this.pending.slice(0, end));
    this.pending = this.pending.slice(end);
    // Defer possible multi-line secrets to whole-output redaction at exit.
    if (/-----BEGIN|"(?:password|cookie|set-cookie)"|(?:authorization|cookie|password|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)\s*[:=]|\b(?:Bearer|Basic)\s/iu.test(lines)) {
      this.sealed = true;
      return "";
    }
    const safe = withoutHome(redactCommandText(lines));
    // Even with stderr consuming half the display and a truncation marker,
    // the beginning of stdout is guaranteed at least 4,000 bytes.
    const bytes = Buffer.from(safe);
    const space = 4000 - Buffer.byteLength(this.prefix);
    const head = bytes.subarray(0, space);
    const part = bytes.length <= space ? safe : head.toString("utf8", 0, head.lastIndexOf(10) + 1);
    this.prefix += part;
    if (bytes.length >= space || ++this.admitted >= 32) this.sealed = true;
    return part;
  }

  finish(content: string): string {
    this.sealed = true;
    return content.startsWith(this.prefix) ? content.slice(this.prefix.length) : content;
  }
}

function captureNotice(name: "stdout" | "stderr", gap: CaptureGap | undefined): string {
  return gap ? `\n[${name} raw bytes [${gap[0]}, ${gap[1]}) lost during capture]\n` : "";
}

function displayStream(bytes: Buffer, limit: number, localCapture: boolean, notice: string): string {
  if (bytes.length <= limit) return bytes.toString("utf8") + notice;
  const marker = localCapture ? "\n[… clipped for display …]\n" : GAP;
  const stream = new CommandStream(limit - Buffer.byteLength(marker));
  stream.append(bytes);
  return stream.capture({ marker: notice + marker, preserveBOM: localCapture }).text;
}

/** Fit one live output admission. A noisy stdout cannot displace stderr. */
export function presentCommandOutput(result: LocalProcessOutput, hideHome = false) {
  const failed = result.exitCode !== 0 || result.signal !== null || result.timedOut;
  const clean = (text: string) => {
    const redacted = redactCommandText(text);
    return Buffer.from(failed || hideHome ? withoutHome(redacted) : redacted);
  };
  const stdout = clean(result.stdout);
  const stderr = clean(result.stderr);
  const separator = stderr.length ? "\n[stderr]\n" : "";
  // Reserve notices separately: redaction can shrink either stream to a few
  // bytes or remove the original gap marker entirely.
  const stdoutNotice = captureNotice("stdout", result.captureGaps?.stdout);
  const stderrNotice = captureNotice("stderr", result.captureGaps?.stderr);
  const available = MAX_DISPLAY - separator.length - Buffer.byteLength(stdoutNotice + stderrNotice);
  const localCapture = result.captureGaps !== undefined;
  const stdoutLimit = Math.max(Math.floor(available / 2), available - stderr.length);
  const stderrLimit = available - Math.min(stdoutLimit, stdout.length);
  return {
    content: displayStream(stdout, stdoutLimit, localCapture, stdoutNotice) + separator +
      displayStream(stderr, stderrLimit, localCapture, stderrNotice),
    metadata: {
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      truncated: result.truncated || stdout.length + stderr.length > available,
      stdoutBytes: result.stdoutBytes ?? Buffer.byteLength(result.stdout),
      stderrBytes: result.stderrBytes ?? Buffer.byteLength(result.stderr),
    },
  };
}
