import { z } from "zod";
import { lines, models, text, withProcess } from "./native.mjs";

// Only one request is outstanding. A transport closure never resends a prompt.
async function* frames(child) {
  for await (const line of lines(child)) {
    if (line.length > 4_194_304) throw new Error("Oversized Codex frame");
    const frame = JSON.parse(line);
    if (frame.id != null && frame.method) {
      child.stdin.write(JSON.stringify({ id: frame.id, error: { code: -32601, message: "Unsupported request" } }) + "\n");
      continue;
    }
    yield frame;
  }
  throw new Error("Codex stream closed");
}

export async function codex(input) {
  const args = ["app-server", "-c", 'model_provider="openai"'];
  if (input.apiKey) args.push("-c", 'cli_auth_credentials_store="ephemeral"', "-c", 'forced_login_method="api"');
  return withProcess(input, args, {}, async (child) => {
    const stream = frames(child);
    const notifications = [];
    let id = 0;
    const write = (frame) => child.stdin.write(JSON.stringify(frame) + "\n");
    const request = async (method, params) => {
      write({ id: ++id, method, params });
      for (;;) {
        const { value: frame } = await stream.next();
        if (frame.id === id && !frame.error) return frame.result;
        if (frame.id != null || notifications.length >= 512) throw new Error("Codex RPC failed");
        if (frame.method === "item/completed" || frame.method === "turn/completed") notifications.push(frame);
      }
    };
    await request("initialize", { clientInfo: { name: "legioncode", version: "0.1.0" }, capabilities: { experimentalApi: false } });
    write({ method: "initialized" });
    if (input.apiKey) await request("account/login/start", { type: "apiKey", apiKey: input.apiKey });
    const { account } = await request("account/read", { refreshToken: false });
    if (!account || (input.apiKey && account.type !== "apiKey")) throw new Error("Codex login required");
    const rows = [];
    let cursor = null;
    do {
      const page = await request("model/list", { cursor, limit: 100, includeHidden: false });
      for (const item of page.data) rows.push({ id: item.model, label: item.displayName || item.model });
      if (rows.length > 2000 || (page.nextCursor && !page.data.length)) throw new Error("Invalid model page");
      cursor = page.nextCursor;
    } while (cursor);
    const catalog = models(rows, input);
    if (!input.task) return catalog;
    const { modelId, prompt } = input.task;
    const thread = await request("thread/start", {
      model: modelId, modelProvider: "openai", cwd: input.cwd, ephemeral: true,
      approvalPolicy: "never", sandbox: "read-only",
    });
    const threadId = z.string().min(1).parse(thread.thread.id);
    if (thread.model !== modelId || thread.modelProvider !== "openai" || thread.sandbox.type !== "readOnly")
      throw new Error("Codex configuration changed");
    const started = await request("turn/start", { threadId, input: [{ type: "text", text: prompt, text_elements: [] }] });
    const turnId = z.string().min(1).parse(started.turn.id);
    const output = [];
    for (;;) {
      const frame = notifications.shift() ?? (await stream.next()).value;
      const data = frame.params;
      if (data?.threadId !== threadId) continue;
      if (frame.method === "item/completed" && data.turnId === turnId &&
          data.item.type === "agentMessage" && data.item.phase !== "commentary") output.push(data.item.text);
      if (frame.method === "turn/completed" && data.turn.id === turnId) {
        if (data.turn.status !== "completed") throw new Error("Codex turn failed");
        return { output: text.parse(output.join("\n")) };
      }
    }
  });
}
