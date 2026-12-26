import { execFile } from "node:child_process";
import { withVerifiedCodex } from "@repo/harness-codex/standalone";
export { withVerifiedCodex };
import { promisify } from "node:util";
import type { DesktopCodexSignInStatus } from "../shared/desktop-api";

const runFile = promisify(execFile);
export async function readLocalCodexSignIn(home: string, protectedDirectory: string, binary?: string, profileHome?: string): Promise<DesktopCodexSignInStatus> {
  try {
    return await withVerifiedCodex<DesktopCodexSignInStatus>(async (privateBinary, options) => {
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
    }, home, protectedDirectory, binary, profileHome);
  } catch (error) {
    return { state: error instanceof Error && error.message === "Codex binary not found" ? "not_found" : "unavailable" };
  }
}
