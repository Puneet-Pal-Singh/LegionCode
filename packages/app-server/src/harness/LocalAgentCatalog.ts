import { access, constants, realpath } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { pinHarnessExecutable } from "@repo/harness-core/server";
import { codexRuntime, codexRuntimePin } from "@repo/harness-codex/server";
import { OPENCODE_VERSION, pinOpenCodeExecutable } from "@repo/harness-opencode/server";
import { CLAUDE_AGENT_SDK_VERSION, CLAUDE_CODE_VERSION } from "@repo/harness-claude/settings";
import {
  ModelIdSchema, ProviderIdSchema, type HarnessInstanceStatus, type HarnessModelsRequest,
  type HarnessModelsResponse, type HarnessStatusRequest,
} from "@repo/platform-protocol";
import type { RuntimeCredentialReference } from "@repo/shared-types";
import { createLocalProviderModelDiscovery } from "../local-provider-model-discovery.js";
import { readLocalProviderModelInventory } from "../local-provider-model-catalog.js";
import { LOCAL_USER_ID } from "../local-threads.js";
import type { LocalHarnessBootstrap } from "./LocalHarnessComposition.js";

type Agent = "codex" | "opencode" | "claude";
type Context = Parameters<LocalHarnessBootstrap>[0];

export interface LocalAgentSource {
  executable(harness: Agent): string;
  capture(provider: "openai" | "anthropic"): Promise<RuntimeCredentialReference | null>;
  acquire(reference: RuntimeCredentialReference, signal?: AbortSignal): Promise<string>;
}

async function verifyBinary(harness: Agent, executable: string) {
  const signal = new AbortController().signal;
  const path = await realpath(executable);
  if (harness === "codex") {
    const pin = codexRuntimePin(process.platform, process.arch);
    return pinHarnessExecutable(path, { size: pin.binarySize, sha256: pin.binarySha256 }, signal);
  }
  if (harness === "opencode") return pinOpenCodeExecutable(path, signal);
  // Native binary from @anthropic-ai/claude-agent-sdk-darwin-arm64 0.3.318.
  return pinHarnessExecutable(path, {
    size: 319598464, sha256: "677a2ea7bf576cedd20e191d973914ed8a41796f53a63b1923381ddc4d5b5e7d",
  }, signal);
}

const versions = {
  codex: { runtimeVersion: codexRuntime.version, protocolVersion: codexRuntime.schemaSha256, transport: "codex_app_server_stdio" },
  opencode: { runtimeVersion: OPENCODE_VERSION, protocolVersion: OPENCODE_VERSION, transport: "opencode_v2" },
  claude: { runtimeVersion: CLAUDE_CODE_VERSION, protocolVersion: CLAUDE_AGENT_SDK_VERSION, transport: "claude_agent_sdk" },
} as const;

/** Only the host can resolve a saved instance to a pinned executable and a vault generation. */
export class LocalAgentCatalog {
  private readonly binaries = new Map<Agent, ReturnType<typeof verifyBinary>>();
  private readonly discovery = createLocalProviderModelDiscovery({
    resolveCredential: async provider => {
      if (provider !== "anthropic" && provider !== "openai") return null;
      const reference = await this.source.capture(provider);
      if (!reference || reference.providerId !== provider) return null;
      return { apiKey: await this.source.acquire(reference) };
    },
  });

  constructor(private readonly context: Context, private readonly source: LocalAgentSource) {}

  private async binary(agent: Agent) {
    if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Unsupported platform");
    await access("/usr/bin/sandbox-exec", constants.X_OK);
    const pending = this.binaries.get(agent) ?? verifyBinary(agent, this.source.executable(agent));
    this.binaries.set(agent, pending);
    try {
      const binary = await pending;
      await binary.assertCurrent();
      return binary;
    } catch (error) {
      if (this.binaries.get(agent) === pending) this.binaries.delete(agent);
      throw error;
    }
  }

  async status(_scope: HarnessStatusRequest, configured: readonly HarnessInstanceStatus[]) {
    const instances = await Promise.all(configured.map(async (instance): Promise<HarnessInstanceStatus> => {
      const { harness, connectionId } = instance;
      const observedAt = new Date().toISOString();
      const unavailable = (reason: string): HarnessInstanceStatus =>
        ({ ...instance, state: "unavailable", reason, observedAt });
      if (!connectionId || (harness !== "codex" && harness !== "opencode" && harness !== "claude"))
        return unavailable("Select a supported agent and a saved API key.");
      const provider = harness === "claude" ? "anthropic" : "openai";
      try {
        const reference = await this.source.capture(provider);
        if (reference?.providerId !== provider || reference.connectionId !== connectionId)
          return { ...instance, state: "reauthentication_required", reason: "Reconnect the selected API key.", observedAt };
        await this.binary(harness);
        const { runtimeVersion, protocolVersion } = versions[harness];
        return { ...instance, runtimeVersion, protocolVersion, state: "ready", reason: null, observedAt,
          accountLabel: provider === "openai" ? "OpenAI API key" : "Anthropic API key",
          capabilities: { ...instance.capabilities, approvals: true, questions: harness !== "codex" } };
      } catch {
        return unavailable("Could not verify the saved account or the bundled Apple Silicon runtime.");
      }
    }));
    return { instances };
  }

  async resolve(params: HarnessModelsRequest) {
    const { workspaceId, environmentId, instanceId, connectionId } = params;
    const plane = this.context.persistence.createHarnessControlPlane(LOCAL_USER_ID);
    const { instances } = await plane.status({ workspaceId, environmentId });
    const harness = instances.find(i => i.instanceId === instanceId && i.connectionId === connectionId)?.harness;
    if (harness !== "codex" && harness !== "opencode" && harness !== "claude") throw new Error("Unknown agent");
    const provider = harness === "claude" ? "anthropic" : "openai";
    const reference = await this.source.capture(provider);
    if (!reference || reference.connectionId !== connectionId || reference.providerId !== provider)
      throw new Error("Reconnect the selected account");
    const assertCurrent = async () => {
      if (!isDeepStrictEqual(reference, await this.source.capture(provider))) {
        this.context.fenceConnection({ connectionId, authOwnerGeneration: reference.ownerGeneration });
        throw new Error("The selected account changed");
      }
    };
    const binary = await this.binary(harness);
    const providerId = ProviderIdSchema.parse(provider);
    const inventory = await readLocalProviderModelInventory(providerId, async query => {
      const page = await this.discovery.getDiscoveredModels(provider, query);
      if (page.metadata.stale || !["provider_api", "cache"].includes(page.metadata.source))
        throw new Error("Refresh the provider catalog");
      return page;
    });
    await assertCurrent();
    const models: HarnessModelsResponse["models"] = [];
    for (const model of inventory.values()) {
      if (model.providerId !== provider || model.deprecated ||
          (model.availability && model.availability !== "available") ||
          (provider === "openai" ? !/^(gpt-|o[134](-|$))/.test(model.id) : !model.id.startsWith("claude-")) ||
          /(?:audio|realtime|transcribe|search-preview|image|tts|embedding|moderation)/.test(model.id)) continue;
      const id = ModelIdSchema.safeParse(model.id);
      if (id.success) models.push({ id: id.data, label: model.name.slice(0, 256) });
    }
    if (!models.length || models.length > 2000) throw new Error("No compatible model catalog");
    return { harness, providerId, models, binary, reference, assertCurrent, ...versions[harness] };
  }

  async models(params: HarnessModelsRequest): Promise<HarnessModelsResponse> {
    try {
      const { models, providerId } = await this.resolve(params);
      return { ...params, providerId, models, observedAt: new Date().toISOString(), availability: "available", reason: null };
    } catch {
      return { ...params, models: [], observedAt: new Date().toISOString(), availability: "unavailable",
        reason: "Verify the bundled runtime and reconnect a direct API key to list compatible models." };
    }
  }
}
