import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ModelRef, OpenCodeEvent } from "@opencode/client";
import { Integration } from "@opencode/schema/integration";
import { Location } from "@opencode/schema/location";
import { Model } from "@opencode/schema/model";
import { Provider } from "@opencode/schema/provider";
import { Schema } from "effect";
import {
  RuntimeCredentialReferenceSchema,
  type RuntimeCredentialReference,
} from "@repo/platform-protocol/private/runtime-credential-reference";
import type { HarnessStartCommand } from "@repo/worker-protocol";
import {
  type OpenCodeClient,
  OpenCodeTransportError,
} from "./OpenCodeClient.js";

const openAI = "openai";
const openCodeGo = "opencode-go";
const nativeIntegrations = {
  [openAI]: openAI,
  [openCodeGo]: "opencode",
} as const;
const validIntegrations = Schema.is(
  Schema.toEncoded(Location.response(Schema.Array(Integration.Info))),
);
const validProviders = Schema.is(
  Schema.toEncoded(Location.response(Schema.Array(Provider.Info))),
);
const validModels = Schema.is(
  Schema.toEncoded(Location.response(Schema.Array(Model.Info))),
);
function configurationFingerprint(configuration: { providerId: typeof openCodeGo } | null) {
  return sha256(JSON.stringify({
    source: "legioncode-selected-provider-config-v1",
    configuration,
  }));
}

const directConfigurationFingerprint = configurationFingerprint(null);
const openCodeGoConfigurationFingerprint = configurationFingerprint({
  providerId: openCodeGo,
});

/** The placement's vault hands out one attempt-scoped lease after admission.
 * The final synchronous check must be fenced by the same credential authority. */
export interface OpenCodeSelectedApiKeyLease {
  readonly reference: Readonly<RuntimeCredentialReference>;
  readonly keyMaterialSha256: string;
  readonly connectionConfigFingerprint: string;
  /** The custody owner aborts this lease on revocation or replacement. */
  readonly revocationSignal: AbortSignal;
  readonly assertCurrent: (signal: AbortSignal) => Promise<() => boolean>;
  readonly withKey: (
    dispatch: (apiKey: string) => Promise<void>,
  ) => Promise<void>;
}

export class OpenCodeSelectedApiKey {
  readonly revocationSignal: AbortSignal;
  private readonly label = `LegionCode ${randomUUID()}`;
  private attempted = false;
  private submitted = false;
  private updated = false;
  private activeCredentialId: string | undefined;
  private switched: string | undefined;
  private resolveSwitch!: (value: string) => void;
  private readonly switchReceipt = new Promise<string>((resolve) => {
    this.resolveSwitch = resolve;
  });
  private readonly fingerprint: string;
  private readonly integrationID: (typeof nativeIntegrations)[keyof typeof nativeIntegrations];

  constructor(
    private readonly lease: OpenCodeSelectedApiKeyLease,
    selection: HarnessStartCommand["selection"],
    private readonly directory: string,
    private readonly model: Readonly<ModelRef>,
  ) {
    const reference = RuntimeCredentialReferenceSchema.safeParse(
      lease.reference,
    );
    const providerID = model.providerID;
    this.fingerprint = lease.keyMaterialSha256;
    this.revocationSignal = lease.revocationSignal;
    if (
      !(this.revocationSignal instanceof AbortSignal) ||
      selection.billingSource !== "api_key" ||
      (providerID !== openAI && providerID !== openCodeGo) ||
      (model.id !== selection.modelId &&
        `${providerID}/${model.id}` !== selection.modelId) ||
      !reference.success ||
      reference.data.providerId !== providerID ||
      reference.data.connectionId !== selection.connectionId ||
      reference.data.ownerGeneration !== selection.authOwnerGeneration ||
      !/^[a-f0-9]{64}$/.test(this.fingerprint) ||
      (lease.connectionConfigFingerprint !== directConfigurationFingerprint &&
        (providerID !== openCodeGo ||
          lease.connectionConfigFingerprint !== openCodeGoConfigurationFingerprint))
    )
      throw new OpenCodeTransportError("selected direct API key", false);
    this.integrationID = nativeIntegrations[providerID];
  }

  async authorize(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    const canDeliver = await this.lease.assertCurrent(signal);
    const check = () => {
      signal.throwIfAborted();
      if (this.revocationSignal.aborted || !canDeliver())
        throw new OpenCodeTransportError("selected credential lease", true);
    };
    check();
    return check;
  }

  observe(event: OpenCodeEvent): void {
    if (event.type === "credential.updated") {
      if (!this.submitted || this.updated) this.changed();
      this.updated = true;
    }
    if (event.type === "credential.switched") {
      if (
        !this.updated ||
        this.switched !== undefined ||
        event.data.integrationID !== this.integrationID ||
        !event.data.credentialID
      )
        this.changed();
      this.switched = event.data.credentialID;
      this.resolveSwitch(this.switched);
    }
  }

  async establish(
    transport: OpenCodeClient,
    signal: AbortSignal,
    assertOpening: () => void,
  ): Promise<void> {
    if (this.attempted)
      throw new OpenCodeTransportError(
        "selected API-key login already attempted",
        true,
      );
    this.attempted = true;
    if ((await this.connections(transport, signal)).length !== 0)
      this.changed();

    assertOpening();
    const check = await this.authorize(signal);
    const location = { directory: this.directory };
    let login: Promise<void> | undefined;
    await this.lease.withKey((key) => {
      if (login)
        throw new OpenCodeTransportError("duplicate key delivery", true);
      if (
        this.submitted ||
        !key ||
        key.length > 65_536 ||
        /[\s\0{}[\]"]/u.test(key) ||
        sha256(key) !== this.fingerprint
      )
        throw new OpenCodeTransportError("selected key material", true);
      login = transport.mutate(
        "integration.connect.key",
        (api, requestSignal) =>
          api.integration.connect.key(
            { integrationID: this.integrationID, location, key, label: this.label },
            { signal: AbortSignal.any([signal, requestSignal]) },
          ),
        {
          authorize: () => {
            assertOpening();
            check();
          },
          record: () => {
            this.submitted = true;
          },
        },
      );
      void login.catch(() => undefined);
      // Wait for the native receipt outside the vault borrow so revocation can run.
      return Promise.resolve();
    });
    if (!login) this.changed();
    await login;
    if (!this.submitted) this.changed();
    const timer = new AbortController();
    try {
      // The HTTP receipt and SSE update travel on independent channels.
      const id = await Promise.race([
        this.switchReceipt,
        transport.disconnected.then(() => null),
        delay(5000, null, { signal: AbortSignal.any([signal, timer.signal]) }),
      ]);
      if (id === null) this.changed();
      this.activeCredentialId = id;
    } finally {
      timer.abort();
    }
    await this.verify(transport, signal);
    check();
  }

  async verify(transport: OpenCodeClient, signal: AbortSignal): Promise<void> {
    const location = { directory: this.directory };
    const [connections, providers, models] = await Promise.all([
      this.connections(transport, signal),
      transport.inspect("available providers", (api, timeout) =>
        api.provider.list(
          { location },
          { signal: AbortSignal.any([signal, timeout]) },
        ),
      ),
      transport.inspect("available models", (api, timeout) =>
        api.model.list(
          { location, types: ["chat"] },
          { signal: AbortSignal.any([signal, timeout]) },
        ),
      ),
    ]);
    signal.throwIfAborted();
    const [connection] = connections;
    if (
      transport.continuity !== "ready" ||
      this.activeCredentialId === undefined ||
      connections.length !== 1 ||
      connection?.type !== "credential" ||
      connection.method !== "key" ||
      connection.status !== undefined ||
      connection.id !== this.activeCredentialId ||
      connection.label !== this.label ||
      !validProviders(providers) ||
      providers.location.directory !== this.directory ||
      providers.data.filter(
        (provider) =>
          provider.id === this.model.providerID &&
          provider.integrationID === this.integrationID &&
          (provider.canonical === undefined || provider.canonical === this.model.providerID) &&
          provider.activation !== "disabled",
      ).length !== 1 ||
      !validModels(models) ||
      models.location.directory !== this.directory ||
      models.data.filter(
        (model) =>
          model.providerID === this.model.providerID &&
          model.id === this.model.id &&
          model.modelID === this.model.id &&
          model.enabled &&
          (this.model.variant === undefined ||
            this.model.variant === "default" ||
            model.variants.some(
              (variant) => variant.id === this.model.variant,
            )),
      ).length !== 1
    )
      this.changed();
  }

  private async connections(transport: OpenCodeClient, signal: AbortSignal) {
    const location = { directory: this.directory };
    // The list waits for native plugin activation before exposing managed connections.
    const result = await transport.inspect(
      "selected integration",
      (api, timeout) =>
        api.integration.list(
          { location },
          { signal: AbortSignal.any([signal, timeout]) },
        ),
    );
    signal.throwIfAborted();
    if (
      !validIntegrations(result) ||
      result.location.directory !== this.directory
    )
      this.changed();
    const selected = result.data.filter(
      (integration) => integration.id === this.integrationID,
    );
    const [integration] = selected;
    if (
      !integration ||
      selected.length !== 1 ||
      result.data.some(
        (integration) =>
          integration.id !== this.integrationID && integration.connections.length > 0,
      )
    )
      this.changed();
    return integration.connections;
  }

  private changed(): never {
    throw new OpenCodeTransportError(
      "selected native credential or model",
      true,
    );
  }
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
