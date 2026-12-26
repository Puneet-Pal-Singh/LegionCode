import path from "node:path";
import { resolveWorkspacePath } from "../security/PathGuard";
import type { PluginResult } from "../../interfaces/types";
import { runSafeCommand } from "../security/SafeCommand";
import { withToolboxCommandContext } from "../security/ToolboxCommandContext";
import {
  WorkspacePathResolver,
  type WorkspaceToolContext,
} from "./WorkspacePathResolver";
import { utf8ByteLength } from "./Utf8Text";

const MAX_EDIT_COUNT = 20;

/** Raised only before any write, never during commit or rollback. */
export class EditInputError extends Error {}

export interface WorkspaceEditContext extends WorkspaceToolContext {}

export interface WriteFileInput {
  path: string;
  content: string;
  expectedSha256?: string;
}

export interface ExactEditInput {
  path: string;
  oldText: string;
  newText: string;
  replaceAll?: boolean;
  expectedReplacements?: number;
  expectedSha256?: string;
}

interface PreparedEdit {
  path: string;
  targetPath: string;
  originalContent: string;
  nextContent: string;
  replacementCount: number;
}

export class WorkspaceEditService {
  private readonly pathResolver = new WorkspacePathResolver();

  async write(
    context: WorkspaceEditContext,
    input: WriteFileInput,
  ): Promise<PluginResult> {
    const targetPath = await this.resolveWritablePath(context, input.path);
    if (input.expectedSha256 && !context.toolboxContext.cloudFiles)
      await assertHash(await context.sandbox.readFile(targetPath), input.expectedSha256);
    await this.atomicWrite(context, targetPath, input.content, input.expectedSha256);
    return buildWriteResult(input.path, input.content);
  }

  async edit(
    context: WorkspaceEditContext,
    input: ExactEditInput,
  ): Promise<PluginResult> {
    const prepared = await this.prepareEdit(context, input);
    await this.commitEdit(context, prepared);
    return buildEditResult(prepared);
  }

  async multiEdit(
    context: WorkspaceEditContext,
    edits: ExactEditInput[],
  ): Promise<PluginResult> {
    if (edits.length === 0 || edits.length > MAX_EDIT_COUNT) {
      throw new EditInputError(`multi_edit requires 1-${MAX_EDIT_COUNT} edits`);
    }
    assertUniqueEditPaths(edits);
    const prepared = await Promise.all(
      edits.map((edit) => this.prepareEdit(context, edit)),
    );
    await this.applyPreparedEdits(context, prepared);
    return buildMultiEditResult(prepared);
  }

  private async prepareEdit(
    context: WorkspaceEditContext,
    input: ExactEditInput,
  ): Promise<PreparedEdit> {
    const targetPath = await this.resolveWritablePath(context, input.path);
    const files = context.toolboxContext.cloudFiles;
    const originalContent = files ? checkedText(await files({ action: "read", path: targetPath }))
      : await context.sandbox.readFile(targetPath);
    await assertHash(originalContent, input.expectedSha256);
    const replacement = replaceExactText(originalContent, input);
    return {
      path: input.path,
      targetPath,
      originalContent,
      nextContent: replacement.content,
      replacementCount: replacement.count,
    };
  }

  private async applyPreparedEdits(
    context: WorkspaceEditContext,
    edits: PreparedEdit[],
  ): Promise<void> {
    const applied: PreparedEdit[] = [];
    try {
      for (const edit of edits) {
        await this.commitEdit(context, edit);
        applied.push(edit);
      }
    } catch (error) {
      await this.rollbackEdits(context, applied);
      throw error;
    }
  }

  private async rollbackEdits(
    context: WorkspaceEditContext,
    edits: PreparedEdit[],
  ): Promise<void> {
    for (const edit of [...edits].reverse()) {
      await this.atomicWrite(context, edit.targetPath, edit.originalContent, await sha256(edit.nextContent));
    }
  }

  private async resolveWritablePath(
    context: WorkspaceEditContext,
    inputPath: string,
  ): Promise<string> {
    if (context.toolboxContext.cloudFiles) return path.posix.relative(context.workspaceRoot, resolveWorkspacePath(context.workspaceRoot, inputPath));
    return this.pathResolver.resolve(
      context,
      inputPath,
      "filesystem.edit.resolve_path",
    );
  }

  private async commitEdit(context: WorkspaceEditContext, edit: PreparedEdit) {
    if (!context.toolboxContext.cloudFiles && await context.sandbox.readFile(edit.targetPath) !== edit.originalContent)
      throw new EditInputError("The file changed before writing.");
    await this.atomicWrite(context, edit.targetPath, edit.nextContent, await sha256(edit.originalContent));
  }

  private async atomicWrite(
    context: WorkspaceEditContext,
    targetPath: string,
    content: string,
    expectedSha256?: string,
  ): Promise<void> {
    const files = context.toolboxContext.cloudFiles;
    if (files) {
      checkedText(await files({ action: "write", path: targetPath, content, expectedSha256 }));
      return;
    }
    const parentDir = path.posix.dirname(targetPath);
    const nativeCommands = context.toolboxContext.nativeCommands;
    if (!nativeCommands?.writeFile) throw new Error("Native workspace writing is unavailable");
    const tempPath = `${parentDir}/.legioncode-edit-${crypto.randomUUID()}.tmp`;
    try {
      await nativeCommands.writeFile(tempPath, content, { exclusive: true });
      await preserveExistingMode(context, targetPath, tempPath);
      await runCheckedCommand(context, "mv", [
        "-f",
        "--",
        tempPath,
        targetPath,
      ]);
    } catch (error) {
      await runSafeCommand(
        context.sandbox,
        withToolboxCommandContext({ command: "rm", args: ["-f", "--", tempPath], runId: context.runId }, context.toolboxContext),
        ["rm"],
      );
      throw error;
    }
  }
}

async function runCheckedCommand(
  context: WorkspaceEditContext,
  command: "chmod" | "mkdir" | "mv",
  args: string[],
): Promise<void> {
  const result = await runSafeCommand(
    context.sandbox,
    withToolboxCommandContext(
      { command, args, runId: context.runId },
      context.toolboxContext,
      `filesystem.edit.${command}`,
    ),
    [command],
  );
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || `${command} failed`);
  }
}

async function preserveExistingMode(
  context: WorkspaceEditContext,
  targetPath: string,
  tempPath: string,
): Promise<void> {
  const existence = await runSafeCommand(
    context.sandbox,
    { command: "test", args: ["-e", targetPath], runId: context.runId },
    ["test"],
  );
  if (existence.exitCode !== 0) {
    return;
  }
  const result = await runSafeCommand(
    context.sandbox,
    { command: "stat", args: ["-c", "%a", targetPath], runId: context.runId },
    ["stat"],
  );
  const mode = result.stdout.trim();
  if (result.exitCode === 0 && /^[0-7]{3,4}$/u.test(mode)) {
    await runCheckedCommand(context, "chmod", [mode, tempPath]);
  }
}

function checkedText(result: { output: string } | { error: string }) {
  if ("output" in result) return result.output;
  throw new EditInputError(result.error === "conflict" ? "File changed. Read it again before editing."
    : result.error === "missing" ? "File or parent directory missing." : "Choose a regular workspace text file under 200 KB.");
}

function replaceExactText(
  content: string,
  input: ExactEditInput,
): { content: string; count: number } {
  const count = countOccurrences(content, input.oldText);
  if (count === 0) {
    throw new EditInputError(`Exact edit text was not found in ${input.path}`);
  }
  if (!input.replaceAll && count !== 1) {
    throw new EditInputError(
      `Exact edit is ambiguous in ${input.path}: found ${count} matches`,
    );
  }
  if (
    input.expectedReplacements !== undefined &&
    count !== input.expectedReplacements
  ) {
    throw new EditInputError(
      `Expected ${input.expectedReplacements} replacement match(es) in ${input.path}, found ${count}`,
    );
  }
  const nextContent = input.replaceAll
    ? content.split(input.oldText).join(input.newText)
    : content.replace(input.oldText, () => input.newText);
  return { content: nextContent, count: input.replaceAll ? count : 1 };
}

function countOccurrences(content: string, needle: string): number {
  let count = 0;
  let cursor = 0;
  while (cursor <= content.length - needle.length) {
    const match = content.indexOf(needle, cursor);
    if (match < 0) {
      break;
    }
    count += 1;
    cursor = match + needle.length;
  }
  return count;
}

async function assertHash(
  content: string,
  expectedSha256: string | undefined,
): Promise<void> {
  if (!expectedSha256) {
    return;
  }
  const actual = await sha256(content);
  if (actual !== expectedSha256.toLowerCase()) {
    throw new EditInputError(
      `Edit conflict: expected sha256 ${expectedSha256}, found ${actual}`,
    );
  }
}

async function sha256(content: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(content),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function assertUniqueEditPaths(edits: ExactEditInput[]): void {
  const paths = new Set(edits.map((edit) => edit.path));
  if (paths.size !== edits.length) {
    throw new EditInputError("multi_edit cannot target the same path more than once");
  }
}

function buildWriteResult(filePath: string, content: string): PluginResult {
  const bytes = utf8ByteLength(content);
  return {
    success: true,
    output: `Wrote ${bytes} bytes to ${filePath}`,
    metadata: { path: filePath, bytes },
    truncated: false,
  };
}

function buildEditResult(edit: PreparedEdit): PluginResult {
  return {
    success: true,
    output: `Edited ${edit.path} (${edit.replacementCount} replacement(s))`,
    metadata: { path: edit.path, replacementCount: edit.replacementCount },
    truncated: false,
  };
}

function buildMultiEditResult(edits: PreparedEdit[]): PluginResult {
  return {
    success: true,
    output: `Edited ${edits.length} files`,
    metadata: {
      files: edits.map((edit) => ({
        path: edit.path,
        replacementCount: edit.replacementCount,
      })),
    },
    truncated: false,
  };
}
