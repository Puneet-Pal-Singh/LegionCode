import { createHash } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";

export function attemptDirectory(storage: string, attempt: string) {
  return join(storage, "agent-" + createHash("sha256").update(attempt).digest("hex"));
}

async function privateProfile(directory: string) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) ||
      await realpath(directory) !== directory) throw new Error("Invalid Codex profile directory");
}

async function findRollout(root: string, id: string) {
  let source: string | undefined;
  async function visit(path: string, depth: number) {
    if (await realpath(path) !== path) throw new Error("Codex session directory changed");
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (depth < 3 && entry.isDirectory() && /^\d{2,4}$/.test(entry.name))
        await visit(file, depth + 1);
      if (depth === 3 && entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith("-" + id + ".jsonl")) {
        if (source) throw new Error("Ambiguous saved Codex rollout");
        source = file;
      }
    }
  }
  await visit(root, 0);
  if (!source) throw new Error("Missing saved Codex rollout");
  return source;
}

// Transfer only the acknowledged thread's rollout. Never inherit config, auth,
// SQLite state, child threads, or a live process from another attempt.
export async function restoreCodexRollout(storage: string, profile: string, session: {
  runAttemptId: string; externalSessionId: string;
}, workspaceRoot: string, runtimeVersion: string) {
  const id = session.externalSessionId;
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))
    throw new Error("Invalid retired Codex thread");
  const prior = join(attemptDirectory(storage, session.runAttemptId), "profile");
  await privateProfile(prior);
  await privateProfile(profile);
  const root = join(prior, "sessions");
  const source = await findRollout(root, id);
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || Number(before.uid) !== process.getuid?.() ||
        (before.mode & 0o022n) || await realpath(source) !== source)
      throw new Error("Invalid saved Codex rollout");

    // The pinned app-server writes session_meta first. Check the actual record
    // on the same descriptor we copy, without logging native history on errors.
    const header = Buffer.alloc(Math.min(Number(before.size), 4 * 1024 * 1024));
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const end = header.subarray(0, bytesRead).indexOf(10);
    const metadata = z.object({
      type: z.literal("session_meta"),
      payload: z.object({
        id: z.literal(id), session_id: z.literal(id), cwd: z.literal(workspaceRoot),
        runtime_workspace_roots: z.tuple([z.literal(workspaceRoot)]),
        originator: z.literal("legioncode"), source: z.literal("vscode"),
        model_provider: z.literal("openai"), cli_version: z.literal(runtimeVersion),
        forked_from_id: z.null().optional(), history_base: z.null().optional(),
      }),
    });
    try {
      if (end < 0) throw new Error();
      metadata.parse(JSON.parse(header.toString("utf8", 0, end)));
    } catch {
      throw new Error("Saved Codex rollout does not match the admitted thread and workspace");
    }
    const destination = join(profile, "sessions", relative(root, source));
    await mkdir(join(profile, "sessions"), { mode: 0o700 });
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await pipeline(file.createReadStream({ start: 0, end: Number(before.size) - 1, autoClose: false }),
      createWriteStream(destination, { flags: "wx", mode: 0o600 }));
    const after = await file.stat({ bigint: true });
    if (before.ctimeNs !== after.ctimeNs || before.size !== after.size)
      throw new Error("Codex rollout changed during restoration");
  } finally {
    await file.close();
  }
}
