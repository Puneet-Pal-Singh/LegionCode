import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { tool, variable, type Configuration, type Server } from "../../shared/mcp";

export class McpProblem extends Error {}

function connectOptions(config: Configuration, signal: AbortSignal) {
  const secrets = new Set<string>();
  const sensitive = /token|password|secret|key|auth|credential|passwd|cookie|pin/i;
  function expand(template: string, envName?: string) {
    return template.replace(variable, (reference, first, fallback, second) => {
      const key = first ?? second;
      const resolved = (Object.hasOwn(process.env, key) && process.env[key]) || fallback;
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
  function redact(text: string) {
    for (const secret of [...secrets].sort((a,b) => b.length - a.length)) {
      if (secret) text = text.replaceAll(secret, "[redacted]");
    }
    return text;
  }
  if (config.type === "stdio") {
    for (const [index, arg] of config.args.entries()) {
      const flag = config.args[index - 1] ?? "";
      if (/token|password|secret|api[-_]?key|authorization/i.test(flag)) secrets.add(arg);
      const inline = /(?:token|password|secret|api[-_]?key|authorization)=(.+)/i.exec(arg);
      if (inline?.[1]) secrets.add(inline[1]);
    }
    // SDK adds its minimal OS allowlist. Never inherit Desktop's full environment.
    const transport = new StdioClientTransport({
      command: expand(config.command), args: config.args.map(arg => expand(arg)), env: values(config.env),
      cwd: tmpdir(), stderr: "ignore", maxBufferSize: 1024 * 1024,
    });
    return { transport, redact };
  }
  const url = new URL(expand(config.url));
  if (url.username || url.password || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new McpProblem("Use HTTPS or loopback HTTP without embedded credentials or fragments.");
  }
  for (const value of url.searchParams.values()) secrets.add(value);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: values(config.headers) },
    fetch: async (input, init) => {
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

export async function withServer<T>(config: Configuration, parent: AbortSignal,
  run: (client: Client, signal: AbortSignal, redact: (value: string) => string) => Promise<T>) {
  const stop = new AbortController();
  const signal = AbortSignal.any([parent, stop.signal, AbortSignal.timeout(30000)]);
  signal.throwIfAborted();
  const { transport, redact } = connectOptions(config, signal);
  const client = new Client({ name: "legioncode-desktop", version: "1" });
  try {
    await client.connect(transport, { timeout: 8000, signal });
    return await run(client, signal, redact);
  } finally {
    if (transport instanceof StreamableHTTPClientTransport && transport.sessionId && !signal.aborted) {
      const timer = setTimeout(() => stop.abort(), 1000);
      await transport.terminateSession().catch(() => undefined);
      clearTimeout(timer);
    }
    stop.abort();
    await transport.close();
  }
}

export async function discover(client: Client, signal: AbortSignal, redact: (s: string) => string) {
  const result: Server["tools"] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 8; page++) {
    const list = await client.listTools({ cursor }, { signal, timeout: 8000 });
    for (const item of list.tools) {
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

export async function invoke(server: Server, name: string, args: Record<string, unknown>, parent: AbortSignal) {
  return withServer(server.config, parent, async (client, signal, redact) => {
    const current = (await discover(client, signal, redact)).find(t => t.name === name);
    const approved = server.tools.find(t => t.name === name);
    if (!server.enabled || !current || !approved || JSON.stringify(current) !== JSON.stringify(approved))
      throw new McpProblem("Tool changed. Refresh and confirm it in Settings.");
    signal.throwIfAborted();
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 20000 }));
    if (result.isError) throw new McpProblem("The server reported a tool error.");
    const content = result.structuredContent ?? result.content.map(item =>
      item.type === "text" ? { type: "text", text: item.text } : { type: item.type, omitted: true },
    );
    const text = JSON.stringify(content, (_, v) => typeof v === "string" ? redact(v) : v);
    const safe = redact(text);
    return safe.length <= 32000 ? safe : safe.slice(0, 31980) + "\n[truncated]";
  });
}
