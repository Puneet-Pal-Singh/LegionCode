import { readdir, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  pinHarnessExecutable,
  type HarnessHost,
} from "@repo/harness-core/server";
import { z } from "zod";
import {
  advertisedAntigravityRoutes,
  initializeRequest,
  type AntigravityAuthRoute,
} from "./protocol.js";

import { stageAntigravityRelease } from "./release.js";

const maxFrameBytes = 256 * 1024;
const bootstrapEnvironment = new Set([
  "HOME",
  "PATH",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);
const initializeResponse = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.literal(1),
  result: z.unknown(),
});

export async function probeAntigravity(input: {
  readonly host: HarnessHost;
  readonly archivePath: string;
  readonly signal: AbortSignal;
}): Promise<readonly AntigravityAuthRoute[]> {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error("Antigravity executable is unavailable for this host");

  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]);
  const { host } = input;
  await requireFreshProfile(host);
  const staged = await stageAntigravityRelease(
    input.archivePath,
    host.instanceDirectory,
    signal,
  );
  let routes: readonly AntigravityAuthRoute[];
  try {
    const binary = await pinHarnessExecutable(staged.path, staged, signal);
    await binary.assertCurrent();
    const child = await host.launch({
      executable: binary.path,
      args: ["acp"],
      omitEnvironment: Object.keys(host.environment).filter(
        (name) => !bootstrapEnvironment.has(name),
      ),
    });
    const result = await initialize(child.stdout, child.stdin, signal);
    routes = advertisedAntigravityRoutes(result);
  } finally {
    const settled = await host.terminateProcesses({
      graceMs: 1_000,
      killWaitMs: 3_000,
    });
    if (settled.some((receipt) => receipt.kind !== "process_group_quiesced"))
      throw new Error(
        "Antigravity bootstrap process closure could not be verified",
      );
    await staged.cleanup();
  }
  return routes;
}

async function requireFreshProfile(host: HarnessHost): Promise<void> {
  const home = host.environment.HOME;
  if (!home || !isAbsolute(home) || (await realpath(home)) !== home)
    throw new Error("Antigravity ACP bootstrap requires an isolated home");
  const child = relative(host.instanceDirectory, home);
  if (
    !child ||
    child === ".." ||
    child.startsWith(".." + sep) ||
    isAbsolute(child) ||
    (await readdir(home)).length
  )
    throw new Error(
      "Antigravity ACP bootstrap requires a fresh instance profile",
    );
}

function initialize(
  stdout: Readable,
  stdin: Writable,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const frames: Buffer[] = [];
    let length = 0;
    const finish = (error: Error | null, result?: unknown) => {
      stdout.pause();
      stdout.off("data", receive);
      stdout.off("end", closed);
      stdout.off("error", closed);
      stdin.off("error", closed);
      signal.removeEventListener("abort", cancelled);
      if (error) reject(error);
      else resolve(result);
    };
    const closed = () =>
      finish(new Error("Antigravity ACP closed during initialization"));
    const cancelled = () =>
      finish(
        new Error("Antigravity ACP initialization timed out or was cancelled"),
      );
    const receive = (bytes: Buffer) => {
      const lineEnd = bytes.indexOf(10);
      const frame = lineEnd < 0 ? bytes : bytes.subarray(0, lineEnd);
      length += frame.length;
      if (length > maxFrameBytes) {
        finish(new Error("Antigravity ACP frame exceeded its bound"));
        return;
      }
      frames.push(frame);
      if (lineEnd < 0) return;

      let value: unknown;
      try {
        value = JSON.parse(Buffer.concat(frames, length).toString("utf8"));
      } catch {
        finish(
          new Error("Antigravity ACP returned an invalid initialization frame"),
        );
        return;
      }
      const response = initializeResponse.safeParse(value);
      if (response.success) finish(null, response.data.result);
      else
        finish(
          new Error(
            "Antigravity ACP returned an unexpected initialization response",
          ),
        );
    };

    stdout.on("data", receive);
    stdout.once("end", closed);
    stdout.once("error", closed);
    stdin.once("error", closed);
    signal.addEventListener("abort", cancelled, { once: true });
    stdin.write(JSON.stringify(initializeRequest) + "\n");
  });
}
