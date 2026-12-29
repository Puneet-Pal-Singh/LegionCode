import { z } from "zod";
import {
  fingerprintHarnessCommand,
  HarnessServiceCapabilityRequestSchema,
  HarnessServiceCapabilitySchema,
  type HarnessServiceRequest,
} from "@repo/worker-protocol";
import type { SandboxExecutionLease } from "../ports/SandboxExecutionLease";
import type { HarnessConnection } from "./CloudHarnessLeaseLookup";
import { CloudHarnessUnavailableError } from "./CloudHarnessAvailability";

type Probe = z.infer<typeof HarnessServiceCapabilityRequestSchema>;
type Opening = Extract<HarnessServiceRequest, { operation: "open" }>;

// A private service binding is the trust anchor. Never follow a redirect or
// accept a URL, host credential or isolation assertion from a checkout.
const policyId = "perm_cloud_codex_workspace";
const policyRevision = "codex-linux-workspace-v1";
const evidence = z
  .object({
    challenge: z.string().uuid(),
    requestDigest: z.string().regex(/^[0-9a-f]{64}$/),
    policyId: z.literal(policyId),
    policyRevision: z.literal(policyRevision),
    isolation: z
      .object({
        workspace: z.literal("exclusive_lease_mount"),
        descendants: z.literal("private_pid_namespace_cgroup_v2"),
        gitMetadata: z.literal("read_only"),
        controlPlane: z.literal("inaccessible"),
        network: z.literal("provider_only_private_egress"),
        credentials: z.literal("protected_stdio"),
        settlement: z.literal("producer_seal_and_empty_cgroup"),
        cancellation: z.literal("lease_watchdog"),
        opening: z.literal("durable_single_dispatch"),
      })
      .strict(),
  })
  .strict();
const grant = evidence
  .extend({
    credential: z.string().regex(/^[A-Za-z0-9_-]{43,256}$/),
    expiresAt: z.number().int().safe(),
    cleanupCredential: z.string().regex(/^[A-Za-z0-9_-]{43,256}$/),
  })
  .strict();

async function exchange(
  host: Fetcher,
  operation: "probe" | "reserve",
  payload: unknown,
  signal: AbortSignal,
) {
  const challenge = crypto.randomUUID();
  const body = JSON.stringify({ challenge, payload });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body),
  );
  const expected = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const response = await host.fetch("https://harness.internal/" + operation, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body,
    signal,
  });
  if (response.status !== 200) throw new CloudHarnessUnavailableError();
  const raw: unknown = await response.json();
  const proof = operation === "probe" ? evidence.parse(raw) : grant.parse(raw);
  if (proof.challenge !== challenge || proof.requestDigest !== expected)
    throw new CloudHarnessUnavailableError();
  return proof;
}

export async function protectedCapability(
  host: Fetcher | undefined,
  probe: Probe,
) {
  const deny = (code: string) =>
    HarnessServiceCapabilitySchema.parse({ available: false, code });
  if (!host) return deny("cloud_harness_confinement_unavailable");
  if (
    probe.capture.selection?.harness !== "codex" ||
    probe.productMode !== "ask_always"
  )
    return deny("cloud_harness_policy_unavailable");
  try {
    await exchange(host, "probe", probe, AbortSignal.timeout(5000));
    return HarnessServiceCapabilitySchema.parse({
      available: true,
      productModes: [probe.productMode],
      policyId,
      policyRevision,
    });
  } catch {
    return deny("cloud_harness_confinement_unavailable");
  }
}

async function reserveProtectedHost(
  host: Fetcher,
  connection: HarnessConnection,
  lease: SandboxExecutionLease,
  request: Opening,
) {
  const { command, executionLease } = request;
  const { selection, startSnapshot } = command;
  const { scope } = connection;
  if (
    lease.mutationMode !== "serialized" ||
    !lease.executionDomainDigest ||
    lease.expiresAt <= Date.now() ||
    command.mode !== "start" ||
    command.resumeSession ||
    command.leaseId !== lease.leaseId ||
    executionLease.leaseId !== lease.leaseId ||
    executionLease.sandboxId !== lease.sandboxId ||
    executionLease.generation !== lease.generation ||
    command.filesystemRoot !== lease.workspaceScope.root ||
    !/^\/home\/sandbox\/checkouts\/checkout_[A-Za-z0-9_-]+$/.test(
      command.filesystemRoot,
    ) ||
    startSnapshot.phase !== "start" ||
    startSnapshot.turnId !== scope.turnId ||
    selection.runAttemptId !== scope.runAttemptId ||
    selection.turnId !== scope.turnId ||
    selection.threadId !== scope.threadId ||
    selection.runId !== scope.runId ||
    selection.policyId !== policyId ||
    selection.policyRevision !== policyRevision ||
    selection.harness !== "codex" ||
    selection.transport !== "codex_app_server_stdio" ||
    selection.billingSource !== "api_key"
  )
    throw new CloudHarnessUnavailableError();

  // The protected owner must compare the immutable admission, account, runtime
  // pins and measured tree before reserving. No prompt or checkout bearer here.
  const commandFingerprint = await fingerprintHarnessCommand(command);
  const proof = grant.parse(
    await exchange(
      host,
      "reserve",
      {
        connection,
        executionDomainDigest: lease.executionDomainDigest,
        expiresAt: lease.expiresAt,
        commandFingerprint,
        selection,
        startSnapshot,
        filesystemRoot: command.filesystemRoot,
      },
      AbortSignal.timeout(10000),
    ),
  );
  if (
    proof.credential === proof.cleanupCredential ||
    proof.expiresAt > lease.expiresAt ||
    proof.expiresAt <= Date.now()
  )
    throw new CloudHarnessUnavailableError();
  return { ...proof, commandFingerprint };
}

/** Only an attested reservation can supply an active transport. The checkout
 * itself may expose a port with the same number and is never a trusted peer. */
export class ProtectedHarnessHost {
  private constructor(
    private readonly host: Fetcher,
    readonly grant: Awaited<ReturnType<typeof reserveProtectedHost>>,
  ) {}

  static async reserve(...args: Parameters<typeof reserveProtectedHost>) {
    return new ProtectedHarnessHost(
      args[0],
      Object.freeze(await reserveProtectedHost(...args)),
    );
  }

  assertLive() {
    if (Date.now() >= this.grant.expiresAt)
      throw new CloudHarnessUnavailableError();
  }

  async wsConnect(request: Request): Promise<Response> {
    this.assertLive();
    return this.host.fetch(
      new Request("https://harness.internal/bridge", {
        headers: request.headers,
        redirect: "error",
      }),
    );
  }
}
