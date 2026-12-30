import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

export function attemptDirectory(storage: string, attempt: string) {
  return join(storage, "agent-" + createHash("sha256").update(attempt).digest("hex"));
}

// Transfer only the acknowledged thread's rollout. Never inherit config, auth,
// SQLite state, child threads, or a live process from another attempt.
export async function restoreCodexRollout(storage: string, profile: string, session: {
  runAttemptId: string; externalSessionId: string;
}) {
  const id = session.externalSessionId;
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))
    throw new Error("Invalid retired Codex thread");
  const root = join(attemptDirectory(storage, session.runAttemptId), "profile", "sessions");
  const matches: string[] = [];
  async function visit(path: string, depth: number) {
    if (await realpath(path) !== path) throw new Error("Codex session directory changed");
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (depth < 3 && entry.isDirectory() && /^\d{2,4}$/.test(entry.name))
        await visit(file, depth + 1);
      if (depth === 3 && entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith("-" + id + ".jsonl"))
        matches.push(file);
    }
  }
  await visit(root, 0);
  const source = matches[0];
  if (!source || matches.length !== 1) throw new Error("Expected one saved Codex rollout");
  const info = await lstat(source);
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || await realpath(source) !== source)
    throw new Error("Invalid saved Codex rollout");
  const destination = join(profile, "sessions", source.slice(root.length + 1));
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await copyFile(source, destination, constants.COPYFILE_EXCL);
}
