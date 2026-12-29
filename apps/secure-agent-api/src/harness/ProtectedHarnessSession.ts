import {
  fingerprintHarnessCommand,
  type HarnessSession,
  type HarnessServiceRequest,
  type HarnessObservation,
  type HarnessCommitAck,
  HarnessServiceAckFrameSchema,
} from "@repo/worker-protocol";
import { composeCloudHarnessRuntime } from "../factories/RuntimeCompositionFactory";
import {
  sameCloudHarnessSession,
  cloudHarnessRequestTarget,
} from "./CloudHarnessBridgeProtocol";
import type { HarnessConnection } from "./CloudHarnessLeaseLookup";
import type { SandboxExecutionLease } from "../ports/SandboxExecutionLease";
import { ProtectedHarnessHost } from "./ProtectedHarnessHost";

/** One authenticated Brain socket owns one prompt dispatch. The protected
 * host retains the durable opening claim and journal across transport loss. */
export class ProtectedHarnessSession {
  private runtime?: ReturnType<typeof composeCloudHarnessRuntime>;
  private session?: HarnessSession;
  private opening = false;
  private delivery?: {
    id: string;
    sequence: number;
    acknowledging?: boolean;
    resolve(ack: HarnessCommitAck): void;
    reject(error: Error): void;
  };

  constructor(
    private readonly host: Fetcher,
    private readonly connection: HarnessConnection,
    private readonly verify: () => Promise<{ lease: SandboxExecutionLease }>,
    private readonly signal: AbortSignal,
    private readonly send: (frame: unknown) => void,
  ) {
    signal.addEventListener(
      "abort",
      () => {
        this.delivery?.reject(new Error("Harness delivery cancelled"));
      },
      { once: true },
    );
  }

  private assertSession(session: HarnessSession) {
    if (!this.session || !sameCloudHarnessSession(this.session, session))
      throw new Error("Harness session mismatch");
  }

  async acknowledge(
    frame: ReturnType<typeof HarnessServiceAckFrameSchema.parse>,
  ) {
    const pending = this.delivery;
    this.assertSession(frame.ack.session);
    if (
      !pending || pending.acknowledging ||
      pending.id !== frame.deliveryId ||
      pending.sequence !== frame.ack.committedSequence
    )
      throw new Error("Harness delivery mismatch");
    pending.acknowledging = true;
    await this.verify();
    if (pending !== this.delivery) throw new Error("Stale harness delivery");
    pending.resolve(frame.ack);
  }

  private readonly observe = async (observation: HarnessObservation) => {
    this.assertSession(observation.session);
    await this.verify();
    this.signal.throwIfAborted();
    if (this.delivery) throw new Error("Uncommitted harness delivery");
    const id = crypto.randomUUID();
    try {
      return await new Promise<HarnessCommitAck>((resolve, reject) => {
        this.delivery = { id, sequence: observation.sequence, resolve, reject };
        this.send({ type: "observation", deliveryId: id, observation });
      });
    } finally {
      this.delivery = undefined;
    }
  };

  async dispatch(request: HarnessServiceRequest) {
    const { signal } = this;
    const { lease } = await this.verify();
    signal.throwIfAborted();
    if (request.operation === "open") {
      if (this.opening) throw new Error("Duplicate harness opening");
      this.opening = true;
      const host = await ProtectedHarnessHost.reserve(
        this.host,
        this.connection,
        lease,
        request,
      );
      await this.verify();
      signal.throwIfAborted();
      const runtime = composeCloudHarnessRuntime(
        {
          protectedHost: host,
          assertActive: async (target) => {
            if ("command" in target) {
              if (
                (await fingerprintHarnessCommand(target.command)) !==
                host.grant.commandFingerprint
              )
                throw new Error("Harness command changed");
            } else if (this.session) this.assertSession(target.session);
            else if (
              target.operation !== "observe" ||
              target.session.instanceId !==
                request.command.selection.instanceId ||
              target.session.runAttemptId !== this.connection.scope.runAttemptId
            )
              throw new Error("Harness attachment mismatch");
            await this.verify();
            signal.throwIfAborted();
            host.assertLive();
          },
          assertCleanup: async (target) => {
            this.assertSession(target.session);
            await this.verify();
            host.assertLive();
          },
          openingLease: async () => request.executionLease,
          sandbox: async () => host,
          bridgeCredential: async () => host.grant.credential,
          cleanupBridgeCredential: async () => host.grant.cleanupCredential,
        },
        Math.max(1, Math.min(3600000, host.grant.expiresAt - Date.now())),
      );
      this.runtime = runtime;
      this.session = await runtime.execution.open({
        command: request.command,
        signal,
      });
      return this.session;
    }
    const port = this.runtime?.execution;
    if (!port || !this.session) throw new Error("Missing protected session");
    const target = cloudHarnessRequestTarget(request);
    if ("session" in target) this.assertSession(target.session);
    switch (request.operation) {
      case "execute":
        this.assertSession(request.session);
        await port.execute({
          command: request.command,
          session: request.session,
          signal,
          observe: this.observe,
        });
        return null;
      case "observe":
        await port.observeExisting({
          session: request.session,
          signal,
          observe: this.observe,
        });
        return null;
      case "control":
        return port.control(request.command, signal);
      case "quiescence":
        return port.awaitQuiescence(
          { session: request.session, timeoutMs: request.timeoutMs },
          signal,
        );
      case "opening_fence":
        throw new Error("Opening owner required");
    }
  }
}
