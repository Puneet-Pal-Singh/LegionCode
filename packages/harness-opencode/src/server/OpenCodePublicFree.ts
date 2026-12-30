import { openCodeReviewPermissions } from "./OpenCodeReviewTools.js";
import { isDeepStrictEqual } from "node:util";
import type {
  ModelRef,
  OpenCodeEvent,
  SessionCreateInput,
} from "@opencode/client";
import { Integration } from "@opencode/schema/integration";
import { Location } from "@opencode/schema/location";
import { Model } from "@opencode/schema/model";
import { Provider } from "@opencode/schema/provider";
import { Schema } from "effect";
import type { HarnessStartCommand } from "@repo/worker-protocol";
import {
  type OpenCodeClient,
  OpenCodeTransportError,
} from "./OpenCodeClient.js";
import { sameNativePermissions } from "./OpenCodePermissionPolicy.js";

const validIntegrations = Schema.is(
  Schema.toEncoded(Location.response(Schema.Array(Integration.Info))),
);
const validProviders = Schema.is(
  Schema.toEncoded(Location.response(Schema.Array(Provider.Info))),
);
const validModels = Schema.is(
  Schema.toEncoded(Location.response(Schema.Array(Model.Info))),
);

// These are the pinned CLI's anonymous catalog settings. Never submit a key.
const publicSettings = {
  apiKey: "public",
  baseURL: "https://opencode.ai/inference/openai/v1",
};
const nativePackage = "@opencode/ai/providers/openai-compatible";

export class OpenCodePublicFree {
  private catalogRevision = 0;
  private established = false;

  constructor(
    selection: Pick<HarnessStartCommand["selection"], "connectionId" | "billingSource" | "authOwnerGeneration" | "modelId">,
    private readonly directory: string,
    private readonly model: Readonly<ModelRef>,
    agent: string | undefined,
    permissions: NonNullable<SessionCreateInput["permissions"]>,
    reviews = false,
  ) {
    if (
      selection.connectionId !== "opencode-public-free" ||
      selection.billingSource !== "external" ||
      selection.authOwnerGeneration !== 1 ||
      !/^[a-z0-9][a-z0-9._-]*-free$/u.test(selection.modelId) ||
      !isDeepStrictEqual(model, {
        id: selection.modelId,
        providerID: "opencode",
        variant: "default",
      }) ||
      agent !== undefined ||
      !sameNativePermissions(
        openCodeReviewPermissions(reviews),
        permissions,
      )
    )
      throw new OpenCodeTransportError("public review binding", false);
  }

  observe(event: OpenCodeEvent): void {
    // The first integration.list activates built-in plugins and publishes catalog events.
    if (
      event.type === "integration.updated" ||
      event.type === "provider.updated" ||
      event.type === "model.updated" ||
      event.type === "agent.updated" ||
      event.type === "plugin.updated"
    ) {
      if (this.established)
        throw new OpenCodeTransportError("public catalog changed", true);
      this.catalogRevision++;
      return;
    }
    if (
      event.type === "credential.updated" ||
      event.type === "credential.switched" ||
      event.type === "config.updated" ||
      event.type === "session.agent.selected" ||
      (event.type === "session.created" && event.data.parentID !== undefined) ||
      event.type === "permission.asked" ||
      ((event.type === "session.step.ended" ||
        event.type === "session.usage.updated") &&
        event.data.cost !== 0)
    )
      throw new OpenCodeTransportError("public review profile changed", true);
  }

  async verify(transport: OpenCodeClient, signal: AbortSignal): Promise<void> {
    const revision = this.catalogRevision;
    await this.inspectCatalog(transport, signal);
    if (revision !== this.catalogRevision) {
      const activated = this.catalogRevision;
      await this.inspectCatalog(transport, signal);
      if (activated !== this.catalogRevision)
        throw new OpenCodeTransportError("unstable public catalog", true);
    }
    this.established = true;
  }

  private async inspectCatalog(transport: OpenCodeClient, signal: AbortSignal): Promise<void> {
    const models = await OpenCodePublicFree.models(transport, this.directory, signal);
    if (!models.has(this.model.id))
      throw new OpenCodeTransportError("verified free Zen model", true);
  }

  static async models(
    transport: OpenCodeClient,
    directory: string,
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, string>> {
    const location = { directory };
    const integrations = await transport.inspect(
      "public integrations",
      (api, timeout) =>
        api.integration.list(
          { location },
          { signal: AbortSignal.any([signal, timeout]) },
        ),
    );
    if (
      !validIntegrations(integrations) ||
      integrations.location.directory !== directory ||
      integrations.data.filter((item) => item.id === "opencode").length !== 1 ||
      integrations.data.some((item) => item.connections.length !== 0)
    )
      throw new OpenCodeTransportError("anonymous integration", true);

    const [providers, models] = await Promise.all([
      transport.inspect("public providers", (api, timeout) =>
        api.provider.list(
          { location },
          { signal: AbortSignal.any([signal, timeout]) },
        ),
      ),
      transport.inspect("public models", (api, timeout) =>
        api.model.list(
          { location, types: ["chat"] },
          { signal: AbortSignal.any([signal, timeout]) },
        ),
      ),
    ]);
    signal.throwIfAborted();
    if (
      transport.continuity !== "ready" ||
      !validProviders(providers) ||
      providers.location.directory !== directory ||
      !validModels(models) ||
      models.location.directory !== directory
    )
      throw new OpenCodeTransportError("public catalog", true);

    const [provider, duplicateProvider] = providers.data.filter(
      (item) => item.id === "opencode",
    );
    if (
      !provider ||
      duplicateProvider ||
      provider.integrationID !== "opencode" ||
      provider.activation !== "enabled" ||
      provider.canonical !== undefined ||
      provider.package !== nativePackage ||
      provider.headers !== undefined ||
      provider.body !== undefined ||
      !isDeepStrictEqual(provider.settings, publicSettings)
    )
      throw new OpenCodeTransportError("anonymous provider", true);

    const seen = new Set<string>();
    const available = new Map<string, string>();
    for (const model of models.data) {
      if (model.providerID !== provider.id) continue;
      if (seen.has(model.id))
        throw new OpenCodeTransportError("ambiguous public model", true);
      seen.add(model.id);
      if (
        !/^[a-z0-9][a-z0-9._-]*-free$/u.test(model.id) ||
        model.modelID !== model.id ||
        model.canonical !== undefined ||
        model.package !== nativePackage ||
        model.headers !== undefined ||
        model.body !== undefined ||
        !isDeepStrictEqual(model.settings, {
          ...publicSettings,
          provider: "opencode",
        }) ||
        model.variants.some((variant) => variant.id === "default") ||
        !model.enabled ||
        model.status !== "active" ||
        model.type !== "chat" ||
        !model.cost.some((rate) => rate.tier === undefined) ||
        model.cost.some(
          (rate) =>
            rate.input !== 0 ||
            rate.output !== 0 ||
            rate.cache.read !== 0 ||
            rate.cache.write !== 0,
        )
      ) continue;
      available.set(model.id, model.name);
    }
    return available;
  }
}
