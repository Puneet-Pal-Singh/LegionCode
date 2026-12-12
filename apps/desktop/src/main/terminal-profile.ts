import { AgentGrant } from "./agent-key-access";
import { z } from "zod";
import { TerminalOpenSchema } from "../shared/desktop-terminal";

// Only the main process can attach profile paths after validating renderer IPC.
const path = z.string().min(1).max(4096);
export const TerminalLaunch = z.object({
  request: TerminalOpenSchema,
  profile: z.object({ chrome: z.boolean().optional(), binary: path.optional(), grant: AgentGrant.optional(), geminiHome: path.optional(), codexHome: path.optional() }).strict().optional(),
}).strict();
export type TerminalLaunch = z.infer<typeof TerminalLaunch>;
