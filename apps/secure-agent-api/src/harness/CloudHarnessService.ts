import {
  CloudHarnessSupervisor,
  type HarnessSandbox,
} from "./CloudHarnessSupervisor";
import {
  HarnessServiceCapabilityRequestSchema,
  HarnessServiceCapabilitySchema,
  HarnessServiceConnectSchema,
  HarnessServiceWorkerFrameSchema,
  HarnessServiceHostFrameSchema,
  HarnessServiceResultSchema,
  type HarnessServiceRequest,
} from "@repo/worker-protocol";
import { SessionCreateResponseSchema } from "../schemas/http-api";
import { composeCloudHarnessRuntime } from "../factories/RuntimeCompositionFactory";
import {
  cloudHarnessRequestTarget,
  isCloudHarnessCleanup,
  sameCloudHarnessSession,
} from "./CloudHarnessBridgeProtocol";
import {
  assertCloudHarnessLaunchAvailable,
  CLOUD_HARNESS_AVAILABILITY,
} from "./CloudHarnessAvailability";
import {
  CLOUD_HARNESS_BRIDGE_LIMITS,
  encodeCloudHarnessBridgeFrame,
} from "./CloudHarnessBridgeLimits";

import {
  sameSandboxExecutionLease,
  type SandboxExecutionLease,
} from "../ports/SandboxExecutionLease";
import type { Sandbox } from "../ports/Sandbox";
import type { HarnessConnection } from "./CloudHarnessLeaseLookup";

interface CloudHarnessServiceEnvironment {
  resolveHarnessSandbox?: (lease: {
    leaseId: string;
    sandboxId: string;
    generation: number;
  }) => Promise<HarnessSandbox>;
  AGENT_RUNTIME: {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): {
      getHarnessExecutionSession(
        connection: HarnessConnection,
        bearer: string,
      ): Promise<unknown>;
    };
  };
}
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
async function readBody(request: Request): Promise<unknown> {
  if (!request.body) throw new Error("Invalid harness service request");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > CLOUD_HARNESS_BRIDGE_LIMITS.maxFrameBytes)
        throw new Error("Harness request exceeds limit");
      chunks.push(part.value);
    }
  } catch {
    try {
      await reader.cancel();
    } catch {}
    throw new Error("Invalid harness service request");
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(all));
}

async function verifiedCheckout(
  env: CloudHarnessServiceEnvironment,
  connection: HarnessConnection,
  bearer: string,
) {
  const scope = connection.scope;
  const stub = env.AGENT_RUNTIME.get(
    env.AGENT_RUNTIME.idFromName(scope.sessionId),
  );
  const value = await stub.getHarnessExecutionSession(connection, bearer);
  if (!value) throw new Error("Harness checkout lease unavailable");
  const lease = SessionCreateResponseSchema.shape.lease.parse(value);
  if (
    !lease.executionDomainDigest ||
    lease.expiresAt <= Date.now() ||
    lease.leaseId !== connection.lease.leaseId ||
    lease.sandboxId !== connection.lease.sandboxId ||
    lease.generation !== connection.lease.generation ||
    lease.workspaceScope.runId !== scope.runId ||
    lease.workspaceScope.workspaceId !== scope.workspaceId ||
    lease.workspaceScope.threadId !== scope.threadId ||
    lease.workspaceScope.turnId !== scope.turnId ||
    lease.workspaceScope.runAttemptId !== scope.runAttemptId
  )
    throw new Error("Harness checkout ownership mismatch");
  return lease;
}

/** Internal diagnostics only. Capability checks happen before checkout and
 * must never provision a sandbox or depend on this probe. */
export async function handleCloudHarnessStatus(
  request: Request,
  env: CloudHarnessServiceEnvironment & {
    Sandbox: { getByName(id: string): Pick<Sandbox, "execIfRunning"> };
  },
): Promise<Response> {
  const bearer = request.headers
    .get("Authorization")
    ?.match(/^Bearer (.+)$/)?.[1];
  if (!bearer) return Response.json({ code: "unauthorized" }, { status: 401 });
  let connection: HarnessConnection;
  try {
    connection = HarnessServiceConnectSchema.parse(await readBody(request));
  } catch {
    return Response.json({ code: "invalid_request" }, { status: 400 });
  }
  try {
    const status = await CloudHarnessSupervisor.probeStatus(
      () => verifiedCheckout(env, connection, bearer),
      (id) => env.Sandbox.getByName(id),
      request.signal,
    );
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ code: "unavailable" }, { status: 503 });
  }
}

/** Existing internal-service authentication MUST run before any handler. */
export async function handleCloudHarnessCapability(
  request: Request,
): Promise<Response> {
  try {
    HarnessServiceCapabilityRequestSchema.parse(await readBody(request));
  } catch {
    return Response.json({ code: "invalid_request" }, { status: 400 });
  }
  return Response.json(
    HarnessServiceCapabilitySchema.parse({
      available: CLOUD_HARNESS_AVAILABILITY.available,
      code: CLOUD_HARNESS_AVAILABILITY.code,
    }),
  );
}

/** Real SECURE_API Fetcher WebSocket endpoint. No cross-Worker JS factory. */
export function handleCloudHarnessBridge(
  request: Request,
  env: CloudHarnessServiceEnvironment,
): Response {
  const bearer = request.headers
    .get("Authorization")
    ?.match(/^Bearer (.+)$/)?.[1];
  if (!bearer || request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
    return Response.json({ code: "unauthorized" }, { status: 401 });
  const pair = new WebSocketPair();
  const client = pair[0];
  const capturedServer = pair[1];
  if (!client || !capturedServer)
    return Response.json({ code: "unavailable" }, { status: 503 });
  const server = capturedServer;
  let closed = false;
  let activeRequests = 0;
  let pendingBytes = 0;
  const seen = new Set<string>();
  let connection:
    | ReturnType<typeof HarnessServiceConnectSchema.parse>
    | undefined;
  let connecting = false;
  let ready = false;
  let boundLease: SandboxExecutionLease | undefined;
  const lifetime = new AbortController();
  let timer = setTimeout(() => fence(), 10_000);
  const fence = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    lifetime.abort();
    try {
      server.close(1008, "Harness service recovery required");
    } catch {}
  };
  const send = (value: unknown) => {
    if (closed) throw new Error("Harness service fenced");
    server.send(
      encodeCloudHarnessBridgeFrame(HarnessServiceHostFrameSchema.parse(value)),
    );
  };
  const verify = async () => {
    const capturedConnection = connection;
    if (closed || !capturedConnection)
      throw new Error("Harness service handshake required");
    const lease = await verifiedCheckout(env, capturedConnection, bearer).catch(
      () => {
        fence();
        throw new Error("Harness checkout unavailable");
      },
    );
    if (boundLease && !sameSandboxExecutionLease(boundLease, lease)) {
      fence();
      throw new Error("Harness checkout changed");
    }
    if (closed || connection !== capturedConnection)
      throw new Error("Harness service fenced");
    const scope = capturedConnection.scope;
    // Cleanup remains lease/process scoped even after provider auth revocation.
    // Missing/replaced leases never create/borrow a replacement checkout.
    return { lease, scope };
  };
  const dispatch = async (operation: HarnessServiceRequest) => {
    const target = cloudHarnessRequestTarget(operation);
    const { scope } = await verify();
    if (!isCloudHarnessCleanup(target)) {
      send({
        type: "error",
        requestId: operation.requestId,
        code: "unavailable",
      });
      return;
    }
    if (target.session.runAttemptId !== scope.runAttemptId)
      throw new Error("Harness cleanup scope mismatch");
    // An absent process owner cannot attest a stop, even for a live checkout.
    if (operation.operation === "quiescence" && !env.resolveHarnessSandbox) {
      send({
        type: "result",
        requestId: operation.requestId,
        operation: "quiescence",
        value: {
          status: "unknown",
          session: operation.session,
          reason: "unsupported",
        },
      });
      return;
    }
    // The trusted Node host binds its cleanup-only grant to this existing
    // checkout bearer plus the exact external session/process generation. No
    // provider credential or new credential authority is introduced here.
    const { execution: port } = composeCloudHarnessRuntime(
      {
        assertActive: async () => assertCloudHarnessLaunchAvailable(),
        assertCleanup: async (requested) => {
          if (!sameCloudHarnessSession(requested.session, target.session))
            throw new Error("Harness cleanup generation mismatch");
          await verify();
        },
        sandbox: async () => {
          const { lease } = await verify();
          if (!env.resolveHarnessSandbox)
            throw new Error("Harness sandbox process controls unavailable");
          return env.resolveHarnessSandbox(lease);
        },
        bridgeCredential: async () => {
          throw new Error("Harness provider work unavailable");
        },
        cleanupBridgeCredential: async () => {
          await verify();
          return bearer;
        },
      },
      60_000,
    );
    if (
      operation.operation === "control" &&
      (operation.command.kind === "interrupt" ||
        operation.command.kind === "dispose")
    ) {
      const value = await port.control(operation.command, lifetime.signal);
      await verify();
      send(
        HarnessServiceResultSchema.parse({
          type: "result",
          requestId: operation.requestId,
          operation: "control",
          value,
        }),
      );
    } else if (operation.operation === "quiescence") {
      const value = await port.awaitQuiescence(
        {
          session: operation.session,
          timeoutMs: operation.timeoutMs,
        },
        lifetime.signal,
      );
      await verify();
      send(
        HarnessServiceResultSchema.parse({
          type: "result",
          requestId: operation.requestId,
          operation: "quiescence",
          value,
        }),
      );
    }
  };
  server.addEventListener("message", (event) => {
    if (closed) return;
    if (
      typeof event.data !== "string" ||
      bytes(event.data) > CLOUD_HARNESS_BRIDGE_LIMITS.maxFrameBytes
    ) {
      fence();
      return;
    }
    let frame: ReturnType<typeof HarnessServiceWorkerFrameSchema.parse>;
    try {
      frame = HarnessServiceWorkerFrameSchema.parse(JSON.parse(event.data));
    } catch {
      fence();
      return;
    }
    if (!connection) {
      if (connecting || frame.type !== "connect") {
        fence();
        return;
      }
      connecting = true;
      connection = HarnessServiceConnectSchema.parse(frame);
      void verify()
        .then(({ lease }) => {
          if (!closed) {
            boundLease = lease;
            clearTimeout(timer);
            const remaining = lease.expiresAt - Date.now();
            if (remaining <= 0) return fence();
            timer = setTimeout(fence, remaining);
            ready = true;
            connecting = false;
            send({ type: "connected" });
          }
        })
        .catch(fence);
      return;
    }
    if (!ready) {
      fence();
      return;
    }
    if (
      frame.type !== "request" ||
      activeRequests >= 64 ||
      seen.size >= 512 ||
      seen.has(frame.requestId) ||
      pendingBytes + bytes(event.data) >
        CLOUD_HARNESS_BRIDGE_LIMITS.maxPendingBytes
    ) {
      fence();
      return;
    }
    const operation = frame;
    const size = bytes(event.data);
    seen.add(operation.requestId);
    activeRequests++;
    pendingBytes += size;
    void dispatch(operation)
      .catch(() => {
        try {
          send({
            type: "error",
            requestId: operation.requestId,
            code: "recovery_required",
          });
        } catch {
          fence();
        }
      })
      .finally(() => {
        activeRequests--;
        pendingBytes -= size;
      });
  });
  server.addEventListener("close", fence);
  server.addEventListener("error", fence);
  server.accept();
  return new Response(null, { status: 101, webSocket: client });
}
