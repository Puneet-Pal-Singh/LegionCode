// apps/secure-agent-api/src/plugins/FileSystemPlugin.ts
import type { Sandbox } from "../ports/Sandbox";
import { IPlugin, PluginResult, LogCallback, PluginExecutionContext } from "../interfaces/types";
import { borrowedFilesystemRead, FileSystemTools, type OriginalSearch } from "../schemas/filesystem";
import { CloudFileResult } from "../ports/CloudFiles";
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
const MAX_READ_LINE_LENGTH = 500;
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

export type OriginalCheckoutSearch = (input: OriginalSearch) => ReturnType<Sandbox["execIfRunning"]>;

export class FileSystemPlugin implements IPlugin {
  readonly #originalSearch?: OriginalCheckoutSearch;

  constructor(originalSearch?: OriginalCheckoutSearch) {
    this.#originalSearch = originalSearch;
  }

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

      if (toolboxContext.borrowedLease) {
        const read = borrowedFilesystemRead(parsedPayload, !!this.#originalSearch);
        if (!read) throw new Error("Borrowed checkout operation denied");
        if (read.action === "glob" || read.action === "grep") {
          if (!this.#originalSearch || toolboxContext.nativeCommands || toolboxContext.cloudFiles)
            throw new Error("Original search unavailable");
          const result = await this.#originalSearch(read);
          if (result.exitCode !== 0) throw new Error("Original search failed");
          let response: z.infer<typeof CloudFileResult>;
          try {
            response = CloudFileResult.parse(JSON.parse(result.stdout));
          } catch {
            throw new Error("Invalid original search result");
          }
          return checkoutFileResult(response, read);
        }
      }
      const files = toolboxContext.cloudFiles;
      if (files && parsedPayload.action !== "edit_file" && parsedPayload.action !== "write_file" && parsedPayload.action !== "multi_edit") {
        return await cloudFileOperation(files, parsedPayload);
      }
      const prepared = toolboxContext.borrowedLease || files ? undefined : await runSafeCommand(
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
        return { success: false, error: error.message, failure: { kind: "invalid_input" } };
      }
      if (error instanceof ToolboxPolicyDeniedError) {
        return { success: false, error: error.message, failure: { kind: "policy_denied" } };
      }
      const message =
        error instanceof Error ? error.message : "Filesystem operation failed";
      console.error(
        `[filesystem/tool] action=unknown status=failed elapsedMs=${Date.now() - startedAt} error=${message}`,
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
  ): Promise<PluginResult> {
    const targetPath = toolboxContext.borrowedLease
      ? await new WorkspacePathResolver().resolve({ sandbox, workspaceRoot, toolboxContext, runId }, payload.path, "filesystem.resolve_read_path")
      : resolveWorkspacePath(workspaceRoot, payload.path);
    let totalBytes: number | undefined;
    if (shouldGuardUnconditionalRead(payload)) {
      const statResult = await runSafeCommand(
        sandbox,
        withToolboxCommandContext(
          { command: "stat", args: ["-c", "%s", targetPath], runId },
          toolboxContext,
          "filesystem.read_file_stat",
        ),
        ["stat"],
      );
      if (statResult.exitCode !== 0) {
        return readFailure(statResult, "Unable to stat file");
      }
      const parsedBytes = Number(statResult.stdout.trim());
      totalBytes = Number.isFinite(parsedBytes) ? parsedBytes : undefined;
      if (totalBytes !== undefined && totalBytes > MAX_READ_FILE_BYTES) {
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

    const returnedLines = countOutputLines(result.stdout);
    const totalLines = await this.countLines(
      sandbox,
      targetPath,
      toolboxContext,
      runId,
    );
    const windowTruncated =
      result.stdout.includes("[line truncated]") ||
      (typeof totalLines === "number" && offset + limit < totalLines);
    const nextOffset = windowTruncated ? offset + returnedLines : null;
    const formattedOutput = formatReadFileOutput({
      path: payload.path,
      content: result.stdout,
      offset,
      limit,
      totalLines,
      returnedLines,
      truncated: windowTruncated,
      nextOffset,
    });
    const capped = capReadOutput(formattedOutput);
    const truncated = capped.truncated || windowTruncated;
    return {
      success: true,
      output: capped.output,
      metadata: {
        path: payload.path,
        mimeType,
        totalBytes,
        offset,
        limit,
        totalLines,
        returnedLines,
        returnedBytes: capped.output.length,
        nextOffset,
        narrowHint: truncated
          ? `Use read_file with offset=${nextOffset ?? offset + returnedLines} and limit=${limit} to continue, or use grep/glob to narrow the target.`
          : undefined,
      },
      truncated,
    };
  }

  private async countLines(
    sandbox: Sandbox,
    targetPath: string,
    toolboxContext: ReturnType<typeof readToolboxCommandContext>,
    runId: string,
  ): Promise<number | null> {
    const result = await runSafeCommand(
      sandbox,
      withToolboxCommandContext(
        { command: "wc", args: ["-l", targetPath], runId },
        toolboxContext,
        "filesystem.read_file_line_count",
      ),
      ["wc"],
    );
    if (result.exitCode !== 0) {
      return null;
    }
    return parseLineCount(result.stdout);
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
  return checkoutFileResult(result, input);
}

function checkoutFileResult(
  result: z.infer<typeof CloudFileResult>,
  input: Exclude<FileSystemPayload, { action: "write_file" | "edit_file" | "multi_edit" }>,
): PluginResult {
  if ("error" in result) return result.error === "missing"
    ? { success: false, failure: { kind: "file_not_found" }, error: "The requested path does not exist." }
    : { success: false, failure: { kind: "invalid_input" }, error: "Use a relative path to a regular workspace file or directory." };
  if (input.action !== "read_file") return { success: true, output: capReadOutput(result.output).output };
  const offset = input.offset ?? 0;
  const limit = input.limit ?? DEFAULT_READ_LIMIT;
  const lines = result.output.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const page = lines.slice(offset, offset + limit);
  const more = offset + page.length < lines.length;
  const formatted = formatReadFileOutput({
    path: input.path, offset, limit, totalLines: lines.length, returnedLines: page.length, truncated: more,
    nextOffset: more ? offset + page.length : null, content: page.map(line =>
      line.length > MAX_READ_LINE_LENGTH ? line.slice(0, MAX_READ_LINE_LENGTH) + " [line truncated]" : line).join("\n"),
  });
  const capped = capReadOutput(formatted);
  return { success: true, output: capped.output, truncated: more || capped.truncated };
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
    `max=${MAX_READ_LINE_LENGTH}`,
    'NR >= start { line=$0; if (length(line) > max) line=substr(line, 1, max) " [line truncated]"; print line; count++; if (count >= limit) exit }',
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

function formatReadFileOutput(input: {
  path: string;
  content: string;
  offset: number;
  limit: number;
  totalLines: number | null;
  returnedLines: number;
  truncated: boolean;
  nextOffset: number | null;
}): string {
  const header = [
    `[read_file] path=${input.path}`,
    `offset=${input.offset}`,
    `limit=${input.limit}`,
    `returnedLines=${input.returnedLines}`,
    `totalLines=${input.totalLines ?? "unknown"}`,
    `truncated=${input.truncated}`,
    input.nextOffset === null ? null : `nextOffset=${input.nextOffset}`,
  ]
    .filter((field): field is string => Boolean(field))
    .join(" ");
  const body = prefixReadLines(input.content, input.offset);
  const footer =
    input.truncated && input.nextOffset !== null
      ? `\n[read_file] Continue with {"path":"${input.path}","offset":${input.nextOffset},"limit":${input.limit}} or use grep/glob to narrow.`
      : "";
  return body ? `${header}\n${body}${footer}` : `${header}\n`;
}

function prefixReadLines(content: string, offset: number): string {
  if (!content) {
    return "";
  }
  const lines = content.endsWith("\n")
    ? content.slice(0, -1).split(/\r?\n/)
    : content.split(/\r?\n/);
  return lines
    .map((line, index) => `${offset + index + 1}: ${line}`)
    .join("\n");
}

function countOutputLines(output: string): number {
  if (output.length === 0) {
    return 0;
  }
  return output.endsWith("\n")
    ? output.split(/\r?\n/).length - 1
    : output.split(/\r?\n/).length;
}

function parseLineCount(output: string): number | null {
  const value = Number(output.trim().split(/\s+/)[0]);
  return Number.isFinite(value) ? value : null;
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
  const error = typeof result.error === "string" ? result.error : undefined;
  const metadata =
    result.metadata && typeof result.metadata === "object"
      ? JSON.stringify(result.metadata)
      : "none";
  const message = `[filesystem/tool] runId=${runId} action=${action} status=completed success=${result.success} truncated=${result.truncated ?? false} elapsedMs=${Date.now() - startedAt} error=${error ?? "none"} metadata=${metadata}`;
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
