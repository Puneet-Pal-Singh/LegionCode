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
const ordinary = [
  z.object({ ...scope, operation: z.literal("list") }).strict(),
  z.object({ ...scope, operation: z.literal("update"), definition: HookDefinitionSchema }).strict(),
  z.object({ ...scope, operation: z.literal("delete"), handlerId: HookHandlerIdSchema }).strict(),
] as const;
export const LocalHooksCommandSchema = z.discriminatedUnion("operation", [
  ...ordinary,
  z.object({ ...scope, operation: z.literal("choose-command"), definition: HookDefinitionSchema }).strict(),
]);
export type LocalHooksCommand = z.infer<typeof LocalHooksCommandSchema>;

// Only the main process may attach a pin to a request for the utility process.
const storeCommand = z.discriminatedUnion("operation", [
  ...ordinary,
  z.object({ ...scope, operation: z.literal("install-command"), definition: HookDefinitionSchema, pin: executable }).strict(),
]);
export type LocalHooksStoreCommand = z.infer<typeof storeCommand>;
export const LocalHooksRequestSchema = z.object({
  type: z.literal("local-hooks"),
  command: storeCommand,
}).strict();
export const LocalHooksResultSchema = LocalHookRowSchema.array();
