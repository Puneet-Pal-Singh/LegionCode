import { randomUUID } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { CodingToolInputByName } from "../tools/CodingToolRegistry.js";
import type { RuntimeExecutionService } from "../types.js";
import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";
import {
  formatLocalReadFile,
  MAX_LINE_BYTES,
  MAX_OUTPUT_BYTES,
  restartFileRead,
} from "./LocalReadFileOutput.js";

type Scope = NonNullable<NonNullable<Parameters<RuntimeExecutionService["execute"]>[3]>["scope"]>;
type Request = CodingToolInputByName["read_file"];
type Position = { start: number; totalLines: number };
type Proof = Position & { identity: string; signal: AbortSignal };

const CHUNK = 64 * 1024;
const MAX_PROOFS = 32;

// A cold read must check even the last byte for binary data. Count lines
// during that pass and retain just the requested window until formatting.
async function readWindow(
  handle: FileHandle, size: number, request: Request, prior: Position | undefined,
  check: () => Promise<boolean>,
) {
  const offset = request.offset ?? 0;
  const column = request.byteColumn ?? 0;
  // Leave room for a complete UTF-8 character or CRLF at the output bound.
  const window = Buffer.alloc((request.limit === 1 ? MAX_LINE_BYTES : MAX_OUTPUT_BYTES) + 4);
  const chunk = Buffer.alloc(CHUNK);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let start = prior?.start ?? (offset === 0 ? column : -1);
  let position = prior?.start ?? 0;
  let lines = 0;
  let last = -1;
  let retained = 0;
  while (position < size) {
    const length = Math.min(size - position, prior ? window.length - retained : CHUNK);
    const { bytesRead } = await handle.read(chunk, 0, length, position);
    if (!await check() || !bytesRead) return;
    const bytes = chunk.subarray(0, bytesRead);
    if (bytes.includes(0)) throw new Error("Binary files are unavailable in text reads");
    if (!prior) {
      decoder.decode(bytes, { stream: position + bytesRead < size });
      for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) {
        if (lines === offset && column) {
          const cr = (i ? bytes[i - 1] : last) === 13;
          if (start >= position + i - Number(cr)) throw new Error("Invalid UTF-8 continuation column");
        }
        if (++lines === offset) start = position + i + 1 + column;
      }
      last = bytes[bytesRead - 1]!;
    }
    if (start >= 0 && start < position + bytesRead && retained < window.length)
      retained += bytes.copy(window, retained, Math.max(0, start - position));
    position += bytesRead;
    if (prior && retained === window.length) break;
  }
  const totalLines = prior?.totalLines ?? lines + Number(size > 0 && last !== 10);
  if (column && (!retained || (window[0]! & 0xc0) === 0x80))
    throw new Error("Invalid UTF-8 continuation column");
  const raw = window.subarray(0, retained);
  // A cut through the last code point is outside the display budget.
  const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(raw, { stream: start + retained < size });
  // Include the numbered window's header and the opaque continuation in the cap.
  const result = formatLocalReadFile({
    ...request, totalLines, content, reserveBytes: Buffer.byteLength(request.path) + 256,
  });
  const { nextOffset, nextByteColumn } = result.metadata;
  let consumed = 0;
  for (let line = offset; line < nextOffset; line++) {
    const newline = raw.indexOf(10, consumed);
    if (newline < 0) {
      if (result.metadata.truncated) throw new Error("Incomplete file window");
      break;
    }
    consumed = newline + 1;
  }
  const next = start + consumed + nextByteColumn - (nextOffset === offset ? column : 0);
  return { result, next, totalLines };
}

/** Only this reader can resolve a proof. No descriptor or file contents survive a call. */
export class LinuxReadWindows {
  private readonly proofs = new Map<string, Proof>();

  async read(
    handle: FileHandle, size: number, request: Request, scope: Scope,
    binding: LocalReadOnlyWorkspaceBinding, validate: () => Promise<void>, assertActive: () => void,
  ) {
    const revision = async () => {
      const stat = await handle.stat({ bigint: true });
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    };
    const version = await revision();
    const signal = binding.signal;
    const owner = () => JSON.stringify([
      binding.generation, binding.workspace.grantedAt, binding.workspace.workspaceId,
      binding.filesystemRoot, scope.workspaceId, scope.threadId, scope.runId,
      scope.turnId, scope.runAttemptId, request.path, version, "utf-8",
    ]);
    const initial = owner();
    const identity = (offset: number, column: number) => JSON.stringify([initial, offset, column]);
    const check = async () => {
      await validate();
      const current = await revision();
      assertActive();
      return binding.signal === signal && owner() === initial && current === version;
    };
    const prior = request.continuation ? this.proofs.get(request.continuation) : undefined;
    if (request.continuation && (!prior || prior.signal !== signal ||
        prior.identity !== identity(request.offset ?? 0, request.byteColumn ?? 0)))
      return restartFileRead();
    if ((await handle.stat()).size !== size) return restartFileRead();
    if (!await check()) return restartFileRead();
    const page = await readWindow(handle, size, request, prior, check);
    if (!page || !await check()) return restartFileRead();
    const { result, next, totalLines } = page;
    if (!result.metadata.truncated) return result;

    const key = identity(result.metadata.nextOffset, result.metadata.nextByteColumn);
    const existing = Array.from(this.proofs).find(([, p]) => p.signal === signal && p.identity === key);
    const continuation = existing?.[0] ?? randomUUID();
    if (!existing && this.proofs.size >= MAX_PROOFS)
      this.proofs.delete(this.proofs.keys().next().value!);
    this.proofs.set(continuation, { identity: key, signal, start: next, totalLines });
    return {
      output: result.output + "\n[read_file] Continue with continuation=" + continuation,
      metadata: { ...result.metadata, continuation },
    };
  }
}
