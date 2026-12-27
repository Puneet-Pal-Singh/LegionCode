import { publicZenModels } from "./zen-public.mjs";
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

// The pinned v2 API names Zen "opencode". Go has its own key integration.
// Never use the anonymous Zen catalog as evidence for a different account.
const providers = new Map([["opencode-zen", "opencode"], ["opencode-go", "opencode-go"], ["openai", "openai"]]);

function zeroPrice(cost) {
  return Array.isArray(cost) && cost.some((rate) => rate?.tier === undefined) &&
    cost.every((rate) => rate?.input === 0 && rate.output === 0 &&
      rate.cache?.read === 0 && rate.cache.write === 0);
}

export async function opencode(input) {
  const providerID = providers.get(input.provider);
  const zen = input.provider === "opencode-zen";
  if (!providerID || (zen ? input.apiKey !== undefined : !input.apiKey) ||
      (input.task && zen !== !!input.task.publicFree)) throw new Error("Invalid OpenCode route");
  const integrationID = providerID;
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
    const events = api.event.subscribe({}, options)[Symbol.asyncIterator]();
    if ((await events.next()).value?.type !== "server.connected") throw new Error("No event subscription");
    const connections = async () => {
      const result = await readCatalog(() => api.integration.list({ location }, options), input.signal);
      const matching = result.data.filter((item) => item.id === integrationID);
      if (result.location.directory !== location.directory || matching.length !== 1 ||
          result.data.some((item) => item.id !== integrationID && item.connections.length))
        throw new Error("Unexpected OpenCode integration");
      return matching[0].connections;
    };
    if ((await connections()).length) throw new Error("OpenCode profile is not empty");
    if (!zen) {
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
      const accounts = await connections();
      const [current] = accounts;
      if (accounts.length !== 1 || current.type !== "credential" || current.method !== "key" ||
          current.id !== activeId || current.label !== "LegionCode" || current.status !== undefined)
        throw new Error("OpenCode account changed");
    }
    const routes = await readCatalog(() => api.provider.list({ location }, options), input.signal);
    const selected = routes.data.filter((item) => item.id === providerID);
    if (routes.location.directory !== location.directory || selected.length !== 1 ||
        selected[0].integrationID !== integrationID || !["auto", "enabled"].includes(selected[0].activation) ||
        (selected[0].canonical !== undefined && selected[0].canonical !== providerID))
      throw new Error("Unexpected OpenCode provider");
    const available = await readCatalog(() => api.model.list({ location, types: ["chat"] }, options), input.signal);
    if (available.location.directory !== location.directory) throw new Error("Unexpected OpenCode catalog");
    // Re-read prices on generation. Missing prices and paid tiers never qualify for Zen review.
    const candidates = available.data.filter((m) => m.providerID === providerID);
    if (new Set(candidates.map((m) => m.id)).size !== candidates.length)
      throw new Error("Ambiguous OpenCode model");
    const prices = zen ? await publicZenModels(input.signal) : undefined;
    if (zen && (await connections()).length) throw new Error("Unexpected Zen credential");
    const catalog = models(candidates.filter((m) => m.enabled === true &&
      m.modelID === m.id && (m.canonical === undefined || m.canonical === providerID) &&
      (!zen || (prices.has(m.id) && zeroPrice(m.cost))))
      .map((m) => ({ id: m.id, label: zen ? ("Public free · " + (m.name || m.id)).slice(0, 256) : m.name || m.id,
        ...(zen && { publicFree: true }) })), input);
    if (!input.task) return catalog;
    const { modelId, prompt } = input.task;
    const session = await api.session.create({
      location, model: { providerID, id: modelId },
      permissions: [{ action: "*", resource: "*", effect: "ask" }],
    }, options);
    const sessionID = session.id;
    try {
      if (!sessionID || session.model?.id !== modelId || session.model.providerID !== providerID)
        throw new Error("OpenCode selection changed");
      await api.session.prompt({ sessionID, text: prompt }, options);
      const output = new Map();
      const steps = new Set();
      for (;;) {
        const event = (await events.next()).value;
        if (!event) throw new Error("OpenCode stream closed");
        if (event.type === "credential.switched" || event.type === "credential.updated") throw new Error("OpenCode account changed");
        if (event.data?.sessionID !== sessionID) continue;
        switch (event.type) {
          case "session.step.started":
            if (!event.data.assistantMessageID || event.data.model?.providerID !== providerID || event.data.model.id !== modelId)
              throw new Error("Unexpected OpenCode step model");
            steps.add(event.data.assistantMessageID);
            break;
          case "session.model.selected":
            throw new Error("OpenCode model changed");
          case "permission.asked":
            await api.permission.reply({ sessionID, requestID: event.data.id, decision: "reject" }, options);
            break;
          case "session.text.ended":
            if (!steps.has(event.data.assistantMessageID)) throw new Error("Missing OpenCode step");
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
