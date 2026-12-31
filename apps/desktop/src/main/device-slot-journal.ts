import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CloseDeviceSlotSchema, type CloseDeviceSlot } from "@repo/platform-protocol";
import type { DeviceSlotChannel } from "./device-slot-channel";

const key = (slot: CloseDeviceSlot) => createHash("sha256").update(JSON.stringify(slot)).digest("hex");

// Write before exposing a reservation. After utility process loss no local
// question can still authorize launch, so every surviving record needs closure.
export class DeviceSlotJournal {
  private readonly directory: string;
  private readonly unresolved = new Map<string, CloseDeviceSlot>();
  private readonly sending = new Map<string, Promise<boolean>>();
  private draining = false;
  private retryPending = false;

  constructor(root: string, private readonly channel: DeviceSlotChannel) {
    this.directory = join(root, "pending-device-closures");
    try {
      this.ensureDirectory();
      for (const name of readdirSync(this.directory)) {
        if (!/^[a-f0-9]{64}$/.test(name)) continue;
        try {
          const path = join(this.directory, name);
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.size > 65536 || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) continue;
          const slot = CloseDeviceSlotSchema.parse(JSON.parse(readFileSync(path, "utf8")));
          if (key(slot) === name) this.unresolved.set(name, slot);
        } catch { /* Never send unvalidated or unreadable records. */ }
      }
      this.retry();
    } catch { /* A storage failure blocks new remote reservations only. */ }
  }

  private ensureDirectory() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(this.directory);
    if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) throw new Error("Private closure storage unavailable");
  }

  track(slot: CloseDeviceSlot) {
    this.ensureDirectory();
    const id = key(slot);
    const temp = join(this.directory, crypto.randomUUID() + ".pending");
    writeFileSync(temp, JSON.stringify(slot), { mode: 0o600, flag: "wx", flush: true });
    renameSync(temp, join(this.directory, id));
  }

  close(slot: CloseDeviceSlot): Promise<boolean> {
    const id = key(slot);
    const active = this.sending.get(id);
    if (active) return active;
    this.unresolved.set(id, slot);
    const request = this.channel.close(slot).then(admitted => {
      try { unlinkSync(join(this.directory, id)); } catch { /* Safe to repeat on restart. */ }
      this.unresolved.delete(id);
      return admitted;
    }).finally(() => this.sending.delete(id));
    this.sending.set(id, request);
    return request;
  }

  retry() {
    if (this.draining) {
      this.retryPending = true;
      return;
    }
    this.draining = true;
    const drain = async () => {
      for (const [id, slot] of [...this.unresolved]) {
        // A send started before reconnect may still be failing. Give the
        // notification its own attempt only if that send leaves work behind.
        const active = this.sending.get(id);
        if (active) await active.catch(() => undefined);
        if (this.unresolved.has(id)) await this.close(slot).catch(() => undefined);
      }
    };
    void drain().finally(() => {
      this.draining = false;
      if (this.retryPending) {
        this.retryPending = false;
        this.retry();
      }
    });
  }
}
