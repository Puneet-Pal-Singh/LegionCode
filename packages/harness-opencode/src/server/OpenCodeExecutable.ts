import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { OpenCodeTransportError } from "./OpenCodeClient.js";

// Exact bare files shipped in the reviewed OpenCode 2.2.5 artifacts.
const linuxX64Glibc = {
  size: 252713136,
  sha256: "8d060e1d2fbb9bb44cf09ae6ed1f3f6a7cff070b5227e2f90970132b23a92050",
};
const darwinArm64 = {
  size: 226703008,
  sha256: "abe4d88594bffb12b364375b8a6732d2d1f7a977195ed1a35c5c76f8e89c9e0e",
};

export async function pinOpenCodeExecutable(
  executable: string,
  signal: AbortSignal,
): Promise<{
  readonly path: string;
  readonly assertCurrent: () => Promise<void>;
}> {
  const { platform, arch } = process;
  const pin =
    platform === "linux" && arch === "x64"
      ? linuxX64Glibc
      : platform === "darwin" && arch === "arm64"
        ? darwinArm64
        : undefined;
  if (!pin) throw new OpenCodeTransportError("binary platform", false);
  try {
    signal.throwIfAborted();
    const path = await realpath(executable);
    const identity = await lstat(path, { bigint: true });
    if (
      !identity.isFile() ||
      (identity.mode & 0o111n) === 0n ||
      identity.size !== BigInt(pin.size)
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
      while (offset < pin.size) {
        signal.throwIfAborted();
        const { bytesRead } = await descriptor.read(
          buffer,
          0,
          Math.min(buffer.length, pin.size - offset),
          offset,
        );
        if (bytesRead === 0) throw binaryIntegrityError();
        hash.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
      }
      if (
        !sameIdentity(identity, await descriptor.stat({ bigint: true })) ||
        hash.digest("hex") !== pin.sha256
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

function binaryIntegrityError(): OpenCodeTransportError {
  return new OpenCodeTransportError("binary integrity", false);
}
