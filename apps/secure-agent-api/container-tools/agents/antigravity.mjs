import { Readable, Writable } from "node:stream";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { client, methods, ndJsonStream } from "@agentclientprotocol/sdk";
import { models, text, withProcess } from "./native.mjs";

function modelOption(options) {
  const option = options?.find((entry) => entry.id === "model" && entry.type === "select");
  if (!option) throw new Error("No Antigravity model selector");
  return option;
}

export async function antigravity(input) {
  const home = join(input.env.HOME, "gemini");
  const profile = join(home, "antigravity-acp");
  await mkdir(profile, { mode: 0o700, recursive: true });
  await writeFile(join(profile, "settings.json"), JSON.stringify({ auth: { type: "gemini-api-key" } }),
    { mode: 0o600, flag: "wx" });
  const args = ["acp", "--gemini-dir", home, "--app-data-dir", "antigravity-acp", "--disable-telemetry"];
  const env = { GEMINI_HOME: home, GEMINI_API_KEY: input.apiKey, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  return withProcess(input, args, env, async (child) => {
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    let sessionId;
    let output = "";
    const acp = client({ name: "legioncode" })
      .onRequest(methods.client.session.requestPermission, () => ({ outcome: { outcome: "cancelled" } }))
      .onNotification(methods.client.session.update, ({ params }) => {
        if (!sessionId || params.sessionId !== sessionId) return;
        const update = params.update;
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
          if (output.length + update.content.text.length > 96_000) return child.kill("SIGKILL");
          output += update.content.text;
        }
      });
    return acp.connectWith(stream, async (peer) => {
      const agent = methods.agent;
      const info = await peer.request(agent.initialize, {
        protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "legioncode", version: "0.1.0" },
      });
      if (info.protocolVersion !== 1 || info.agentInfo?.version !== "1.5.29" ||
          !info.authMethods?.some((entry) => entry.id === "gemini-api-key"))
        throw new Error("Unsupported Antigravity runtime");
      if (!input.apiKey) throw new Error("Gemini API key required");
      await peer.request(agent.authenticate, { methodId: "gemini-api-key" });
      const session = await peer.request(agent.session.new, { cwd: input.cwd, mcpServers: [] });
      sessionId = session.sessionId;
      const option = modelOption(session.configOptions);
      const choices = option.options.flatMap((choice) => choice.options ?? [choice]);
      const catalog = models(choices.map((choice) => ({ id: choice.value, label: choice.name })), input);
      if (!input.task) return catalog;
      const { modelId, prompt } = input.task;
      if (option.currentValue !== modelId) {
        const set = await peer.request(agent.session.setConfigOption, { sessionId, configId: "model", value: modelId });
        if (modelOption(set.configOptions).currentValue !== modelId) throw new Error("Antigravity model changed");
      }
      const result = await peer.request(agent.session.prompt, { sessionId, prompt: [{ type: "text", text: prompt }] });
      if (result.stopReason !== "end_turn") throw new Error("Incomplete Antigravity response");
      return { output: text.parse(output) };
    });
  });
}
