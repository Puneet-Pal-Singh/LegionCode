import { dirname, isAbsolute, resolve } from "node:path";

/** Adapter failure code for runtime capability reporting; never select a fallback. */
export class SingleProcessMacCapabilityError extends Error {
  readonly code = "single_executable_nofork_unavailable" as const;
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "SingleProcessMacCapabilityError";
  }
}

/** Private process scope. Workspace root binds cwd/environment, not host authority. */
export type SingleProcessMacSandbox = {
  scope: "single_executable_nofork";
  filesystemRoot: string;
  protectedCredentialDirectory?: string;
};

/**
 * One fixed OS process policy: no subprocesses or direct signals to other PIDs.
 * The approved executable retains invoking-user authority with the Desktop
 * credential directory excluded from filesystem access.
 */
export function buildSingleProcessMacSandbox(
  executable: string,
  sandbox: SingleProcessMacSandbox,
): { profile: string; parameters: string[] } {
  const validPath = (path: string) =>
    typeof path === "string" &&
    isAbsolute(path) &&
    resolve(path) === path &&
    path !== "/" &&
    !path.includes("\0") &&
    Buffer.byteLength(path) <= 4_096;
  if (
    !sandbox ||
    sandbox.scope !== "single_executable_nofork" ||
    Object.keys(sandbox).some((key) => !["filesystemRoot", "scope", "protectedCredentialDirectory"].includes(key)) ||
    (sandbox.protectedCredentialDirectory !== undefined &&
      (!validPath(sandbox.protectedCredentialDirectory) || /[\x00-\x1f\x7f]/u.test(sandbox.protectedCredentialDirectory))) ||
    !validPath(sandbox.filesystemRoot) ||
    !validPath(executable)
  ) {
    throw new SingleProcessMacCapabilityError(
      "Unsupported single-process scope; restrictive filesystem/network policies are not implemented",
    );
  }
  const credentialRules: string[] = [];
  if (sandbox.protectedCredentialDirectory !== undefined) {
    const directory = sandbox.protectedCredentialDirectory;
    credentialRules.push(`(deny file-read* file-write* (subpath ${JSON.stringify(directory)}))`);
    // An approved executable must also be unable to move the directory by
    // renaming one of its ancestors and then reading it through the new path.
    for (let ancestor = dirname(directory); ancestor !== "/"; ancestor = dirname(ancestor)) {
      credentialRules.push(`(deny file-write-unlink (literal ${JSON.stringify(ancestor)}))`);
    }
  }
  // The workspace path labels cwd/environment only. The separately held descriptor
  // is the directory authority; do not resolve/reopen a competing root here.
  return {
    profile: [
      "(version 1)",
      "(allow default)",
      "(deny process-fork)",
      "(deny signal (require-not (target self)))",
      ...credentialRules,
    ].join("\n"),
    parameters: [],
  };
}
