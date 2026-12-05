import { pinHarnessExecutable } from "@repo/harness-core/server";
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
    return await pinHarnessExecutable(executable, pin, signal);
  } catch {
    throw new OpenCodeTransportError("binary integrity", false);
  }
}
