import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UriTemplate } from "@modelcontextprotocol/sdk/shared/uriTemplate.js";
import { isDeepStrictEqual } from "node:util";
import { contentItem, contentReply, type ContentItem, type ContentRequest, type ContentReply } from "../../shared/mcp-content";
import { McpProblem } from "./connection";

// Only advertise identifiers the server actually publishes and the user can
// review. Never dereference resource URLs in Desktop itself.
async function list(client: Client, signal: AbortSignal, redact: (value: string) => string, timeout = 8000) {
  const caps = client.getServerCapabilities();
  const items: ContentItem[] = [];
  let limited = false;
  function offer(entry: ContentItem) {
    const parsed = contentItem.safeParse(entry);
    const raw = JSON.stringify(entry);
    if (!parsed.success || new Set(entry.fields.map(field => field.name)).size !== entry.fields.length ||
        redact(raw) !== raw || items.some(i => i.id === entry.id && i.kind === entry.kind)) {
      limited = true;
      return;
    }
    items.push(parsed.data);
  }
  for (const kind of ["prompt", "resource", "template"] as const) {
    if (kind === "prompt" ? !caps?.prompts : !caps?.resources) continue;
    let cursor: string | undefined;
    let count = 0;
    for (let page = 0; page < 4; page++) {
      const options = { signal, timeout };
      if (kind === "prompt") {
        const result = await client.listPrompts({ cursor }, options);
        for (const p of result.prompts) {
          if (++count > 100) break;
          offer({ kind, id: p.name, label: p.name, description: (p.description ?? "").slice(0, 512),
            fields: (p.arguments ?? []).map(a => ({
              name: a.name, required: Boolean(a.required), description: (a.description ?? "").slice(0, 256),
            })) });
        }
        cursor = result.nextCursor;
      } else if (kind === "resource") {
        const result = await client.listResources({ cursor }, options);
        for (const r of result.resources) {
          if (++count > 100) break;
          offer({ kind, id: r.uri, label: r.name, description: (r.description ?? "").slice(0, 512), fields: [] });
        }
        cursor = result.nextCursor;
      } else {
        const result = await client.listResourceTemplates({ cursor }, options).catch(() => undefined);
        if (!result) break;
        for (const t of result.resourceTemplates) {
          if (++count > 100) break;
          try {
            const fields = [...new Set(new UriTemplate(t.uriTemplate).variableNames)]
              .map(name => ({ name, required: false, description: "" }));
            offer({ kind, id: t.uriTemplate, label: t.name, description: (t.description ?? "").slice(0, 512), fields });
          } catch { limited = true; }
        }
        cursor = result.nextCursor;
      }
      if (!cursor || count >= 100) break;
    }
    if (cursor || count > 100) limited = true;
  }
  return { items, limited };
}

export async function browseContent(client: Client, signal: AbortSignal, redact: (value: string) => string,
  read: ContentRequest["read"], catalogTimeout?: number, timeout = 10000): Promise<ContentReply> {
  const catalog = await list(client, signal, redact, catalogTimeout);
  signal.throwIfAborted();
  if (!read) return contentReply.parse(catalog);
  const item = catalog.items.find(candidate => isDeepStrictEqual(candidate, read.item));
  const args = read.values;
  if (!item || Object.keys(args).some(key => !item.fields.some(f => f.name === key)) ||
      item.fields.some(f => f.required && !args[f.name]))
    throw new McpProblem("The selection changed or a required field is missing. Reload the list.");
  const options = { signal, timeout };
  signal.throwIfAborted();
  let text: string;
  if (item.kind === "prompt") {
    const result = await client.getPrompt({ name: item.id, arguments: args }, options);
    text = result.messages.flatMap(({ role, content }) =>
      content.type === "text" ? [role + "\n" + content.text] : []).join("\n\n");
  } else {
    const uri = item.kind === "template" ? new UriTemplate(item.id).expand(args) : item.id;
    const result = await client.readResource({ uri }, options);
    text = result.contents.flatMap(r => "text" in r && typeof r.text === "string" ? [r.text] : []).join("\n\n");
  }
  if (!text.trim()) throw new McpProblem("No text returned. Only text can be added to your draft.");
  const safe = redact(text);
  return { preview: safe.length <= 16000 ? safe : safe.slice(0, 15980) + "\n[truncated]" };
}
