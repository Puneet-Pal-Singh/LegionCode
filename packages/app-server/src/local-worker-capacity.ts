import type { WorkerAllocation } from "@legioncode/execution-engine/runtime/desktop/NativeWorkerRetirement";
import { constants } from "node:os";
import type { BigIntStats } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { LocalFilesystemWorkspaceIdentity } from "@repo/event-store/local";

type Usage = { bytes: bigint; entries: number };
type StorageAuthority = {
  (): boolean;
  allocate(name: string, signal: AbortSignal, onDispatch: () => void): Promise<WorkerAllocation | { errno: number }>;
};
export type RetirementProbe = (anchor: BigIntStats) => Promise<StorageAuthority>;
export type WorkerAdmission = Pick<WorkerCapacity, "initialize" | "available" | "reserve">;
export type CheckoutReservation = {
  allocate(owner: WorkerAdmission, shell: boolean, name: string, signal: AbortSignal): Promise<WorkerAllocation>;
  cancel(): void;
  detached(usage: Usage): void;
};

const MiB = 1024n * 1024n;
const profileLimit = { bytes: 20n * 1024n * MiB, entries: 2_400_000 };
// Source capture, block rounding, edits and journal. Shell checkouts also
// reserve Git history and scratch within the native manifest ceiling.
const source = { bytes: (512n + 12n) * MiB, entries: 50_004 };
const shell = { bytes: source.bytes + (768n + 64n) * MiB, entries: 150_001 };
export class CheckoutCapacityError extends Error {}
const unavailable = () => new Error("Private worker storage capacity unavailable");

// Only a verified refusal of the native exclusive journal open can refund
// a claimed allocation. Ambiguous I/O and all later failures stay charged.
const { errno } = constants;
const journalRefusals = new Set([
  errno.EACCES, errno.EPERM, errno.EROFS, errno.EDQUOT, errno.ENOSPC, errno.EEXIST,
  errno.EMLINK, errno.ENOENT, errno.ENOTDIR, errno.ELOOP, errno.ENAMETOOLONG,
]);

function priorCharge(name: string): Usage {
  if (/^worker-tmp-[A-Za-z0-9]{6}$/u.test(name)) return { bytes: 64n * MiB, entries: 8192 };
  if (/^worker-[A-Za-z0-9]{6}\.checkout-v1(?:\.[a-f0-9]{48})?$/u.test(name))
    return { bytes: 13n * MiB, entries: 1 };
  return shell;
}

// One instance per exclusive profile writer, shared across workspace grants.
// After initialization every check-and-reserve is synchronous and indivisible.
export class WorkerCapacity {
  // Workspace bindings cannot issue restart credits.
  readonly admission: WorkerAdmission = Object.freeze({
    initialize: () => this.initialize(),
    available: (enabled: boolean) => this.available(enabled),
    reserve: (requests: readonly boolean[]) => this.reserve(requests),
  });

  private prior = new Map<string, Usage>();
  private used: Usage = { bytes: 0n, entries: 0 };
  private current?: StorageAuthority;
  private ready?: Promise<void>;
  private shutdown?: AbortSignal;

  constructor(private readonly profile: string, private readonly anchor: LocalFilesystemWorkspaceIdentity,
      private readonly probe: RetirementProbe) {}

  initialize(shutdown?: AbortSignal) {
    // Only the recovery owner supplies the profile lifetime. Later admission
    // attempts share it, including retries after a transient inventory failure.
    if (shutdown) this.shutdown = shutdown;
    return this.ready ??= this.load().catch(() => {
      this.ready = undefined;
      if (!this.shutdown?.aborted) console.error("Private worker storage admission unavailable.");
    });
  }

  private async load() {
    this.shutdown?.throwIfAborted();
    const stat = await lstat(this.profile, { bigint: true });
    if (!stat.isDirectory() || stat.uid !== BigInt(process.geteuid!()) || (stat.mode & 0o077n) ||
        await realpath(this.profile) !== this.profile || stat.dev.toString(16) !== this.anchor.device ||
        stat.ino.toString(16) !== this.anchor.inode || stat.birthtimeNs.toString(16) !== this.anchor.birthtimeNs)
      throw unavailable();
    const current = await this.probe(stat);
    // Run before restart retirement. Charge unknown, detached and interrupted
    // allocations without trusting a journal or following a directory entry.
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await lstat(this.profile, { bigint: true });
      if (!current()) throw unavailable();
      // Keep the iterator across slices. Discard the entire tentative
      // inventory on churn so retries cannot double-charge or miss credits.
      const prior = new Map<string, Usage>();
      const used = { bytes: 0n, entries: 0 };
      let scanned = 0;
      let deadline = performance.now() + 10;
      for await (const { name } of await opendir(this.profile)) {
        this.shutdown?.throwIfAborted();
        if (scanned >= 8192 || performance.now() >= deadline) {
          await delay(25, undefined, { signal: this.shutdown });
          if (!current()) throw unavailable();
          scanned = 0;
          deadline = performance.now() + 10;
        }
        scanned++;
        if (/^worker-sessions-v2-[a-f0-9]{64}$/u.test(name)) continue;
        if (!name.startsWith("worker-") && !name.startsWith(".worker-retire-")) continue;
        if (prior.has(name)) continue;
        const charge = priorCharge(name);
        prior.set(name, charge);
        used.bytes += charge.bytes;
        used.entries += charge.entries;
      }
      const after = await lstat(this.profile, { bigint: true });
      this.shutdown?.throwIfAborted();
      if (current() && before.ctimeNs === after.ctimeNs && before.dev === after.dev &&
          before.ino === after.ino && before.birthtimeNs === after.birthtimeNs) {
        this.prior = prior;
        this.used = used;
        this.current = current;
        return;
      }
    }
    throw unavailable();
  }

  private adjust(charge: Usage, direction: 1 | -1) {
    this.used.bytes += BigInt(direction) * charge.bytes;
    this.used.entries += direction * charge.entries;
  }

  // Only the restart owner calls this after a positive native receipt.
  retired(names: readonly string[]) {
    for (const name of names) {
      const prior = this.prior.get(name);
      if (prior && this.prior.delete(name)) this.adjust(prior, -1);
    }
  }

  available(withShell: boolean) {
    if (!this.current?.()) return 0;
    const charge = withShell ? shell : source;
    return Math.max(0, Math.min(Number((profileLimit.bytes - this.used.bytes) / charge.bytes),
      Math.floor((profileLimit.entries - this.used.entries) / charge.entries)));
  }

  reserve(requests: readonly boolean[]): CheckoutReservation[] {
    const charges = requests.map(enabled => enabled ? shell : source);
    const total = { ...this.used };
    for (const charge of charges) {
      total.bytes += charge.bytes;
      total.entries += charge.entries;
    }
    if (!this.current?.() || total.bytes > profileLimit.bytes || total.entries > profileLimit.entries)
      throw new CheckoutCapacityError("Private worker storage capacity unavailable");
    this.used = total;
    return charges.map(charge => {
      let state: "pending" | "allocating" | "claimed" | "done" = "pending";
      return {
        allocate: async (owner, enabled, name, signal) => {
          const current = this.current;
          signal.throwIfAborted();
          if (owner !== this.admission || state !== "pending" || (enabled && charge !== shell) ||
              !current || !current()) throw unavailable();
          state = "allocating";
          // Cancellation can arrive while opening the profile. Only the
          // helper can create a journal, and exchange joins it before returning.
          let dispatched = false;
          let result: WorkerAllocation | { errno: number };
          try {
            result = await current.allocate(name, signal, () => { dispatched = true; });
          } catch (error) {
            if (!dispatched) {
              state = "done";
              this.adjust(charge, -1);
            }
            throw error;
          }
          if (!("errno" in result)) {
            state = "claimed";
            return result;
          }
          if (result.errno > 0 && journalRefusals.has(result.errno) && current()) {
            state = "done";
            this.adjust(charge, -1);
          }
          throw unavailable();
        },
        cancel: () => {
          if (state !== "pending") return;
          state = "done";
          this.adjust(charge, -1);
        },
        detached: usage => {
          if (state !== "claimed") throw unavailable();
          state = "done";
          this.adjust(charge, -1);
          this.adjust(usage, 1);
        },
      };
    });
  }
}
