import { z } from "zod";
import { tool } from "./mcp";

export const WEB_MCP_LIST = "desktop:web-mcp-list";
export const webPage = z.object({
  name: z.string().regex(/^web-[\w.-]{1,76}$/),
  revision: z.string().uuid(),
  origin: z.string().max(300),
  tools: z.array(tool).max(32),
}).strict();
export const webPages = z.array(webPage).max(8);
export type WebMcpPage = z.infer<typeof webPage>;
