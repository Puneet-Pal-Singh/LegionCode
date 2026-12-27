import type { DelegatedHarnessPort } from "@repo/runtime-kernel";
import {
  HarnessSessionSchema,
  HarnessStartCommandSchema,
  type HarnessSession,
} from "@repo/worker-protocol";
import {
  CloudHarnessRequestSchema,
  isCloudHarnessCleanup,
  type CloudHarnessRequest,
  sameCloudHarnessSession,
  cloudHarnessRequestTarget,
} from "./CloudHarnessBridgeProtocol";
import { encodeCloudHarnessBridgeFrame } from "./CloudHarnessBridgeLimits";
import { CloudHarnessBridgeClient } from "./CloudHarnessBridgeClient";
import { CloudHarnessSupervisor } from "./CloudHarnessSupervisor";

/** Real Worker-side kernel consumer. No concrete driver or Node runtime imports. */
export class CloudHarnessExecutionPort implements DelegatedHarnessPort {
  // Deliberately retained for this composition's lifetime: eviction requires
  // canonical terminal + physical quiescence + immutable artifact settlement,
  // plus a durable command tombstone requery. No such release port is supplied.
  private readonly clients = new Map<
    string,
    { client: CloudHarnessBridgeClient; startCommandFingerprint: string | null }
  >();
  private readonly dispatched = new Set<string>();

  constructor(
    private readonly supervisor: CloudHarnessSupervisor,
    private readonly requestTimeoutMs = 60_000,
  ) {
    if (
      !Number.isSafeInteger(requestTimeoutMs) ||
      requestTimeoutMs < 1 ||
      requestTimeoutMs > 3_600_000
    )
      throw new Error("Invalid cloud harness request timeout");
  }

  async open(
    input: Parameters<DelegatedHarnessPort["open"]>[0],
  ): Promise<HarnessSession> {
    if (input.command.resumeSession !== null)
      throw new Error(
        "Cloud harness prior-generation resume unavailable; recovery required",
      );
    const command = HarnessStartCommandSchema.parse(input.command);
    const executionLease = await this.supervisor.openingLease(command);
    const startCommandFingerprint = await fingerprintCommand(command);
    const request = CloudHarnessRequestSchema.parse({
      type: "request",
      requestId: crypto.randomUUID(),
      operation: "open",
      executionLease,
      command,
    });
    encodeCloudHarnessBridgeFrame(request); // preflight BEFORE bootstrap or credential resolution
    if (this.clients.size >= 128)
      throw new Error("Cloud harness session capacity reached");
    const client = new CloudHarnessBridgeClient(
      this.supervisor,
      { operation: "open", command },
      this.requestTimeoutMs,
    );
    try {
      await client.connect(input.signal);
      const result = await client.request(request, () =>
        this.claim(`open:${command.commandId}`),
      );
      if (result.operation !== "open")
        throw new Error("Cloud harness open correlation mismatch");
      const session = HarnessSessionSchema.parse(result.value);
      if (
        session.runAttemptId !== command.selection.runAttemptId ||
        session.instanceId !== command.selection.instanceId
      )
        throw new Error("Cloud harness learned binding mismatch");
      await this.supervisor.authorize({ operation: "observe", session });
      const key = JSON.stringify(session);
      // Recovery reserves this identity before its first async connection work.
      // A late open must never replace its sticky observation-only authority.
      if (this.clients.has(key))
        throw new Error(
          "Cloud harness session already owned; recovery required",
        );
      this.clients.set(key, {
        client,
        startCommandFingerprint,
      });
      return session;
    } catch {
      client.fence();
      throw new Error("Cloud harness open unavailable; recovery required");
    }
  }

  async execute(
    input: Parameters<DelegatedHarnessPort["execute"]>[0],
  ): Promise<void> {
    const command = HarnessStartCommandSchema.parse(input.command);
    const session = HarnessSessionSchema.parse(input.session);
    const request = CloudHarnessRequestSchema.parse({
      type: "request",
      requestId: crypto.randomUUID(),
      operation: "execute",
      command,
      session,
    });
    encodeCloudHarnessBridgeFrame(request);
    const startCommandFingerprint = await fingerprintCommand(command);
    const owned = this.clients.get(JSON.stringify(session));
    if (
      !owned ||
      owned.startCommandFingerprint === null ||
      owned.startCommandFingerprint !== startCommandFingerprint ||
      session.runAttemptId !== command.selection.runAttemptId ||
      session.instanceId !== command.selection.instanceId
    )
      throw new Error(
        "Cloud harness execution binding mismatch; recovery required",
      );
    const client = owned.client;
    client.setObserver(session, input.observe);
    await this.supervisor.authorize({
      operation: "execute",
      command,
    });
    await this.supervisor.authorize({
      operation: "execute",
      session,
    });
    if (input.signal.aborted)
      throw new Error("Cloud harness execution aborted; recovery required");
    const abort = () => client.fence();
    input.signal.addEventListener("abort", abort, { once: true });
    try {
      await client.request(request, () => {
        // Observation reattachment may have fenced dispatch during async auth.
        if (
          this.clients.get(JSON.stringify(session)) !== owned ||
          owned.startCommandFingerprint !== startCommandFingerprint
        )
          throw new Error("Cloud harness prompt dispatch requires recovery");
        this.claim(`execute:${command.commandId}`);
        owned.startCommandFingerprint = null;
      });
    } finally {
      input.signal.removeEventListener("abort", abort);
    }
  }

  async observeExisting(
    input: Parameters<DelegatedHarnessPort["observeExisting"]>[0],
  ): Promise<void> {
    const key = JSON.stringify(HarnessSessionSchema.parse(input.session));
    if (input.signal.aborted) {
      this.clients.get(key)?.client.fence();
      throw new Error("Cloud harness observation aborted; recovery required");
    }
    const request = CloudHarnessRequestSchema.parse({
      type: "request",
      requestId: crypto.randomUUID(),
      operation: "observe",
      session: input.session,
    });
    encodeCloudHarnessBridgeFrame(request);
    // Explicit reattachment only. Never retry open/execute/control after loss.
    const owned = this.clients.get(key);
    if (owned) owned.startCommandFingerprint = null;
    let client = owned?.client;
    if (!client || client.isClosed) {
      if (!client && this.clients.size >= 128)
        throw new Error("Cloud harness session capacity reached");
      client = new CloudHarnessBridgeClient(
        this.supervisor,
        { operation: "observe", session: input.session },
        this.requestTimeoutMs,
      );
      client.setObserver(input.session, input.observe);
      this.clients.set(key, {
        client,
        // Observation recovery never authorizes a new prompt dispatch.
        startCommandFingerprint: null,
      });
      try {
        await client.connect(input.signal);
      } catch (error) {
        // Retain the observation-only entry even on failed/ambiguous recovery.
        client.fence();
        throw error;
      }
    } else {
      client.setObserver(input.session, input.observe);
    }
    // This is the canonical recovery operation's signal, not a browser socket.
    // A reused connection must honor the new caller just like a new connection.
    const activeClient = client;
    const abort = () => activeClient.fence();
    input.signal.addEventListener("abort", abort, { once: true });
    try {
      if (input.signal.aborted) {
        activeClient.fence();
        throw new Error("Cloud harness observation aborted; recovery required");
      }
      await activeClient.request(request);
    } finally {
      input.signal.removeEventListener("abort", abort);
    }
  }

  async control(
    command: Parameters<DelegatedHarnessPort["control"]>[0],
    signal?: AbortSignal,
  ): Promise<{ readonly accepted: boolean }> {
    const request = CloudHarnessRequestSchema.parse({
      type: "request",
      requestId: crypto.randomUUID(),
      operation: "control",
      command,
    });
    encodeCloudHarnessBridgeFrame(request);
    if (request.operation !== "control")
      throw new Error("Cloud harness control required");
    const parsed = request.command;
    const claim = () => this.claim(`control:${parsed.commandId}`);
    // Cleanup must remain independent of the active observation stream.
    const target = cloudHarnessRequestTarget(request);
    const cleanup = isCloudHarnessCleanup(target);
    if (!cleanup) await this.supervisor.authorize(target);
    const result = cleanup
      ? await this.cleanupRequest(request, signal, claim)
      : await this.requireClient(
          parsed.kind === "reply" || parsed.kind === "user_input_reply"
            ? parsed.reply.replyTo.session
            : parsed.session,
        ).request(request, claim);
    if (result.operation !== "control")
      throw new Error("Cloud harness control correlation mismatch");
    return result.value;
  }

  async awaitQuiescence(
    input: Parameters<DelegatedHarnessPort["awaitQuiescence"]>[0],
    signal?: AbortSignal,
  ) {
    const request = CloudHarnessRequestSchema.parse({
      type: "request",
      requestId: crypto.randomUUID(),
      operation: "quiescence",
      session: input.session,
      timeoutMs: input.timeoutMs,
    });
    if (request.operation !== "quiescence")
      throw new Error("Cloud harness quiescence required");
    encodeCloudHarnessBridgeFrame(request);
    try {
      const result = await this.cleanupRequest(request, signal);
      if (
        result.operation !== "quiescence" ||
        !sameCloudHarnessSession(result.value.session, request.session)
      )
        throw new Error("Cloud harness quiescence binding mismatch");
      return result.value;
    } catch (error) {
      return {
        status: "unknown" as const,
        session: request.session,
        reason:
          error instanceof CleanupTimeout
            ? ("timeout" as const)
            : ("transport_lost" as const),
      };
    }
  }

  // Bound the entire one-shot operation, including lease lookup and upgrade.
  // A late socket must close without dispatch, even if the SDK ignores abort.
  private async cleanupRequest(
    request: CloudHarnessRequest,
    signal?: AbortSignal,
    beforeSend?: () => void,
  ) {
    const target = cloudHarnessRequestTarget(request);
    if (!isCloudHarnessCleanup(target) || signal?.aborted)
      throw new Error("Cloud harness cleanup unavailable");
    const timeoutMs =
      request.operation === "quiescence"
        ? Math.min(request.timeoutMs, this.requestTimeoutMs)
        : this.requestTimeoutMs;
    const client = new CloudHarnessBridgeClient(
      this.supervisor,
      target,
      timeoutMs,
    );
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(
      () => controller.abort(new CleanupTimeout()),
      timeoutMs,
    );
    try {
      return await Promise.race([
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            "abort",
            () => reject(controller.signal.reason),
            { once: true },
          );
        }),
        client.connect(controller.signal).then(() => {
          controller.signal.throwIfAborted();
          return client.request(request, beforeSend);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      controller.abort();
      client.fence();
    }
  }

  private requireClient(session: HarnessSession): CloudHarnessBridgeClient {
    const owned = this.clients.get(
      JSON.stringify(HarnessSessionSchema.parse(session)),
    );
    if (!owned)
      throw new Error("Cloud harness session unavailable; recovery required");
    return owned.client;
  }

  private claim(key: string): void {
    if (this.dispatched.has(key) || this.dispatched.size >= 512)
      throw new Error("Cloud harness command unavailable; recovery required");
    // Runtime's durable admission/reply claim remains authoritative across restarts.
    this.dispatched.add(key);
  }
}

class CleanupTimeout extends Error {}

// Retain only a digest, not another lifetime copy of the admitted prompt.
async function fingerprintCommand(
  command: Parameters<DelegatedHarnessPort["open"]>[0]["command"],
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(command)),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
