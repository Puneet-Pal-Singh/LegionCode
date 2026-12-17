import { createHash } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Parser } from "tar";
import { antigravityRelease } from "./protocol.js";

const maxArchiveBytes = 256 * 1024 * 1024;
const executableName = "antigravity";
const { executableBytes } = antigravityRelease;

export async function stageAntigravityRelease(
  archivePath: string,
  directory: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const archive = await readPinnedArchive(archivePath, signal);

  signal.throwIfAborted();
  const staging = await mkdtemp(join(directory, "antigravity-release-"));
  const cleanup = () => rm(staging, { recursive: true, force: true });
  try {
    const path = join(staging, executableName);
    const sha256 = await unpackExecutable(archive, path, signal);
    return {
      path,
      size: executableBytes,
      sha256,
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

function unpackExecutable(
  archive: Buffer,
  path: string,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let entries = 0;
    let invalid = false;
    let extraction: Promise<void> | undefined;
    let size = 0;
    const hash = createHash("sha256");
    const parser = new Parser({
      strict: true,
      onReadEntry(entry) {
        entries++;
        if (
          entries !== 1 ||
          entry.type !== "File" ||
          entry.path !== executableName ||
          entry.size !== executableBytes
        ) {
          invalid = true;
          entry.resume();
          return;
        }
        const measure = new Transform({
          transform(bytes: Buffer, _encoding, callback) {
            size += bytes.length;
            hash.update(bytes);
            callback(null, bytes);
          },
        });
        extraction = pipeline(
          entry,
          measure,
          createWriteStream(path, { flags: "wx", mode: 0o500 }),
          { signal },
        );
        void extraction.catch((error) => parser.abort(error));
      },
    });
    parser.on("error", (error) => {
      void Promise.resolve(extraction).then(() => reject(error), reject);
    });
    parser.on("end", () => {
      void Promise.resolve(extraction)
        .then(() => {
          if (invalid || entries !== 1 || size !== executableBytes)
            throw new Error(
              "Antigravity archive does not contain the expected executable",
            );
          resolve(hash.digest("hex"));
        })
        .catch(reject);
    });
    parser.end(archive);
  });
}
