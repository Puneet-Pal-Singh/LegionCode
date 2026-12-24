import { redactIntegrationValue } from "@legioncode/sdk";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import { loginVariables } from "./login-environment";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { privateArgument, tool, variable, type Configuration, type Server } from "../../shared/mcp";

import { oauthFetch } from "./oauthNetwork";

export type Authorize = (signal: AbortSignal, force: boolean) => Promise<string>;

export class McpProblem extends Error {}

async function connectOptions(config: Configuration, signal: AbortSignal, authorize?: Authorize) {
  const login = await loginVariables(config, signal).catch(() => {
    throw new McpProblem("Cannot load login environment. Use bash, zsh or sh, or disable login environment.");
  });
  signal.throwIfAborted();
  const secrets = new Set<string>();
  const sensitive = /token|password|secret|key|auth|credential|passwd|cookie|pin/i;
  function expand(template: string, envName?: string) {
    return template.replace(variable, (reference, first, fallback, second) => {
      const key = first ?? second;
      const resolved = login.get(key) || (Object.hasOwn(process.env, key) && process.env[key]) || fallback;
      if (resolved === undefined)
        throw new McpProblem(`Set ${key} before launching Desktop or supply the value in this server’s settings.`);
      // A standalone process switch follows the same rule as a literal value.
      // Keep credentials, headers and parts of interpolated strings protected.
      if (!envName || reference !== template || sensitive.test(key) || sensitive.test(envName) ||
          !/^(?:[0-9]{1,5}|true|false|off|on)$/i.test(resolved)) secrets.add(resolved);
      return resolved;
    });
  }
  function values(entries: Record<string, string>) {
    return Object.fromEntries(Object.entries(entries).map(([key, template]) => {
      const value = expand(template, config.type === "stdio" ? key : undefined);
      // Avoid treating short non-sensitive process switches (e.g. DEBUG=1)
      // as substrings of every tool schema.
      if (config.type === "http" || value.length >= 6 || sensitive.test(key))
        secrets.add(value);
      if (/^Bearer /i.test(value)) secrets.add(value.slice(7));
      return [key, value];
    }));
  }
  let longestFirst: string[] = [];
  function redact(text: string) {
    // Values are only added, including when an OAuth grant rotates.
    if (longestFirst.length !== secrets.size) longestFirst = [...secrets].sort((a, b) => b.length - a.length);
    for (const secret of longestFirst) {
      if (secret) text = text.replaceAll(secret, "[redacted]");
    }
    return text;
  }
  if (config.type === "stdio") {
    const args = config.args.map(arg => expand(arg));
    for (const index of args.keys()) {
      const secret = privateArgument(args, index);
      if (secret?.value) secrets.add(secret.value);
    }
    // SDK adds its minimal OS allowlist. Never inherit Desktop's full environment.
    const cwd = config.cwd ? expand(config.cwd) : tmpdir();
    if (!isAbsolute(cwd)) throw new McpProblem("Choose an absolute working directory.");
    const path = login.get("PATH");
    const transport = new StdioClientTransport({
      command: expand(config.command), args,
      env: { ...(path ? { PATH: path } : {}), ...values(config.env) },
      cwd, stderr: "ignore", maxBufferSize: 1024 * 1024,
    });
    return { transport, redact };
  }
  const url = new URL(expand(config.url));
  if (url.username || url.password || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new McpProblem("Use HTTPS or loopback HTTP without embedded credentials or fragments.");
  }
  for (const [key, value] of url.searchParams) {
    // Literal feature switches and version numbers also occur in JSON
    // schemas. Keep every other query value and all substitutions protected.
    if (/^(?:version|api[-_]?version|v|debug|enabled|limit|page|offset)$/i.test(key) &&
        /^(?:v?\d{1,5}(?:\.\d{1,5}){0,2}|true|false|on|off)$/i.test(value)) continue;
    secrets.add(value);
  }
  const secure = config.oauth && oauthFetch(url.origin, signal);
  let initializing = true;
  let refreshing: Promise<string> | undefined;
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: values(config.headers) },
    fetch: async (input, init) => {
      if (secure) {
        if (!authorize || new URL(input).href !== url.href) throw new McpProblem("Sign in to this server first.");
        const first = initializing;
        initializing = false;
        const send = async (force: boolean) => {
          // A live transport can outlast its access token. Share only the
          // in-flight lookup so a rotated grant is used by the next request.
          refreshing ??= authorize(signal, force).finally(() => { refreshing = undefined; });
          const token = await refreshing;
          signal.throwIfAborted();
          secrets.add(token);
          const headers = new Headers(init?.headers);
          headers.set("authorization", "Bearer " + token);
          return secure(input, { ...init, headers });
        };
        let result = await send(false);
        // Only initialization is safe to retry. Never replay tool invocations.
        if (first && result.status === 401) {
          await result.body?.cancel();
          result = await send(true);
        }
        if (result.status === 401 || result.status === 403) {
          await result.body?.cancel();
          throw new McpProblem("Check access and sign in again.");
        }
        return result;
      }
      const response = await fetch(input, {
        ...init, redirect: "error",
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      });
      if (!response.body) return response;
      let bytes = 0;
      const body = response.body.pipeThrough(new TransformStream({
        transform(chunk: Uint8Array, controller) {
          bytes += chunk.length;
          if (bytes > 1024 * 1024) throw new Error("Oversized MCP response");
          controller.enqueue(chunk);
        },
      }));
      return new Response(body, response);
    },
  });
  return { transport, redact };
}

export type Operation<T> = (client: Client, signal: AbortSignal, redact: (value: string) => string) => Promise<T>;

export async function openServer(config: Configuration, parent: AbortSignal, authorize?: Authorize) {
  const stop = new AbortController();
  const startup = config.startupTimeoutMs ?? 8000;
  const signal = AbortSignal.any([parent, AbortSignal.timeout(startup)]);
  const abort = () => stop.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  const client = new Client({ name: "legioncode-desktop", version: "1" });
  try {
    const { transport, redact } = await connectOptions(config, stop.signal, authorize);
    signal.throwIfAborted();
    client.onclose = abort;
    await client.connect(transport, { timeout: startup, signal });
    signal.throwIfAborted();
    let closing: Promise<void> | undefined;
    async function shutdown() {
      if (transport instanceof StreamableHTTPClientTransport && transport.sessionId && !stop.signal.aborted) {
        const timer = setTimeout(abort, 1000);
        await transport.terminateSession().catch(() => undefined);
        clearTimeout(timer);
      }
      abort();
      await client.close().catch(() => undefined);
    }
    return {
      client, redact, abort, signal: stop.signal,
      close: () => closing ??= shutdown(),
    };
  } catch (error) {
    abort();
    await client.close().catch(() => undefined);
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function discover(client: Client, signal: AbortSignal, redact: (s: string) => string, timeout = 8000) {
  const result: Server["tools"] = [];
  const caps = client.getServerCapabilities();
  if (!caps?.tools && (caps?.prompts || caps?.resources)) return result;
  let cursor: string | undefined;
  for (let page = 0; page < 8; page++) {
    const list = await client.listTools({ cursor }, { signal, timeout });
    for (const item of list.tools) {
      // Only advertise tools that accept synchronous calls.
      if (item.execution?.taskSupport === "required") continue;
      const schema = JSON.stringify(item.inputSchema);
      if (redact(schema) !== schema || redact(item.name) !== item.name ||
          result.some(t => t.name === item.name)) throw new McpProblem("Ambiguous or sensitive tool metadata.");
      result.push(tool.parse({ name: item.name, description: redact(item.description ?? "").slice(0,512), schema }));
    }
    if (result.length > 200 || JSON.stringify(result).length > 256000)
      throw new McpProblem("This server's catalog exceeds the review limit.");
    cursor = list.nextCursor;
    if (!cursor) return result;
  }
  throw new McpProblem("Too many pages of tools.");
}

export function invoke(server: Server, name: string, args: Record<string, unknown>): Operation<string> {
  return async (client, signal, redact) => {
    const current = (await discover(client, signal, redact, server.config.catalogTimeoutMs)).find(t => t.name === name);
    const approved = server.tools.find(t => t.name === name);
    if (!server.enabled || !current || !approved || JSON.stringify(current) !== JSON.stringify(approved))
      throw new McpProblem("Tool changed. Refresh and confirm it in Settings.");
    signal.throwIfAborted();
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, undefined,
      { signal, timeout: server.config.toolTimeoutMs ?? 20000 }));
    if (result.isError) throw new McpProblem("The server reported a tool error.");
    // Preserve both MCP channels. Never forward private _meta, binary bodies or resource data.
    const content = result.content.map(item =>
      item.type === "text" ? { type: "text", text: item.text } : { type: item.type, omitted: true },
    );
    const text = JSON.stringify({ structuredContent: result.structuredContent, content }, (key, value) =>
      redactIntegrationValue(key, typeof value === "string" ? redact(value) : value));
    const safe = redact(text);
    return safe.length <= 32000 ? safe : safe.slice(0, 31980) + "\n[truncated]";
  };
}
