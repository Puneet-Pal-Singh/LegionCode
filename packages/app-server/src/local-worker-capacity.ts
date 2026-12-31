import type { BigIntStats } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import type { LocalFilesystemWorkspaceIdentity } from "@repo/event-store/local";

type Usage = { bytes: bigint; entries: number };
export type RetirementProbe = (anchor: BigIntStats) => Promise<() => boolean>;
export type WorkerAdmission = Pick<WorkerCapacity, "initialize" | "available" | "reserve">;
export type CheckoutReservation = {
  claim(owner: WorkerAdmission, shell: boolean): void;
  cancel(): void;
  detached(usage: Usage): void;
};

const MiB = 1024n * 1024n;
const profileLimit = { bytes: 20n * 1024n * MiB, entries: 2_400_000 };
// Source capture, block rounding, edits and journal. Shell checkouts also
// reserve Git history and scratch within the native manifest ceiling.
const source = { bytes: (512n + 12n) * MiB, entries: 50_004 };
const shell = { bytes: source.bytes + (768n + 64n) * MiB, entries: 150_001 };
const unavailable = () => new Error("Private worker storage capacity unavailable");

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

  private readonly prior = new Map<string, Usage>();
  private used: Usage = { bytes: 0n, entries: 0 };
  private current?: () => boolean;
  private ready?: Promise<void>;

  constructor(private readonly profile: string, private readonly anchor: LocalFilesystemWorkspaceIdentity,
      private readonly probe: RetirementProbe) {}

  initialize() {
    return this.ready ??= this.load().catch(() => {
      console.error("Private worker storage admission unavailable.");
    });
  }

  private async load() {
    const stat = await lstat(this.profile, { bigint: true });
    if (!stat.isDirectory() || stat.uid !== BigInt(process.geteuid!()) || (stat.mode & 0o077n) ||
        await realpath(this.profile) !== this.profile || stat.dev.toString(16) !== this.anchor.device ||
        stat.ino.toString(16) !== this.anchor.inode || stat.birthtimeNs.toString(16) !== this.anchor.birthtimeNs)
      throw unavailable();
    const current = await this.probe(stat);
    // Run before restart retirement. Charge unknown, detached and interrupted
    // allocations without trusting a journal or following a directory entry.
    let scanned = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await lstat(this.profile, { bigint: true });
      if (!current()) throw unavailable();
      for await (const { name } of await opendir(this.profile)) {
        if (++scanned > 8192) throw unavailable();
        if (/^worker-sessions-v2-[a-f0-9]{64}$/u.test(name)) continue;
        if (!name.startsWith("worker-") && !name.startsWith(".worker-retire-")) continue;
        if (!this.prior.has(name)) {
          const charge = priorCharge(name);
          this.prior.set(name, charge);
          this.adjust(charge, 1);
        }
      }
      if (current() && before.ctimeNs === (await lstat(this.profile, { bigint: true })).ctimeNs) {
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
      throw unavailable();
    this.used = total;
    return charges.map(charge => {
      let state: "pending" | "claimed" | "done" = "pending";
      return {
        claim: (owner, enabled) => {
          if (owner !== this.admission || state !== "pending" || (enabled && charge !== shell) || !this.current?.())
            throw unavailable();
          state = "claimed";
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
