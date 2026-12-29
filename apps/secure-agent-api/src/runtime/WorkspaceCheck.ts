import type { Env } from "../index";
import type { ToolboxCommandResult } from "../toolbox/contracts/ToolboxSession";
import { validateRepoRelativePath } from "../plugins/security/PathGuard";

export function developmentWorkspace(env: Env) {
  return env.ENVIRONMENT === "development" && !!env.Sandbox && !!env.ARTIFACTS &&
    [env.NATIVE_PLACEMENT_ACCOUNT_ID, env.NATIVE_PLACEMENT_APPLICATION_ID,
      env.NATIVE_PLACEMENT_READ_TOKEN, env.NATIVE_DEPLOYMENT_RECEIPT_PUBLIC_KEY].every(value => value === undefined);
}

export type WorkspaceCheck = (command: string, cwd: string, signal: AbortSignal) => Promise<ToolboxCommandResult>;
const work = "/tmp/checkout";
const user = ["/usr/bin/setpriv", "--no-new-privs", "--reuid", "65532", "--regid", "65532", "--clear-groups",
  "/usr/bin/env", "-i", "HOME=/tmp", "PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8", "CI=true"];

// A check sees the edited tree and prepared dependencies. No Git database,
// checkout credentials, environment variables or writes cross back to the task.
export async function stageCheck(container: Container, archive: ReadableStream, signal: AbortSignal) {
  const mkdir = await container.exec([...user, "/usr/bin/mkdir", work], { signal });
  if ((await mkdir.output()).exitCode !== 0) throw new Error("Check directory unavailable");
  const unpack = await container.exec([...user, "/usr/bin/tar", "--no-same-owner", "--no-same-permissions", "-xzf", "-"],
    { cwd: work, stdin: archive, signal, stdout: "ignore", stderr: "ignore" });
  if (await unpack.exitCode !== 0) throw new Error("Incomplete check workspace");
}

export async function runCheck(container: Container, command: string, cwd: string, signal: AbortSignal) {
  const relative = validateRepoRelativePath(cwd);
  if (!command.trim() || command.length > 4000 || /[\0\r\n]/.test(command)) throw new Error("Invalid command");
  const directory = relative === "." ? work : work + "/" + relative.replace(/\/$/, "");
  const child = await container.exec([...user, "/bin/sh", "-ec",
    'test "$(realpath -e "$1")" = "$1"; cd "$1"; exec /bin/bash --noprofile --norc -c "$2"', "check", directory, command],
    { cwd: work, signal, stdout: "pipe", stderr: "combined" });
  if (!child.stdout) throw new Error("Missing check output");
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let stdout = "", remaining = 65536, truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.byteLength > remaining) truncated = true;
    if (remaining) stdout += decoder.decode(value.subarray(0, remaining), { stream: true });
    remaining = Math.max(0, remaining - value.byteLength);
  }
  stdout += decoder.decode() + (truncated ? "\n[Output truncated]" : "");
  const exitCode = await child.exitCode;
  signal.throwIfAborted();
  return { stdout, stderr: "", exitCode, confirmedExit: true as const };
}
