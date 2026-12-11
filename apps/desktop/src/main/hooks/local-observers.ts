import type { LocalAppServerProcessControl } from "@legioncode/app-server/local-process";
import { HookDefinitionSchema, HookHandlerIdSchema, observerTool, type HookDefinition } from "@legioncode/sdk";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { LocalHooksCommand } from "../../shared/local-hooks";

type Grant = { workspaceId: string; grantedAt: string };
const maxBytes = 128 * 1024;
const definitions = HookDefinitionSchema.refine(row =>
  row.source === "user" && row.handlerId.startsWith("user.") && observerTool(row) !== null,
).array().max(64).refine(rows => new Set(rows.map(row => row.handlerId)).size === rows.length);

/** Owned by the Desktop utility process. Regranting a workspace starts a new scope. */
export class LocalObserverStore {
  private pending = Promise.resolve();

  constructor(private readonly storageDirectory: string) {}

  async load(workspace: Grant): Promise<HookDefinition[]> {
    // A damaged profile must not prevent a Build. Settings surfaces the read error.
    try { return await this.access(workspace); }
    catch { return []; }
  }

  manage(
    command: LocalHooksCommand,
    bind: LocalAppServerProcessControl["bindWorkspaceFiles"],
  ): Promise<HookDefinition[]> {
    const operation = this.pending.then(async () => {
      if (!bind) throw new Error("Workspace unavailable");
      const binding = await bind(command.workspaceId);
      try {
        if (binding.workspace.workspaceId !== command.workspaceId ||
            binding.workspace.grantedAt !== command.grantedAt) throw new Error("Workspace grant changed");
        const assertCurrent = async () => {
          const [held, named] = await Promise.all([binding.rootDirectory.stat(), lstat(binding.filesystemRoot)]);
          if (!named.isDirectory() || named.dev !== held.dev || named.ino !== held.ino)
            throw new Error("Workspace root changed");
          binding.assertCurrent();
        };
        await assertCurrent();
        const rows = await this.access(command, { command, assertCurrent });
        binding.assertCurrent();
        return rows;
      } finally {
        await binding.close();
      }
    });
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async access(
    grant: Grant,
    edit?: { command: LocalHooksCommand; assertCurrent(): Promise<void> },
  ): Promise<HookDefinition[]> {
    const dir = join(await realpath(this.storageDirectory), "hook-observers");
    const key = createHash("sha256").update(JSON.stringify([grant.workspaceId, grant.grantedAt])).digest("hex");
    const path = join(dir, key + ".json");
    if (edit?.command.operation === "update") await mkdir(dir, { mode: 0o700, recursive: true });
    const directory = await openPrivate(dir, constants.O_DIRECTORY);
    if (!directory) return [];
    try {
      const held = await directory.stat();
      const verify = async () => {
        const named = await lstat(dir);
        if (!named.isDirectory() || named.dev !== held.dev || named.ino !== held.ino ||
            named.uid !== process.getuid?.() || (named.mode & 0o077) !== 0)
          throw new Error("Observer storage changed");
      };
      await verify();
      const rows = await readRows(path);
      if (!edit) return rows;
      const { command } = edit;
      if (command.operation === "list") return rows;
      const id = HookHandlerIdSchema.parse(command.operation === "update"
        ? command.definition.handlerId : command.handlerId);
      if (!id.startsWith("user.")) throw new Error("Invalid observer ID");
      const next = rows.filter(row => row.handlerId !== id);
      if (command.operation === "update") next.push(command.definition);
      const result = definitions.parse(next);
      await verify();
      await replaceRows(path, result, async () => {
        await verify();
        await edit.assertCurrent();
      });
      return result;
    } finally {
      await directory.close();
    }
  }
}

async function replaceRows(path: string, rows: HookDefinition[], beforeCommit: () => Promise<void>) {
  const temporary = path + "." + randomUUID();
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(rows));
      await file.sync();
    } finally {
      await file.close();
    }
    await beforeCommit();
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function openPrivate(path: string, flags: number) {
  try { return await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | flags); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function readRows(path: string): Promise<HookDefinition[]> {
  const file = await openPrivate(path, constants.O_NONBLOCK);
  if (!file) return [];
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 ||
        (info.mode & 0o077) !== 0 || info.size > maxBytes) throw new Error("Invalid observer settings");
    return definitions.parse(JSON.parse(await file.readFile("utf8")));
  } finally {
    await file.close();
  }
}
