import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { OpenCode } from "@opencode/client";
import { lines, models, text, withProcess } from "./native.mjs";

// On a cold Linux host the loopback server can be ready before its location
// plugins. Only retry idempotent discovery reads, never login or prompt calls.
async function readCatalog(read, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt >= 4 || error?._tag !== "ServiceUnavailableError" || error.service !== "plugin") throw error;
      await delay(500 * (attempt + 1), undefined, { signal });
    }
  }
}

export async function opencode(input) {
  const password = randomBytes(32).toString("base64url");
  const env = {
    OPENCODE_PASSWORD: password, OPENCODE_DB: ":memory:",
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
  };
  const args = ["serve", "--stdio", "--hostname=127.0.0.1", "--port=0"];
  return withProcess(input, args, env, async (child) => {
    const reader = lines(child);
    const first = (await reader[Symbol.asyncIterator]().next()).value;
    reader.close();
    child.stdout.resume();
    if (!first || first.length > 4096) throw new Error("Missing OpenCode server");
    const url = new URL(JSON.parse(first).url);
    if (url.href !== "http://127.0.0.1:" + url.port + "/" || !url.port)
      throw new Error("Invalid OpenCode server");
    const api = OpenCode.make({
      baseUrl: url.origin,
      headers: { Authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") },
      fetch: (request, init) => fetch(request, { ...init, redirect: "error" }),
    });
    const options = { signal: input.signal };
    const server = await api.server.info(options);
    if (server.pid !== child.pid || server.version !== "2.2.5") throw new Error("Wrong OpenCode runtime");
    const location = { directory: input.cwd };
    const providerID = input.provider;
    const integrationID = providerID === "opencode-go" ? "opencode" : providerID;
    const events = api.event.subscribe({}, options)[Symbol.asyncIterator]();
    if ((await events.next()).value?.type !== "server.connected") throw new Error("No event subscription");
    if (input.apiKey) {
      const initial = await readCatalog(() => api.integration.list({ location }, options), input.signal);
      if (initial.data.some((item) => item.connections.length)) throw new Error("OpenCode profile is not empty");
      await api.integration.connect.key({ integrationID, location, key: input.apiKey, label: "LegionCode" }, options);
      let activeId;
      while (!activeId) {
        const event = (await events.next()).value;
        if (!event) throw new Error("OpenCode login interrupted");
        if (event.type !== "credential.switched") continue;
        if (event.data.integrationID !== integrationID || !event.data.credentialID)
          throw new Error("Unexpected OpenCode login");
        activeId = event.data.credentialID;
      }
      const integrations = await readCatalog(() => api.integration.list({ location }, options), input.signal);
      const connections = integrations.data.flatMap((item) => item.connections);
      const [current] = connections;
      if (connections.length !== 1 || current.type !== "credential" || current.method !== "key" ||
          current.id !== activeId || current.status !== undefined)
        throw new Error("OpenCode account changed");
    }
    const available = await readCatalog(() => api.model.list({ location, types: ["chat"] }, options), input.signal);
    const catalog = models(available.data.filter((m) => m.enabled && m.providerID === providerID && m.modelID === m.id)
      .map((m) => ({ id: m.id, label: m.name || m.id })), input);
    if (!input.task) return catalog;
    const { modelId, prompt } = input.task;
    const session = await api.session.create({
      location, model: { providerID, id: modelId },
      permissions: [{ action: "*", resource: "*", effect: "ask" }],
    }, options);
    const sessionID = session.id;
    try {
      if (session.model?.id !== modelId || session.model.providerID !== providerID)
        throw new Error("OpenCode selection changed");
      await api.session.prompt({ sessionID, text: prompt }, options);
      const output = new Map();
      for (;;) {
        const event = (await events.next()).value;
        if (!event) throw new Error("OpenCode stream closed");
        if (event.type === "credential.switched" || event.type === "credential.updated") throw new Error("OpenCode account changed");
        if (event.data?.sessionID !== sessionID) continue;
        switch (event.type) {
          case "session.model.selected":
            throw new Error("OpenCode model changed");
          case "permission.asked":
            await api.permission.reply({ sessionID, requestID: event.data.id, decision: "reject" }, options);
            break;
          case "session.text.ended":
            output.set(event.data.assistantMessageID + ":" + event.data.ordinal, event.data.text);
            break;
          case "session.execution.succeeded":
            return { output: text.parse([...output.values()].join("\n")) };
          case "session.execution.failed":
          case "session.execution.interrupted":
            throw new Error("OpenCode execution failed");
        }
      }
    } finally {
      await api.session.remove({ sessionID }, { signal: AbortSignal.timeout(3000) });
    }
  });
}
