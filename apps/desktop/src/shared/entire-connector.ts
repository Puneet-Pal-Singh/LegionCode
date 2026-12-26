import { WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";

export const entireCommands = {
  SessionStart: "session-start", UserPromptSubmit: "user-prompt-submit", Stop: "stop",
} as const;

export const ENTIRE_CHANNEL = "desktop:entire-connector";
export const EntireCommandSchema = z.object({
  operation: z.enum(["status", "install", "disconnect"]),
  workspaceId: WorkspaceIdSchema,
  grantedAt: z.string().min(1).max(64),
}).strict();
export const EntireRequestSchema = EntireCommandSchema.extend({ type: z.literal("entire-connector") });
export const EntireStatusSchema = z.enum(["missing", "installed", "connected", "inactive", "changed", "unavailable"]);
export type EntireCommand = z.infer<typeof EntireCommandSchema>;
export type EntireStatus = z.infer<typeof EntireStatusSchema>;
