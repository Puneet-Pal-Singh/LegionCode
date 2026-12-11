import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";

const maxBytes = 32 * 1024 * 1024;

/** The native picker and the live executor fingerprint the same resolved bytes. */
export async function inspectHookExecutable(path: string): Promise<{ path: string; sha256: string }> {
  if (!isAbsolute(path)) throw new Error("Select an executable using its absolute path.");
  const resolved = await realpath(path);
  if (resolved.length > 4096 || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(resolved))
    throw new Error("Select an executable with a readable path.");
  const file = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || (info.uid !== process.getuid?.() && info.uid !== 0) ||
        (info.mode & 0o6022) !== 0 || info.size === 0 || info.size > maxBytes)
      throw new Error("Select an executable up to 32 MiB owned by you or the system and writable only by its owner.");
    await access(resolved, constants.X_OK);
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (total < info.size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, info.size - total), total);
      if (!bytesRead) throw new Error("The executable changed while reading it.");
      hash.update(buffer.subarray(0, bytesRead));
      total += bytesRead;
    }
    const current = await lstat(resolved);
    if (current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size ||
        current.ctimeMs !== info.ctimeMs || await realpath(resolved) !== resolved)
      throw new Error("The executable changed while reading it.");
    return { path: resolved, sha256: hash.digest("hex") };
  } finally {
    await file.close();
  }
}
