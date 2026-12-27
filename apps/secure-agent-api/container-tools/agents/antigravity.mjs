import { Readable, Writable } from "node:stream";
import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { client, methods, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";
import { models, text, withProcess } from "./native.mjs";

const authMethod = "gemini-api-key";

function modelSelection(options, input) {
  const selectors = options?.filter((entry) => entry.id === "model");
  if (selectors?.length !== 1 || selectors[0].type !== "select")
    throw new Error("Ambiguous Antigravity model selector");
  const option = selectors[0];
  const choices = option.options.flatMap((choice) => choice.options ?? [choice]);
  const catalog = models(choices.map((choice) => ({ id: choice.value, label: choice.name })), input);
  if (catalog.models.some(({ label }) => !label.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(label)))
    throw new Error("Invalid Antigravity model label");
  return { catalog, current: option.currentValue };
}

export async function antigravity(input) {
  input.signal.throwIfAborted();
  if (input.harness !== "antigravity" || input.provider !== "google" || !input.apiKey)
    throw new Error("Gemini API key required");
  // The runner owns a fresh HOME. Never reuse a profile or inherit other auth routes.
  const { HOME, PATH, LANG } = input.env;
  if (input.cwd !== join(HOME, "work")) throw new Error("Unexpected Antigravity workspace");
  const workspace = await lstat(input.cwd);
  if (!workspace.isDirectory() || (await readdir(input.cwd)).length)
    throw new Error("Expected an empty Antigravity workspace");
  const home = join(HOME, "gemini");
  const profile = join(home, "antigravity-acp");
  await mkdir(home, { mode: 0o700 });
  await mkdir(profile, { mode: 0o700 });
  await writeFile(join(profile, "settings.json"), JSON.stringify({ auth: { type: authMethod } }),
    { mode: 0o600, flag: "wx" });
  const args = ["acp", "--gemini-dir", home, "--app-data-dir", "antigravity-acp", "--disable-telemetry",
    "--sandbox", "--include-default-customizations=false"];
  const env = { GEMINI_HOME: home, GEMINI_API_KEY: input.apiKey, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  const result = await withProcess({ ...input, env: { HOME, PATH, LANG } }, args, env,
    (child) => runSession(child, input));
  const after = await lstat(input.cwd);
  if (!after.isDirectory() || after.dev !== workspace.dev || after.ino !== workspace.ino ||
      (await readdir(input.cwd)).length) throw new Error("Unexpected Antigravity workspace changes");
  input.signal.throwIfAborted();
  return result;
}

async function runSession(child, input) {
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout),
    { maxMessageBytes: 1024 * 1024 });
  let sessionId;
  let prompting = false;
  let observedModel;
  let messageId;
  let output = "";
  let invalid = false;
  const rejectSession = () => {
    invalid = true;
    child.kill("SIGKILL");
  };
  const check = () => {
    input.signal.throwIfAborted();
    if (invalid) throw new Error("Unexpected Antigravity session activity");
  };
  const acp = client({ name: "legioncode" })
    .onRequest(methods.client.session.requestPermission, () => {
      invalid = true;
      return { outcome: { outcome: "cancelled" } };
    })
    .onRequest("*", () => {
      invalid = true;
      throw RequestError.requestCancelled();
    })
    .onNotification(methods.client.session.update, ({ params }) => {
      // Metadata may arrive before session/new resolves. Bind it to that response too.
      sessionId ??= params.sessionId;
      if (sessionId !== params.sessionId) return rejectSession();
      const update = params.update;
      switch (update.sessionUpdate) {
        case "tool_call":
        case "tool_call_update":
        case "subagent_update":
          return rejectSession();
        case "config_option_update":
          try {
            observedModel = modelSelection(update.configOptions, input).current;
            if (prompting && observedModel !== input.task.modelId) rejectSession();
          } catch { rejectSession(); }
          return;
        case "agent_message_chunk":
          if (!prompting || update.content.type !== "text" || output.length + update.content.text.length > 96_000)
            return rejectSession();
          messageId ??= update.messageId;
          if (update.messageId != null && messageId !== update.messageId) return rejectSession();
          output += update.content.text;
      }
    });
  return acp.connectWith(stream, async (peer) => {
    const agent = methods.agent;
    const info = await peer.request(agent.initialize, {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "legioncode", version: "0.1.0" },
    });
    check();
    if (info.protocolVersion !== 1 || info.agentInfo?.name !== "Antigravity ACP Server" ||
        info.agentInfo.version !== "1.5.29" || !info.agentCapabilities?.sessionCapabilities?.close ||
        info.authMethods?.filter((entry) => entry.id === authMethod).length !== 1)
      throw new Error("Unsupported Antigravity runtime");
    await peer.request(agent.authenticate, { methodId: authMethod });
    check();
    const session = await peer.request(agent.session.new, { cwd: input.cwd, mcpServers: [] });
    if (!session.sessionId || session.sessionId.length > 256 || /[\s\p{Cc}]/u.test(session.sessionId) ||
        (sessionId !== undefined && sessionId !== session.sessionId))
      throw new Error("Invalid Antigravity session");
    sessionId = session.sessionId;
    try {
      check();
      const { catalog, current } = modelSelection(session.configOptions, input);
      if (observedModel !== undefined && observedModel !== current) throw new Error("Conflicting Antigravity model");
      if (!input.task) return catalog;
      const { modelId, prompt } = input.task;
      if (current !== modelId) {
        observedModel = undefined;
        const set = await peer.request(agent.session.setConfigOption, { sessionId, configId: "model", value: modelId });
        check();
        if (modelSelection(set.configOptions, input).current !== modelId ||
            (observedModel !== undefined && observedModel !== modelId)) throw new Error("Antigravity model changed");
      }
      prompting = true;
      const result = await peer.request(agent.session.prompt, { sessionId, prompt: [{ type: "text", text: prompt }] });
      check();
      if (result.stopReason !== "end_turn") throw new Error("Incomplete Antigravity response");
      return { output: text.parse(output) };
    } finally {
      prompting = false;
      if (!input.signal.aborted && !child.killed) await peer.request(agent.session.close, { sessionId });
      check();
    }
  });
}
