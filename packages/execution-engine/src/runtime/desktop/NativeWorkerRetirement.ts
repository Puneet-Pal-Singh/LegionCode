import { spawn } from "node:child_process";
import { constants, lstatSync, realpathSync, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";

// LCWR/2 worker_walk starts each checkout and scratch root at zero.
// Each child component, including a file leaf, consumes one level.
export const maxWorkerTreeDepth = 64;

type Entry = Readonly<{ name: string; stat: BigIntStats }>;
type Request = Readonly<{
  profile: string;
  anchor: BigIntStats;
  journal: Entry;
  checkout: readonly Entry[];
  scratch: readonly Entry[];
  signal: AbortSignal;
  pending?: number;
  mode?: "scratch" | "stage" | "journal";
}>;

const unavailable = () => new Error("Private worker retirement unavailable");

function same(original: BigIntStats, current: BigIntStats) {
  return original.dev === current.dev && original.ino === current.ino &&
    original.birthtimeNs === current.birthtimeNs && current.birthtimeNs > 0n &&
    current.uid === BigInt(process.geteuid!()) && !(current.mode & 0o077n);
}

// LCWR/2 carries no file contents. Components follow the inventory's
// preorder so the native reader never has to resolve a relative path.
async function manifest(request: Request) {
  const { profile, anchor, journal, checkout, scratch, signal } = request;
  const count = checkout.length + scratch.length;
  const binding = /^(worker-[A-Za-z0-9]{6})\.checkout-v1(?:\.[0-9a-f]{48})?$/u.exec(journal.name);
  const pending = request.pending ?? 0;
  if (!binding || count > 150_000 || !Number.isInteger(pending) || pending < 0 || pending > 2 ||
      (request.mode === "journal" ? count !== 0 || pending > 1 :
        count ? binding[1] !== checkout[0]?.name : !pending || request.mode) ||
      (scratch.length && !/^worker-tmp-[A-Za-z0-9]{6}$/u.test(scratch[0]!.name))) throw unavailable();
  const frame = Buffer.alloc(16 + 1060 + 128 + 290 * count);
  frame.write("LCWR\x02X", 0, "ascii");
  frame.writeUInt32BE(count, 10);
  frame[14] = (request.mode === "journal" ? "J" : request.mode === "scratch" ? "S" : request.mode === "stage" ? "E" : "X").charCodeAt(0);
  frame[15] = pending;
  let offset = 16;
  function encode(name: string, depth: number, stat: BigIntStats, limit = 255) {
    if (!name || name.includes("\0") || Buffer.byteLength(name) > limit ||
        Buffer.from(name).toString() !== name || stat.dev !== anchor.dev || stat.ino <= 0n ||
        stat.birthtimeNs <= 0n || !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1n))) throw unavailable();
    frame[offset++] = depth;
    frame[offset++] = stat.isDirectory() ? 1 : 0;
    for (const value of [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs])
      offset = frame.writeBigUInt64BE(value, offset);
    offset += frame.write(name, offset);
    frame[offset++] = 0;
  }
  encode(profile, 0, anchor, 1023);
  encode(journal.name, 0, journal.stat);
  for (const tree of [checkout, scratch]) {
    const parents: string[] = [];
    for (const [index, entry] of tree.entries()) {
      if (index % 256 === 0) await yieldTurn(undefined, { signal });
      const parts = entry.name.split("/");
      const leaf = parts.pop()!;
      if (parts.length > maxWorkerTreeDepth || (index === 0) !== (parts.length === 0) ||
          parts.some((part, i) => part !== parents[i]) || leaf === "." || leaf === "..") throw unavailable();
      encode(leaf, parts.length, entry.stat);
      parents.length = parts.length;
      if (entry.stat.isDirectory()) parents.push(leaf);
    }
  }
  frame.writeUInt32BE(offset - 14, 6);
  return frame.subarray(0, offset);
}

async function exchange(helper: string, profile: number, journal: number | "ignore", frame: Buffer,
    signal: AbortSignal, onDispatch?: () => void) {
  signal.throwIfAborted();
  const child = spawn(helper, [], {
    stdio: ["pipe", "pipe", "ignore", profile, journal], env: {}, shell: false,
  });
  if (onDispatch) child.once("spawn", onDispatch);
  let failed = false;
  const receipt = Buffer.alloc(41);
  let received = 0;
  const closed = new Promise<Buffer | undefined>(resolve => {
    child.once("error", () => { failed = true; });
    child.once("close", (code, reason) => {
      resolve(!failed && !reason && code === 0 ? receipt.subarray(0, received) : undefined);
    });
  });
  function stop() {
    failed = true;
    // The helper checks cancellation between claims. Retain both pins
    // through actual close, including a failed write or shutdown.
    try { child.kill("SIGTERM"); } catch { /* still await close */ }
  }
  const deadline = setTimeout(stop, 120_000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (!child.stdin || !child.stdout) stop();
    else {
      child.stdin.on("error", stop);
      child.stdout.on("error", stop);
      child.stdout.on("data", (chunk: Buffer) => {
        if (received + chunk.length > receipt.length) return stop();
        received += chunk.copy(receipt, received);
      });
      if (signal.aborted) stop();
      child.stdin.end(frame);
    }
  } catch { stop(); }
  try { return await closed; }
  finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", stop);
  }
}

/** Bound by Desktop composition to the private profile, never a workspace grant. */
export function nativeWorkerRetirement(helper: string, profile: string) {
  return async (request: Request): Promise<"retired" | "unknown"> => {
    if (process.platform !== "darwin" || !isAbsolute(helper) || !isAbsolute(profile) ||
        profile === "/" || request.profile !== profile) return "unknown";
    const frame = await manifest(request);
    const executable = await lstat(helper);
    if (!executable.isFile() || (executable.mode & 0o022) || await realpath(helper) !== helper ||
        await realpath(profile) !== profile) return "unknown";
    const directory = await open(profile, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      if (!same(request.anchor, await directory.stat({ bigint: true }))) return "unknown";
      const file = await open(join(profile, request.journal.name),
        constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const current = await file.stat({ bigint: true });
        if (!current.isFile() || current.nlink !== 1n || !same(request.journal.stat, current) ||
            current.ctimeNs !== request.journal.stat.ctimeNs) return "unknown";
        const receipt = await exchange(helper, directory.fd, file.fd, frame, request.signal);
        return receipt?.equals(Buffer.from("retired\n")) ? "retired" : "unknown";
      } finally { await file.close(); }
    } finally { await directory.close(); }
  };
}

export type WorkerAllocation = Readonly<{
  journalInode: bigint; journalBirth: bigint; journalChange: bigint;
  rootInode: bigint; rootBirth: bigint;
}>;

// The helper receives no arbitrary destination or checkout content. It
// creates both leaves relative to FD3 and syncs the binding before replying.
async function allocateWorker(helper: string, profile: string, anchor: BigIntStats,
    current: () => boolean, name: string, signal: AbortSignal,
    onDispatch: () => void): Promise<WorkerAllocation | { errno: number }> {
  signal.throwIfAborted();
  if (!/^worker-[A-Za-z0-9]{6}$/u.test(name) || !current()) throw unavailable();
  const path = Buffer.from(profile);
  const frame = Buffer.alloc(34 + path.length + 13);
  frame.write("LCWR\x02A", 0, "ascii");
  frame.writeUInt32BE(path.length, 6);
  frame.writeBigUInt64BE(anchor.dev, 10);
  frame.writeBigUInt64BE(anchor.ino, 18);
  frame.writeBigUInt64BE(anchor.birthtimeNs, 26);
  path.copy(frame, 34);
  frame.write(name, 34 + path.length, "ascii");
  const directory = await open(profile, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (!same(anchor, await directory.stat({ bigint: true })) || !current()) throw unavailable();
    const receipt = await exchange(helper, directory.fd, "ignore", frame, signal, onDispatch);
    if (!receipt || !current()) throw unavailable();
    if (receipt.length === 5 && receipt[0] === 0x52) return { errno: receipt.readUInt32BE(1) };
    if (receipt.length !== 41 || receipt[0] !== 0x41) throw unavailable();
    return {
      journalInode: receipt.readBigUInt64BE(1), journalBirth: receipt.readBigUInt64BE(9),
      journalChange: receipt.readBigUInt64BE(17), rootInode: receipt.readBigUInt64BE(25),
      rootBirth: receipt.readBigUInt64BE(33),
    };
  } finally { await directory.close(); }
}

// Probe the same compiled helper and inherited profile FD as LCWR/2.
// A different helper or remounted profile invalidates the result.
export function workerRetirementProbe(helper: string, profile: string) {
  return async (anchor: BigIntStats) => {
    if (process.platform !== "darwin" || !isAbsolute(helper) || !isAbsolute(profile) ||
        profile === "/" || Buffer.byteLength(profile) > 1023) throw unavailable();
    const executable = await lstat(helper, { bigint: true });
    const current = () => {
      try {
        const binary = lstatSync(helper, { bigint: true });
        const directory = lstatSync(profile, { bigint: true });
        return binary.isFile() && !(binary.mode & 0o022n) && binary.dev === executable.dev &&
          binary.ino === executable.ino && binary.ctimeNs === executable.ctimeNs &&
          binary.birthtimeNs === executable.birthtimeNs && realpathSync(helper) === helper &&
          directory.isDirectory() && same(anchor, directory) && realpathSync(profile) === profile;
      } catch { return false; }
    };
    if (!current()) throw unavailable();
    const directory = await open(profile, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      if (!same(anchor, await directory.stat({ bigint: true }))) throw unavailable();
      const probe = Buffer.from("LCWR\x02Q", "ascii");
      const ok = await new Promise<boolean>(resolve => {
        const child = spawn(helper, [], {
          stdio: ["pipe", "pipe", "ignore", directory.fd], env: {}, shell: false,
          timeout: 2000, killSignal: "SIGKILL",
        });
        let received = 0;
        let failed = false;
        const fail = () => { failed = true; };
        child.on("error", fail);
        child.once("close", (code, signal) => resolve(!failed && code === 0 && !signal && received === probe.length));
        if (!child.stdin || !child.stdout) {
          fail();
          return;
        }
        child.stdin.on("error", fail);
        child.stdout.on("error", fail);
        child.stdout.on("data", (chunk: Buffer) => {
          if (!chunk.equals(probe.subarray(received, received + chunk.length))) fail();
          received += chunk.length;
        });
        child.stdin.end(probe);
      });
      if (!ok || !current()) throw unavailable();
      return Object.assign(current, {
        allocate: (name: string, signal: AbortSignal, onDispatch: () => void) =>
          allocateWorker(helper, profile, anchor, current, name, signal, onDispatch),
      });
    } finally { await directory.close(); }
  };
}
