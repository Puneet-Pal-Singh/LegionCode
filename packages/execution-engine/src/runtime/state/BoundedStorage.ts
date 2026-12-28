import type { RuntimeDurableObjectState } from "../types.js";

// 32K UTF-16 units fit below 128 KiB even with three UTF-8 bytes per unit.
export const PAGE_UNITS = 32 * 1024;

export function pageEnd(text: string): number {
  const last = text.charCodeAt(PAGE_UNITS - 1);
  return last >= 0xd800 && last <= 0xdbff ? PAGE_UNITS - 1 : PAGE_UNITS;
}

// A rejected blockConcurrencyWhile callback resets the entire Durable Object.
// Release the lock first so the runner can report and settle a failed write.
export async function withStorageLock<T>(ctx: RuntimeDurableObjectState, operation: () => Promise<T>): Promise<T> {
  const result = await ctx.blockConcurrencyWhile(async () => {
    try {
      return { ok: true, value: await operation() } as const;
    } catch (error) {
      return { ok: false, error } as const;
    }
  });
  if (!result.ok) throw result.error;
  return result.value;
}
