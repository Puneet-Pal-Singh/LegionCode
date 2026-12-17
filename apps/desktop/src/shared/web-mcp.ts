import { z } from "zod";
import { tool } from "./mcp";

export const WEB_MCP_LIST = "desktop:web-mcp-list";
export const webPage = z.object({
  name: z.string().regex(/^web-[\w.-]{1,76}$/),
  revision: z.string().uuid(),
  origin: z.string().max(300),
  tools: z.array(tool).max(32),
}).strict();
// The browser host retains full input schemas for approval and execution.
export const webPages = z.array(webPage.extend({
  tools: z.array(tool.pick({ name: true, description: true }).strip()).max(32),
})).max(8);
export type WebMcpSummary = z.infer<typeof webPages>[number];
export type WebMcpPage = z.infer<typeof webPage>;
