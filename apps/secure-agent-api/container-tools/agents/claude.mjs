import { query } from "@anthropic-ai/claude-agent-sdk";
import { models, text } from "./native.mjs";

export async function claude(input) {
  const abortController = new AbortController();
  const stop = () => abortController.abort();
  input.signal.throwIfAborted();
  input.signal.addEventListener("abort", stop, { once: true });
  // Keep model discovery off the billable prompt path.
  let deliver;
  const request = new Promise((resolve) => { deliver = resolve; });
  async function* messages() {
    const content = await request;
    if (content) yield { type: "user", session_id: "", parent_tool_use_id: null, message: { role: "user", content } };
  }
  const sdk = query({
    prompt: messages(),
    options: {
      abortController, cwd: input.cwd, pathToClaudeCodeExecutable: input.executable,
      env: { ...input.env, ANTHROPIC_API_KEY: input.apiKey, CLAUDE_CONFIG_DIR: input.env.HOME + "/profile",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
      ...(input.task ? { model: input.task.modelId } : {}),
      tools: [], settingSources: [], strictMcpConfig: true, mcpServers: {},
      permissionMode: "dontAsk", persistSession: false, maxTurns: 1,
    },
  });
  try {
    const available = await sdk.supportedModels();
    const catalog = models(available.map((entry) => ({ id: entry.value, label: entry.displayName })), input);
    if (!input.task) return catalog;
    deliver(input.task.prompt);
    for await (const message of sdk) {
      if (message.type !== "result") continue;
      if (message.subtype !== "success" || message.is_error) throw new Error("Claude request rejected");
      return { output: text.parse(message.result) };
    }
    throw new Error("Claude response incomplete");
  } finally {
    deliver(null);
    input.signal.removeEventListener("abort", stop);
    sdk.close();
  }
}
