import {
  accessSync, constants, lstatSync, mkdtempSync, opendirSync,
  realpathSync, rmSync, statSync,
} from "node:fs";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

function trustedBin(path: string): boolean {
  try {
    const directory = lstatSync(path);
    return directory.isDirectory() && (directory.mode & 0o002) === 0 &&
      (directory.uid === 0 || directory.uid === process.getuid?.()) &&
      realpathSync(path) === path && !/[:\x00-\x1f\x7f]/u.test(path);
  } catch {
    return false;
  }
}

/** Use only known installation roots. Never run login scripts, adopt the
 * checkout's node_modules/.bin or copy the invoking process's environment. */
function nodeBin(): string | undefined {
  const versions = join(userInfo().homedir, ".nvm/versions/node");
  if (!trustedBin(versions)) return;
  const candidates: string[] = [];
  const directory = opendirSync(versions);
  try {
    for (let i = 0; i < 256; i++) {
      const entry = directory.readSync();
      if (!entry) break;
      if (entry.isDirectory() && /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/u.test(entry.name)) {
        candidates.push(join(versions, entry.name, "bin"));
      }
    }
  } finally {
    directory.closeSync();
  }
  // Prefer the active nvm release, including when launched from a terminal.
  // Finder launches may have only the system PATH.
  const inherited = (process.env.PATH ?? "").split(":");
  candidates.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return [...inherited.filter((path) => candidates.includes(path)), ...candidates]
    .find((path) => trustedBin(path) && executableIssue(join(path, "node")) === null);
}

function executableIssue(path: string): "executable_missing" | "executable_unavailable" | null {
  try {
    if (!statSync(path).isFile()) return "executable_unavailable";
    accessSync(path, constants.X_OK);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "executable_missing" : "executable_unavailable";
  }
}

// Do not turn an arbitrary model path into a host-side stat outside Seatbelt.
// Only inspect direct entries in the same trusted directories as readiness.
export function installedExecutableIssue(path: string) {
  if (!commandPath().includes(dirname(path))) return null;
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  return executableIssue(path);
}

export class CommandScratchError extends Error {
  constructor(readonly phase: "setup" | "cleanup", cause: unknown) {
    super(`Command scratch ${phase} failed`, { cause });
  }
}

function commandPath(): string[] {
  let node: string | undefined;
  try { node = nodeBin(); } catch { /* Optional version manager unavailable. */ }
  return [...SYSTEM_PATH.split(":"), ...(node ? [node] : []),
    ...["/opt/homebrew/bin", "/usr/local/bin"].filter(trustedBin)];
}

/** Only include public installation paths. A version manager can live
 * under a private home directory that will be redacted from command output. */
export function commandReadiness(hasBroker: boolean): string {
  const directories = commandPath();
  const tools = ["git", "gh", "node", "npm", "pnpm", "yarn", "python3", "rg"].flatMap(tool => {
    const directory = directories.find(dir => executableIssue(join(dir, tool)) === null);
    if (!directory) return [];
    const publicBin = SYSTEM_PATH.split(":").includes(directory) ||
      directory === "/opt/homebrew/bin" || directory === "/usr/local/bin";
    return [publicBin ? join(directory, tool) : tool];
  });
  return [
    `Single-process run_executable PATH contains ${tools.join(", ") || "no recognized tools"}.`,
    'Use listed absolute paths directly. For a listed bare name use executable /usr/bin/env with the tool as the first literal argument, e.g. ["node","--version"]. Never dump the environment or use a redacted path. Only use /usr/bin/which for unlisted names.',
    "HOME and temporary files are isolated per command. Versions, project dependencies and authentication are unverified.",
    "run_executable cannot fork. Avoid Git push transports, install scripts and browser launches requiring child processes. The gh executable alone does not establish authentication. Stop on a failed prerequisite and never look for credentials.",
    "For requested GitHub publication prefer an authorized integration. Desktop can offer Publish draft pull request for eligible reviewed saved commits. Keep private drafts in chat and never report an unconfirmed push or PR as successful.",
    hasBroker
      ? "Use bash for project scripts and child processes. It has separate approved Node and npm installations, an isolated home, workspace access, no network and read-only Git metadata. Verify dependencies first. Do not assume host pnpm or browser access."
      : "No process-tree shell is available. Tasks requiring children cannot use run_executable. For builds, the installed macOS app supports File → Set Up Local Execution. Continue independent work and report the gap.",
  ].join(" ");
}

/** Only for the ordinary no-fork tool. Private Git retains its own environment. */
export function prepareCommandEnvironment(workspace: string) {
  const parent = "/private/tmp";
  const path = relative(workspace, parent);
  if (!isAbsolute(workspace) || realpathSync(parent) !== parent ||
      (path !== ".." && !path.startsWith("../"))) {
    throw new Error("Command scratch directory must be outside the workspace");
  }
  const PATH = commandPath().join(":");
  const corepack = join(userInfo().homedir, ".cache/node/corepack");
  const installed = trustedBin(corepack);
  const home = mkdtempSync(join(parent, "legion-command-"));
  const created = lstatSync(home, { bigint: true });
  return {
    env: {
      PATH, HOME: home, TMPDIR: home, XDG_CACHE_HOME: join(home, ".cache"),
      ...(installed ? { COREPACK_HOME: corepack } : {}),
      LANG: "C.UTF-8", PYTHONDONTWRITEBYTECODE: "1", COREPACK_ENABLE_NETWORK: "0",
      GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1",
    },
    // Permit installed Corepack shims to read their offline cache without
    // making a host cache writable or letting the process move its home.
    profile: [
      `(deny file-write-unlink (literal ${JSON.stringify(home)}))`,
      ...(installed ? [`(deny file-write* (subpath ${JSON.stringify(corepack)}))`] : []),
    ].join("\n"),
    dispose() {
      const current = lstatSync(home, { bigint: true, throwIfNoEntry: false });
      if (!current) return;
      if (!current.isDirectory() || created.ino !== current.ino || created.dev !== current.dev ||
          created.birthtimeNs !== current.birthtimeNs) {
        throw new Error("Command scratch directory identity changed");
      }
      rmSync(home, { recursive: true });
    },
  };
}
