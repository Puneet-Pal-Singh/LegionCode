import type { TerminalLaunch } from "./terminal-profile";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { basename, delimiter, isAbsolute, join, relative, sep } from "node:path";
import type { HarnessKind } from "@repo/platform-protocol";

const commands: Record<HarnessKind, string> = {
  codex: "codex", claude: "claude", opencode: "opencode", antigravity: "agy",
};

/** An interactive agent uses the user's CLI profile. The renderer never supplies
 * a path, environment, prompt or shell fragment. Finder often omits Homebrew. */
export async function resolveLocalAgent(kind: HarnessKind, home: string, path: string | undefined, workspace: string, profile?: TerminalLaunch["profile"]) {
  const directories = new Set([
    ...(path ?? "").split(delimiter).filter(isAbsolute),
    join(home, ".local", "bin"), join(home, ".opencode", "bin"),
    join(home, ".npm-global", "bin"), join(home, ".bun", "bin"),
    join(home, ".local", "share", "pnpm"), join(home, "Library", "pnpm"),
    "/opt/local/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin",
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
  const binary = profile?.binary;
  if (binary && (!isAbsolute(binary) || basename(binary) !== commands[kind])) return null;
  let codexHome: string | undefined;
  if (kind === "codex" && profile?.codexHome) {
    if (!isAbsolute(profile.codexHome)) return null;
    codexHome = await realpath(profile.codexHome);
    const info = await stat(codexHome);
    if (!outside(codexHome) || !info.isDirectory() || (info.mode & 0o022) !== 0) return null;
  }
  for (const executable of binary ? [binary] : search.map(directory => join(directory, commands[kind]))) {
    try {
      const resolved = await realpath(executable);
      const info = await stat(resolved);
      if (!outside(resolved) || !info.isFile() || (info.mode & 0o002) !== 0) continue;
      await access(executable, constants.X_OK);
      return { executable: resolved, path: search.join(delimiter), codexHome };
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
