import type { WorkerCapacity } from "./local-worker-capacity.js";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { maxWorkerTreeDepth } from "@legioncode/execution-engine/runtime/desktop/NativeWorkerRetirement";
import type { LocalFilesystemWorkspaceIdentity } from "@repo/event-store/local";

const suffix = ".checkout-v1";
const recordName = /^(worker-[A-Za-z0-9]{6})\.checkout-v1(?:\.[a-f0-9]{48})?$/u;
const allocationName = /^(?:\.git|(?:worker-tmp|command)-[A-Za-z0-9]{6})$/u;
const maxBytes = 12 * 1024 * 1024;
const maxEntries = 150_000; // 50k captured entries plus private Git objects and metadata
const scratchEntryLimit = 8192;
const scratchByteLimit = 64n * 1024n * 1024n;
const directoryReserve = 64n * 1024n;
const invalid = () => new Error("Worker checkout recovery evidence unavailable");

function identity(stat: BigIntStats) {
  if (stat.uid !== BigInt(process.geteuid!()) || stat.ino <= 0n || stat.birthtimeNs <= 0n ||
      (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1n))) throw invalid();
  return [stat.dev, stat.ino, stat.birthtimeNs].map(value => value.toString(16)).join(":");
}

async function inspect(path: string, device: bigint, privateOnly = true) {
  const stat = await lstat(path, { bigint: true });
  validate(stat, device, privateOnly);
  if (await realpath(path) !== path) throw invalid();
  return stat;
}

function validate(stat: BigIntStats, device: bigint, privateOnly: boolean) {
  identity(stat);
  if (stat.dev !== device || (stat.mode & (privateOnly ? 0o077n : 0o022n)) !== 0n) throw invalid();
}

function digest(...fields: string[]) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

function receipt(path: string, stat: BigIntStats) {
  return digest(path, identity(stat), stat.isDirectory() ? "directory" : String(stat.ctimeNs));
}

function binding(root: string, parent: BigIntStats, checkout: string, journal: BigIntStats, pid: number) {
  return digest("checkout-v1", root, identity(parent), checkout, identity(journal), String(pid));
}

function rootIntent(root: string, parent: BigIntStats, journal: BigIntStats, pid: number) {
  return "allocate-root " + pid + " " + digest("allocate-root", root, identity(parent), identity(journal), String(pid));
}

type ScratchPin = Readonly<{ path: string; original: BigIntStats }>;

// The profile writer is exclusive. Keep evidence outside both the captured
// tree and the command sandbox. Never persist source names or command text.
export async function startWorkerJournal(root: string, parent: BigIntStats,
    reserveJournal: (path: string) => Promise<FileHandle>, checkRoot: () => Promise<void>) {
  const path = root + suffix;
  const profile = dirname(root);
  if (recordName.exec(basename(path))?.[1] !== basename(root) ||
      identity(await inspect(profile, parent.dev)) !== identity(parent)) throw invalid();
  let rootHandle: FileHandle | undefined;
  const file = await reserveJournal(path);
  try {
    const original = await file.stat({ bigint: true });
    let size = 0;
    async function append(data: string) {
      size += data.length;
      if (size > maxBytes) throw invalid();
      await file.writeFile(data, "ascii");
    }
    async function checkAllocation() {
      const held = await file.stat({ bigint: true });
      if (held.size !== BigInt(size) || identity(held) !== identity(original) ||
          receipt(path, await inspect(path, parent.dev)) !== receipt(path, held) ||
          identity(await inspect(profile, parent.dev)) !== identity(parent)) throw invalid();
    }
    await checkAllocation();
    await append(rootIntent(root, parent, original, process.pid) + "\n");
    await file.sync();
    await syncDirectory(profile, parent);
    await checkAllocation();

    // Once the journal is reserved, finish the allocation and its receipt
    // together. The root pin checks Stop before admitting any checkout use.
    // Never open an existing name after a failed exclusive creation.
    await mkdir(root, { mode: 0o700 });
    const created = await lstat(root, { bigint: true });
    if (!created.isDirectory()) throw invalid();
    validate(created, parent.dev, true);
    rootHandle = await open(root, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
    const checkout = await rootHandle.stat({ bigint: true });
    if (!checkout.isDirectory() || identity(created) !== identity(checkout) ||
        identity(await inspect(root, parent.dev)) !== identity(checkout)) throw invalid();
    await checkAllocation();
    await append(process.pid + " " + binding(root, parent, identity(checkout), original, process.pid) + "\n");
    await file.sync();
    await syncDirectory(profile, parent);
    await checkAllocation();
    let scratchReceipts = new Set<string>();
    let retainedBytes = 0n;
    let containerReceipt: string | undefined;
    let containerPin: ScratchPin | undefined;
    let intent: string | undefined;
    async function syncDirectory(directory: string, expected: BigIntStats) {
      const handle = await open(directory, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        if (identity(await handle.stat({ bigint: true })) !== identity(expected) ||
            identity(await inspect(directory, parent.dev)) !== identity(expected)) throw invalid();
        await handle.sync();
      } finally { await handle.close(); }
    }
    let metadata = new Set<string>();
    // Only host-created directories belong in this inventory. Never adopt
    // unexpected descendants even if their owner and mode look private.
    async function scratchInventory(container: ScratchPin, child: ScratchPin) {
      const prefix = basename(container.path);
      const leaf = basename(child.path);
      if (dirname(child.path) !== container.path || !/^command-[A-Za-z0-9]{6}$/u.test(leaf)) throw invalid();
      const records = new Set<string>();
      let bytes = 0n;
      let previous = 0;
      let found = false;
      await visit(container.path, ".", parent.dev, { remaining: scratchEntryLimit }, (name, stat) => {
        const token = receipt(join(prefix, name), stat);
        if (name === ".") {
          if (token !== containerReceipt) throw invalid();
        } else if (name === leaf) {
          if (!stat.isDirectory() || (stat.mode & 0o077n) !== 0n ||
              identity(stat) !== identity(child.original) || scratchReceipts.has(token)) throw invalid();
          found = true;
        } else if (!name.startsWith(leaf + "/")) {
          if (!scratchReceipts.has(token)) throw invalid();
          previous++;
        } else throw invalid();
        if (name !== ".") records.add(token);
        const allocated = stat.blocks * 512n;
        bytes += stat.size > allocated ? stat.size : allocated;
      }, 0, true);
      if (!found || previous !== scratchReceipts.size) throw invalid();
      return { records, bytes };
    }
    async function inventory() {
      await checkRoot();
      const records = new Set<string>();
      await visit(root, ".git", parent.dev, { remaining: maxEntries }, (name, stat) => {
        records.add(receipt(name, stat));
      }, 1); // .git is a child of the checkout root.
      await checkRoot();
      return records;
    }
    return {
      handle: rootHandle, checkout,
      async allocating(name: string) {
        if (intent || !allocationName.test(name)) throw invalid();
        await checkRoot();
        if (identity(await inspect(path, parent.dev)) !== identity(original)) throw invalid();
        intent = name;
        await append("allocate " + name + "\n");
        await file.sync();
        await syncDirectory(dirname(root), parent);
      },
      async allocated(pin: ScratchPin) {
        const name = basename(pin.path);
        if (name !== intent || !pin.original.isDirectory() ||
            identity(await inspect(pin.path, parent.dev)) !== identity(pin.original)) throw invalid();
        const git = name === ".git";
        const command = name.startsWith("command-");
        const owner = git ? { path: root, original: checkout } :
          command ? containerPin : { path: dirname(root), original: parent };
        if (!owner || dirname(pin.path) !== owner.path) throw invalid();
        const token = receipt(command ? join(basename(owner.path), name) : name, pin.original);
        await append("allocated " + token + "\n");
        await file.sync();
        await syncDirectory(owner.path, owner.original);
        if (git) metadata.add(token);
        else if (!command) {
          containerPin = { path: pin.path, original: pin.original };
          containerReceipt = token;
        }
        intent = undefined;
      },
      record: (name: string, stat: BigIntStats) => append(receipt(name, stat) + "\n"),
      async beforeCommand() {
        // Reserve the container, a fresh child, and journal space for
        // the full scratch snapshot, allocation records and settlement.
        const needed = containerReceipt ? 1n : 2n;
        if (scratchReceipts.size + 2 > scratchEntryLimit ||
            retainedBytes + needed * directoryReserve > scratchByteLimit ||
            size + scratchEntryLimit * 73 + 512 > maxBytes) throw invalid();
        // A detached child may survive the writer. Never infer its death
        // from the writer PID or the age of the directory.
        if (metadata.size) {
          const before = await inventory();
          if (before.size !== metadata.size || [...before].some(token => !metadata.has(token))) throw invalid();
        }
      },
      async busy(scratch: ScratchPin, child: ScratchPin) {
        const name = basename(scratch.path);
        if (!/^worker-tmp-[A-Za-z0-9]{6}$/u.test(name) || dirname(scratch.path) !== dirname(root)) throw invalid();
        if (containerReceipt !== receipt(name, scratch.original)) throw invalid();
        const before = await scratchInventory(scratch, child);
        await append("busy " + name + " " + containerReceipt + "\n");
        await file.sync();
        return before.bytes < scratchByteLimit;
      },
      async settled(scratch: ScratchPin, child: ScratchPin, assertPins: () => Promise<void>) {
        await append("closed\n");
        await file.sync();
        // Even status can refresh the index. Journal only the verified delta
        // so repeated operations do not multiply the baseline object count.
        const next = await inventory();
        const { records, bytes } = await scratchInventory(scratch, child);
        await assertPins();
        const changes = [...records].map(token => "scratch " + token);
        for (const token of metadata) if (!next.has(token)) changes.push("-" + token);
        for (const token of next) if (!metadata.has(token)) changes.push(token);
        if (changes.length) await append(changes.join("\n") + "\n");
        await file.sync();
        await append("idle\n");
        await file.sync();
        // Keep closure and receipts durable even when this command filled
        // the allowance. No subsequent command may allocate more scratch.
        scratchReceipts = records;
        retainedBytes = bytes;
        metadata = next;
      },
      // Called only after the checkout drained and all pins closed. Unknown
      // entries or missing receipts leave the full reservation in place.
      async retained(sources: ReadonlyMap<string, BigIntStats>, journal: BigIntStats) {
        if (intent || journal.size !== BigInt(size) || identity(journal) !== identity(original)) throw invalid();
        const budget = { remaining: maxEntries };
        let bytes = 0n;
        let entries = 0;
        function count(stat: BigIntStats) {
          const allocated = stat.blocks * 512n;
          bytes += (stat.size > allocated ? stat.size : allocated) + 4096n;
          entries++;
        }
        await checkRoot();
        await visit(root, ".", parent.dev, budget, (name, stat) => {
          const source = sources.get(name);
          if (source ? receipt(name, source) !== receipt(name, stat) : !metadata.has(receipt(name, stat)))
            throw invalid();
          count(stat);
        });
        if (entries !== sources.size + metadata.size) throw invalid();
        const container = containerPin;
        if (container) {
          const previous = entries;
          await visit(container.path, ".", parent.dev, budget, (name, stat) => {
            const token = receipt(join(basename(container.path), name), stat);
            if (name === "." ? token !== containerReceipt : !scratchReceipts.has(token)) throw invalid();
            count(stat);
          }, 0, true);
          if (entries !== previous + scratchReceipts.size + 1) throw invalid();
        }
        await checkRoot();
        if (receipt(path, await inspect(path, parent.dev)) !== receipt(path, journal)) throw invalid();
        count(journal);
        return { bytes, entries };
      },
      // Only restart recovery may retire the journal, after proving expiry.
      async close() {
        try {
          await file.sync();
          return await file.stat({ bigint: true });
        } finally { await file.close(); }
      },
    };
  } catch (error) {
    try { await rootHandle?.close(); }
    finally { await file.close(); }
    throw error;
  }
}

type Budget = { remaining: number; checkpoint?: () => Promise<void> };
async function visit(root: string, path: string, device: bigint, budget: Budget,
    accept: (name: string, stat: BigIntStats) => void, depth = 0, scratch = false): Promise<void> {
  await budget.checkpoint?.();
  if (--budget.remaining < 0 || depth > maxWorkerTreeDepth) throw invalid();
  const name = join(root, path);
  const git = path.startsWith(".git/");
  const stat = await inspect(name, device, !git && (!scratch || path === "."));
  accept(path, stat);
  if (!stat.isDirectory()) return;
  for await (const entry of await opendir(name)) {
    if (entry.name.endsWith(".lock") && (git || path === ".git")) throw invalid();
    await visit(root, join(path, entry.name), device, budget, accept, depth + 1, scratch);
  }
}

function expired(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  return false;
}

type Entry = Readonly<{ name: string; stat: BigIntStats }>;

// The native owner must pin the original profile, reject links and mount
// crossings, and condition removal on the supplied identities (including
// file ctime). Remove children first and the journal last. Unknown custody
// or interrupted retirement must leave the journal available for replay.
export type RetireWorkerStorage = (request: Readonly<{
  profile: string;
  anchor: BigIntStats;
  journal: Entry;
  checkout: readonly Entry[];
  scratch: readonly Entry[];
  signal: AbortSignal;
  pending?: number;
  mode?: "scratch" | "stage" | "journal";
}>) => Promise<"retired" | "unknown">;

// LCWR/2 leaves one checksummed claim, or a root plus journal claim.
// Validate the complete suffix before interpreting any of the text records.
function retirementEvidence(bytes: Buffer, journal: BigIntStats) {
  const claims: Buffer[] = [];
  let end = bytes.length;
  while (end >= 160 && bytes.toString("ascii", end - 160, end - 152) === "LCWCLAIM") {
    end -= 160;
    const claim = bytes.subarray(end, end + 160);
    if (claims.length === 2 || !createHash("sha256").update(claim.subarray(0, 128)).digest().equals(claim.subarray(128)) ||
        claim.readBigUInt64BE(80) !== journal.ino || claim.readBigUInt64BE(88) !== journal.birthtimeNs ||
        claim.readBigUInt64BE(112) !== journal.dev || claim.readBigUInt64BE(120) !== BigInt(end)) throw invalid();
    claims.unshift(claim);
  }
  const [first, final] = claims;
  const kind = first?.toString("ascii", 8, 9);
  if (end > maxBytes || (kind && !["f", "d", "r", "j"].includes(kind)) ||
      (final && (kind !== "r" || final[8] !== 106))) throw invalid();
  if (kind === "j" && first && (first.readBigUInt64BE(96) || first.readBigUInt64BE(104))) throw invalid();
  const root = first && [journal.dev, first.readBigUInt64BE(96), first.readBigUInt64BE(104)]
    .map(value => value.toString(16)).join(":");
  return { lines: bytes.toString("latin1", 0, end).split("\n"), pending: claims.length, root, kind,
    claimedSlot: first && ".worker-retire-" + first.toString("hex", 9, 33),
    movedSuffix: (kind === "j" ? first : final)?.toString("hex", 9, 33) };
}

async function absent(path: string) {
  try { await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
  return false;
}

async function recover(root: string, parent: BigIntStats, budget: Budget, signal: AbortSignal,
    retire: RetireWorkerStorage | undefined, path: string) {
  const journal = await inspect(path, parent.dev);
  if (!journal.isFile() || journal.size < 67n || journal.size > BigInt(maxBytes + 320)) throw invalid();
  const file = await open(path, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const checkJournal = async () => {
      const current = await inspect(path, parent.dev);
      if (receipt(path, current) !== receipt(path, journal) ||
          identity(await file.stat({ bigint: true })) !== identity(journal)) throw invalid();
    };
    await checkJournal();
    const bytes = Buffer.alloc(Number(journal.size) + 1);
    if ((await file.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length - 1) throw invalid();
    await checkJournal();
    const { lines, pending, root: recordedRoot, kind, claimedSlot, movedSuffix } = retirementEvidence(bytes.subarray(0, -1), journal);
    if (path !== root + suffix && (!movedSuffix || path !== root + suffix + "." + movedSuffix)) throw invalid();
    if (lines.pop() !== "") throw invalid();
    // Existing journals start directly with the bound header. New journals
    // also attest the intended name before the checkout exists.
    const intent = /^allocate-root ([1-9]\d{0,9}) [a-f0-9]{64}$/u.exec(lines[0] ?? "");
    if (intent) {
      const owner = Number(intent[1]);
      if (lines.shift() !== rootIntent(root, parent, journal, owner)) throw invalid();
      if (!lines.length) {
        if (pending && kind !== "j") throw invalid();
        if (!expired(owner)) return;
        const profile = dirname(root);
        const checkProfile = async () => {
          if (identity(await inspect(profile, parent.dev)) !== identity(parent)) throw invalid();
        };
        await checkProfile();
        // No intent can identify a tree. Even an empty directory or a
        // dangling symlink must prevent journal-only retirement.
        if (!retire || !await absent(root)) {
          console.error("WORKER_ROOT_ALLOCATION_REQUIRES_REVIEW");
          return;
        }
        await checkJournal();
        signal.throwIfAborted();
        const result = await retire({
          profile, anchor: parent, journal: { name: basename(path), stat: journal },
          checkout: [], scratch: [], pending, signal, mode: "journal",
        });
        if (result !== "retired" || !await absent(path) || !await absent(root + suffix) ||
            !await absent(root)) throw invalid();
        await checkProfile();
        return [basename(path)];
      }
    }
    if (kind === "j") throw invalid();
    const header = /^([1-9]\d{0,9}) ([a-f0-9]{64})$/u.exec(lines.shift() ?? "");
    if (!header || (intent && header[1] !== intent[1])) throw invalid();
    const pid = Number(header[1]);
    if (!expired(pid)) return;
    const present = await lstat(root, { bigint: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    const checkout = present && await inspect(root, parent.dev);
    if (checkout ? !checkout.isDirectory() || movedSuffix || (pending && recordedRoot !== identity(checkout))
        : kind !== "r") throw invalid();
    const rootId = checkout ? identity(checkout) : recordedRoot;
    if (!rootId || header[2] !== binding(root, parent, rootId, journal, pid)) throw invalid();
    // Append at most one private review disposition to the original, expired
    // journal. It never counts as closure or authority to retire anything.
    const disposition = lines.at(-1)?.startsWith("review ") ? lines.pop() : undefined;
    async function escalate(reason: "closure" | "native") {
      if (pending) throw invalid();
      if (disposition === "review " + reason) return;
      const note = "review " + reason + "\n";
      if (disposition || journal.size + BigInt(note.length) > BigInt(maxBytes)) throw invalid();
      if (identity(await inspect(dirname(root), parent.dev)) !== identity(parent)) throw invalid();
      await checkJournal();
      signal.throwIfAborted();
      await file.writeFile(note, "ascii");
      await file.sync();
      console.error(reason === "closure" ? "WORKER_COMMAND_CLOSURE_REQUIRES_REVIEW" :
        "WORKER_NATIVE_RETIREMENT_REQUIRES_REVIEW");
    }
    let busy = false;
    let closed = false;
    let scratch: string | undefined;
    let allocatedContainer: string | undefined;
    let allocation: string | undefined;
    const temporary = new Set<string>();
    const owned = new Set<string>();
    for (const [index, line] of lines.entries()) {
      if (index % 256 === 0) await budget.checkpoint?.();
      // An intent alone never establishes ownership. Require the next
      // record to contain the receipt from the verified directory pin.
      if (allocation) {
        const pinned = /^allocated ([a-f0-9]{64})$/u.exec(line);
        if (!pinned) throw invalid();
        if (allocation === ".git") owned.add(pinned[1]!);
        else {
          if (allocation.startsWith("worker-tmp-")) {
            if (scratch) throw invalid();
            scratch = allocation;
            allocatedContainer = pinned[1]!;
          } else if (!allocatedContainer) throw invalid();
          temporary.add(pinned[1]!);
        }
        allocation = undefined;
        continue;
      }
      if (!busy && line.startsWith("allocate ")) {
        allocation = line.slice(9);
        if (!allocationName.test(allocation)) throw invalid();
        continue;
      }
      const claim = /^busy (worker-tmp-[A-Za-z0-9]{6}) ([a-f0-9]{64})$/u.exec(line);
      if (claim && !busy) {
        busy = true;
        closed = false;
        // The native manifest supports one scratch tree. Keep the entire
        // journal if an earlier allocation could still need its receipts.
        if (scratch && scratch !== claim[1]) {
          if (allocatedContainer) throw invalid();
          const earlier = await lstat(join(dirname(root), scratch)).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          });
          if (earlier) throw invalid();
        }
        scratch = claim[1]!;
        if (allocatedContainer) {
          if (claim[2] !== allocatedContainer) throw invalid();
        } else temporary.clear();
        temporary.add(claim[2]!);
      } else if (line === "closed" && busy && scratch && !closed) closed = true;
      else if (closed && busy && /^scratch [a-f0-9]{64}$/u.test(line)) {
        const token = line.slice(8);
        if (allocatedContainer && !temporary.has(token)) throw invalid();
        temporary.add(token);
      }
      else if (line === "busy" && !busy && !allocatedContainer) { busy = true; scratch = undefined; closed = false; }
      else if (line === "idle" && busy && (!scratch || closed)) busy = false;
      else if (busy && /^-[a-f0-9]{64}$/u.test(line)) {
        if (!owned.delete(line.slice(1))) throw invalid();
      }
      else if (/^[a-f0-9]{64}$/u.test(line)) owned.add(line);
      else throw invalid();
    }
    if (allocation) throw invalid();
    if (busy && !closed) {
      await escalate("closure");
      return;
    }

    if (disposition && disposition !== "review native") throw invalid();
    // The SQLite lock excludes another server, not external path swaps.
    // Node has no conditional unlink. Never fall back to lstat + unlink.
    if (!retire) {
      await escalate("native");
      return;
    }
    const entries: Entry[] = [];
    const scratchEntries: Entry[] = [];
    if (checkout) await visit(root, ".", parent.dev, budget, (name, stat) => {
      if (name === "." ? identity(stat) !== rootId : !owned.has(receipt(name, stat))) throw invalid();
      entries.push({ name: join(basename(root), name), stat });
    });
    if (scratch) {
      const prefix = scratch;
      const folder = join(dirname(root), prefix);
      const present = await lstat(folder, { bigint: true }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
      if (present) {
        if (!checkout) throw invalid();
        await visit(folder, ".", parent.dev, budget, (name, stat) => {
          const relative = join(prefix, name);
          if (!temporary.has(receipt(relative, stat))) throw invalid();
          scratchEntries.push({ name: relative, stat });
        }, 0, true);
      }
    }
    await budget.checkpoint?.();
    const profile = dirname(root);
    if (identity(await inspect(profile, parent.dev)) !== identity(parent)) throw invalid();
    await checkJournal();
    signal.throwIfAborted();
    const result = await retire({
      profile, anchor: parent, journal: { name: basename(path), stat: journal },
      checkout: entries, scratch: scratchEntries, signal, pending,
    });
    if (result !== "retired") throw invalid();
    // Only credit names covered by this receipt and still absent on the
    // original profile. The slot nonce comes from the validated LCWR claim.
    const retired: string[] = [];
    for (const name of [basename(root), basename(path), scratch, claimedSlot]) {
      if (!name) continue;
      try { await lstat(join(profile, name)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") retired.push(name);
      }
    }
    if (identity(await inspect(profile, parent.dev)) !== identity(parent)) throw invalid();
    return retired;
  } finally { await file.close(); }
}

// Start after listening. The shutdown drain retains LocalPersistence's
// exclusive writer until the current filesystem operation has returned.
export function workerStorageRecovery(parent: string, anchor: LocalFilesystemWorkspaceIdentity,
    retire: RetireWorkerStorage | undefined, capacity?: WorkerCapacity) {
  const stop = new AbortController();
  let pending: Promise<void> | undefined;
  return {
    start() {
      if (!stop.signal.aborted) pending ??= recoverWorkerStorage(parent, anchor, stop.signal, retire, capacity);
    },
    async shutdown() {
      stop.abort();
      await pending;
    },
  };
}

async function recoverWorkerStorage(parent: string, anchor: LocalFilesystemWorkspaceIdentity, signal: AbortSignal,
    retire: RetireWorkerStorage | undefined, capacity?: WorkerCapacity) {
  // Resume the same iterator after each time slice. On process loss the
  // journal survives until the last entry and missing receipts are harmless.
  let deadline = 0;
  async function checkpoint() {
    signal.throwIfAborted();
    if (performance.now() < deadline) return;
    await delay(25, undefined, { signal });
    deadline = performance.now() + 10;
  }
  try {
    await capacity?.initialize(signal);
    await checkpoint();
    const original = await inspect(parent, BigInt("0x" + anchor.device));
    if (!original.isDirectory() || identity(original) !== [anchor.device, anchor.inode, anchor.birthtimeNs].join(":"))
      throw invalid();
    // Keep the open directory iterator as the continuation. Replenish the
    // pass budget without restarting at the first retained journal.
    let descendants = 0;
    async function nextPass() {
      await delay(250, undefined, { signal });
      if (identity(await inspect(parent, original.dev)) !== identity(original)) throw invalid();
      descendants = scanned = candidates = 0;
    }
    let scanned = 0;
    let candidates = 0;
    for await (const entry of await opendir(parent)) {
      await checkpoint();
      if (scanned >= 8192 || candidates >= 32) await nextPass();
      scanned++;
      const match = recordName.exec(entry.name);
      if (!match || !entry.isFile()) continue;
      candidates++;
      // An individual checkout still has its own hard traversal ceiling.
      const budget = { remaining: maxEntries, async checkpoint() {
        if (descendants >= maxEntries) await nextPass();
        descendants++;
        await checkpoint();
      } };
      try {
        const retired = await recover(join(parent, match[1]!), original, budget, signal, retire, join(parent, entry.name));
        if (retired) capacity?.retired(retired);
      } catch {
        if (signal.aborted) return;
        console.error("Private worker checkout retained for safety.");
      }
    }
  } catch {
    if (!signal.aborted) console.error("Private worker checkout recovery unavailable.");
  } finally {
    // Retry a failed inventory after retirement stops changing the profile.
    // Successful initialization stays cached so live reservations survive.
    if (!signal.aborted) await capacity?.initialize(signal);
  }
}
