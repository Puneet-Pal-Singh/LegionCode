import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { attemptDirectory } from "./LocalCodexContinuation.js";

const row = z.object({
  type: z.string(),
  cwd: z.string().optional(),
  sessionId: z.string().optional(),
});

async function assertPrivateProfile(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() ||
      (info.mode & 0o077) || await realpath(path) !== path)
    throw new Error("Invalid Claude profile");
}

// The pinned CLI stores the main transcript separately from subagent transcripts,
// settings, memory and auth. Only that file may cross the attempt boundary.
export async function restoreClaudeTranscript(
  storage: string, profile: string,
  session: { runAttemptId: string; externalSessionId: string },
  workspaceRoot: string,
) {
  const id = z.string().uuid().parse(session.externalSessionId);
  const file = id + ".jsonl";
  const retired = join(attemptDirectory(storage, session.runAttemptId), "profile");
  await assertPrivateProfile(retired);
  await assertPrivateProfile(profile);
  const root = join(retired, "claude", "projects");
  if (await realpath(root) !== root) throw new Error("Claude project storage changed");

  // The CLI suffixes long project names with a runtime-specific hash.
  const project = workspaceRoot.replace(/[^a-zA-Z0-9]/g, "-");
  const matches = (await readdir(root, { withFileTypes: true })).filter(entry =>
    entry.isDirectory() && /^[a-zA-Z0-9-]+$/.test(entry.name) &&
    (project.length <= 200 ? entry.name === project : entry.name.startsWith(project.slice(0, 200) + "-")));
  const name = matches[0]?.name;
  if (!name || matches.length !== 1) throw new Error("Expected a single Claude project");
  const source = join(root, name, file);
  if (await realpath(source) !== source) throw new Error("Invalid Claude transcript path");
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() ||
        info.size < 1 || info.size > 64 * 1024 * 1024)
      throw new Error("Invalid saved Claude transcript");
    const bytes = await handle.readFile();
    if (bytes.length !== info.size) throw new Error("Claude transcript changed during restore");
    let user = false;
    let assistant = false;
    for (const line of bytes.toString("utf8").split("\n")) {
      if (!line) continue;
      const entry = row.parse(JSON.parse(line) as unknown);
      const message = entry.type === "user" || entry.type === "assistant";
      if (((message || entry.sessionId !== undefined) && entry.sessionId !== id) ||
          ((message || entry.cwd !== undefined) && entry.cwd !== workspaceRoot))
        throw new Error("Claude transcript does not match the previous session");
      user ||= entry.type === "user";
      assistant ||= entry.type === "assistant";
    }
    if (!user || !assistant) throw new Error("Incomplete saved Claude turn");
    const config = join(profile, "claude");
    await assertPrivateProfile(config);
    const projects = join(config, "projects");
    await mkdir(projects, { mode: 0o700 });
    await mkdir(join(projects, name), { mode: 0o700 });
    await writeFile(join(projects, name, file), bytes, { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error("Cannot restore the verified Claude transcript");
  } finally {
    await handle.close();
  }
}
