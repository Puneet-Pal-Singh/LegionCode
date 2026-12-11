import { parse as jsonc, type ParseError } from "jsonc-parser";
import { parse as toml } from "smol-toml";
import { z } from "zod";
import { draft, type Draft } from "../../shared/mcp";

const strings = z.record(z.string());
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
  timeout: z.number().optional(), startup_timeout_sec: z.number().optional(),
  tool_timeout_sec: z.number().optional(), oauth: z.literal(false).optional(),
}).strict();

function reference(key: string) {
  if (!/^[A-Za-z_]\w*$/.test(key)) throw new Error();
  return "${env:" + key + "}";
}

function normalize(name: string, raw: unknown): Draft {
  const s = source.parse(raw);
  if (s.command && !s.url && !s.headers && !s.http_headers && !s.env_http_headers &&
      !s.bearer_token_env_var && (!s.type || ["local", "stdio"].includes(s.type))) {
    if ((s.env && s.environment) || (Array.isArray(s.command) && s.args)) throw new Error();
    const [command, ...args] = typeof s.command === "string" ? [s.command, ...s.args ?? []] : s.command;
    const env = { ...s.environment, ...s.env };
    for (const key of s.env_vars ?? []) {
      if (key in env) throw new Error();
      env[key] = reference(key);
    }
    return draft.parse({ name, config: { type: "stdio", command, args, env } });
  }
  if (!s.url || s.command || s.args || s.env || s.environment || s.env_vars ||
      s.type === "local" || s.type === "stdio" || (s.headers && s.http_headers)) throw new Error();
  const headers = { ...s.headers, ...s.http_headers };
  function add(key: string, value: string) {
    if (Object.keys(headers).some(k => k.toLowerCase() === key.toLowerCase())) throw new Error();
    headers[key] = value;
  }
  if (s.bearer_token_env_var) add("Authorization", "Bearer " + reference(s.bearer_token_env_var));
  for (const [key, variable] of Object.entries(s.env_http_headers ?? {})) add(key, reference(variable));
  return draft.parse({ name, config: { type: "http", url: s.url, headers } });
}

/** Parse locally. No lookups, network or launches during review. */
export function importMcp(text: string): Draft[] {
  if (text.length > 256000) throw new Error();
  const errors: ParseError[] = [];
  const root = z.record(z.unknown()).parse(/^\s*(?:\{|\/)/.test(text)
    ? jsonc(text, errors, { allowTrailingComma: true }) : toml(text));
  if (errors.length || root.tools || root.permission) throw new Error();
  const block = z.record(z.unknown()).parse(root.mcpServers ?? root.mcp_servers ?? root.mcp);
  const entries = Object.entries(z.record(z.unknown()).parse(
    root.mcp && block.servers ? block.servers : block,
  ));
  if (!entries.length || entries.length > 24) throw new Error();
  return entries.map(([name, raw]) => normalize(name, raw));
}
