import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  codexSubscriptionAppServerArgs,
  readCodexRuntimeInventory,
  type CodexRuntimeInventory,
} from "@repo/harness-codex/discovery";
import type { DesktopCodexRuntimeStatus } from "../shared/desktop-api";
import {
  findPreparedLocalCodexExecutable,
  supportsLocalCodexRuntime,
} from "./local-codex-runtime";

const runFile = promisify(execFile);
const launcher = "/usr/bin/sandbox-exec";
const discoveryProfile = [
  "(version 1)",
  "(allow default)",
  "(deny network*)",
  "(deny process-fork)",
  "(deny signal (require-not (target self)))",
  "(deny file-write*)",
  '(allow file-write* (subpath (param "PROBE_DIRECTORY")) (literal "/dev/null"))',
].join("\n");

/** Both probes use the prepared pin. Only login status sees the existing
 * Codex home. App-server bootstraps its own state in an empty directory.
 */
export async function readLocalCodexRuntimeStatus(input: {
  home: string;
  userData: string;
  clientVersion: string;
  signal: AbortSignal;
}): Promise<DesktopCodexRuntimeStatus> {
  if (!supportsLocalCodexRuntime()) return { state: "unsupported" };
  let directory: string | undefined;
  try {
    const executable = await findPreparedLocalCodexExecutable(input.userData, input.signal);
    if (!executable) return { state: "not_prepared" };
    directory = await mkdtemp(join(await realpath(input.userData), ".codex-status-"));
    const catalogHome = join(directory, "catalog");
    await mkdir(catalogHome, { mode: 0o700 });
    const options = { cwd: directory, signal: input.signal };
    const account = await readLoginStatus(executable, input.home, options);
    const models = await readBundledModels(executable, catalogHome, input.clientVersion, options);
    input.signal.throwIfAborted();
    return { state: "observed", account, models };
  } catch {
    return { state: "unavailable" };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

function sandboxArgs(directory: string, executable: string, args: readonly string[]): string[] {
  return ["-D", `PROBE_DIRECTORY=${directory}`, "-p", discoveryProfile, executable, ...args];
}

async function readLoginStatus(
  executable: string,
  home: string,
  options: { cwd: string; signal: AbortSignal },
): Promise<CodexRuntimeInventory["account"]> {
  const result = runFile(launcher, sandboxArgs(options.cwd, executable, ["login", "status"]), {
    ...options,
    env: { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: options.cwd },
    timeout: 5_000,
    killSignal: "SIGKILL",
    encoding: "utf8",
    maxBuffer: 8_192,
  });
  const closed = new Promise<void>((resolve) => result.child.once("close", () => resolve()));
  try {
    const { stdout, stderr } = await result;
    const lines = `${stdout}\n${stderr}`.split(/\r?\n/u);
    if (lines.includes("Logged in using ChatGPT")) return "chatgpt";
    if (lines.some((line) => line.startsWith("API key configured - "))) return "api_key";
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 1 &&
        "stderr" in error && typeof error.stderr === "string" &&
        error.stderr.split(/\r?\n/u).includes("Not logged in")) return "signed_out";
  } finally {
    await closed;
  }
  return "unavailable";
}

async function readBundledModels(
  executable: string,
  home: string,
  clientVersion: string,
  options: { cwd: string; signal: AbortSignal },
): Promise<CodexRuntimeInventory["models"]> {
  options.signal.throwIfAborted();
  const child = spawn(launcher, sandboxArgs(options.cwd, executable, codexSubscriptionAppServerArgs), {
    ...options,
    env: { HOME: home, CODEX_HOME: home, PATH: "/usr/bin:/bin", TMPDIR: options.cwd },
    killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "ignore"],
  });
  // Spawn errors close the stdio streams. Retain the child's close receipt
  // before releasing scratch storage, including on cancellation or timeout.
  child.on("error", () => {});
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  try {
    const inventory = await readCodexRuntimeInventory({
      input: child.stdin,
      output: child.stdout,
      clientVersion,
      signal: options.signal,
    });
    if (inventory.account === "signed_out") return inventory.models;
  } catch {
    return { state: "unavailable" };
  } finally {
    child.stdin.end();
    child.stdout.resume();
    const deadline = setTimeout(() => child.kill("SIGKILL"), 2_000);
    try {
      await closed;
    } finally {
      clearTimeout(deadline);
    }
  }
  return { state: "unavailable" };
}
