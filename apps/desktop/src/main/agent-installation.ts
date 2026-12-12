import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { shell } from "electron";
import { z } from "zod";
import { agentCommands, type CatalogKind, type ProfileSnapshot, type CatalogResult } from "../shared/local-provider-profile";

const run = promisify(execFile);

export function agentBinary(kind: CatalogKind, home: string, override: string) {
  if (override) return override;
  const dirs = [
    join(home, ".local/bin"), join(home, ".opencode/bin"), join(home, ".npm-global/bin"),
    join(home, ".bun/bin"), join(home, ".local/share/pnpm"), join(home, "Library/pnpm"),
    "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/bin",
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute),
  ];
  for (const dir of new Set(dirs)) {
    const path = join(dir, agentCommands[kind]);
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch { continue; }
  }
  return undefined;
}

export function configuration(kind: Exclude<CatalogKind, "codex">, home: string, reveal: boolean): NonNullable<ProfileSnapshot["config"]> {
  const candidates = {
    claude: [".claude/settings.json"],
    antigravity: [".gemini/antigravity-cli/settings.json"],
    opencode: [".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"],
  }[kind];
  for (const name of candidates) {
    const file = join(home, name);
    const path = "~/" + name;
    try {
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || realpathSync(file) !== join(realpathSync(home), name))
        return { path, state: "unavailable" };
      if (reveal) shell.showItemInFolder(file);
      return { path, state: "available" };
    } catch { return { path, state: "unavailable" }; }
  }
  return { path: "~/" + candidates[0], state: "missing" };
}

export function executableIdentity(path: string) {
  const resolved = realpathSync(path);
  const info = statSync(resolved);
  if (!info.isFile() || (info.mode & 0o022) ||
      (process.getuid && info.uid !== process.getuid() && info.uid !== 0))
    throw new Error("Choose a trusted executable.");
  accessSync(resolved, constants.X_OK);
  return JSON.stringify([resolved, info.dev, info.ino, info.size, info.mtimeMs]);
}

// Only extract public status fields. CLI diagnostics can include sign-in URLs.
export async function inspectAgent(kind: "claude" | "antigravity", binary: string | undefined, home: string, cwd: string): Promise<z.infer<typeof CatalogResult>> {
  const result: z.infer<typeof CatalogResult> = { models: [], version: null, access: "unknown", error: null };
  if (!binary) return result;
  executableIdentity(binary);
  const opts = {
    cwd, timeout: 9000, killSignal: "SIGKILL" as const, maxBuffer: 65536, encoding: "utf8" as const,
    env: { HOME: home, NO_COLOR: "1", PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", DISABLE_AUTOUPDATER: "1" },
  };
  const release = await run(binary, ["--version"], opts);
  result.version = release.stdout.match(/\b(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/)?.[1] ?? null;
  if (!result.version) return result;
  if (kind === "claude") {
    const raw = await run(binary, ["auth", "status", "--json"], opts).then(r => r.stdout, e => e.stdout);
    try {
      const status = z.object({ loggedIn: z.boolean(), email: z.string().email().optional().nullable() }).parse(JSON.parse(raw));
      result.access = status.loggedIn ? "connected" : "signed_out";
      if (status.loggedIn && status.email) result.account = { label: status.email, plan: null };
    } catch { result.access = "unknown"; }
  } else {
    try {
      const probe = run(binary, ["models"], { ...opts, env: { ...opts.env, BROWSER: "/usr/bin/false" } });
      probe.child.stdin?.end();
      const { stdout } = await probe;
      if (/\b(?:gemini|claude|gpt)[-\s][a-z0-9]/i.test(stdout)) result.access = "connected";
    } catch (e) {
      const message = String((e as {stderr?: string}).stderr ?? "");
      if (/eligibility|verify your account|verification required/i.test(message)) result.access = "verify";
      else if (/unauthenticated|sign in|not logged in|no credentials/i.test(message)) result.access = "signed_out";
    }
  }
  return result;
}
