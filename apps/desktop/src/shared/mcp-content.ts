import { z } from "zod";
import { server, tool } from "./mcp";

export const MCP_CONTENT = "desktop:mcp-content";
const key = z.string().min(1).max(128).refine(k => !["__proto__", "constructor", "prototype"].includes(k));
export const contentItem = z.object({
  kind: z.enum(["prompt", "resource", "template"]),
  id: z.string().min(1).max(2048),
  label: z.string().max(256),
  description: z.string().max(512),
  fields: z.array(z.object({
    name: key, required: z.boolean(), description: z.string().max(256),
  })).max(24),
}).strict();
export type ContentItem = z.infer<typeof contentItem>;

export const contentRequest = z.object({
  scope: z.object({
    workspaceId: z.string().max(256), providerId: z.string().max(256), agentId: z.literal("native"),
  }).strict(),
  revision: z.string().uuid(),
  read: z.object({ item: contentItem, values: z.record(key, z.string().max(2048)) }).strict().optional(),
}).strict();
export const contentReply = z.union([
  z.object({ items: z.array(contentItem).max(300), limited: z.boolean() }),
  z.object({ preview: z.string().max(16000) }),
  z.object({ error: z.string().max(512) }),
]);
export const MCP_PICKER = "desktop:mcp-picker";
export const pickerRequest = contentRequest.pick({ scope: true }).extend({ preview: z.boolean() }).strict();
const pickerServer = server.pick({ name: true, revision: true }).extend({
  tools: z.array(tool.pick({ name: true, description: true }).strict()).max(200),
}).strict();
export const pickerReply = z.union([
  z.object({ installed: z.boolean(), gatewayEnabled: z.boolean(), servers: z.array(pickerServer).max(24) }).strict(),
  z.object({ error: z.string().max(512) }).strict(),
]);
export type PickerServer = z.infer<typeof pickerServer>;
export type PickerRequest = z.infer<typeof pickerRequest>;
export type PickerReply = z.infer<typeof pickerReply>;

export type ContentRequest = z.infer<typeof contentRequest>;
export type ContentReply = z.infer<typeof contentReply>;
