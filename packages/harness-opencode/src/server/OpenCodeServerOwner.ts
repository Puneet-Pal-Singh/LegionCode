import { open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { HarnessHost, SupervisedProcess } from "@repo/harness-core/server";
import { OpenCodeClient, OpenCodeTransportError } from "./OpenCodeClient.js";
import { pinOpenCodeExecutable } from "./OpenCodeExecutable.js";
import {
  assertOpenCodeProcessSettings,
  omitOpenCodeProcessEnvironment,
} from "./OpenCodeAuthentication.js";
import {
  OPENCODE_SERVER_ARGUMENTS,
  readOpenCodeServerUrl,
  verifyOpenCodeProbe,
} from "./OpenCodeInstallation.js";

/** Native launch/readiness translation. Process tracking, OS policy and termination remain host-owned. */
export class OpenCodeServerOwner {
  private constructor(
    readonly transport: OpenCodeClient,
    readonly process: SupervisedProcess,
    readonly nativePid: number,
  ) {}

  /** The pinned --stdio server exits on stdin EOF and tears down HTTP sockets.
   * Retire the sealed subscription first so an unexpected gap stays fatal. */
  async shutdownAfterSeal(): Promise<boolean> {
    await this.transport.close();
    const process = this.process;
    if (
      this.transport.observationIntegrityLost ||
      !process.stdin.writable ||
      !process.awaitOutputClosure
    )
      return false;
    process.stdin.end();
    const exit = await process.exited;
    if (exit.kind !== "exited" || exit.code !== 0 || exit.signal !== null)
      return false;
    const output = await process.awaitOutputClosure({ timeoutMs: 60_000 });
    return (
      output.kind === "natural_eof" &&
      output.processGeneration === process.processGeneration
    );
  }

  static async start(input: {
    readonly host: HarnessHost;
    readonly executable: string;
    readonly signal: AbortSignal;
  }): Promise<OpenCodeServerOwner> {
    const { host, executable, signal } = input;
    signal.throwIfAborted();
    if (!isAbsolute(executable))
      throw new OpenCodeTransportError("binary path", false);
    const password = host.environment.OPENCODE_PASSWORD;
    if (
      !password ||
      !/^[A-Za-z0-9_-]{43}$/.test(password) ||
      host.environment.OPENCODE_SERVER_PASSWORD ||
      host.environment.OPENCODE_PTY_HANDOFF !== undefined
    ) {
      throw new OpenCodeTransportError("private server configuration", false);
    }
    assertOpenCodeProcessSettings(host.environment);
    await assertPrivateConfiguration(host);
    const binary = await pinOpenCodeExecutable(executable, signal);
    await claimFreshStore(host);
    let transport: OpenCodeClient | undefined;
    try {
      await binary.assertCurrent();
      const probe = await host.launch({
        executable: binary.path,
        args: ["--version"],
        omitEnvironment: omitOpenCodeProcessEnvironment(host.environment, true),
      });
      await probe.ready;
      const version = await boundedOutput(probe, signal, false);
      verifyOpenCodeProbe(version);
      await binary.assertCurrent();
      const process = await host.launch({
        executable: binary.path,
        args: OPENCODE_SERVER_ARGUMENTS,
        omitEnvironment: omitOpenCodeProcessEnvironment(
          host.environment,
          false,
        ),
      });
      await process.ready;
      const url = readOpenCodeServerUrl(
        await boundedOutput(process, signal, true),
      );
      transport = new OpenCodeClient(url, password, () => host.mutationsFenced);
      const nativePid = process.nativePid;
      if (!nativePid)
        throw new OpenCodeTransportError("process identity", false);
      await transport.verify(nativePid);
      signal.throwIfAborted();
      return new OpenCodeServerOwner(transport, process, nativePid);
    } catch {
      host.fence();
      await host.terminateProcesses({ graceMs: 100, killWaitMs: 1000 });
      await transport?.close();
      throw new OpenCodeTransportError("server startup", true);
    }
  }
}

/** Native defaults otherwise read the real HOME's provider/config and saved state. */
async function assertPrivateConfiguration(host: HarnessHost): Promise<void> {
  const instance = await realpath(host.instanceDirectory);
  const names = ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"];
  if (host.environment.OPENCODE_CONFIG_DIR !== undefined)
    names.push("OPENCODE_CONFIG_DIR");
  if (host.environment.OPENCODE_TEST_HOME !== undefined)
    throw new OpenCodeTransportError("native home override unavailable", false);
  for (const name of names) {
    const configured = host.environment[name];
    if (!configured || !isAbsolute(configured))
      throw new OpenCodeTransportError(
        "isolated native configuration required",
        false,
      );
    const directory = await realpath(configured);
    const child = relative(instance, directory);
    const metadata = await stat(directory);
    if (
      !child ||
      child === ".." ||
      child.startsWith(`..${sep}`) ||
      isAbsolute(child) ||
      !metadata.isDirectory() ||
      (metadata.mode & 0o077) !== 0
    )
      throw new OpenCodeTransportError(
        "unisolated native configuration",
        false,
      );
  }
}

/** Do not boot a reused store: service recovery and schedules can execute before reconciliation. */
async function claimFreshStore(host: HarnessHost): Promise<void> {
  const configured = host.environment.XDG_DATA_HOME;
  if (!configured || !isAbsolute(configured))
    throw new OpenCodeTransportError("fresh data directory", false);
  const [instance, data] = await Promise.all([
    realpath(host.instanceDirectory),
    realpath(configured),
  ]);
  const child = relative(instance, data);
  const metadata = await stat(data);
  if (
    !child ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child) ||
    !metadata.isDirectory() ||
    (metadata.mode & 0o077) !== 0 ||
    (await readdir(data)).length !== 0
  ) {
    throw new OpenCodeTransportError(
      "reused or unisolated data directory",
      false,
    );
  }
  // An exclusive native launch claim prevents accidental reuse after any ambiguous startup.
  const claim = await open(
    join(data, ".legioncode-native-generation"),
    "wx",
    0o600,
  );
  try {
    await claim.writeFile(host.processGeneration);
    await claim.sync();
  } finally {
    await claim.close();
  }
}

/** Bound probe completion and keep draining server stdout after readiness. */
function boundedOutput(
  process: SupervisedProcess,
  signal: AbortSignal,
  announcement: boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;
    let lines = 0;
    let outputEnded = false;
    let cleanExit = false;
    const finish = (value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      if (value === undefined)
        reject(new OpenCodeTransportError("bounded process output", true));
      else resolve(value);
      buffer = "";
    };
    const abort = () => finish();
    const timeout = setTimeout(abort, announcement ? 15000 : 5000);
    signal.addEventListener("abort", abort, { once: true });
    process.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      buffer += chunk.toString("utf8");
      if (buffer.length > 4096) {
        finish();
        return;
      }
      if (!announcement) return;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (++lines > 32) {
          finish();
          return;
        }
        if (line.startsWith("{")) {
          finish(line);
          return;
        }
      }
    });
    const finishProbe = () => {
      // A probe can close stdout and remain alive. Keep the deadline and
      // cancellation active until both natural EOF and a successful exit.
      if (outputEnded && cleanExit) finish(buffer);
    };
    process.stdout.once("end", () => {
      if (announcement) {
        finish();
        return;
      }
      outputEnded = true;
      finishProbe();
    });
    process.stdout.once("error", abort);
    void process.exited.then((exit) => {
      if (
        announcement ||
        exit.kind !== "exited" ||
        exit.code !== 0 ||
        exit.signal !== null
      ) {
        finish();
        return;
      }
      cleanExit = true;
      finishProbe();
    }, abort);
    if (signal.aborted) abort();
  });
}
