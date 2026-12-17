import { z } from "zod";

export const maskedMcpValue = "••••••••";
export const MCP_CHANNEL = "desktop:mcp";
export const variable = /\$\{(?:env:)?([A-Za-z_]\w*)(?::-([^{}]*))?\}|\{env:([A-Za-z_]\w*)\}/g;
// Use the same sensitive flag rules in import previews and output redaction.
const sensitiveFlag = /token|password|passwd|secret|api[-_]?key|authorization|credential|cookie/i;
export function privateArgument(args: readonly string[], index: number) {
  const value = args[index]!;
  const previous = args[index - 1];
  if (previous && !previous.includes("=") && sensitiveFlag.test(previous))
    return { prefix: "", value };
  const separator = value.indexOf("=");
  if (separator > 0 && sensitiveFlag.test(value.slice(0, separator)))
    return { prefix: value.slice(0, separator + 1), value: value.slice(separator + 1) };
  return undefined;
}

export function isMcpWorkingDirectory(path: string) {
  return path.startsWith("/") || path.matchAll(variable).next().value?.index === 0;
}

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

export const MAX_MCP_TIMEOUT_MS = 120_000;
const timeout = z.number().int().min(1000).max(MAX_MCP_TIMEOUT_MS).optional();
const options = {
  startupTimeoutMs: timeout, toolTimeoutMs: timeout, catalogTimeoutMs: timeout,
  pool: z.boolean().optional(), loginEnv: z.boolean().optional(),
};
export const configuration = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stdio"), command: value.min(1), args: z.array(value).max(128),
    env: z.record(key, value), cwd: value.min(1).optional(), ...options,
  }).strict(),
  z.object({
    type: z.literal("http"), url: value.min(1), headers, oauth: oauthOptions.optional(), ...options,
  }).strict(),
]).refine(config => config.type !== "http" || !config.oauth ||
  (oauthEndpoint(config.url) && !Object.keys(config.headers).some(key =>
    /^(authorization|proxy-authorization|cookie|host|connection|transfer-encoding|content-length)$/i.test(key))),
  "Use a public HTTPS endpoint without a query, variables or manual authentication for OAuth.");
export type Configuration = z.infer<typeof configuration>;
const ids = z.array(z.string().min(1).max(256)).max(512);
const toolNames = z.array(z.string().regex(/^[\w.-]{1,128}$/)).max(200);
export const access = z.object({
  enabledTools: toolNames.optional(),
  disabledTools: toolNames.optional(),
  workspaceIds: ids.optional(),
  providerIds: ids.optional(),
  agentIds: z.array(z.literal("native")).max(1).optional(),
}).strict();
export type McpAccess = z.infer<typeof access>;

export function allowsMcp(policy: McpAccess | undefined, scope: {
  workspaceId: string; providerId: string; agentId: "native";
}) {
  return (policy?.workspaceIds === undefined || policy.workspaceIds.includes(scope.workspaceId)) &&
    (policy?.providerIds === undefined || policy.providerIds.includes(scope.providerId)) &&
    (policy?.agentIds === undefined || policy.agentIds.includes(scope.agentId));
}

export const draft = z.object({ name, config: configuration, access: access.optional() }).strict();
export type Draft = z.infer<typeof draft>;
export const tool = z.object({
  name: z.string().regex(/^[\w.-]{1,128}$/),
  description: z.string().max(512),
  schema: z.string().max(16000),
});
const selection = z.array(tool.shape.name).max(200);
export const activity = z.object({
  connected: z.boolean(), busy: z.boolean(), calls: z.number().int().nonnegative(),
  lastUsed: z.string().datetime().optional(), lastError: z.string().optional(),
  events: z.array(z.object({
    at: z.string().datetime(),
    operation: z.enum(["check", "signIn", "preview", "call"]),
    status: z.enum(["success", "failed", "cancelled"]),
  })).max(20),
});
export type McpActivity = z.infer<typeof activity>;
export const server = draft.extend({
  activity: activity.optional(),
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
  z.object({ action: z.literal("gateway"), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("access"), revision: z.string().uuid(), access }).strict(),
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
export const reply = z.union([z.object({
  servers, gatewayEnabled: z.boolean(), agents: z.tuple([z.literal("native")]),
}), z.object({ error: z.string() })]);
export type McpReply = z.infer<typeof reply>;
