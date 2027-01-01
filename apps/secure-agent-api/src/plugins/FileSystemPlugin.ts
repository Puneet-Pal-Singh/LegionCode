// apps/secure-agent-api/src/plugins/FileSystemPlugin.ts
import { isWorkerCheckout } from "../core/ExecutionSessionDomain";
import type { Sandbox } from "../ports/Sandbox";
import { IPlugin, PluginResult, LogCallback, PluginExecutionContext } from "../interfaces/types";
import { FileSystemTools } from "../schemas/filesystem";
import { z } from "zod";
import {
  normalizeRunId,
  resolveWorkspacePath,
} from "./security/PathGuard";
import { resolveScopedWorkspaceRoot } from "./security/WorkspaceScope";
import { runSafeCommand, ToolboxPolicyDeniedError } from "./security/SafeCommand";
import {
  readToolboxCommandContext,
  withToolboxCommandContext,
} from "./security/ToolboxCommandContext";
import { WorkspacePathResolver } from "./filesystem/WorkspacePathResolver";
import { RipgrepService } from "./filesystem/RipgrepService";
import { EditInputError, WorkspaceEditService } from "./filesystem/WorkspaceEditService";
import { LanguageToolService } from "./filesystem/LanguageToolService";
import {
  truncateUtf8,
  utf8ByteLength,
} from "./filesystem/Utf8Text";

const DEFAULT_READ_LIMIT = 200;
const MAX_READ_LIMIT = 1_000;
const MAX_READ_LINE_BYTES = 6_000;
const MAX_READ_OUTPUT_BYTES = 24_000;
const MAX_READ_FILE_BYTES = 1_048_576;
const MAX_WRITE_CONTENT_BYTES = 200_000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const BoundedWriteContentSchema = z
  .string()
  .refine((value) => utf8ByteLength(value) <= MAX_WRITE_CONTENT_BYTES, {
    message: `Content exceeds ${MAX_WRITE_CONTENT_BYTES} UTF-8 bytes`,
  });

const ExactEditSchema = z.object({
  path: z.string().min(1),
  oldText: BoundedWriteContentSchema.refine((value) => value.length > 0, {
    message: "oldText must not be empty",
  }),
  newText: BoundedWriteContentSchema,
  replaceAll: z.boolean().optional(),
  expectedReplacements: z.number().int().min(1).max(10_000).optional(),
  expectedSha256: z.string().regex(SHA256_PATTERN).optional(),
});

const FileSystemPayloadSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list_files"),
    path: z.string().optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("read_file"),
    path: z.string().min(1),
    offset: z.number().int().min(0).optional(),
    byteColumn: z.number().int().min(0).max(4194304).optional(),
    limit: z.number().int().min(1).max(MAX_READ_LIMIT).optional(),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("files"),
    path: z.string().optional(),
    glob: z.string().optional(),
    maxResults: z.number().int().min(1).max(200).optional(),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("tree"),
    path: z.string().optional(),
    glob: z.string().optional(),
    maxResults: z.number().int().min(1).max(200).optional(),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("glob"),
    pattern: z.string().min(1),
    path: z.string().optional(),
    maxResults: z.number().int().min(1).max(200).optional(),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("grep"),
    pattern: z.string().min(1),
    path: z.string().optional(),
    glob: z.string().optional(),
    maxResults: z.number().int().min(1).max(200).optional(),
    caseSensitive: z.boolean().optional(),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("write_file"),
    path: z.string().min(1),
    content: BoundedWriteContentSchema,
    expectedSha256: z.string().regex(SHA256_PATTERN).optional(),
    runId: z.string().optional(),
  }),
  ExactEditSchema.extend({
    action: z.literal("edit_file"),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("multi_edit"),
    edits: z.array(ExactEditSchema).min(1).max(20),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("format_file"),
    path: z.string().min(1),
    runId: z.string().optional(),
  }),
  z.object({
    action: z.literal("make_dir"),
    path: z.string().min(1),
    runId: z.string().optional(),
  }),
]);

type FileSystemPayload = z.infer<typeof FileSystemPayloadSchema>;

export class FileSystemPlugin implements IPlugin {
  name = "filesystem";
  tools = FileSystemTools;
  private readonly ripgrepService = new RipgrepService();
  private readonly workspaceEditService = new WorkspaceEditService();
  private readonly languageToolService = new LanguageToolService();

  async execute(
    sandbox: Sandbox,
    payload: unknown,
    _onLog?: LogCallback,
    context?: PluginExecutionContext,
  ): Promise<PluginResult> {
    const startedAt = Date.now();
    const worker = !!context && !context.borrowedLease && isWorkerCheckout(context.workspaceScope);
    try {
      const toolboxContext = readToolboxCommandContext(payload, context);
      if (!context?.borrowedLease && !toolboxContext.nativeCommands && !toolboxContext.cloudFiles) throw new Error("Native workspace ownership is required");
      const validation = FileSystemPayloadSchema.safeParse(payload);
      if (!validation.success) return {
        success: false, failure: { kind: "invalid_input" }, error: "Check the filesystem tool arguments.",
      };
      const parsedPayload = validation.data;
      const runId = normalizeRunId(parsedPayload.runId ?? toolboxContext.runId);
      const workspaceRoot = resolveScopedWorkspaceRoot(context, runId);
      if (shouldLogSuccessfulFilesystemTools()) {
        console.log(
          `[filesystem/tool] runId=${runId} action=${parsedPayload.action} status=entered`,
        );
      }

      if (toolboxContext.borrowedLease && parsedPayload.action !== "list_files" && parsedPayload.action !== "read_file") {
        throw new Error("Borrowed checkouts only permit file listing and reading");
      }
      const files = toolboxContext.cloudFiles;
      if (files && parsedPayload.action !== "edit_file" && parsedPayload.action !== "write_file" && parsedPayload.action !== "multi_edit") {
        return await cloudFileOperation(files, parsedPayload, worker);
      }
      if (worker && parsedPayload.action === "edit_file" &&
          (!parsedPayload.expectedSha256 || (!files && !toolboxContext.nativeCommands?.writeFile))) {
        return { success: false, error: "Private worker edit rejected.", failure: { kind: "invalid_input" } };
      }
      const inspection = ["read_file", "list_files", "glob"].includes(parsedPayload.action);
      const prepared = inspection || toolboxContext.borrowedLease || files ? undefined : await runSafeCommand(
        sandbox,
        withToolboxCommandContext(
          { command: "mkdir", args: ["-p", workspaceRoot], runId },
          toolboxContext,
          "filesystem.prepare_workspace",
        ),
        ["mkdir"],
      );

      if (prepared && prepared.exitCode !== 0) throw new Error("Workspace preparation failed.");
      if (parsedPayload.action === "list_files") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.listFiles(
            sandbox,
            workspaceRoot,
            parsedPayload,
            toolboxContext,
            runId,
          ),
        );
      }
      if (parsedPayload.action === "read_file") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.readFile(
            sandbox,
            workspaceRoot,
            parsedPayload,
            toolboxContext,
            runId,
            worker && !!toolboxContext.nativeCommands,
          ),
        );
      }
      if (parsedPayload.action === "files") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.ripgrepService.files(
            { sandbox, workspaceRoot, toolboxContext, runId },
            parsedPayload,
          ),
        );
      }
      if (parsedPayload.action === "tree") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.ripgrepService.tree(
            { sandbox, workspaceRoot, toolboxContext, runId },
            parsedPayload,
          ),
        );
      }
      if (parsedPayload.action === "glob") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.ripgrepService.glob(
            { sandbox, workspaceRoot, toolboxContext, runId },
            {
              path: parsedPayload.path,
              glob: parsedPayload.pattern,
              maxResults: parsedPayload.maxResults,
            },
          ),
        );
      }
      if (parsedPayload.action === "grep") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.ripgrepService.grep(
            { sandbox, workspaceRoot, toolboxContext, runId },
            parsedPayload,
          ),
        );
      }
      if (parsedPayload.action === "write_file") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.workspaceEditService.write(
            { sandbox, workspaceRoot, toolboxContext, runId },
            parsedPayload,
          ),
        );
      }
      if (parsedPayload.action === "edit_file") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.workspaceEditService.edit(
            { sandbox, workspaceRoot, toolboxContext, runId },
            parsedPayload,
          ),
        );
      }
      if (parsedPayload.action === "multi_edit") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.workspaceEditService.multiEdit(
            { sandbox, workspaceRoot, toolboxContext, runId },
            parsedPayload.edits,
          ),
        );
      }
      if (parsedPayload.action === "format_file") {
        return logFilesystemResult(
          runId,
          parsedPayload.action,
          startedAt,
          await this.languageToolService.formatFile(
            { sandbox, workspaceRoot, toolboxContext, runId },
            parsedPayload.path,
          ),
        );
      }
      return logFilesystemResult(
        runId,
        parsedPayload.action,
        startedAt,
        await this.makeDirectory(
          sandbox,
          workspaceRoot,
          parsedPayload,
          toolboxContext,
          runId,
        ),
      );
    } catch (error: unknown) {
      if (error instanceof EditInputError) {
        // WorkspaceEditService can include both file digests in a conflict.
        return { success: false, error: worker ? "Private worker edit rejected." : error.message,
          failure: { kind: "invalid_input" } };
      }
      if (error instanceof ToolboxPolicyDeniedError) {
        return { success: false, error: error.message, failure: { kind: "policy_denied" } };
      }
      const message =
        error instanceof Error ? error.message : "Filesystem operation failed";
      console.error(
        `[filesystem/tool] action=unknown status=failed elapsedMs=${Date.now() - startedAt}`,
      );
      return { success: false, error: message };
    }
  }

  private async listFiles(
    sandbox: Sandbox,
    workspaceRoot: string,
    payload: Extract<FileSystemPayload, { action: "list_files" }>,
    toolboxContext: ReturnType<typeof readToolboxCommandContext>,
    runId: string,
  ): Promise<PluginResult> {
    const targetDir = toolboxContext.borrowedLease
      ? await new WorkspacePathResolver().resolve({ sandbox, workspaceRoot, toolboxContext, runId }, payload.path ?? ".", "filesystem.resolve_list_path")
      : resolveWorkspacePath(workspaceRoot, payload.path ?? ".");
    const result = await runSafeCommand(
      sandbox,
      withToolboxCommandContext(
        { command: "ls", args: ["-1p", targetDir], runId },
        toolboxContext,
        "filesystem.list_files",
      ),
      ["ls"],
    );

    if (result.exitCode !== 0) {
      return readFailure(result, "Directory listing failed");
    }

    const files = result.stdout
      .trim()
      .split("\n")
      .filter((entry) => entry.length > 0);
    const offset = payload.offset ?? 0;
    const limit = payload.limit ?? 20;
    const page = files.slice(offset, offset + limit);
    const remaining = Math.max(0, files.length - offset - page.length);
    if (offset === 0 && remaining === 0) return { success: true, output: result.stdout };
    return {
      success: true,
      output: page.join("\n") + (remaining > 0
        ? `\n\n... and ${remaining} more files (Total: ${files.length})`
        : ""),
    };
  }

  private async readFile(
    sandbox: Sandbox,
    workspaceRoot: string,
    payload: Extract<FileSystemPayload, { action: "read_file" }>,
    toolboxContext: ReturnType<typeof readToolboxCommandContext>,
    runId: string,
    signedWorker: boolean,
  ): Promise<PluginResult> {
    const targetPath = toolboxContext.borrowedLease || signedWorker
      ? await new WorkspacePathResolver().resolve({ sandbox, workspaceRoot, toolboxContext, runId }, payload.path, "filesystem.resolve_read_path")
      : resolveWorkspacePath(workspaceRoot, payload.path);
    if (signedWorker && targetPath !== resolveWorkspacePath(workspaceRoot, payload.path))
      return invalidWindow();
    let totalBytes: number | undefined;
    const unconditional = shouldGuardUnconditionalRead(payload);
    if (signedWorker || unconditional) {
      const statResult = await runSafeCommand(
        sandbox,
        withToolboxCommandContext(
          { command: "stat", args: ["-c", signedWorker ? "%f %s" : "%s", targetPath], runId },
          toolboxContext,
          "filesystem.read_file_stat",
        ),
        ["stat"],
      );
      if (statResult.exitCode !== 0) {
        return readFailure(statResult, "Unable to stat file");
      }
      const stat = statResult.stdout.trim();
      if (signedWorker) {
        // GNU stat reports the raw mode in hex. Only S_IFREG may be read whole.
        const regular = /^8[0-9a-f]{3} (\d+)$/iu.exec(stat);
        if (!regular || !Number.isSafeInteger(Number(regular[1]))) return invalidWindow();
        totalBytes = Number(regular[1]);
      } else {
        const parsedBytes = Number(stat);
        totalBytes = Number.isFinite(parsedBytes) ? parsedBytes : undefined;
      }
      if (unconditional && totalBytes !== undefined && totalBytes > MAX_READ_FILE_BYTES) {
        return {
          success: false,
          failure: { kind: "invalid_input" },
          error: `File too large to read unconditionally (${totalBytes} bytes > ${MAX_READ_FILE_BYTES}). Pass offset/limit to stream a window.`,
          metadata: {
            path: payload.path,
            totalBytes,
            maxReadBytes: MAX_READ_FILE_BYTES,
          },
        };
      }
    }

    const fileTypeResult = await runSafeCommand(
      sandbox,
      withToolboxCommandContext(
        {
          command: "file",
          args: ["-b", "--mime-type", targetPath],
          runId,
        },
        toolboxContext,
        "filesystem.read_file_type",
      ),
      ["file"],
    );
    if (fileTypeResult.exitCode !== 0) {
      return {
        success: false,
        error: fileTypeResult.stderr || "Unable to read file type",
      };
    }

    const mimeType = fileTypeResult.stdout.trim().toLowerCase();
    if (isBinaryMimeType(mimeType)) {
      return {
        success: true,
        output: "[BINARY_FILE_DETECTED]",
        isBinary: true,
        metadata: { path: payload.path, mimeType, totalBytes },
        truncated: false,
      };
    }

    // file can report an access error on stdout even when it exits successfully.
    // Only recognized text may use the same whole read as prepareEdit. Other
    // windows remain inspection-only under the existing native command guard.
    if (signedWorker && totalBytes !== undefined && totalBytes <= MAX_READ_FILE_BYTES &&
        /^(?:text\/[\w.+-]+|application\/(?:[\w.-]+\+)?(?:json|xml|javascript|x-javascript|yaml|x-yaml))$/u.test(mimeType)) {
      let content: string;
      try {
        content = await sandbox.readFile(targetPath);
      } catch {
        return { success: false, error: "Private worker read failed." };
      }
      if (content.length > totalBytes || utf8ByteLength(content) !== totalBytes ||
          content.includes("\0") || content.includes("\uFFFD")) return invalidWindow();
      return wholeTextWindow(payload, content, true, { mimeType, totalBytes });
    }

    const offset = payload.offset ?? 0;
    const limit = payload.limit ?? DEFAULT_READ_LIMIT;
    const result = await runSafeCommand(
      sandbox,
      withToolboxCommandContext(
        {
          command: "awk",
          args: buildReadWindowArgs(targetPath, offset, limit),
          runId,
        },
        toolboxContext,
        "filesystem.read_file",
      ),
      ["awk"],
    );
    if (result.exitCode !== 0) {
      return readFailure(result, "File read failed");
    }

    // The trailer also detects an incomplete command response. NR includes
    // an unterminated final record, unlike wc -l.
    const trailer = /(?:^|\n)total=(\d+)\n?$/.exec(result.stdout);
    if (!trailer) return invalidWindow();
    const lines = trailer.index === 0 && !result.stdout.startsWith("\n")
      ? [] : result.stdout.slice(0, trailer.index).split("\n");
    return readWindow(payload, lines, Number(trailer[1]), { mimeType, totalBytes });
  }

  private async makeDirectory(
    sandbox: Sandbox,
    workspaceRoot: string,
    payload: Extract<FileSystemPayload, { action: "make_dir" }>,
    toolboxContext: ReturnType<typeof readToolboxCommandContext>,
    runId: string,
  ): Promise<PluginResult> {
    const targetPath = resolveWorkspacePath(workspaceRoot, payload.path);
    const result = await runSafeCommand(
      sandbox,
      withToolboxCommandContext(
        { command: "mkdir", args: ["-p", targetPath], runId },
        toolboxContext,
        "filesystem.make_dir",
      ),
      ["mkdir"],
    );
    return {
      success: result.exitCode === 0,
      output: result.exitCode === 0 ? "Directory created" : result.stderr,
      error: result.exitCode === 0 ? undefined : result.stderr,
    };
  }
}

async function cloudFileOperation(
  files: NonNullable<PluginExecutionContext["cloudFiles"]>,
  input: Exclude<FileSystemPayload, { action: "write_file" | "edit_file" | "multi_edit" }>,
  worker: boolean,
): Promise<PluginResult> {
  if (input.action === "format_file") return {
    success: false, failure: { kind: "invalid_input" }, error: "Automatic formatting requires a signed command workspace.",
  };
  const path = input.path ?? ".";
  const result = await files(input.action === "read_file" ? { action: "read", path }
    : input.action === "make_dir" ? { action: "mkdir", path }
    : input.action === "list_files" ? { action: "list", path, limit: input.limit, offset: input.offset }
    : { action: "search", path, maxResults: input.maxResults, glob: input.action === "glob" ? input.pattern : input.glob,
        ...(input.action === "grep" ? { pattern: input.pattern, caseSensitive: input.caseSensitive } : {}) });
  if ("error" in result) return result.error === "missing"
    ? { success: false, failure: { kind: "file_not_found" }, error: "The requested path does not exist." }
    : { success: false, failure: { kind: "invalid_input" }, error: "Use a relative path to a regular workspace file or directory." };
  if (input.action === "glob" || input.action === "list_files") {
    const marker = "\n[output truncated]";
    const capped = result.output.endsWith(marker);
    const body = capped ? result.output.slice(0, -marker.length) : result.output;
    // The descriptor backend also uses this marker for a count-only cap.
    // Only the byte cap can leave an incomplete final path.
    if (utf8ByteLength(result.output) > MAX_READ_OUTPUT_BYTES) {
      const prefix = truncateUtf8(body, MAX_READ_OUTPUT_BYTES - marker.length, "").value;
      const output = prefix.slice(0, Math.max(0, prefix.lastIndexOf("\n"))) + marker;
      return { success: true, output, truncated: true };
    }
    return { success: true, output: result.output, truncated: capped || body.endsWith("\n[more files]") };
  }
  if (input.action !== "read_file") return { success: true, output: capReadOutput(result.output).output };
  return wholeTextWindow(input, result.output, worker);
}

async function wholeTextWindow(
  input: Extract<FileSystemPayload, { action: "read_file" }>,
  content: string,
  worker: boolean,
  metadata?: Record<string, unknown>,
): Promise<PluginResult> {
  const { offset = 0, limit = DEFAULT_READ_LIMIT } = input;
  // Count every record but retain only the requested page, even for newline-heavy files.
  const lines: string[] = [];
  let total = 0;
  for (let start = 0; start < content.length; total++) {
    const end = content.indexOf("\n", start);
    if (total >= offset && lines.length < limit)
      lines.push(content.slice(start, end < 0 ? content.length : end));
    start = end < 0 ? content.length : end + 1;
  }
  const window = readWindow(input, lines, total, metadata);
  if (!worker || !window.success) return window;
  // Hash the same source, including line endings outside the displayed page.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  const workerReadSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { ...window, metadata: { ...window.metadata, workerReadSha256 } };
}

const BINARY_MIME_PREFIXES = [
  "image/",
  "video/",
  "audio/",
  "font/",
  "application/pdf",
  "application/zip",
  "application/x-tar",
  "application/x-gzip",
  "application/x-bzip",
  "application/x-7z-compressed",
  "application/x-rar",
  "application/octet-stream",
  "application/x-executable",
  "application/x-sharedlib",
  "application/x-msdownload",
  "application/vnd.",
];

function isBinaryMimeType(mimeType: string): boolean {
  const normalized = mimeType.toLowerCase();
  return BINARY_MIME_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function shouldGuardUnconditionalRead(
  payload: Extract<FileSystemPayload, { action: "read_file" }>,
): boolean {
  return (
    (payload.offset === undefined || payload.offset === 0) &&
    payload.limit === undefined
  );
}

function buildReadWindowArgs(
  targetPath: string,
  offset: number,
  limit: number,
): string[] {
  return [
    "-v",
    `start=${offset + 1}`,
    "-v",
    `limit=${limit}`,
    "-v",
    `max=${MAX_READ_FILE_BYTES}`,
    "-v",
    `budget=${MAX_READ_OUTPUT_BYTES}`,
    'NR >= start && count < limit && size < budget { if (length($0) > max) { if (!count) exit 3; count=limit; next } print; size+=length($0)+1; count++ } END { print "total=" NR }',
    targetPath,
  ];
}

function capReadOutput(output: string): { output: string; truncated: boolean } {
  const capped = truncateUtf8(
    output,
    MAX_READ_OUTPUT_BYTES,
    "\n[output truncated]",
  );
  return { output: capped.value, truncated: capped.truncated };
}

function invalidWindow(): PluginResult {
  return { success: false, failure: { kind: "invalid_input" }, error: "Invalid or incomplete read window." };
}

function readWindow(
  input: Extract<FileSystemPayload, { action: "read_file" }>,
  lines: string[],
  totalLines: number,
  metadata: Record<string, unknown> = {},
): PluginResult {
  const { path, offset = 0, limit = DEFAULT_READ_LIMIT, byteColumn = 0 } = input;
  if ((!lines.length && (byteColumn || offset < totalLines)) || /[\r\n]/.test(path)) return invalidWindow();
  const rows: string[] = [];
  let nextByteColumn = 0;
  // Reserve space for the header and continuation before accepting rows.
  let remaining = MAX_READ_OUTPUT_BYTES - utf8ByteLength(path) - 512;
  for (const [index, raw] of lines.entries()) {
    const column = index === 0 ? byteColumn : 0;
    const line = raw.replace(/\r$/, "");
    const bytes = new TextEncoder().encode(line);
    if (column && (column >= bytes.length || (bytes[column]! & 0xc0) === 0x80)) return invalidWindow();
    // Never expose the suffix of a credential via a caller-selected column.
    // Inspect the whole source line before it loses its key or token prefix.
    const fragmented = column > 0 || bytes.length > MAX_READ_LINE_BYTES;
    const sensitive = fragmented && /authorization|cookie|credential|password|secret|token|(?:api|access)[_-]?key|bearer|basic\s|gh[pousr]_|github_pat_|sk-|private key|:\/\/[^\s/@]+:[^\s/@]+@/i.test(line);
    const chunk = bytes.subarray(column, column + MAX_READ_LINE_BYTES);
    // Streaming decode leaves a split code point for the next window.
    const text = sensitive ? "[REDACTED]" : new TextDecoder("utf-8", {
      fatal: true, ignoreBOM: true,
    }).decode(chunk, { stream: true });
    const row = `${offset + index + 1}: ${text}`;
    remaining -= utf8ByteLength(row) + 1;
    if (remaining < 0) break;
    rows.push(row);
    if (!sensitive && column + chunk.length < bytes.length) {
      nextByteColumn = column + utf8ByteLength(text);
      break;
    }
  }
  if (lines.length && !rows.length) return invalidWindow();
  const returnedLines = rows.length;
  const end = offset + returnedLines - Number(nextByteColumn > 0);
  const truncated = end < totalLines;
  const nextOffset = truncated ? end : null;
  const header = [
    `[read_file] path=${path} offset=${offset} limit=${limit}`,
    `returnedLines=${returnedLines} totalLines=${totalLines} truncated=${truncated}`,
    ...(truncated ? [`nextOffset=${end}`] : []),
    ...(nextByteColumn ? [`nextByteColumn=${nextByteColumn}`] : []),
  ].join(" ");
  const narrowHint = truncated
    ? `Continue read_file with offset=${end}${nextByteColumn ? ` byteColumn=${nextByteColumn}` : ""} limit=${limit}.`
    : undefined;
  const output = [header, ...rows, ...(narrowHint ? ["[read_file] " + narrowHint] : [])].join("\n");
  const returnedBytes = utf8ByteLength(output);
  if (returnedBytes > MAX_READ_OUTPUT_BYTES) return invalidWindow();
  return {
    success: true, output, truncated,
    metadata: { ...metadata, path, offset, limit, totalLines, returnedLines, returnedBytes,
      truncated, nextOffset, nextByteColumn, narrowHint },
  };
}

// These direct GNU utilities expose errno through a trailing diagnostic.
// Never infer a missing file from a shell command or an arbitrary plugin error.
function readFailure(result: Awaited<ReturnType<typeof runSafeCommand>>, fallback: string): PluginResult {
  if ((result.exitCode === 1 || result.exitCode === 2) &&
      /^(?:ls|stat|awk): [^\r\n]+(?:[: ] No such file or directory|\(No such file or directory\))\n?$/.test(result.stderr)) {
    return { success: false, failure: { kind: "file_not_found" }, error: "The requested path does not exist." };
  }
  return { success: false, error: result.stderr || fallback };
}

function logFilesystemResult(
  runId: string,
  action: FileSystemPayload["action"],
  startedAt: number,
  result: PluginResult,
): PluginResult {
  // Paths, matches and backend diagnostics may contain credentials.
  const message = `[filesystem/tool] runId=${runId} action=${action} status=completed success=${result.success} truncated=${result.truncated ?? false} elapsedMs=${Date.now() - startedAt} failure=${result.failure?.kind ?? "none"}`;
  if (result.success) {
    if (shouldLogSuccessfulFilesystemTools()) {
      console.log(message);
    }
  } else {
    console.error(message);
  }
  return result;
}

function shouldLogSuccessfulFilesystemTools(): boolean {
  const env = globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  };
  return env.process?.env?.LEGIONCODE_VERBOSE_TOOL_LOGS === "true";
}
