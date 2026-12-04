import { execFile } from "node:child_process";
import { mkdtemp, realpath, rmdir, stat, unlink } from "node:fs/promises";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import type { DesktopCodexSignInStatus } from "../shared/desktop-api";

const runFile = promisify(execFile);
const signingRequirement =
  '-R=anchor apple generic and identifier "codex" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "2DC432GLL2"';

/** A read-only CLI check. The runtime still owns account binding and launch. */
export async function readLocalCodexSignIn(
  home: string,
  protectedDirectory: string,
): Promise<DesktopCodexSignInStatus> {
  if (process.platform !== "darwin") return { state: "unavailable" };
  const command = join(home, ".local", "bin", "codex");
  let executable: string;
  try {
    executable = await realpath(command);
  } catch (error) {
    return {
      state:
        error instanceof Error && "code" in error && error.code === "ENOENT"
          ? "not_found"
          : "unavailable",
    };
  }

  let directory: string | undefined;
  let privateBinary: string | undefined;
  try {
    const standalone = await realpath(join(home, ".codex", "packages", "standalone"));
    if (!executable.startsWith(`${standalone}${sep}`)) return { state: "unavailable" };
    const original = await stat(executable);
    if (
      !original.isFile() ||
      original.uid !== process.getuid?.() ||
      original.size > 512 * 1024 * 1024 ||
      (original.mode & 0o022) !== 0
    ) return { state: "unavailable" };

    directory = await mkdtemp(join(await realpath(protectedDirectory), "codex-status-"));
    privateBinary = join(directory, "codex");
    const options = {
      cwd: directory,
      env: { HOME: home, PATH: "/usr/bin:/bin" },
      timeout: 5_000,
      killSignal: "SIGKILL" as const,
      maxBuffer: 8_192,
      encoding: "utf8" as const,
    };
    // Verify and execute an independent inode beyond workspace write grants.
    // Darwin's copy tool uses copy-on-write on APFS.
    if (original.dev !== (await stat(directory)).dev) return { state: "unavailable" };
    await runFile("/bin/cp", ["-c", executable, privateBinary], options);
    await runFile("/usr/bin/codesign", [
      "--verify", "--strict", signingRequirement, privateBinary,
    ], options);

    const release = await runFile(privateBinary, ["--version"], options);
    const version = /^codex-cli ([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)$/u
      .exec(release.stdout.trim())?.[1];
    if (!version || version.length > 48) {
      return { state: "unavailable" };
    }

    try {
      const login = await runFile(privateBinary, ["login", "status"], options);
      const lines = [...login.stdout.split(/\r?\n/u), ...login.stderr.split(/\r?\n/u)];
      if (lines.includes("Logged in using ChatGPT")) return { state: "chatgpt", version };
      if (lines.some((line) => line.startsWith("API key configured - "))) {
        return { state: "api_key", version };
      }
      return { state: "unavailable" };
    } catch (error) {
      if (
        error instanceof Error && "code" in error && error.code === 1 &&
        "stderr" in error && typeof error.stderr === "string" &&
        error.stderr.trim() === "Not logged in"
      ) return { state: "signed_out", version };
      return { state: "unavailable" };
    }
  } catch {
    // Provider output and local filesystem paths stay in Main.
    return { state: "unavailable" };
  } finally {
    if (privateBinary) await unlink(privateBinary).catch(() => undefined);
    if (directory) await rmdir(directory).catch(() => undefined);
  }
}
