import { connectClientMcp, type ClientMcpConnection, type ClientMcpTool } from "@opencode/client/mcp";
import {
  readOpenCodeEvents,
  OpenCodeStreamEnded,
} from "./OpenCodeEventStream.js";
import { ServerInfo } from "@opencode/protocol/groups/server";
import { Schema } from "effect";
import {
  OpenCode,
  type OpenCodeClient as NativeClient,
  type OpenCodeEvent,
} from "@opencode/client";
import {
  requireOpenCodeVersion,
  requirePrivateOpenCodeUrl,
} from "./OpenCodeInstallation.js";

/** Errors intentionally omit SDK causes: HTTP failures can contain headers and provider payloads. */
export class OpenCodeTransportError extends Error {
  constructor(
    readonly operation: string,
    readonly recoveryRequired: boolean,
  ) {
    super(
      `OpenCode ${operation} failed${recoveryRequired ? "; reconciliation is required" : ""}.`,
    );
    this.name = "OpenCodeTransportError";
  }
}

const fencedBeforeDispatch = new Error("OpenCode host dispatch fenced");

type MutationDispatch = {
  readonly authorize?: () => void;
  readonly record?: () => void;
};

/** Native transport only. Canonical observation persistence and acknowledgements belong to the host. */
export class OpenCodeClient {
  private readonly native: NativeClient;
  private readonly origin: string;
  private tools?: ClientMcpConnection;
  private readonly nativeWithDispatchFence: (
    dispatch?: MutationDispatch,
  ) => NativeClient;
  private readonly events: (
    activity: () => void,
  ) => AsyncIterable<OpenCodeEvent>;
  private readonly stream = new AbortController();
  private verified = false;
  private observationSealed = false;
  private observationLost = false;
  private processingObservation = false;
  private atFrameBoundary = false;
  private barrierRevision = 0;
  private activeMutations = 0;
  private disconnectedResolve!: (reason: "gap" | "closed") => void;
  readonly disconnected = new Promise<"gap" | "closed">((resolve) => {
    this.disconnectedResolve = resolve;
  });
  private state: "new" | "subscribing" | "ready" | "gap" | "closed" = "new";
  private lastActivity = Date.now();
  private watchdog: ReturnType<typeof setInterval> | undefined;
  private reader: Promise<void> | undefined;

  constructor(
    baseUrl: string,
    password: string,
    mutationsFenced: () => boolean,
  ) {
    const origin = requirePrivateOpenCodeUrl(baseUrl);
    this.origin = origin;
    if (!/^[A-Za-z0-9_-]{43}$/.test(password))
      throw new Error("Invalid OpenCode transport credential.");
    const authorization = `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`;
    this.events = (activity) =>
      readOpenCodeEvents({
        origin,
        authorization,
        signal: this.stream.signal,
        activity,
        frameBoundary: (complete) => {
          this.atFrameBoundary = complete;
        },
      });
    this.nativeWithDispatchFence = (dispatch) =>
      OpenCode.make({
        baseUrl: origin,
        headers: {
          Authorization: authorization,
        },
        fetch: async (input, init) => {
          // Native request preparation can outlast its host or credential lease.
          if (
            (dispatch && (this.state !== "ready" || this.observationSealed)) ||
            (mutationsFenced() && !allowsFencedRequest(input, init))
          )
            throw fencedBeforeDispatch;
          try {
            dispatch?.authorize?.();
          } catch {
            throw fencedBeforeDispatch;
          }
          dispatch?.record?.();
          return boundedNativeFetch(input, init);
        },
      });
    this.native = this.nativeWithDispatchFence();
  }

  async verify(expectedPid: number): Promise<void> {
    if (this.state !== "new")
      throw new OpenCodeTransportError("server.info", true);
    if (!Number.isSafeInteger(expectedPid) || expectedPid <= 0)
      throw new Error("Missing OpenCode process identity.");
    try {
      const info = await this.native.server.info({
        signal: AbortSignal.timeout(5000),
      });
      if (!Schema.is(Schema.toEncoded(ServerInfo))(info))
        throw new Error("Invalid OpenCode readiness data.");
      requireOpenCodeVersion(info.version);
      if (info.pid !== expectedPid)
        throw new Error("OpenCode process identity changed.");
      this.verified = true;
    } catch {
      throw new OpenCodeTransportError("server.info", false);
    }
  }

  /** Resolves only after server.connected; constructing an AsyncIterable does not subscribe. */
  async subscribe(
    commit: (event: OpenCodeEvent) => Promise<void>,
  ): Promise<void> {
    if (this.state !== "new" || !this.verified)
      throw new OpenCodeTransportError("subscribe", true);
    this.state = "subscribing";
    let accept!: () => void;
    let reject!: (error: OpenCodeTransportError) => void;
    const ready = new Promise<void>((resolve, fail) => {
      accept = resolve;
      reject = fail;
    });
    const timeout = setTimeout(() => this.fail(), 10000);
    this.watchdog = setInterval(() => {
      if (Date.now() - this.lastActivity > 45000) this.fail();
    }, 1000);
    this.watchdog.unref();
    this.reader = (async () => {
      try {
        for await (const event of this.events(() => {
          this.lastActivity = Date.now();
        })) {
          if (this.observationSealed) {
            this.observationLost = true;
            throw new OpenCodeTransportError(
              "event after observation barrier",
              true,
            );
          }
          if (event.type === "server.connected") {
            if (this.state !== "subscribing")
              throw new OpenCodeTransportError("stream continuity", true);
            this.state = "ready";
            clearTimeout(timeout);
            accept();
            continue;
          }
          if (this.state !== "ready") break;
          // Serial, awaited delivery; the native SSE reader bounds frames without a producer queue.
          this.processingObservation = true;
          try {
            await commit(event);
            if (this.barrierRevision >= Number.MAX_SAFE_INTEGER)
              this.invalidate("observation revision bound");
            this.barrierRevision++;
          } finally {
            this.processingObservation = false;
          }
        }
      } catch (error) {
        if (
          this.observationSealed &&
          !(error instanceof OpenCodeStreamEnded) &&
          !this.stream.signal.aborted
        )
          this.observationLost = true;
        this.fail();
      } finally {
        clearTimeout(timeout);
        if (this.watchdog) clearInterval(this.watchdog);
        if (this.state !== "closed") this.fail();
        reject(new OpenCodeTransportError("event stream", true));
      }
    })();
    await ready;
  }

  /** Client-hosted MCP uses the verified server itself. No extra listener,
   * config file, shell or general-purpose network permission is needed. */
  async attachTools(name: string, directory: string, tools: ClientMcpTool[], signal: AbortSignal): Promise<void> {
    if (this.tools || this.state !== "ready" || typeof WebSocket === "undefined")
      throw new OpenCodeTransportError("client MCP unavailable", false);
    const receipt = await this.mutate("mcp.client.token", (api, timeout) =>
      api.experimental.mcp.client.token(
        { name, location: { directory }, "x-opencode-ticket": "1" },
        { signal: AbortSignal.any([signal, timeout]) },
      ));
    if (receipt.location.directory !== directory || !receipt.data.ticket)
      return this.invalidate("client MCP binding");
    const url = new URL(this.origin);
    url.searchParams.set("ticket", receipt.data.ticket);
    const deadline = AbortSignal.any([signal, this.stream.signal, AbortSignal.timeout(10_000)]);
    const lost = () => {
      if (this.state !== "closed" && this.state !== "gap") this.fail();
    };
    // Attached clients are intentionally absent from mcp.list. Wait for the
    // SDK's tool catalog response before allowing the admitted prompt.
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        reject(new OpenCodeTransportError("client MCP handshake", true));
        lost();
      };
      if (deadline.aborted) return abort();
      deadline.addEventListener("abort", abort, { once: true });
      const catalog = Schema.is(Schema.Struct({
        result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
      }));
      let announced = false;
      class SessionSocket extends WebSocket {
        constructor(endpoint: string | URL, protocols?: string | string[]) {
          super(endpoint, protocols);
          // A one-use ticket cannot be reconnected. Fence the attempt on loss.
          this.addEventListener("close", lost, { once: true });
          this.addEventListener("error", lost, { once: true });
        }

        override send(data: Parameters<WebSocket["send"]>[0]) {
          super.send(data);
          if (announced || typeof data !== "string") return;
          const reply: unknown = JSON.parse(data);
          if (!catalog(reply)) return;
          if (reply.result.tools.length !== tools.length ||
              reply.result.tools.some((tool, index) => tool.name !== tools[index]?.name)) return abort();
          announced = true;
          deadline.removeEventListener("abort", abort);
          resolve();
        }
      }
      this.tools = connectClientMcp({ url: url.href, directory, name, tools, WebSocket: SessionSocket });
    });
  }

  /** Any uncertain mutation fences this transport. Callers must never retry prompt/steer/reply. */
  async mutate<T>(
    operation: string,
    action: (api: NativeClient, signal: AbortSignal) => Promise<T>,
    dispatch?: MutationDispatch,
  ): Promise<T> {
    if (this.state !== "ready" || this.observationSealed)
      throw new OpenCodeTransportError(operation, true);
    if (this.barrierRevision >= Number.MAX_SAFE_INTEGER)
      return this.invalidate("native mutation bound");
    // Reject before recording dispatch intent when the lease is already fenced.
    // A refusal here has no HTTP outcome to reconcile and leaves SSE intact.
    dispatch?.authorize?.();
    this.barrierRevision++;
    this.activeMutations++;
    let dispatched = false;
    try {
      const result = await action(
        this.nativeWithDispatchFence({
          authorize: () => dispatch?.authorize?.(),
          record: () => {
            if (dispatched) this.invalidate("duplicate native dispatch");
            dispatch?.record?.();
            dispatched = true;
          },
        }),
        AbortSignal.any([this.stream.signal, AbortSignal.timeout(10000)]),
      );
      if (!dispatched || this.state !== "ready")
        throw new OpenCodeTransportError(operation, true);
      return result;
    } catch (error) {
      // The pinned Promise SDK wraps a fetch rejection in its transport error.
      // A locally refused write did not reach the server. Keep its SSE drain.
      if (error instanceof Error && error.cause === fencedBeforeDispatch)
        throw new OpenCodeTransportError(operation, false);
      this.fail();
      throw new OpenCodeTransportError(operation, true);
    } finally {
      this.activeMutations--;
    }
  }

  /** Provider state is recovery evidence, never canonical replay. */
  async inspect<T>(
    operation: string,
    action: (api: NativeClient, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.state === "closed")
      throw new OpenCodeTransportError(operation, true);
    try {
      return await action(this.native, AbortSignal.timeout(10000));
    } catch {
      throw new OpenCodeTransportError(operation, this.state === "gap");
    }
  }

  get observationIntegrityLost(): boolean {
    return this.observationLost;
  }

  /** Bind host drain proof to a period without mutations or observations. */
  observationBarrierRevision(): number | undefined {
    if (
      this.state !== "ready" ||
      this.observationSealed ||
      !this.atFrameBoundary ||
      this.processingObservation ||
      this.observationLost ||
      this.activeMutations !== 0
    )
      return undefined;
    return this.barrierRevision;
  }

  /** Seal only the idle revision whose ordered native log was drained. */
  sealObservationStream(expectedRevision: number): boolean {
    const revision = this.observationBarrierRevision();
    if (revision === undefined || revision !== expectedRevision) return false;
    this.observationSealed = true;
    return true;
  }

  invalidate(operation: string): never {
    this.fail();
    throw new OpenCodeTransportError(operation, true);
  }

  get continuity(): "new" | "subscribing" | "ready" | "gap" | "closed" {
    return this.state;
  }

  /** Closing transport is not proof that the provider process or descendants stopped. */
  async close(): Promise<void> {
    if (!this.observationSealed) this.observationLost = true;
    this.state = "closed";
    this.disconnectedResolve("closed");
    this.stream.abort();
    if (this.watchdog) clearInterval(this.watchdog);
    await this.tools?.close();
    await this.reader;
  }

  private fail(): void {
    if (!this.observationSealed) this.observationLost = true;
    if (this.state !== "closed") {
      this.state = "gap";
      this.disconnectedResolve("gap");
      void this.tools?.close();
    }
    this.stream.abort();
  }
}

function allowsFencedRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): boolean {
  const request = input instanceof Request ? input : undefined;
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  if (method === "GET") return true;
  if (init?.body != null || request?.body != null) return false;
  const url = new URL(input instanceof Request ? input.url : input);
  // These are the pinned v2 operations that interrupt without resuming and
  // cancel undelivered input. Other writes stay fenced during cleanup.
  return (
    (method === "POST" &&
      url.search === "?resume=false" &&
      /^\/api\/session\/[^/]+\/interrupt$/u.test(url.pathname)) ||
    (method === "DELETE" &&
      url.search === "" &&
      /^\/api\/session\/[^/]+\/inbox\/[^/]+$/u.test(url.pathname))
  );
}

/** Bound native JSON/pages before the Promise client's JSON parser can allocate an unbounded body. */
const boundedNativeFetch: typeof fetch = async (input, init) => {
  // A redirect must never forward the private transport credential to another origin.
  const response = await fetch(input, { ...init, redirect: "error" });
  if (!response.body) return response;
  let bytes = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > 4 * 1024 * 1024)
          throw new Error("OpenCode response bound exceeded.");
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};
