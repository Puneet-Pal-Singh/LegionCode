import { savedGitCheckouts } from "@repo/event-store/local";
import { parseNativeGitMetadataIdentity } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { readProfileAnchor } from "./local-workspace-remount.js";
import { spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { provisionGitProject, type GitProjectSource } from "@repo/git-service/project-provision";
import { resolveTrustedMacGitExecutable } from "./local-mac-git-execution.js";

/** Offer only the same physical folders. A suggestion never grants access. */
export async function savedMacProjectFolders(directory: string, repository: string): Promise<string[]> {
  if (process.platform !== "darwin") return [];
  const folders = new Set<string>();
  for (const record of savedGitCheckouts(directory, repository)) {
    const [, device, inode, seconds, nanos] = parseNativeGitMetadataIdentity(record.identity).split(":");
    const birthtime = BigInt("0x" + seconds) * 1_000_000_000n + BigInt("0x" + nanos);
    const current = await readProfileAnchor(record.path).catch(() => undefined);
    if (!current || current.device !== device || current.inode !== inode || current.birthtimeNs !== birthtime.toString(16)) continue;
    if (await realpath(record.path).catch(() => null) === record.path) folders.add(record.path);
  }
  return [...folders].sort();
}

/** Host composition for a person-selected new directory, outside agent run custody. */
export async function provisionLocalGitProject(input: {
  readonly source: GitProjectSource;
  readonly selectedPath: string;
  readonly protectedHostRoots: readonly string[];
}): Promise<string> {
  const executable = resolveProjectGitExecutable();
  const parent = await realpath(dirname(input.selectedPath));
  const destination = join(parent, basename(input.selectedPath));
  if (input.protectedHostRoots.some((root) => isWithin(root, destination))) {
    throw new Error("Choose a project location outside LegionCode’s application directories.");
  }

  const template = await mkdtemp(join(tmpdir(), "legioncode-git-template-"));
  try {
    await mkdir(destination, { mode: 0o700 });
    let identity: { dev: bigint; ino: bigint } | undefined;
    try {
      const initial = await lstat(destination, { bigint: true });
      if (!initial.isDirectory() || await realpath(destination) !== destination) {
        throw new Error("The new project folder changed.");
      }
      identity = initial;
      await provisionGitProject({ source: input.source, destination, template }, {
        execute: async ({ cwd, args, timeoutMs }) => ({
          exitCode: await runProjectGit(executable, cwd, args, timeoutMs ?? 90_000),
          stdout: "",
          stderr: "",
        }),
      });
      const result = await lstat(destination, { bigint: true });
      if (result.dev !== identity.dev || result.ino !== identity.ino || await realpath(destination) !== destination) {
        throw new Error("The project folder changed before it could be opened.");
      }
      return destination;
    } catch (error) {
      // Remove only the same directory and only if it is empty.
      const candidate = await lstat(destination, { bigint: true }).catch(() => null);
      if (identity && candidate?.isDirectory() && candidate.dev === identity.dev && candidate.ino === identity.ino)
        await rmdir(destination).catch(() => {});
      throw error;
    }
  } finally {
    await rmdir(template).catch(() => {});
  }
}

function isWithin(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return !isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`);
}

function resolveProjectGitExecutable(): string {
  if (process.platform === "darwin") return resolveTrustedMacGitExecutable();
  if (process.platform === "linux") return "/usr/bin/git";
  throw new Error("Creating a Git project requires a supported local Git installation.");
}

function runProjectGit(executable: string, cwd: string, args: readonly string[], timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      detached: true,
      stdio: "ignore",
      env: {
        PATH: [dirname(executable), "/usr/bin", "/bin"].join(delimiter),
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    let expired = false;
    const terminate = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* The group has already exited. */ }
    };
    const deadline = setTimeout(() => { expired = true; terminate(); }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(deadline);
      if (expired || code !== 0) terminate();
      resolve(expired ? 1 : code ?? 1);
    });
  });
}
