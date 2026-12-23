import { sanitizeRuntimeEventText } from "../events/RuntimeEventSanitizer.js";
import type { LocalProcessOutput } from "./NativeProcessOutput.js";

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

  text(): string {
    if (!this.truncated) return this.buffer.toString("utf8", 0, this.count);
    const head = new TextDecoder().decode(this.buffer.subarray(0, this.half), { stream: true });
    const pivot = this.half + this.cursor;
    const tail = Buffer.concat([this.buffer.subarray(pivot), this.buffer.subarray(this.half, pivot)]);
    let start = 0;
    while (start < tail.length && (tail[start]! & 0xc0) === 0x80) start++;
    return head + GAP + tail.toString("utf8", start);
  }
}

export function redactCommandText(value: string): string {
  return sanitizeRuntimeEventText(value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "")
    .replace(/(https?:\/\/)[^\s/@]+@/giu, "$1[REDACTED]@")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, "[REDACTED]"));
}

function displayStream(bytes: Buffer, limit: number): string {
  if (bytes.length <= limit) return bytes.toString("utf8");
  const stream = new CommandStream(limit - Buffer.byteLength(GAP));
  stream.append(bytes);
  return stream.text();
}

/** Fit one live output admission. A noisy stdout cannot displace stderr. */
export function presentCommandOutput(result: LocalProcessOutput, hideHome = false) {
  const failed = result.exitCode !== 0 || result.signal !== null || result.timedOut;
  const clean = (text: string) => {
    const redacted = redactCommandText(text);
    return Buffer.from(failed || hideHome ? redacted.replace(/\/(?:Users|home)\/[^/\s]+/gu, "~") : redacted);
  };
  const stdout = clean(result.stdout);
  const stderr = clean(result.stderr);
  const separator = stderr.length ? "\n[stderr]\n" : "";
  const available = MAX_DISPLAY - separator.length;
  const stdoutLimit = Math.max(Math.floor(available / 2), available - stderr.length);
  const stderrLimit = available - Math.min(stdoutLimit, stdout.length);
  return {
    content: displayStream(stdout, stdoutLimit) + separator + displayStream(stderr, stderrLimit),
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
