import { z } from "zod";
import { draft } from "./mcp";

export const MCP_DISCOVERY = "desktop:mcp-discovery";
export const agentDiscovery = z.object({
  candidates: z.array(z.object({
    entry: draft,
    sources: z.array(z.string().max(40)).max(12),
    needsInput: z.boolean(),
  })).max(128),
  notices: z.array(z.string().max(240)).max(32),
});
export type AgentDiscovery = z.infer<typeof agentDiscovery>;
export type Candidate = AgentDiscovery["candidates"][number];
