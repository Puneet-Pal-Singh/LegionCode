import { GitHubUserSchema } from "@repo/shared-types";
import { z } from "zod";

export const HOSTED_ACCOUNT_CHANNEL = "desktop:hosted-account";
export const HostedTargetSchema = z.enum(["production", "development"]);
export type HostedTarget = z.infer<typeof HostedTargetSchema>;
export const HostedAccountCommandSchema = z.object({
  operation: z.enum(["status", "cancel-login", "reopen-login", "connect", "google", "link-github", "link-google",
    "unlink-github", "unlink-google", "remove-repositories", "reauthorize", "disconnect"]),
}).strict();
export const HostedAccountSnapshotSchema = z.object({
  target: HostedTargetSchema,
  pendingOpen: z.boolean().optional(),
  state: z.enum(["signed_out", "connecting", "signed_in", "offline", "unavailable", "sign_out_failed"]),
  generation: z.number().int().nonnegative(),
  account: GitHubUserSchema.optional(),
}).strict();
export type HostedAccountSnapshot = z.infer<typeof HostedAccountSnapshotSchema>;
export type HostedAccountCommand = z.infer<typeof HostedAccountCommandSchema>;
