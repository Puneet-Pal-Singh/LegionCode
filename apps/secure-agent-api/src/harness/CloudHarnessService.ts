import { CloudHarnessSupervisor } from "./CloudHarnessSupervisor";
import {
  CodexInventoryRequestSchema,
  HarnessServiceCapabilityRequestSchema,
  HarnessServiceConnectSchema,
  HarnessServiceWorkerFrameSchema,
  HarnessServiceHostFrameSchema,
  HarnessServiceResultSchema,
  type HarnessServiceRequest,
} from "@repo/worker-protocol";
import { SessionCreateResponseSchema } from "../schemas/http-api";
import { protectedCapability, protectedInventory } from "./ProtectedHarnessHost";
import { ProtectedHarnessSession } from "./ProtectedHarnessSession";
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
  PROTECTED_HARNESS_HOST?: Fetcher;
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

export async function handleCloudHarnessInventory(
  request: Request,
  host?: Fetcher,
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const parsed = CodexInventoryRequestSchema.safeParse(
    await readBody(request).catch(() => null),
  );
  if (!parsed.success)
    return Response.json({ code: "invalid_request" }, { status: 400, headers });
  try {
    if (!host) throw new Error("Protected inventory unavailable");
    return Response.json(await protectedInventory(host, parsed.data), { headers });
  } catch {
    return Response.json({ code: "unavailable" }, { status: 503, headers });
  }
}

/** Existing internal-service authentication MUST run before any handler. */
export async function handleCloudHarnessCapability(
  request: Request,
  host?: Fetcher,
): Promise<Response> {
  const parsed = HarnessServiceCapabilityRequestSchema.safeParse(
    await readBody(request).catch(() => null),
  );
  if (!parsed.success)
    return Response.json({ code: "invalid_request" }, { status: 400 });
  return Response.json(await protectedCapability(host, parsed.data), {
    headers: { "Cache-Control": "no-store" },
  });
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
  let protectedSession: ProtectedHarnessSession | undefined;
  const dispatch = async (operation: HarnessServiceRequest) => {
    if (!protectedSession) {
      send({
        type: "error",
        requestId: operation.requestId,
        code: "unavailable",
      });
      return;
    }
    const value = await protectedSession.dispatch(operation);
    await verify();
    send(
      HarnessServiceResultSchema.parse({
        type: "result",
        requestId: operation.requestId,
        operation: operation.operation,
        value,
      }),
    );
  };
  // A quiet provider must not retain write access after lease revocation.
  const monitor = async () => {
    if (closed) return;
    const deadline = setTimeout(fence, 5000);
    try {
      await verify();
      if (!closed) setTimeout(() => void monitor(), 5000);
    } catch {
      fence();
    } finally {
      clearTimeout(deadline);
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
            if (env.PROTECTED_HARNESS_HOST && connection) {
              protectedSession = new ProtectedHarnessSession(
                env.PROTECTED_HARNESS_HOST,
                connection,
                verify,
                lifetime.signal,
                send,
              );
              setTimeout(() => void monitor(), 5000);
            }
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
    if (frame.type === "ack" && protectedSession) {
      void protectedSession.acknowledge(frame).catch(fence);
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
          // A closed peer cannot receive recovery advice.
        }
        fence();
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
