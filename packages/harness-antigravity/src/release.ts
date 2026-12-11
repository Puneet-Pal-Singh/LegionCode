import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Parser } from "tar";
import { antigravityRelease } from "./protocol.js";

const maxArchiveBytes = 256 * 1024 * 1024;
const executableName = "antigravity";

export async function stageAntigravityRelease(
  archivePath: string,
  directory: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const archive = await readPinnedArchive(archivePath, signal);

  const bytes = await unpackExecutable(archive);
  signal.throwIfAborted();
  const staging = await mkdtemp(join(directory, "antigravity-release-"));
  const cleanup = () => rm(staging, { recursive: true, force: true });
  try {
    const path = join(staging, executableName);
    await writeFile(path, bytes, { flag: "wx", mode: 0o500, signal });
    return {
      path,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function readPinnedArchive(
  path: string,
  signal: AbortSignal,
): Promise<Buffer> {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const metadata = await file.stat();
    if (
      !metadata.isFile() ||
      metadata.size < 1 ||
      metadata.size > maxArchiveBytes
    )
      throw new Error("Invalid Antigravity release archive");

    const archive = Buffer.alloc(metadata.size);
    let offset = 0;
    while (offset < archive.length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(
        archive,
        offset,
        Math.min(archive.length - offset, 256 * 1024),
        offset,
      );
      if (!bytesRead)
        throw new Error("Antigravity release archive ended early");
      offset += bytesRead;
    }
    if (
      (await file.stat()).size !== metadata.size ||
      createHash("sha512").update(archive).digest("hex") !==
        antigravityRelease.archiveSha512
    )
      throw new Error("Antigravity release archive integrity mismatch");
    return archive;
  } finally {
    await file.close();
  }
}

function unpackExecutable(archive: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let entries = 0;
    const chunks: Buffer[] = [];
    const parser = new Parser({
      strict: true,
      onReadEntry(entry) {
        entries++;
        if (
          entries !== 1 ||
          entry.type !== "File" ||
          entry.path !== executableName ||
          entry.size < 1 ||
          entry.size > maxArchiveBytes
        ) {
          reject(
            new Error(
              "Antigravity archive does not contain the expected executable",
            ),
          );
          entry.resume();
          return;
        }
        entry.on("data", (bytes: Buffer) => chunks.push(bytes));
        entry.on("error", reject);
      },
    });
    parser.on("error", reject);
    parser.on("end", () => {
      if (entries !== 1 || chunks.length === 0)
        reject(new Error("Antigravity executable is missing"));
      else resolve(Buffer.concat(chunks));
    });
    parser.end(archive);
  });
}
