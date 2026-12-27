import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { model, models, text } from "./native.mjs";

const version = "2.1.318";
const source = "ANTHROPIC_API_KEY";
// Claude Code 2.1.318 reports these bundled entries even with plugins disabled.
const builtins = z.array(z.object({
  name: z.enum(["cc-plugin-agents-md", "cc-plugin-privacy", "cc-plugin-plugin-authoring"]),
  path: z.literal("builtin"),
  source: z.string(),
}).strict()).max(3).refine(entries =>
  entries.every(entry => entry.source === entry.name + "@builtin") &&
  new Set(entries.map(entry => entry.name)).size === entries.length);

const handshake = z.object({
  claude_code_version: z.literal(version),
  account: z.object({
    apiProvider: z.literal("firstParty"), apiKeySource: z.literal(source), tokenSource: z.literal("none"),
  }),
  hooks_applied: z.literal(true), hook_on_failure_supported: z.literal(true),
  models: z.array(z.object({
    value: model.shape.id, displayName: model.shape.label, resolvedModel: model.shape.id.optional(),
  })).min(1).max(2000),
});

export async function claude(input) {
  const { signal, task, apiKey, cwd } = input;
  signal.throwIfAborted();
  if (input.harness !== "claude" || input.provider !== "anthropic" || task?.publicFree ||
      typeof apiKey !== "string" || !/^[!-~]{1,65536}$/.test(apiKey))
    throw new Error("Claude requires an explicit Anthropic API key");
  const home = input.env.HOME;
  const profile = join(home, "profile");
  // run.mjs owns a fresh disposable home. Never reuse a login or helper.
  await mkdir(profile, { mode: 0o700 });
  signal.throwIfAborted();
  const sessionId = randomUUID();
  const uuid = randomUUID();
  const abortController = new AbortController();
  const stop = () => abortController.abort();
  let deliver;
  const request = new Promise((resolve) => { deliver = resolve; });
  async function* messages() {
    const content = await request;
    if (content && !signal.aborted)
      yield { type: "user", uuid, session_id: sessionId, parent_tool_use_id: null, message: { role: "user", content } };
  }
  let sdk;
  signal.addEventListener("abort", stop, { once: true });
  try {
    sdk = query({
      prompt: messages(),
      options: {
        abortController, cwd, sessionId, pathToClaudeCodeExecutable: input.executable,
        env: { HOME: home, PATH: input.env.PATH, LANG: input.env.LANG,
          ANTHROPIC_API_KEY: apiKey, CLAUDE_CONFIG_DIR: profile,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
        tools: [], plugins: [], settingSources: [], strictMcpConfig: true, mcpServers: {},
        extraArgs: { "disable-slash-commands": null },
        permissionMode: "dontAsk", persistSession: false, maxTurns: 1,
        hooks: { PreToolUse: [{ onFailure: "block", hooks: [async () => ({ continue: false, decision: "block" })] }] },
        canUseTool: async () => ({ behavior: "deny", interrupt: true, message: "Text only" }),
      },
    });
    // Discover independently of the requested model. A caller-supplied override
    // must never add itself to the CLI's list of supported choices.
    const { models: rows } = handshake.parse(await sdk.initializationResult());
    signal.throwIfAborted();
    const catalog = models(rows.map(({ value, displayName }) => ({ id: value, label: displayName })), {});
    if (!task) return catalog;
    const candidates = new Set(rows.filter((row) => row.value === task.modelId || row.resolvedModel === task.modelId)
      .map((row) => row.resolvedModel ?? row.value));
    if (candidates.size !== 1) throw new Error("Claude model unavailable or ambiguous");
    const [selected] = candidates;
    await sdk.setModel(selected);
    signal.throwIfAborted();
    deliver(task.prompt);
    let initialized = false;
    let answered = false;
    for await (const message of sdk) {
      signal.throwIfAborted();
      if (message.session_id !== sessionId ||
          (message.user_message_uuid !== undefined && message.user_message_uuid !== uuid) ||
          (message.user_message_uuids !== undefined &&
            (!Array.isArray(message.user_message_uuids) || message.user_message_uuids.length !== 1 ||
              message.user_message_uuids[0] !== uuid)))
        throw new Error("Claude response identity changed");
      if (message.type === "system" && message.subtype === "init") {
        if (initialized || message.claude_code_version !== version || message.apiKeySource !== source ||
            message.cwd !== cwd || message.model !== selected || message.permissionMode !== "dontAsk" ||
            !builtins.safeParse(message.plugins).success ||
            [message.tools, message.mcp_servers].some((list) => !Array.isArray(list) || list.length))
          throw new Error("Claude configuration changed");
        initialized = true;
      }
      if (message.type === "assistant") {
        if (!initialized || message.error !== undefined || message.parent_tool_use_id !== null ||
            message.message.model !== selected || message.message.content.some((block) =>
              !["text", "thinking", "redacted_thinking"].includes(block.type)))
          throw new Error("Unexpected Claude assistant response");
        answered = true;
      }
      if (message.type !== "result") continue;
      if (!answered || message.user_message_uuid !== uuid || message.subtype !== "success" ||
          message.is_error !== false || message.num_turns !== 1 || message.local_command !== undefined ||
          message.deferred_tool_use !== undefined || !Array.isArray(message.permission_denials) ||
          message.permission_denials.length || !Object.hasOwn(message.modelUsage, selected) ||
          Object.values(message.modelUsage).some((row) => row.provider !== undefined && row.provider !== "firstParty"))
        throw new Error("Claude request rejected");
      return { output: text.parse(message.result) };
    }
    throw new Error("Claude response incomplete");
  } finally {
    deliver(null);
    signal.removeEventListener("abort", stop);
    sdk?.close();
  }
}
