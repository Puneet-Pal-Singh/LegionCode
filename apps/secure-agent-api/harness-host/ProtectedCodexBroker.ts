import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import {
  CodexInventoryRequestSchema,
  CodexInventorySchema,
  matchesCodexInventory,
  type CodexInventory,
  type CodexInventoryRequest,
  HarnessServiceConnectSchema,
  HarnessServiceCapabilityRequestSchema,
  HarnessStartCommandSchema,
  fingerprintHarnessCommand,
  type HarnessSession,
} from "@repo/worker-protocol";
import { CodexDriver, codexRuntime } from "@repo/harness-codex/server";
import { createCloudHarnessAuthenticator } from "./authentication";
import {
  CloudHarnessComposition,
  type CloudCodexInstanceOptions,
} from "./composition";
import { LinuxCodexPolicy, type CodexPlacement } from "./LinuxCodexPolicy";
import { evidence, grant, inventoryEvidence } from "../src/harness/ProtectedHarnessEvidence";
import { CloudHarnessUnavailableError } from "../src/harness/CloudHarnessAvailability";

const reservation = z
  .object({
    connection: HarnessServiceConnectSchema,
    executionDomainDigest: z.string().min(1),
    expiresAt: z.number().int().safe(),
    commandFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    selection: HarnessStartCommandSchema.unwrap().shape.selection,
    startSnapshot: HarnessStartCommandSchema.unwrap().shape.startSnapshot,
    filesystemRoot: HarnessStartCommandSchema.unwrap().shape.filesystemRoot,
  })
  .strict();

type Authority = ConstructorParameters<typeof CloudHarnessComposition>[0];
type Measurement = Omit<
  z.infer<typeof evidence>,
  "challenge" | "requestDigest"
>;

/** The placement service owns durable admission lookup, live OS evidence,
 * selected key custody, exclusive checkout and native producer sealing.
 * Never build these authorities from request data or sandbox environment. */
export interface ProtectedCodexOwner {
  /** Independently resolve the authorized account revision and measure the
   * installed runtime and supported models. Never echo caller assertions. */
  inventory(scope: CodexInventoryRequest["scope"]): Promise<{
    measurement: Measurement;
    inventory: CodexInventory;
  }>;
  probe(
    input: z.infer<typeof HarnessServiceCapabilityRequestSchema>,
  ): Promise<Measurement>;
  reserve(input: z.infer<typeof reservation>): Promise<{
    measurement: Measurement;
    // Re-measured against the durable admission and selected key at reservation.
    inventory: CodexInventory;
    placement: CodexPlacement;
    authority: Omit<Authority, "launchPolicy">;
    command: unknown;
    options: CloudCodexInstanceOptions;
  }>;
}

function qualifiedInventory(value: CodexInventory) {
  const inventory = CodexInventorySchema.parse(value);
  if (
    inventory.runtimeVersion !== codexRuntime.version ||
    inventory.protocolVersion !== codexRuntime.schemaSha256
  ) throw new CloudHarnessUnavailableError();
  return inventory;
}

/** One private host per lease. Only the authenticated service-binding ingress
 * has access to the Unix listener. No provider credential crosses this API. */
export class ProtectedCodexBroker {
  private claimed = false;
  private authenticateGrant?: ReturnType<
    typeof createCloudHarnessAuthenticator
  >;
  private connected = false;

  constructor(private readonly owner: ProtectedCodexOwner) {}

  async exchange(request: IncomingMessage) {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 65536) throw new CloudHarnessUnavailableError();
      parts.push(chunk);
    }
    const body = Buffer.concat(parts);
    const { challenge, payload } = z
      .object({
        challenge: z.string().uuid(),
        payload: z.unknown(),
      })
      .strict()
      .parse(JSON.parse(body.toString("utf8")));
    const requestDigest = createHash("sha256").update(body).digest("hex");
    if (request.url === "/inventory" && !this.claimed) {
      const input = CodexInventoryRequestSchema.parse(payload);
      await LinuxCodexPolicy.assertPlatform();
      const observed = await this.owner.inventory(input.scope);
      const result = {
        challenge: input.challenge,
        inventory: qualifiedInventory(observed.inventory),
      };
      if (!matchesCodexInventory(input, result) || this.claimed)
        throw new CloudHarnessUnavailableError();
      return inventoryEvidence.parse({
        ...observed.measurement,
        challenge,
        requestDigest,
        result,
      });
    }
    if (request.url === "/probe") {
      const input = HarnessServiceCapabilityRequestSchema.parse(payload);
      if (
        input.capture.selection?.harness !== "codex" ||
        input.productMode !== "ask_always"
      )
        throw new CloudHarnessUnavailableError();
      await LinuxCodexPolicy.assertPlatform();
      return evidence.parse({
        ...(await this.owner.probe(input)),
        challenge,
        requestDigest,
      });
    }
    if (request.url !== "/reserve" || this.claimed)
      throw new CloudHarnessUnavailableError();
    const input = reservation.parse(payload);
    this.claimed = true;
    const bound = await this.owner.reserve(input);
    const measurement = evidence.parse({
      ...bound.measurement,
      challenge,
      requestDigest,
    });
    const command = HarnessStartCommandSchema.parse(bound.command);
    const inventory = qualifiedInventory(bound.inventory);
    const { scope } = inventory;
    const { placement, options, authority } = bound;
    const launchPolicy = new LinuxCodexPolicy(placement);
    if (
      (await fingerprintHarnessCommand(command)) !== input.commandFingerprint ||
      scope.userId !== input.connection.scope.userId ||
      scope.workspaceId !== input.connection.scope.workspaceId ||
      scope.environmentId !== command.selection.environmentId ||
      scope.instanceId !== command.selection.instanceId ||
      scope.connectionId !== command.selection.connectionId ||
      scope.authOwnerGeneration !== command.selection.authOwnerGeneration ||
      inventory.runtimeVersion !== command.selection.runtimeVersion ||
      inventory.protocolVersion !== command.selection.protocolVersion ||
      !inventory.modelIds.includes(command.selection.modelId) ||
      command.selection.harness !== "codex" ||
      command.mode !== "start" ||
      command.resumeSession ||
      command.leaseId !== input.connection.lease.leaseId ||
      command.selection.runAttemptId !== input.connection.scope.runAttemptId ||
      command.selection.threadId !== input.connection.scope.threadId ||
      command.selection.runId !== input.connection.scope.runId ||
      command.selection.turnId !== input.connection.scope.turnId ||
      command.startSnapshot.turnId !== input.connection.scope.turnId ||
      command.startSnapshot.phase !== "start" ||
      options.policy.id !== command.selection.policyId ||
      options.policy.revision !== command.selection.policyRevision ||
      JSON.stringify(command.selection) !== JSON.stringify(input.selection) ||
      JSON.stringify(command.startSnapshot) !==
        JSON.stringify(input.startSnapshot) ||
      command.filesystemRoot !== input.filesystemRoot ||
      placement.expiresAt > input.expiresAt ||
      !CodexDriver.supportsBinding(
        command.selection,
        placement.executable,
        options,
      )
    )
      throw new CloudHarnessUnavailableError();
    let attached: HarnessSession | undefined;
    const composition = new CloudHarnessComposition({
      assertActive: (target) => authority.assertActive(target),
      assertCleanup: (target) => authority.assertCleanup(target),
      configureHost: (command) => authority.configureHost(command),
      resolveObservationIntegrity: (input) =>
        authority.resolveObservationIntegrity(input),
      launchPolicy,
      openingAuthority: {
        reserve: async (args) => {
          const opening = await authority.openingAuthority.reserve(args);
          return {
            beginDispatch: () => opening.beginDispatch(),
            cancelBeforeDispatch: () => opening.cancelBeforeDispatch(),
            acknowledge: async (session) => {
              await opening.acknowledge(session);
              attached = session;
            },
          };
        },
      },
    });
    await composition.assertLaunch(command);
    await composition.authorize({ operation: "bootstrap", command });
    await composition.registerCodex(
      { ...command.selection, harness: "codex" },
      placement.executable,
      options,
    );
    const receipt = grant.parse({
      ...measurement,
      expiresAt: placement.expiresAt,
      credential: randomBytes(32).toString("base64url"),
      cleanupCredential: randomBytes(32).toString("base64url"),
    });
    this.authenticateGrant = (request) =>
      createCloudHarnessAuthenticator({
        command,
        composition,
        credential: receipt.credential,
        expiresAt: receipt.expiresAt,
        cleanup: attached && {
          session: attached,
          credential: receipt.cleanupCredential,
          expiresAt: receipt.expiresAt,
        },
      })(request);
    return receipt;
  }

  async authenticate(request: IncomingMessage) {
    if (!this.authenticateGrant) throw new CloudHarnessUnavailableError();
    const context = await this.authenticateGrant(request);
    if (!context.cleanupOnly) {
      if (this.connected) throw new CloudHarnessUnavailableError();
      this.connected = true;
      await context.composition.assertLaunch(context.command);
    }
    return context;
  }
}
