import { z } from "zod";

const path = z.string().min(1).max(4096);
export const CloudFileRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read"), path }),
  z.object({ action: z.literal("write"), path, content: z.string().max(200000),
    expectedSha256: z.string().regex(/^[a-f0-9]{64}$/i).optional() }),
  z.object({ action: z.literal("mkdir"), path }),
  z.object({ action: z.literal("list"), path, limit: z.number().int().positive().max(200).optional(),
    offset: z.number().int().nonnegative().optional() }),
  z.object({ action: z.literal("search"), path, glob: z.string().max(4096).optional(),
    pattern: z.string().max(4096).optional(), maxResults: z.number().int().positive().max(200).optional(),
    caseSensitive: z.boolean().optional() }),
]);
export const CloudFileResult = z.union([
  z.object({ output: z.string().max(1048576) }),
  z.object({ error: z.enum(["invalid", "missing", "conflict"]) }),
]);
export type CloudFiles = (request: z.infer<typeof CloudFileRequest>) => Promise<z.infer<typeof CloudFileResult>>;
