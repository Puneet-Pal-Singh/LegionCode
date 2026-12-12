import { z } from "zod";

export function endpointUrl(value: string) {
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw) || /[\s\\?#]/.test(raw) || raw.length > 1024)
    throw new Error("Enter a full endpoint without a query string or fragment.");
  const url = new URL(raw);
  if (url.username || url.password || raw.split("/")[2]?.includes("@"))
    throw new Error("Use the separate bearer field for authentication.");
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw new Error("Use HTTPS or a local loopback HTTP endpoint.");
  return url;
}

export const serverRecord = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N} ._-]+$/u),
  endpoint: z.string().transform(value => endpointUrl(value).href),
  enabled: z.boolean(),
}).strict();

export type McpServer = z.output<typeof serverRecord>;

export function validBearer(value: string) {
  return !value || (value.length <= 4096 && /^[a-zA-Z0-9._~+/-]+=*$/.test(value));
}

export class McpNotice extends Error {}
