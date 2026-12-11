import { HookDefinitionSchema, HookHandlerIdSchema } from "@legioncode/sdk";
import { ProtocolTimestampSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";

const executable = z.object({
  path: z.string().startsWith("/").max(4096),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const LocalHookRowSchema = HookDefinitionSchema.extend({
  command: executable.optional(),
}).strict();
export type LocalHookRow = z.infer<typeof LocalHookRowSchema>;

const scope = {
  workspaceId: WorkspaceIdSchema,
  grantedAt: ProtocolTimestampSchema,
  scope: z.enum(["user", "project"]).optional(),
};
export const LocalHooksCommandSchema = z.discriminatedUnion("operation", [
  z.object({ ...scope, operation: z.literal("list") }).strict(),
  z.object({ ...scope, operation: z.literal("update"), definition: HookDefinitionSchema }).strict(),
  z.object({ ...scope, operation: z.literal("delete"), handlerId: HookHandlerIdSchema }).strict(),
]);
export type LocalHooksCommand = z.infer<typeof LocalHooksCommandSchema>;
export const LocalHooksRequestSchema = z.object({
  type: z.literal("local-hooks"),
  command: LocalHooksCommandSchema,
}).strict();
export const LocalHooksResultSchema = LocalHookRowSchema.array();
