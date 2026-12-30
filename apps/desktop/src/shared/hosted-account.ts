import { GitHubUserSchema } from "@repo/shared-types";
import { z } from "zod";

export const HOSTED_ACCOUNT_CHANNEL = "desktop:hosted-account";
export const HostedTargetSchema = z.enum(["production", "development"]);
export type HostedTarget = z.infer<typeof HostedTargetSchema>;
export const HostedAccountCommandSchema = z.union([z.object({
  operation: z.enum(["status", "resume", "cancel-login", "reopen-login", "connect", "google", "temporary-github", "temporary-google", "link-github", "link-google",
    "unlink-github", "unlink-google", "remove-repositories", "restore", "reauthorize", "disconnect"]),
}).strict(), z.object({
  operation: z.literal("delete-account"),
  owner: z.string().uuid(),
  confirmation: z.literal("DELETE"),
}).strict()]);
export const HostedAccountSnapshotSchema = z.object({
  target: HostedTargetSchema,
  sessionOnlyByDefault: z.boolean().optional(),
  pendingOpen: z.boolean().optional(),
  deletionBlocked: z.enum(["active", "changed"]).optional(),
  state: z.enum(["signed_out", "saved", "connecting", "signed_in", "offline", "unavailable", "sign_out_failed"]),
  generation: z.number().int().nonnegative(),
  account: GitHubUserSchema.optional(),
}).strict();
export type HostedAccountSnapshot = z.infer<typeof HostedAccountSnapshotSchema>;
export type HostedAccountCommand = z.infer<typeof HostedAccountCommandSchema>;
