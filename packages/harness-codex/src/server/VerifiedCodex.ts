import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile, rmdir, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const signingRequirement =
  '-R=anchor apple generic and identifier "codex" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "2DC432GLL2"';

/** Run a host operation on a private copy of the signed standalone CLI. */
export async function withVerifiedCodex<T>(
  operation: (binary: string, options: { cwd: string; env: Record<string, string>; timeout: number; killSignal: "SIGKILL"; maxBuffer: number; encoding: "utf8" }) => Promise<T>,
  home: string,
  protectedDirectory: string,
  command = join(home, ".local", "bin", "codex"),
  profileHome?: string,
  execution = false,
): Promise<T> {
  if (process.platform !== "darwin") throw new Error("A verified Codex CLI is required.");
  let executable: string;
  try {
    executable = await realpath(command);
  } catch (error) {
    throw new Error("Codex binary not found", { cause: error });
  }

  let directory: string | undefined;
  const copies: string[] = [];
  const folders: string[] = [];
  try {

    const original = await stat(executable);
    if (
      !original.isFile() ||
      (original.uid !== process.getuid?.() && original.uid !== 0) ||
      original.size > 512 * 1024 * 1024 ||
      (original.mode & 0o022) !== 0
    ) throw new Error("A verified Codex CLI is required.");

    directory = await mkdtemp(join(await realpath(protectedDirectory), "codex-status-"));
    const bin = execution ? join(directory, "bin") : directory;
    const privateBinary = join(bin, "codex");
    const options = {
      cwd: directory,
      env: { HOME: home, PATH: "/usr/bin:/bin", ...(profileHome ? { CODEX_HOME: profileHome } : {}) },
      timeout: 5_000,
      killSignal: "SIGKILL" as const,
      maxBuffer: 8_192,
      encoding: "utf8" as const,
    };
    // Verify and execute an independent inode beyond workspace write grants.
    // Darwin's copy tool uses copy-on-write on APFS.
    if (original.dev !== (await stat(directory)).dev) throw new Error("A verified Codex CLI is required.");
    async function copy(source: string, target: string, identifier: string) {
      copies.push(target);
      await runFile("/bin/cp", ["-c", source, target], options);
      await runFile("/usr/bin/codesign", [
        "--verify", "--strict", signingRequirement.replace('"codex"', '"' + identifier + '"'), target,
      ], { ...options, timeout: 45_000 });
    }
    if (execution) {
      // The standalone CLI locates its command host relative to its package.
      // Rebuild that layout using only independently verified siblings.
      const path = join(directory, "codex-path");
      for (const folder of [bin, path]) {
        await mkdir(folder, { mode: 0o700 });
        folders.push(folder);
      }
      for (const name of ["codex-exec-server", "codex-code-mode-host"]) {
        await copy(join(dirname(executable), name), join(bin, name), name);
      }
      await copy(join(dirname(executable), "../codex-path/rg"), join(path, "rg"), "com.openai.codex.rg");
    }
    await copy(executable, privateBinary, "codex");
    if (execution) {
      const version = /^codex-cli (\d+\.\d+\.\d+)$/u.exec((await runFile(privateBinary, ["--version"], options)).stdout.trim())?.[1];
      if (!version) throw new Error();
      const manifest = join(directory, "codex-package.json");
      copies.push(manifest);
      await writeFile(manifest, JSON.stringify({ layoutVersion: 1, version, variant: "codex",
        target: (process.arch === "arm64" ? "aarch64" : "x86_64") + "-apple-darwin",
        entrypoint: "bin/codex", execServer: "bin/codex-exec-server", pathDir: "codex-path" }), { flag: "wx" });
    }
    return await operation(privateBinary, options);
  } catch {
    // Do not forward provider output or private paths.
    throw new Error("A verified Codex CLI is required.");
  } finally {
    for (const file of copies) await unlink(file).catch(() => undefined);
    for (const folder of folders) await rmdir(folder).catch(() => undefined);
    if (directory) await rmdir(directory).catch(() => undefined);
  }
}

export type StandaloneEvent =
  | { type: "thread.started"; thread_id: string }
  | { type: "item.completed"; item: { type: "agent_message"; text: string } }
  | { type: "turn.completed" };

export async function executeSignedCodex(input: {
  home: string; protectedDirectory: string; workspace: string; prompt: string;
  model?: string; signal: AbortSignal; approveForMe: boolean;
  emit: (event: StandaloneEvent) => void;
}) {
  const { home, protectedDirectory, workspace, signal, model } = input;
  if (model && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(model)) throw new Error("Invalid model");
  return withVerifiedCodex(async (binary, options) => {
    const login = await runFile(binary, ["login", "status"], { ...options, signal });
    if (!/^Logged in using ChatGPT$/mu.test(login.stdout + "\n" + login.stderr)) throw new Error();
    signal.throwIfAborted();
    const args = ["exec", "--ignore-user-config", "--json",
      ...(input.approveForMe ? ["--approve-for-me"] : ["--sandbox", "read-only"]),
      ...(model ? ["--model", model] : []), "-"];
    // Explicit user CLI launch. Do not inherit provider credentials or routing
    // overrides from the parent process. Codex owns auth and sandbox approvals.
    const run = runFile(binary, args, {
      cwd: workspace, env: { HOME: home, PATH: [dirname(process.execPath), join(home, ".local/bin"), "/opt/homebrew/bin",
        "/usr/local/bin", "/usr/bin", "/bin"].join(":") },
      encoding: "utf8", signal, maxBuffer: 16 * 1024 * 1024,
    });
    run.child.stdin?.on("error", () => {}).end(input.prompt);
    let thread = "";
    let answer = "";
    let complete = false;
    for (const line of (await run).stdout.split("\n")) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.type === "thread.started") {
        if (thread || typeof event.thread_id !== "string" || !/^[a-f0-9-]{36}$/u.test(event.thread_id)) throw new Error();
        thread = event.thread_id;
        input.emit({ type: "thread.started", thread_id: thread });
      } else if (event.type === "item.completed" && event.item?.type === "agent_message") {
        if (!thread || complete || typeof event.item.text !== "string") throw new Error();
        answer = event.item.text;
      } else if (event.type === "turn.completed") {
        if (!thread || complete || !answer.trim()) throw new Error();
        complete = true;
      } else if (event.type === "turn.failed") throw new Error();
    }
    if (!complete) throw new Error();
    input.emit({ type: "item.completed", item: { type: "agent_message", text: answer } });
    input.emit({ type: "turn.completed" });
    return { thread, answer };
  }, home, protectedDirectory, undefined, undefined, true);
}
