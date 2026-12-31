import { spawn } from "node:child_process";
import { accessSync, constants, fstatSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { redactCommandText } from "./CommandOutput.js";

const launcher = "/usr/bin/sandbox-exec";
const bash = "/bin/bash";
const tools = [bash, "/bin/cat", "/bin/ls", "/usr/bin/grep", "/usr/bin/head",
  "/usr/bin/tail", "/usr/bin/wc", "/usr/bin/sort", "/usr/bin/diff"];
const failure = () => new Error("Private worker command unavailable");

export function workerToolsAvailable(git: string): boolean {
  if (process.platform !== "darwin" || ![
    "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
    "/Library/Developer/CommandLineTools/usr/bin/git",
  ].includes(git)) return false;
  try {
    for (const path of [launcher, bash, git]) {
      if (realpathSync(path) !== path || !lstatSync(path).isFile()) return false;
      accessSync(path, constants.X_OK);
      for (let part = path; part !== "/"; part = dirname(part)) {
        const stat = lstatSync(part);
        if (stat.uid !== 0 || (stat.mode & 0o022)) return false;
      }
    }
    return true;
  } catch { return false; }
}

type Request = {
  root: string;
  rootFd: number;
  containerFd: number;
  scratchFd: number;
  gitFd: number;
  scratch: string;
  git: string;
  signal: AbortSignal;
} & ({ kind: "bash"; command: string } | { kind: "git"; args: readonly string[] });

// Borrowed descriptors stay with the host. Recheck every pin immediately
// before launching, including the private writable directory for this mode.
function verifyDirectories(input: Request) {
  const { root, scratch } = input;
  const container = dirname(scratch);
  if (!isAbsolute(root) || dirname(root) !== dirname(container) ||
      !/^worker-[a-zA-Z0-9]{6}$/u.test(basename(root)) ||
      !/^worker-tmp-[a-zA-Z0-9]{6}$/u.test(basename(container)) ||
      !/^command-[a-zA-Z0-9]{6}$/u.test(basename(scratch))) throw failure();
  const seen = new Set<bigint>();
  let device: bigint | undefined;
  for (const [path, fd] of [[root, input.rootFd], [container, input.containerFd],
    [scratch, input.scratchFd], [join(root, ".git"), input.gitFd]] as const) {
    if (!Number.isSafeInteger(fd) || fd < 3 || realpathSync(path) !== path) throw failure();
    const held = fstatSync(fd, { bigint: true });
    const current = lstatSync(path, { bigint: true });
    device ??= held.dev;
    if (!held.isDirectory() || !current.isDirectory() || held.dev !== device || held.dev !== current.dev ||
        held.ino <= 0n || held.ino !== current.ino || seen.has(held.ino) || held.birthtimeNs <= 0n ||
        held.birthtimeNs !== current.birthtimeNs || held.uid !== BigInt(process.geteuid!()) ||
        held.uid !== current.uid || held.mode !== current.mode || (held.mode & 0o077n) !== 0n) throw failure();
    seen.add(held.ino);
  }
}

function quote(path: string) {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f"\\]/u.test(path) || realpathSync(path) !== path) throw failure();
  return JSON.stringify(path);
}

// No fork, network, Mach services, user libraries or execution from writable
// locations. Only Git gets access to the repository's private object store.
function profile(input: Request) {
  const { root, scratch, kind, git } = input;
  // The container is traversal-only. Only the fresh child receives a subpath grant.
  const ancestors = [`(literal ${quote(dirname(scratch))})`];
  for (let path = dirname(root); path !== "/"; path = dirname(path))
    ancestors.push(`(literal ${quote(path)})`);
  const metadata = quote(join(root, ".git"));
  // Bash starts with an empty, pinned HOME. Without a filesystem quota,
  // grant no creation rights there. Git retains its existing metadata grant.
  const writable = kind === "git" ? metadata : quote(scratch);
  const binaries = kind === "git" ? [git] : tools;
  return `(version 1)
(deny default)
(allow process-info* (target self))
(allow sysctl-read)
(allow file-read* (literal "/"))
(allow file-read-metadata ${ancestors.join(" ")})
(allow file-read* (subpath "/usr/lib") (subpath "/usr/share/locale")
  (subpath "/System/Library/Frameworks") (subpath "/System/Library/PrivateFrameworks")
  (subpath "/System/Library/dyld") (subpath ${quote(root)}) (subpath ${quote(scratch)}))
(allow file-read* file-write-data (literal "/dev/null"))
(allow file-read* (literal "/dev/random") (literal "/dev/urandom"))
${kind === "git" ? `(allow file-read* (subpath "${dirname(dirname(git))}/lib"))` : ""}
(allow process-exec file-read* ${binaries.map(path => `(literal "${path}")`).join(" ")})
${kind === "git" ? `(allow file-write-create file-write-data file-write-unlink file-write-mode (subpath ${metadata}))` : ""}
(deny file-write-unlink (literal ${writable}))
(deny file-link)
(deny file-write-create (require-not (require-any (vnode-type REGULAR-FILE) (vnode-type DIRECTORY))))
(deny file-write-setugid)
(deny file-write-owner)
${kind === "bash" ? `(deny file-read* (subpath ${metadata}))` : ""}`;
}

function environment(input: Request) {
  const base = { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: input.scratch, TMPDIR: input.scratch, TMP: input.scratch };
  return input.kind === "bash" ? base : {
    ...base, GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", GIT_CEILING_DIRECTORIES: dirname(input.root),
    GIT_AUTHOR_NAME: "Worker", GIT_COMMITTER_NAME: "Worker",
    GIT_AUTHOR_EMAIL: "worker@local.invalid", GIT_COMMITTER_EMAIL: "worker@local.invalid",
    GIT_DIR: join(input.root, ".git"), GIT_WORK_TREE: input.root,
  };
}

function display(parts: Buffer[], input: Request) {
  return redactCommandText(Buffer.concat(parts).toString("utf8"))
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "")
    .replaceAll(input.root, ".").replaceAll(input.scratch, "[scratch]")
    .replaceAll(dirname(input.scratch), "[scratch]")
    .replaceAll(basename(dirname(input.scratch)), "[scratch]").replaceAll(basename(input.scratch), "[command]")
    .replaceAll(dirname(input.root), "[private]").replace(/\/(?:Users|home)\/[^/\s]+/gu, "~");
}

export async function runPrivateWorkerProcess(input: Request) {
  const { signal, git, root } = input;
  signal.throwIfAborted();
  if (!workerToolsAvailable(git)) throw failure();
  const args = input.kind === "bash"
    ? [bash, "--noprofile", "--norc", "-c", input.command]
    : [git, "--no-pager", "--literal-pathspecs", "-c", "core.hooksPath=/dev/null",
      "-c", "core.fsmonitor=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0",
      "-c", "commit.gpgSign=false", "-c", "protocol.allow=never", ...input.args];
  // Node automatically propagates coverage paths even with a custom env.
  if (process.env.NODE_V8_COVERAGE) throw failure();
  const policy = profile(input);
  verifyDirectories(input);
  const child = spawn(launcher, ["-p", policy, ...args], {
    cwd: root, env: environment(input), shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  let remaining = 64 * 1024;
  let failed = false;
  function stop() {
    if (failed) return;
    failed = true;
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try { process.kill(-child.pid, "SIGKILL"); }
    catch {
      // Even if group signalling fails, retain ownership through close.
      try { child.kill("SIGKILL"); } catch { /* close is still required */ }
    }
  }
  const timer = setTimeout(stop, 30_000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const exitCode = await new Promise<number | null>(resolve => {
      child.once("close", resolve);
      child.on("error", stop);
      for (const [stream, parts] of [[child.stdout, stdout], [child.stderr, stderr]] as const) {
        stream.on("error", stop);
        stream.on("data", (chunk: Buffer) => {
          if (failed) return;
          remaining -= chunk.length;
          if (remaining < 0) stop();
          else parts.push(chunk);
        });
      }
      if (signal.aborted) stop();
    });
    signal.throwIfAborted();
    if (failed || exitCode === null || !child.stdout.readableEnded || !child.stderr.readableEnded) throw failure();
    verifyDirectories(input);
    return { exitCode, stdout: display(stdout, input), stderr: display(stderr, input) };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
