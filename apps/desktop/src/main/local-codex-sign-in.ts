import { execFile } from "node:child_process";
import { withVerifiedCodex } from "@legioncode/app-server/local-verified-codex";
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
