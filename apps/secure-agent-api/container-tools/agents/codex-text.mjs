import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { z } from "zod";
import { text } from "./native.mjs";

const message = z.object({
  type: z.literal("message"), role: z.enum(["developer", "user"]),
  content: z.array(z.object({ type: z.literal("input_text"), text: z.string() })).min(1),
});
const request = z.object({
  model: z.string(), stream: z.literal(true), input: z.array(message).min(1).max(32),
});
const finalMessage = z.object({
  type: z.literal("message"), role: z.literal("assistant"), status: z.literal("completed"),
  id: z.string().min(1).max(256), phase: z.literal("final_answer").nullish(),
  content: z.tuple([z.object({ type: z.literal("output_text"), text: z.string().min(1).max(96000) })]),
});
const completed = z.object({
  object: z.literal("response"), id: z.string().min(1).max(256), model: z.string(),
  status: z.literal("completed"), error: z.null().optional(), incomplete_details: z.null().optional(),
  output: z.array(z.union([z.object({ type: z.literal("reasoning") }), finalMessage])).min(1).max(32),
});

async function boundedJson(body) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > 1024 * 1024) throw new Error("Oversized Codex payload");
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}

// Only the approved text crosses the boundary. Codex also supplies local context,
// tool definitions and metadata, none of which are part of this authorization.
async function generate({ modelId, prompt }, apiKey, signal) {
  signal.throwIfAborted();
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST", redirect: "error", signal,
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ model: modelId, input: prompt, tools: [], tool_choice: "none",
      store: false, stream: false, max_output_tokens: 32768 }),
  });
  if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type"))) {
    await response.body?.cancel();
    throw new Error("Codex provider unavailable");
  }
  const data = completed.parse(await boundedJson(response.body));
  const item = data.output.at(-1);
  if (data.model !== modelId || item.type !== "message" ||
      data.output.slice(0, -1).some((entry) => entry.type !== "reasoning") ||
      [data.id, item.id, item.content[0].text].some((value) => value.includes(apiKey))) throw new Error("Unexpected Codex result");

  // Buffer and validate the whole response before exposing any item to Codex.
  // Only relay the verified assistant message and its matching completion.
  const output = text.parse(item.content[0].text);
  const done = { ...item, content: [{ ...item.content[0], annotations: [] }] };
  const events = [
    { type: "response.output_item.done", output_index: 0, item: done },
    { type: "response.completed", response: { ...data, output: [done] } },
  ];
  return { output, stream: events.map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join("") };
}

export async function withCodexText({ apiKey, task, signal }, run) {
  const capability = randomBytes(32).toString("hex");
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  let state = "pending";
  let output;
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader("Connection", "close");
    // Decline the app-server WebSocket probe. Never upgrade or forward a GET.
    if (req.method === "GET" && req.url === "/v1/responses") return res.writeHead(426).end();
    if (req.method !== "POST" || req.url !== "/v1/responses" ||
        req.headers.authorization !== "Bearer " + capability || !task || state !== "authorized" || active.aborted) {
      return res.writeHead(403).end();
    }
    state = "spent"; // Consume before the first await, including malformed or aborted attempts.
    res.on("close", () => { if (!res.writableFinished) lifetime.abort(); });
    try {
      const body = request.parse(await boundedJson(req));
      const last = body.input.at(-1);
      if (body.model !== task.modelId || last.role !== "user" ||
          last.content.length !== 1 || last.content[0].text !== task.prompt) throw new Error("Codex request changed");
      const result = await generate(task, apiKey, active);
      active.throwIfAborted();
      output = result.output;
      res.writeHead(200, { "Content-Type": "text/event-stream" }).end(result.stream);
    } catch {
      lifetime.abort();
      res.destroy();
    }
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    active.throwIfAborted();
    const base = "http://127.0.0.1:" + server.address().port + "/v1";
    const authorize = () => {
      if (!task || state !== "pending") throw new Error("Unexpected Codex turn");
      state = "authorized";
    };
    const result = await run({ base, capability, signal: active, authorize });
    active.throwIfAborted();
    if (task && (!output || result.output !== output)) throw new Error("Unverified Codex output");
    return result;
  } finally {
    lifetime.abort();
    server.close();
    server.closeAllConnections();
  }
}
