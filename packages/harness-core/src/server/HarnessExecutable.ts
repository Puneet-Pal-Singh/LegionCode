import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { HarnessHostError } from "./errors.js";

/** Bind a version-pinned native executable to a canonical path for host launch. */
export async function pinHarnessExecutable(
  executable: string,
  pin: { readonly size: number; readonly sha256: string },
  signal: AbortSignal,
): Promise<{
  readonly path: string;
  readonly assertCurrent: () => Promise<void>;
}> {
  const { size, sha256 } = pin;
  if (
    !isAbsolute(executable) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    !/^[a-f0-9]{64}$/.test(sha256)
  ) {
    throw binaryIntegrityError();
  }
  try {
    signal.throwIfAborted();
    const path = await realpath(executable);
    const identity = await lstat(path, { bigint: true });
    if (
      !identity.isFile() ||
      (identity.mode & 0o111n) === 0n ||
      identity.size !== BigInt(size)
    ) {
      throw binaryIntegrityError();
    }
    signal.throwIfAborted();
    const descriptor = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      if (!sameIdentity(identity, await descriptor.stat({ bigint: true })))
        throw binaryIntegrityError();
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(256 * 1024);
      let offset = 0;
      while (offset < size) {
        signal.throwIfAborted();
        const { bytesRead } = await descriptor.read(
          buffer,
          0,
          Math.min(buffer.length, size - offset),
          offset,
        );
        if (bytesRead === 0) throw binaryIntegrityError();
        hash.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
      }
      if (
        !sameIdentity(identity, await descriptor.stat({ bigint: true })) ||
        hash.digest("hex") !== sha256
      ) {
        throw binaryIntegrityError();
      }
    } finally {
      await descriptor.close();
    }
    signal.throwIfAborted();
    return Object.freeze({
      path,
      // This detects path replacement before handoff. The host still owns the
      // immutable executable grant and actual launch boundary.
      async assertCurrent() {
        try {
          signal.throwIfAborted();
          if (
            (await realpath(path)) !== path ||
            !sameIdentity(identity, await lstat(path, { bigint: true }))
          ) {
            throw binaryIntegrityError();
          }
          signal.throwIfAborted();
        } catch {
          throw binaryIntegrityError();
        }
      },
    });
  } catch {
    throw binaryIntegrityError();
  }
}

function sameIdentity(expected: BigIntStats, actual: BigIntStats): boolean {
  return (
    actual.isFile() &&
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.mode === actual.mode &&
    expected.size === actual.size &&
    expected.mtimeNs === actual.mtimeNs &&
    expected.ctimeNs === actual.ctimeNs
  );
}

function binaryIntegrityError(): HarnessHostError {
  return new HarnessHostError("invalid_launch");
}
