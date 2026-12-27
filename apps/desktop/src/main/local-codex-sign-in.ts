import { execFile } from "node:child_process";
import { mkdtemp, realpath, rmdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DesktopCodexSignInStatus } from "../shared/desktop-api";

const runFile = promisify(execFile);
const signingRequirement =
  '-R=anchor apple generic and identifier "codex" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "2DC432GLL2"';

/** A read-only CLI check. The runtime still owns account binding and launch. */
export async function withVerifiedCodex<T>(
  operation: (binary: string, options: { cwd: string; env: Record<string, string>; timeout: number; killSignal: "SIGKILL"; maxBuffer: number; encoding: "utf8" }) => Promise<T>,
  home: string,
  protectedDirectory: string,
  command = join(home, ".local", "bin", "codex"),
  profileHome?: string,
): Promise<T> {
  if (process.platform !== "darwin") throw new Error("A verified Codex CLI is required.");
  let executable: string;
  try {
    executable = await realpath(command);
  } catch (error) {
    throw new Error("Codex binary not found", { cause: error });
  }

  let directory: string | undefined;
  let privateBinary: string | undefined;
  try {

    const original = await stat(executable);
    if (
      !original.isFile() ||
      (original.uid !== process.getuid?.() && original.uid !== 0) ||
      original.size > 512 * 1024 * 1024 ||
      (original.mode & 0o022) !== 0
    ) throw new Error("A verified Codex CLI is required.");

    directory = await mkdtemp(join(await realpath(protectedDirectory), "codex-status-"));
    privateBinary = join(directory, "codex");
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
    await runFile("/bin/cp", ["-c", executable, privateBinary], options);
    await runFile("/usr/bin/codesign", [
      "--verify", "--strict", signingRequirement, privateBinary,
    ], { ...options, timeout: 45_000 });

    return await operation(privateBinary, options);
  } catch {
    // Provider output and local filesystem paths stay in Main.
    throw new Error("A verified Codex CLI is required.");
  } finally {
    if (privateBinary) await unlink(privateBinary).catch(() => undefined);
    if (directory) await rmdir(directory).catch(() => undefined);
  }
}

export async function readLocalCodexSignIn(home: string, protectedDirectory: string, binary?: string, profileHome?: string): Promise<DesktopCodexSignInStatus> {
  try {
    return await withVerifiedCodex<DesktopCodexSignInStatus>(async (privateBinary, options) => {
      const release = await runFile(privateBinary, ["--version"], options);
      const version = /^codex-cli ([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)$/u
        .exec(release.stdout.trim())?.[1];
      if (!version || version.length > 48) return { state: "unavailable" };

      try {
        const login = await runFile(privateBinary, ["login", "status"], options);
        return parseCodexLoginStatus(version, login.stdout, login.stderr);
      } catch (error) {
        if (
          error instanceof Error && "code" in error && error.code === 1 &&
          "stdout" in error && error.stdout === "" &&
          "stderr" in error && typeof error.stderr === "string" &&
          error.stderr.trim() === "Not logged in"
        ) return { state: "signed_out", version };
        return { state: "unavailable" };
      }
    }, home, protectedDirectory, binary, profileHome);
  } catch (error) {
    return { state: error instanceof Error && error.message === "Codex binary not found" ? "not_found" : "unavailable" };
  }
}

/** Discovery only. Mixed diagnostics cannot identify even the sign-in route. */
export function parseCodexLoginStatus(version: string, stdout: string, stderr: string): DesktopCodexSignInStatus {
  if (stdout && stderr) return { state: "unavailable" };
  const message = (stdout || stderr).replace(/\r?\n$/u, "");
  if (message === "Logged in using ChatGPT") return { state: "chatgpt", version };
  if (/^API key configured - [^\s\p{Cc}]+$/u.test(message)) return { state: "api_key", version };
  return { state: "unavailable" };
}
