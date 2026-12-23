import { z } from "zod";

const date = z.string().date();
const timestamp = z.string().datetime({ offset: true });

/** Ignore malformed optional metadata without losing the rest of a model. */
export function modelRelease(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    const instant = new Date(value < 1e11 ? value * 1000 : value);
    return Number.isFinite(instant.getTime()) && instant.getUTCFullYear() <= 9999
      ? instant.toISOString() : undefined;
  }
  if (typeof value !== "string") return undefined;
  if (date.safeParse(value).success) return value + "T00:00:00.000Z";
  if (timestamp.safeParse(value).success && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return undefined;
}
