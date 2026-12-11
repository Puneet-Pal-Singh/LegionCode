import { z } from "zod";

export const MCP_CHANNEL = "desktop:mcp";
export const variable = /\$\{(?:env:)?([A-Za-z_]\w*)(?::-([^{}]*))?\}|\{env:([A-Za-z_]\w*)\}/g;
const name = z.string().regex(/^[\w.-]{1,80}$/);
const value = z.string().max(4096).regex(/^[^\0\r\n]*$/);
const key = z.string().regex(/^[A-Za-z_]\w*$/).refine(k => !["__proto__", "constructor", "prototype"].includes(k));
const headers = z.record(z.string().regex(/^[a-zA-Z][\w-]*$/), value);
// Public client settings only. Tokens never belong to the IPC schema.
export const oauthOptions = z.object({
  clientId: z.string().regex(/^[!-~]{1,512}$/).optional(),
  scope: z.string().regex(/^[!#-\[\]-~]+(?: [!#-\[\]-~]+)*$/).max(1024).optional(),
}).strict();

export function oauthEndpoint(raw: string) {
  if (!raw.startsWith("https://") || !URL.canParse(raw) || /[?#@\\{}\s]/.test(raw)) return false;
  const url = new URL(raw);
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(url.hostname) &&
    !/(^|\.)(localhost|local|internal|home|lan)$/.test(url.hostname);
}

export const configuration = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stdio"), command: value.min(1), args: z.array(value).max(128),
    env: z.record(key, value),
  }).strict(),
  z.object({
    type: z.literal("http"), url: value.min(1), headers, oauth: oauthOptions.optional(),
  }).strict(),
]).refine(config => config.type !== "http" || !config.oauth ||
  (oauthEndpoint(config.url) && !Object.keys(config.headers).some(key =>
    /^(authorization|proxy-authorization|cookie|host|connection|transfer-encoding|content-length)$/i.test(key))),
  "Use a public HTTPS endpoint without a query, variables or manual authentication for OAuth.");
export type Configuration = z.infer<typeof configuration>;
export const draft = z.object({ name, config: configuration }).strict();
export type Draft = z.infer<typeof draft>;
export const tool = z.object({
  name: z.string().regex(/^[\w.-]{1,128}$/),
  description: z.string().max(512),
  schema: z.string().max(16000),
});
const selection = z.array(tool.shape.name).max(200);
export const server = draft.extend({
  revision: z.string().uuid(),
  enabled: z.boolean(),
  tools: z.array(tool).max(200),
  selected: selection.optional(),
  signedIn: z.boolean().optional(),
  checked: z.string().datetime().nullable(),
});
export type Server = z.infer<typeof server>;
export const servers = z.array(server).max(24);
export const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("add"), entries: z.array(draft).min(1).max(24) }),
  z.object({ action: z.literal("edit"), revision: z.string().uuid(), entry: draft }),
  z.object({ action: z.literal("toggle"), revision: z.string().uuid(), enabled: z.boolean(), selected: selection.optional() }),
  z.object({ action: z.literal("remove"), revision: z.string().uuid() }),
  z.object({ action: z.literal("signIn"), revision: z.string().uuid() }),
  z.object({ action: z.literal("cancelSignIn"), revision: z.string().uuid() }),
  z.object({ action: z.literal("disconnect"), revision: z.string().uuid() }),
  z.object({ action: z.literal("check"), revision: z.string().uuid() }),
]);
export type McpCommand = z.infer<typeof command>;
export const reply = z.union([z.object({ servers }), z.object({ error: z.string() })]);
export type McpReply = z.infer<typeof reply>;
