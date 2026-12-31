import { z } from "zod";
import { CloseDeviceSlotSchema, type CloseDeviceSlot } from "@repo/platform-protocol";

export const CloseSlot = z.object({
  type: z.literal("close-device-slot"), id: z.string().uuid(), slot: CloseDeviceSlotSchema,
}).strict();
const receipt = z.object({
  type: z.literal("device-slot-closed"), id: z.string().uuid(), admitted: z.boolean().nullable(),
}).strict();

// Private utility process channel. No renderer can acknowledge a closure.
export class DeviceSlotChannel {
  private readonly pending = new Map<string, (value: boolean | null) => void>();

  constructor(private readonly post: (message: z.infer<typeof CloseSlot>) => void) {}

  receive(data: unknown) {
    const result = receipt.safeParse(data);
    if (!result.success) return false;
    this.pending.get(result.data.id)?.(result.data.admitted);
    return true;
  }

  close(slot: CloseDeviceSlot) {
    return new Promise<boolean>((resolve, reject) => {
      const id = crypto.randomUUID();
      const finish = (value: boolean | null) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (value === null) reject(new Error("Cloud closure unconfirmed"));
        else resolve(value);
      };
      const timer = setTimeout(() => finish(null), 20_000);
      this.pending.set(id, finish);
      try { this.post({ type: "close-device-slot", id, slot }); }
      catch { finish(null); }
    });
  }
}
