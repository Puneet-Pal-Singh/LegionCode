import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { browserTransport } from "./browserTransport";
import { McpNotice } from "./endpoint";
import type { Entry, Operation } from "./operations";

export async function discover(endpoint: string, token: string, signal: AbortSignal) {
  const client = new Client({ name: "legioncode-web", version: "1.0.0" });
  const transport = browserTransport(endpoint, token, signal);
  const options = { signal, timeout: 30000 };
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    // Client.close only disconnects the transport. Release any server-side
    // session as well, including when a user dismisses the catalog.
    if (transport.sessionId) void transport.terminateSession().catch(() => undefined);
    void client.close().catch(() => undefined);
  }
  signal.throwIfAborted();
  signal.addEventListener("abort", close, { once: true });
  try {
    await client.connect(transport, options);
    const capabilities = client.getServerCapabilities();
    const entries: Entry[] = [];
    let partial = false;
    for (const kind of ["tools", "prompts", "resources"] as const) {
      if (!capabilities?.[kind]) continue;
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const params = cursor ? { cursor } : {};
        if (kind === "tools") {
          // Validate MCP wire data without compiling a remote outputSchema as code.
          const result = await client.request({ method: "tools/list", params }, ListToolsResultSchema, options);
          for (const tool of result.tools) {
            if (tool.execution?.taskSupport === "required") { partial = true; continue; }
            entries.push({ kind: "tool", name: tool.name, description: tool.description, schema: tool.inputSchema });
          }
          cursor = result.nextCursor;
        } else if (kind === "resources") {
          const result = await client.listResources(params, options);
          for (const { name, description, uri } of result.resources)
            entries.push({ kind: "resource", name, description, uri });
          cursor = result.nextCursor;
        } else {
          const result = await client.listPrompts(params, options);
          for (const prompt of result.prompts) {
            const fields = prompt.arguments ?? [];
            entries.push({ kind: "prompt", name: prompt.name, description: prompt.description, schema: {
              type: "object",
              properties: Object.fromEntries(fields.map(field =>
                [field.name, { type: "string", description: field.description }])),
              required: fields.filter(field => field.required).map(field => field.name),
            } });
          }
          cursor = result.nextCursor;
        }
        if (!cursor) break;
        if (page === 4 || entries.length >= 250) { partial = true; break; }
      }
    }
    if (token && JSON.stringify(entries).includes(token))
      throw new McpNotice("Server echoed a credential. Catalog blocked.");
    return {
      entries: entries.slice(0, 250), partial: partial || entries.length > 250,
      async execute(operation: Operation) {
        signal.throwIfAborted();
        let text: string;
        let failed = false;
        if (operation.method === "tools/call") {
          const result = await client.request(operation, CallToolResultSchema, options);
          failed = Boolean(result.isError);
          const parts = result.content.map(content => {
            if (content.type === "text") return content.text;
            if (content.type === "resource" && "text" in content.resource) return content.resource.text;
            return "[Non-text content omitted]";
          });
          if (result.structuredContent) parts.push(JSON.stringify(result.structuredContent, null, 2));
          text = parts.join("\n");
        } else if (operation.method === "prompts/get") {
          const result = await client.getPrompt(operation.params, options);
          text = result.messages.map(({ content }) =>
            content.type === "text" ? content.text : "[Non-text content omitted]").join("\n");
        } else {
          const result = await client.readResource(operation.params, options);
          text = result.contents.map(item => "text" in item ? item.text : "[Binary resource omitted]").join("\n");
        }
        if (token && text.includes(token)) throw new McpNotice("Server echoed a credential. Result blocked.");
        return { text: text.slice(0, 16000), truncated: text.length > 16000, failed };
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

export type Catalog = Awaited<ReturnType<typeof discover>>;
