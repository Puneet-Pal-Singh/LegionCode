import {
  CGROUP_V2_ACCESS,
  cloudHarnessStatus,
} from "../../container-tools/harness/availability";
import type { Sandbox } from "../ports/Sandbox";
import {
  sameSandboxExecutionLease,
  type SandboxExecutionLease,
} from "../ports/SandboxExecutionLease";

import {
  HarnessOpeningCloudLeaseSchema,
  type HarnessStartCommand,
} from "@repo/worker-protocol";
import {
  CloudHarnessUnavailableError,
  CLOUD_HARNESS_AVAILABILITY,
} from "./CloudHarnessAvailability";
import {
  CloudHarnessBridgeTransport,
  type CloudHarnessBridgeOptions,
} from "./CloudHarnessBridgeTransport";

import {
  isCloudHarnessCleanup,
  type CloudHarnessTarget,
  type CloudHarnessActiveTarget,
  type CloudHarnessCleanupTarget,
} from "./CloudHarnessBridgeProtocol";
export type { CloudHarnessTarget } from "./CloudHarnessBridgeProtocol";

export interface HarnessSandbox {
  wsConnect(request: Request, port: number): Promise<Response>;
}

export interface CloudHarnessSupervisorAuthority {
  readonly protectedHost?: import("./ProtectedHarnessHost").ProtectedHarnessHost;
  /** Existing durable admission, lease, credential-generation and workspace owners.
   * Must validate the immutable selection and learned process/session separately.
   */
  assertActive(target: CloudHarnessActiveTarget): Promise<void>;
  /** Durable lease/process ownership; MUST NOT require the revoked provider auth generation. */
  assertCleanup(target: CloudHarnessCleanupTarget): Promise<void>;
  sandbox(target: CloudHarnessTarget): Promise<HarnessSandbox>;
  /** Private bridge token only, bound to this admission/lease/generation. */
  openingLease?(command: HarnessStartCommand): Promise<unknown>;
  bridgeCredential(target: CloudHarnessActiveTarget): Promise<string>;
  cleanupBridgeCredential(target: CloudHarnessCleanupTarget): Promise<string>;
}

/** Worker-safe sandbox bootstrap. Never imports a Node driver or executes provider commands. */
export class CloudHarnessSupervisor {
  constructor(private readonly authority: CloudHarnessSupervisorAuthority) {}

  async openingLease(command: HarnessStartCommand) {
    await this.authorize({ operation: "open", command });
    this.requireProtectedHost();
    const lease = HarnessOpeningCloudLeaseSchema.parse(
      await this.authority.openingLease?.(command),
    );
    if (lease.leaseId !== command.leaseId)
      throw new Error("Cloud harness checkout lease changed");
    return lease;
  }

  status() {
    return CLOUD_HARNESS_AVAILABILITY;
  }

  /** Status is a bounded, one-shot process, independent of the execution
   * bridge. Never probe a TCP port that checkout code could have bound. */
  static async probeStatus(
    authorize: () => Promise<SandboxExecutionLease>,
    resolve: (sandboxId: string) => Pick<Sandbox, "execIfRunning">,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const lease = await authorize();
    signal.throwIfAborted();
    if (lease.expiresAt <= Date.now() || !lease.executionDomainDigest)
      throw new Error("Private harness status unavailable");
    const result = await resolve(lease.sandboxId).execIfRunning(
      [
        "/usr/bin/env",
        "-i",
        "/usr/bin/setpriv",
        "--reuid=65532",
        "--regid=65532",
        "--clear-groups",
        "--no-new-privs",
        "/usr/local/bin/node",
        "/opt/legioncode/harness-host/status.mjs",
      ],
      { cwd: "/", timeoutMs: 5000 },
    );
    signal.throwIfAborted();
    // Compare complete wire values, including the image pin. Never parse or
    // forward arbitrary process output, even on a successful exit.
    const status = CGROUP_V2_ACCESS.map(cloudHarnessStatus).find(
      (candidate) => result.stdout === JSON.stringify(candidate),
    );
    if (
      result.exitCode !== 0 ||
      result.stderr !== "" ||
      !status ||
      !sameSandboxExecutionLease(lease, await authorize()) ||
      lease.expiresAt <= Date.now()
    )
      throw new Error("Private harness status unavailable");
    signal.throwIfAborted();
    return status;
  }

  async connect(
    target: CloudHarnessTarget,
    callbacks: Pick<
      CloudHarnessBridgeOptions,
      "signal" | "receive" | "disconnected"
    >,
  ): Promise<CloudHarnessBridgeTransport> {
    callbacks.signal.throwIfAborted();
    await this.authorize(target);
    callbacks.signal.throwIfAborted();
    const sandbox = isCloudHarnessCleanup(target)
      ? await this.authority.sandbox(target)
      : this.requireProtectedHost();
    callbacks.signal.throwIfAborted();
    const credential = isCloudHarnessCleanup(target)
      ? await this.authority.cleanupBridgeCredential(target)
      : await this.authority.bridgeCredential(target);
    return CloudHarnessBridgeTransport.connect(sandbox, {
      ...callbacks,
      credential,
      cleanupOnly: isCloudHarnessCleanup(target),
      authorize: () => this.authorize(target),
    });
  }

  private requireProtectedHost() {
    const host = this.authority.protectedHost;
    if (!host) throw new CloudHarnessUnavailableError();
    host.assertLive();
    return host;
  }

  async authorize(target: CloudHarnessTarget): Promise<void> {
    try {
      if (isCloudHarnessCleanup(target))
        await this.authority.assertCleanup(target);
      else await this.authority.assertActive(target);
    } catch {
      throw new Error("Cloud harness binding unavailable; recovery required");
    }
  }
}
