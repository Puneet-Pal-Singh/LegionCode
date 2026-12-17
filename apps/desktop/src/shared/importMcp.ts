import { parse as jsonc, type ParseError } from "jsonc-parser";
import { parse as toml } from "smol-toml";
import { z } from "zod";
import { draft, isMcpWorkingDirectory, oauthOptions, type Draft } from "./mcp";

const strings = z.record(z.string());
const importedOAuth = z.union([
  z.boolean().transform(enabled => enabled ? {} : undefined),
  oauthOptions,
  z.object({
    client_id: z.string().optional(), scopes: z.array(z.string()).optional(),
  }).strict().transform(value => oauthOptions.parse({
    clientId: value.client_id, scope: value.scopes?.join(" ") || undefined,
  })),
]);
const source = z.object({
  type: z.enum(["local", "remote", "stdio", "http", "streamable-http", "streamableHttp"]).optional(),
  command: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  env: strings.optional(), environment: strings.optional(),
  headers: strings.optional(), http_headers: strings.optional(),
  bearer_token_env_var: z.string().optional(),
  env_vars: z.array(z.string()).optional(), env_http_headers: strings.optional(),
  enabled: z.boolean().optional(), disabled: z.boolean().optional(),
  cwd: z.string().optional(), pool: z.boolean().optional(),
  enabled_tools: z.array(z.string()).optional(), disabled_tools: z.array(z.string()).optional(),
  timeout: z.union([z.number(), z.object({
    startup: z.number().optional(), catalog: z.number().optional(), execution: z.number().optional(),
  }).strict()]).optional(),
  startup_timeout_sec: z.number().optional(),
  tool_timeout_sec: z.number().optional(), oauth: importedOAuth.optional(),
}).strict();

function reference(key: string) {
  if (!/^[A-Za-z_]\w*$/.test(key)) throw new Error();
  return "${env:" + key + "}";
}

function normalize(name: string, raw: unknown): Draft {
  const s = source.parse(raw);
  const access = s.enabled_tools || s.disabled_tools
    ? { enabledTools: s.enabled_tools, disabledTools: s.disabled_tools } : undefined;
  const limits = typeof s.timeout === "number" ? { startup: s.timeout, execution: s.timeout } : s.timeout;
  const options = {
    startupTimeoutMs: s.startup_timeout_sec === undefined ? limits?.startup : s.startup_timeout_sec * 1000,
    toolTimeoutMs: s.tool_timeout_sec === undefined ? limits?.execution : s.tool_timeout_sec * 1000,
    catalogTimeoutMs: limits?.catalog, pool: s.pool,
  };
  if (s.command && !s.oauth && !s.url && !s.headers && !s.http_headers && !s.env_http_headers &&
      !s.bearer_token_env_var && (!s.type || ["local", "stdio"].includes(s.type))) {
    if ((s.env && s.environment) || (Array.isArray(s.command) && s.args)) throw new Error();
    const [command, ...args] = typeof s.command === "string" ? [s.command, ...s.args ?? []] : s.command;
    const env = { ...s.environment, ...s.env };
    for (const key of s.env_vars ?? []) {
      if (key in env) throw new Error();
      env[key] = reference(key);
    }
    if (s.cwd && !isMcpWorkingDirectory(s.cwd)) throw new ImportProblem("Choose an absolute working directory before importing.");
    return draft.parse({ name, access, config: { type: "stdio", command, args, env, cwd: s.cwd, ...options } });
  }
  if (!s.url || s.cwd || s.command || s.args || s.env || s.environment || s.env_vars ||
      s.type === "local" || s.type === "stdio" || (s.headers && s.http_headers)) throw new Error();
  const headers = { ...s.headers, ...s.http_headers };
  function add(key: string, value: string) {
    if (Object.keys(headers).some(k => k.toLowerCase() === key.toLowerCase())) throw new Error();
    headers[key] = value;
  }
  if (s.bearer_token_env_var) add("Authorization", "Bearer " + reference(s.bearer_token_env_var));
  for (const [key, variable] of Object.entries(s.env_http_headers ?? {})) add(key, reference(variable));
  return draft.parse({ name, access, config: { type: "http", url: s.url, headers, oauth: s.oauth, ...options } });
}

/** Parse locally. No lookups, network or launches during review. */
export function importMcp(text: string, existing: readonly string[]) {
  if (text.length > 256000) throw new Error();
  const errors: ParseError[] = [];
  const root = z.record(z.unknown()).parse(/^\s*(?:\{|\/)/.test(text)
    ? jsonc(text, errors, { allowTrailingComma: true }) : toml(text));
  if (errors.length) throw new Error();
  if ("tools" in root || "permission" in root || "permissions" in root) {
    throw new ImportProblem("This file includes tool or permission rules that Desktop cannot enforce. Review those rules before copying individual server definitions.");
  }
  const block = z.record(z.unknown()).parse(root.mcpServers ?? root.mcp_servers ?? root.mcp);
  const entries = Object.entries(z.record(z.unknown()).parse(
    root.mcp && block.servers ? block.servers : block,
  ));
  if (!entries.length) throw new Error();
  if (entries.length > 256) throw new ImportProblem("Review up to 256 servers at a time.");
  const choices: Draft[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const [name, raw] of entries) {
    if (existing.includes(name)) {
      skipped.push({ name, reason: "Already saved" });
      continue;
    }
    try {
      choices.push(normalize(name, raw));
    } catch (error) {
      if (error instanceof ImportProblem) {
        skipped.push({ name, reason: error.message });
        continue;
      }
      const keys = raw && typeof raw === "object" ? Object.keys(raw) : [];
      const reason = keys.includes("oauth") && (raw as { oauth?: unknown }).oauth !== false
        ? "Unsupported OAuth settings. Use public HTTPS, a public client ID and optional scopes without client secrets or Authorization headers."
        : keys.some(key => /tools|permission|approval/.test(key))
          ? "Custom tool or permission rules"
          : "Invalid name, transport or unsupported settings";
      skipped.push({ name, reason });
    }
  }
  return { choices, skipped, overrides: Boolean(root.projectSettingsOverrides) };
}

export class ImportProblem extends Error {}
