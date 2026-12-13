import { HarnessKindSchema, ProtocolTimestampSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { IntegrationId } from "./local-provider-profile";

export const TERMINAL_COMMAND_CHANNEL = "desktop:terminal-command";
export const TERMINAL_EVENT_CHANNEL = "desktop:terminal-event";
export const LOCAL_TERMINAL_LIMIT = 8;
export const TERMINAL_CHUNK_SIZE = 64 * 1024;

const id = z.string().uuid();
const size = {
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(2).max(500),
};
// Only fixed CLI switches are constructed by the terminal host. Never pass
// prompt text, a binary path or a free-form argument list to the launcher.
export const TerminalModelSchema = z.object({
  modelId: z.string().max(256).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]*$/),
  effort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]).optional(),
}).strict();
export type TerminalModel = z.infer<typeof TerminalModelSchema>;

export const TerminalOpenSchema = z.object({
  operation: z.literal("open"), id, workspaceId: WorkspaceIdSchema,
  grantedAt: ProtocolTimestampSchema, agent: HarnessKindSchema.optional(),
  setup: z.union([z.literal(true), IntegrationId]).optional(), model: TerminalModelSchema.optional(), ...size,
}).strict().refine(({ setup, agent, model }) => !setup || (!!agent && !model && (setup === true || agent === "opencode")))
.refine(({ agent, model }) => !model || agent === "codex" ||
  ((agent === "claude" || agent === "antigravity") && !model.effort) ||
  (agent === "opencode" && !model.effort && /^[^/]+\/.+/.test(model.modelId)));
export const TerminalInputSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("write"), id, data: z.string().max(TERMINAL_CHUNK_SIZE) }).strict(),
  z.object({ operation: z.literal("resize"), id, ...size }).strict(),
  z.object({ operation: z.literal("ack"), id, size: z.number().int().min(1).max(TERMINAL_CHUNK_SIZE) }).strict(),
  z.object({ operation: z.literal("close"), id }).strict(),
]);
export const TerminalCommandSchema = z.union([TerminalOpenSchema, TerminalInputSchema]);
export const TerminalEventSchema = z.discriminatedUnion("type", [
  z.object({ id, type: z.literal("ready") }).strict(),
  z.object({ id, type: z.literal("output"), data: z.string().max(TERMINAL_CHUNK_SIZE) }).strict(),
  z.object({ id, type: z.literal("exit"), exitCode: z.number().int() }).strict(),
  z.object({ id, type: z.literal("closed") }).strict(),
  z.object({ id, type: z.literal("agent_access_changed") }).strict(),
  z.object({ id, type: z.literal("agent_missing") }).strict(),
  z.object({ id, type: z.literal("error") }).strict(),
]);
export type TerminalOpen = z.infer<typeof TerminalOpenSchema>;
export type TerminalCommand = z.infer<typeof TerminalCommandSchema>;
export type TerminalEvent = z.infer<typeof TerminalEventSchema>;
