import { access, constants } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
  ModelIdSchema, ProviderIdSchema, type HarnessInstanceStatus, type HarnessModelsRequest,
  type HarnessModelsResponse, type HarnessStatusRequest,
} from "@repo/platform-protocol";
import type { RuntimeCredentialReference } from "@repo/shared-types";
import { createLocalProviderModelDiscovery } from "../local-provider-model-discovery.js";
import { readLocalProviderModelInventory } from "../local-provider-model-catalog.js";
import { LOCAL_USER_ID } from "../local-threads.js";
import type { LocalPersistence } from "@repo/event-store/local";
import type { HarnessSelection } from "@repo/platform-protocol";
import { type DiscoverFreeModels, publicZenConnection, publicZenModels, publicZenProvider } from "./LocalAgentZen.js";

type Agent = "codex" | "opencode" | "claude";
type Context = {
  persistence: LocalPersistence;
  fenceConnection(origin: Pick<HarnessSelection, "connectionId" | "authOwnerGeneration">): void;
};
type Binary = { path: string; assertCurrent(): Promise<void> };
type Versions = Record<Agent, Pick<HarnessSelection, "transport" | "runtimeVersion" | "protocolVersion">>;

export interface LocalAgentSource {
  executable(harness: Agent): string;
  capture(provider: "openai" | "anthropic"): Promise<RuntimeCredentialReference | null>;
  acquire(reference: RuntimeCredentialReference, signal?: AbortSignal): Promise<string>;
}

/** Only the host can resolve a saved instance to a pinned executable and a vault generation. */
export class LocalAgentCatalog {
  private readonly binaries = new Map<Agent, Promise<Binary>>();
  private readonly discovery = createLocalProviderModelDiscovery({
    resolveCredential: async provider => {
      if (provider !== "anthropic" && provider !== "openai") return null;
      const reference = await this.source.capture(provider);
      if (!reference || reference.providerId !== provider) return null;
      return { apiKey: await this.source.acquire(reference) };
    },
  });

  constructor(private readonly context: Context, private readonly source: LocalAgentSource,
    private readonly verifyBinary: (harness: Agent, executable: string) => Promise<Binary>,
    private readonly versions: Versions, private readonly discover: DiscoverFreeModels) {}

  private async binary(agent: Agent) {
    if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Unsupported platform");
    await access("/usr/bin/sandbox-exec", constants.X_OK);
    const pending = this.binaries.get(agent) ?? this.verifyBinary(agent, this.source.executable(agent));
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
    let zen: ReturnType<typeof publicZenModels> | undefined;
    const instances = await Promise.all(configured.map(async (instance): Promise<HarnessInstanceStatus> => {
      const { harness, connectionId } = instance;
      const observedAt = new Date().toISOString();
      const unavailable = (reason: string): HarnessInstanceStatus =>
        ({ ...instance, state: "unavailable", reason, observedAt });
      if (!connectionId || (harness !== "codex" && harness !== "opencode" && harness !== "claude"))
        return unavailable("Select a supported agent and a saved API key.");
      if (connectionId === publicZenConnection) {
        if (harness !== "opencode") return unavailable("Public Zen requires OpenCode.");
        try {
          const binary = await this.binary(harness);
          await (zen ??= publicZenModels(binary, this.discover));
          const { runtimeVersion, protocolVersion } = this.versions[harness];
          return { ...instance, runtimeVersion, protocolVersion, state: "ready", reason: null,
            observedAt: new Date().toISOString(), accountLabel: "OpenCode Zen · Public free", usage: null };
        } catch {
          return unavailable("Could not verify the bundled OpenCode runtime or free Zen prices.");
        }
      }
      const provider = harness === "claude" ? "anthropic" : "openai";
      try {
        const reference = await this.source.capture(provider);
        if (reference?.providerId !== provider || reference.connectionId !== connectionId)
          return { ...instance, state: "reauthentication_required", reason: "Reconnect the selected API key.", observedAt };
        await this.binary(harness);
        const { runtimeVersion, protocolVersion } = this.versions[harness];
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
    if (connectionId === publicZenConnection) {
      if (harness !== "opencode") throw new Error("Public Zen requires OpenCode");
      const binary = await this.binary(harness);
      const assertCurrent = async () => {
        const current = await plane.status({ workspaceId, environmentId });
        if (!current.instances.some(i => i.instanceId === instanceId && i.connectionId === connectionId &&
            i.harness === harness && i.environmentId === environmentId && i.workspaceId === workspaceId))
          throw new Error("Public Zen instance changed");
      };
      const models = await publicZenModels(binary, this.discover);
      await assertCurrent();
      return { harness, providerId: publicZenProvider, models, binary, reference: null, assertCurrent,
        ...this.versions[harness] };
    }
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
    return { harness, providerId, models, binary, reference, assertCurrent, ...this.versions[harness] };
  }

  async models(params: HarnessModelsRequest): Promise<HarnessModelsResponse> {
    try {
      const { models, providerId } = await this.resolve(params);
      return { ...params, providerId, models, observedAt: new Date().toISOString(), availability: "available", reason: null };
    } catch {
      return { ...params, models: [], observedAt: new Date().toISOString(), availability: "unavailable",
        reason: params.connectionId === publicZenConnection
          ? "Verify the bundled OpenCode runtime and public Zen prices."
          : "Verify the bundled runtime and reconnect a direct API key to list compatible models." };
    }
  }
}
