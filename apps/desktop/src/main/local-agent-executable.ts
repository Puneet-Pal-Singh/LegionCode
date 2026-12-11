import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import type { HarnessKind } from "@repo/platform-protocol";

const commands: Record<HarnessKind, string> = {
  codex: "codex", claude: "claude", opencode: "opencode", antigravity: "agy",
};

/** An interactive agent uses the user's CLI profile. The renderer never supplies
 * a path, environment, prompt or shell fragment. Finder often omits Homebrew. */
export async function resolveLocalAgent(kind: HarnessKind, home: string, path: string | undefined, workspace: string) {
  const directories = new Set([
    ...(path ?? "").split(delimiter).filter(isAbsolute),
    join(home, ".local", "bin"), join(home, ".opencode", "bin"),
    "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin",
  ]);
  const root = await realpath(workspace);
  const outside = (path: string) => {
    const child = relative(root, path);
    return child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child);
  };
  const search: string[] = [];
  for (const directory of directories) {
    try {
      if (outside(await realpath(directory))) search.push(directory);
    } catch (error) {
      if (!inaccessible(error)) throw error;
    }
  }
  for (const directory of search) {
    const executable = join(directory, commands[kind]);
    try {
      const info = await stat(executable);
      if (!outside(await realpath(executable)) || !info.isFile() || (info.mode & 0o002) !== 0) continue;
      await access(executable, constants.X_OK);
      return { executable, path: search.join(delimiter) };
    } catch (error) {
      if (!inaccessible(error)) throw error;
    }
  }
  return null;
}

function inaccessible(error: unknown) {
  return error instanceof Error && "code" in error &&
    (error.code === "ENOENT" || error.code === "EACCES" || error.code === "ENOTDIR");
}
