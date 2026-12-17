import { spawn, type ChildProcess } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

const INSTALLED_INSTALLER = "/Library/PrivilegedHelperTools/dev.legioncode.desktop.native-host-installer";
const MAX_OUTPUT_BYTES = 4_096;
const INSPECTION_TIMEOUT_MS = 30_000;
const activeInvocations = new Set<ChildProcess>();
// Matches the Native installer's configure exit codes. These messages describe
// the failed stage without changing uncertainty or namespace custody.
const configureFailures = new Map<number, string>([
  [80, "Native setup could not confirm the installed service and signed-in Mac session."],
  [81, "Native setup could not validate or capture the selected Node and npm installation."],
  [82, "Native setup could not prepare the isolated macOS execution accounts."],
  [83, "Native setup could not verify the execution service configuration."],
]);

// Only argv is variable. Each complete argument is independently shell quoted
// by AppleScript; neither the renderer nor selected paths supply script source.
const CONFIGURE_SCRIPT = `on run argv
  set argumentCount to count of argv
  if argumentCount is not 7 and argumentCount is not 6 and argumentCount is not 5 then error "Invalid native setup invocation"
  if (item 1 of argv) is not "/Library/PrivilegedHelperTools/dev.legioncode.desktop.native-host-installer" then error "Invalid native setup helper"
  set operationName to item 2 of argv
  if operationName is "--configure" then
    if argumentCount is not 6 and argumentCount is not 7 then error "Invalid native configure invocation"
  else if operationName is "--reauthorize" then
    if argumentCount is not 5 then error "Invalid native reauthorization invocation"
  else
    error "Invalid native setup operation"
  end if
  set commandText to quoted form of (item 1 of argv)
  repeat with argumentValue in items 2 thru argumentCount of argv
    set commandText to commandText & " " & quoted form of (contents of argumentValue)
  end repeat
  try
    return do shell script commandText with administrator privileges
  on error number failureCode
    if operationName is "--configure" then
      if failureCode is in { ${[...configureFailures.keys()].join(", ")} } then
        return "LC_NATIVE_SETUP_FAILURE_V1:" & failureCode
      end if
    end if
    error number failureCode
  end try
end run`;

export class NativeHostSetupUnconfirmedError extends Error {
  constructor(detail = "Native setup did not return a confirmed completion receipt.") {
    super(`${detail} Its original outcome must be recovered before retrying.`);
    this.name = "NativeHostSetupUnconfirmedError";
  }
}

type ToolchainSelection = Readonly<{
  installerPath: string;
  nodePath: string;
  npmDirectory: string;
}>;

export async function runNativeHostToolchainInspection(
  input: ToolchainSelection,
): Promise<void> {
  try {
    const selection = captureToolchain(input);
    if (process.platform !== "darwin" || await realpath(selection.installerPath) !== selection.installerPath) {
      throw new Error("Invalid native inspection helper");
    }
    const output = await invoke(selection.installerPath, [
      "--inspect-toolchain", selection.nodePath, selection.npmDirectory,
    ], false);
    if (output.length !== 0) throw new Error("Invalid native inspection response");
  } catch {
    throw new Error("Native toolchain inspection did not complete successfully.");
  }
}

export async function runNativeHostConfigure(
  input: ToolchainSelection & Readonly<{ actorUid: number; namespacePath: string; codexSource?: string }>,
): Promise<{ setupPermitId: string }> {
  let selection: ToolchainSelection;
  let actorUid: number;
  let namespacePath: string;
  let codexSource: string | undefined;
  try {
    selection = captureToolchain(input);
    actorUid = input.actorUid;
    namespacePath = capturePath(input.namespacePath);
    codexSource = input.codexSource === undefined ? undefined : capturePath(input.codexSource);
    if (process.platform !== "darwin" || selection.installerPath !== INSTALLED_INSTALLER ||
        !Number.isSafeInteger(actorUid) || actorUid < 1 || actorUid > 4_294_967_294) {
      throw new Error("Invalid native setup selection");
    }
  } catch {
    throw new NativeHostSetupUnconfirmedError();
  }
  const output = await invoke("/usr/bin/osascript", [
    "-e", CONFIGURE_SCRIPT, "--", selection.installerPath, "--configure",
    String(actorUid), namespacePath, selection.nodePath, selection.npmDirectory,
    ...(codexSource === undefined ? [] : [codexSource]),
  ], true);
  // do shell script strips its result's final newline; osascript prints one.
  // Accept only that receipt and, at most, one additional output newline.
  const receipt = /^LC_NATIVE_SETUP_V1:([0-9a-f]{64})\n(?:\n)?$/u.exec(output);
  if (receipt && receipt[0] === output) return Object.freeze({ setupPermitId: receipt[1]! });
  const failure = /^LC_NATIVE_SETUP_FAILURE_V1:([0-9]{2})\n(?:\n)?$/u.exec(output);
  const detail = failure && failure[0] === output ? configureFailures.get(Number(failure[1])) : undefined;
  throw new NativeHostSetupUnconfirmedError(detail);
}

/** Explicit clean-history permission for the same installed configuration.
 * Main owns the human action; this helper never retries uncertain root effects. */
export async function runNativeHostReauthorize(
  input: Readonly<{
    installerPath: string;
    actorUid: number;
    namespacePath: string;
    expectedConfigurationSHA256: string;
  }>,
): Promise<Readonly<{ setupPermitId: string; configurationSHA256: string }>> {
  let captured: Readonly<{
    installerPath: string;
    actorUid: number;
    namespacePath: string;
    expectedConfigurationSHA256: string;
  }>;
  try {
    captured = Object.freeze({
      installerPath: capturePath(input.installerPath),
      actorUid: input.actorUid,
      namespacePath: capturePath(input.namespacePath),
      expectedConfigurationSHA256: input.expectedConfigurationSHA256,
    });
    if (
      process.platform !== "darwin" ||
      captured.installerPath !== INSTALLED_INSTALLER ||
      !Number.isSafeInteger(captured.actorUid) ||
      captured.actorUid < 501 ||
      captured.actorUid > 4_294_967_294 ||
      typeof captured.expectedConfigurationSHA256 !== "string" ||
      captured.expectedConfigurationSHA256.length !== 64 ||
      !/^[0-9a-f]{64}$/u.test(captured.expectedConfigurationSHA256)
    ) {
      throw new Error("Invalid native reauthorization selection");
    }
  } catch {
    throw new NativeHostSetupUnconfirmedError();
  }
  const output = await invoke("/usr/bin/osascript", [
    "-e", CONFIGURE_SCRIPT, "--", captured.installerPath, "--reauthorize",
    String(captured.actorUid), captured.namespacePath,
    captured.expectedConfigurationSHA256,
  ], true);
  const receipt = /^LC_NATIVE_REAUTHORIZE_V1:([0-9a-f]{64}):([0-9a-f]{64})\n(?:\n)?$/u.exec(output);
  if (!receipt || receipt[0] !== output ||
      receipt[2] === captured.expectedConfigurationSHA256) {
    throw new NativeHostSetupUnconfirmedError();
  }
  return Object.freeze({
    setupPermitId: receipt[1]!,
    configurationSHA256: receipt[2]!,
  });
}

function captureToolchain(input: ToolchainSelection): ToolchainSelection {
  return Object.freeze({
    installerPath: capturePath(input.installerPath),
    nodePath: capturePath(input.nodePath),
    npmDirectory: capturePath(input.npmDirectory),
  });
}

function capturePath(path: string): string {
  if (typeof path !== "string" || path.length > 4_096 || path.includes("\0") ||
      !isAbsolute(path) || resolve(path) !== path || path === "/") {
    throw new Error("Native setup requires an explicit absolute path.");
  }
  return path;
}

/** A receipt is accepted only after the ORIGINAL process and stdio close.
 * Privileged invocations have no timer, cancellation or automatic retry: an
 * administrator prompt and any root effects remain owned until actual close.
 */
function invoke(executable: string, args: readonly string[], privileged: boolean): Promise<string> {
  const failure = () => privileged
    ? new NativeHostSetupUnconfirmedError()
    : new Error("Native toolchain inspection did not complete successfully.");
  return new Promise((resolveInvocation, rejectInvocation) => {
    let child: ChildProcess;
    try {
      child = spawn(executable, [...args], {
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" },
        windowsHide: true,
      });
    } catch {
      rejectInvocation(failure());
      return;
    }
    activeInvocations.add(child);
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failed = false;
    let stderrBytes = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const markFailed = () => { failed = true; };
    child.once("error", markFailed);
    child.stdout?.on("error", markFailed);
    child.stderr?.on("error", markFailed);
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        failed = true;
        chunks.length = 0;
      } else if (!failed) chunks.push(Buffer.from(chunk));
    });
    // Drain diagnostics without retaining, logging or exposing their contents.
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_OUTPUT_BYTES) failed = true;
    });
    if (!child.stdout || !child.stderr) failed = true;
    if (!privileged) {
      timer = setTimeout(() => {
        failed = true;
        // Inspection has no root effects. A signal remains no closure receipt;
        // retain this original child and await its actual close event below.
        child.kill("SIGKILL");
      }, INSPECTION_TIMEOUT_MS);
    }
    child.once("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      activeInvocations.delete(child);
      if (failed || code !== 0 || signal !== null) {
        chunks.length = 0;
        rejectInvocation(failure());
      } else {
        const output = Buffer.concat(chunks).toString("utf8");
        chunks.length = 0;
        resolveInvocation(output);
      }
    });
  });
}
