import type { AppServerRequest, AppServerTransport } from "./app-server-client.js";
import { APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES } from "@repo/platform-protocol";
import {
  AppServerErrorSchema,
  AppServerFailureResponseSchema,
  AppServerResponseSchema,
  LOCAL_APP_SERVER_IMAGE_REQUEST_HEADER,
  isLocalAppServerImageRequest,
  assertLocalAppServerRequestBudget,
} from "@legioncode/app-server/protocol";

// Pinning checks storage, runner authority and live GitHub access before a
// conditional write. The same operation occurs at different points on each host.
export function cloudCheckoutTimeoutMs(request: AppServerRequest): number | undefined {
  switch (request.method) {
    case "session/pullRequests":
      // A pending publication can spend five seconds reconciling its receipt
      // before the server verifies the PR with GitHub.
      return 30_000;
    case "workspace/configuration/read":
      return request.params.includeEnvironments || request.params.checkRepositoryAccess ? 30_000 : undefined;
    case "workspace/configuration/update":
      return request.params.patch.pin ? 90_000 : undefined;
    case "session/create":
      return request.params.destination || request.params.dispatch ? 90_000 : undefined;
    default:
      return undefined;
  }
}

export type AppServerHttpTransportOptions = {
  baseUrl: string;
  credential?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number | null;
  /** Null preserves an operation's existing uncapped response-body contract. */
  maxResponseBytes?: number | null;
  /** Keeps malformed response diagnostics within the caller's established bound. */
  responsePreviewLimit?: number;
  credentials?: RequestCredentials;
  signal?: AbortSignal;
  requestHeaders?: (
    envelope: AppServerRequest,
  ) => Record<string, string> | Promise<Record<string, string>>;
  /** Capture request ownership before preparation and validate it just before dispatch. */
  prepareRequest?: (envelope: AppServerRequest) => (() => void) | undefined;
  /** Allows only schema-valid conflict receipts at HTTP 409 for thread input commands. */
  acceptThreadInputConflict?: boolean;
};

export type AppServerHttpResponseMetadata = {
  status: number;
  headers: Headers;
};


export class AppServerTransportError extends Error {
  constructor(
    public readonly code: "transport" | "timeout" | "aborted" | "server_error" | "invalid_response",
    message: string,
    public readonly statusCode?: number,
    public readonly serverCode?: string,
    public readonly cause?: unknown,
    public readonly responsePreview?: string,
  ) {
    super(message);
    this.name = "AppServerTransportError";
  }
}

export function createAppServerHttpTransport(
  options: AppServerHttpTransportOptions,
): AppServerTransport {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  const performRequest = async (
      envelope: AppServerRequest,
      {
        serializedEnvelope,
        onResponse,
        beforeSend,
        signal,
      }: {
        serializedEnvelope?: string;
        onResponse?: (metadata: AppServerHttpResponseMetadata) => void;
        beforeSend?: (serializedEnvelope: string) => string;
        signal?: AbortSignal;
      } = {},
    ): Promise<{ payload: unknown; metadata: AppServerHttpResponseMetadata }> => {
      const controller = new AbortController();
      const recovery = envelope.method === "checkout/inspect" && envelope.params.operation.kind === "recovery";
      let timedOut = false;
      const abort = () => controller.abort();
      options.signal?.addEventListener("abort", abort, { once: true });
      signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted || signal?.aborted) controller.abort();
      // A cold agent can require a sandbox boot and a verified runtime download.
      const agentRequest = envelope.method === "harness/models" || envelope.method === "harness/generate";
      const action = envelope.method === "workspace/configuration/update" && envelope.params.patch.environmentChange?.action;
      const building = action === "build" || action === "setup";
      const inspection = envelope.method === "checkout/inspect" ? envelope.params.operation : undefined;
      // Opening a pinned preview can clone and verify multiple repositories.
      const inspecting = inspection?.kind === "changes" || (inspection?.kind === "desktop" && inspection.action === "open");
      // Rechecking the saved artifact, creating Git objects and opening the PR are
      // a single user-approved operation. Never retry a timed-out write automatically.
      const publishing = envelope.method === "git/publishHostedWorkspaceDraft" ||
        envelope.method === "git/publishHostedSavedArtifact" || envelope.method === "git/publishRecoveredHostedSavedArtifact";
      const timeout = options.timeoutMs === null ? null : setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, options.timeoutMs ?? cloudCheckoutTimeoutMs(envelope) ?? (building ? 900_000 : agentRequest || inspecting || publishing ? 300_000 : inspection || envelope.method === "git/hostedSavedCommitTarget" ? 20_000 : 5_000));

      try {
        const assertPreparedRequest = options.prepareRequest?.(envelope);
        const suppliedHeaders = await options.requestHeaders?.(envelope);
        const headers = new Headers();
        for (const [name, value] of Object.entries(suppliedHeaders ?? {})) {
          const normalizedName = name.toLowerCase();
          if (normalizedName === "accept" || normalizedName === "content-type" || normalizedName === "authorization") continue;
          headers.set(name, value);
        }
        if (
          envelope.method === "turn/submit" || envelope.method === "harness/generate" || envelope.method === "turn/userInput" ||
          envelope.method === "git/stage" || envelope.method === "git/commit"
        ) {
          headers.set("X-LegionCode-AppServer-Method", envelope.method);
        }
        headers.set("Accept", "application/json");
        headers.set("Content-Type", "application/json");
        if (options.credential) headers.set("Authorization", `Bearer ${options.credential}`);
        const candidateBody = serializedEnvelope ?? JSON.stringify(envelope);
        assertPreparedRequest?.();
        const body = beforeSend ? beforeSend(candidateBody) : candidateBody;
        // This private local opt-in is never added to hosted Web requests.
        if (options.credential && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname)) {
          assertLocalAppServerRequestBudget(envelope, body);
          headers.delete(LOCAL_APP_SERVER_IMAGE_REQUEST_HEADER);
          if (isLocalAppServerImageRequest(envelope)) {
            headers.set(LOCAL_APP_SERVER_IMAGE_REQUEST_HEADER, "1");
          }
        }
        const response = await fetchImpl(`${baseUrl}/app-server/request`, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          ...(recovery && { cache: "no-store" as const }),
          credentials: options.credentials,
          signal: controller.signal,
        });
        const responseMetadata = { status: response.status, headers: response.headers };
        onResponse?.(responseMetadata);
        const isJson = response.headers.get("content-type")?.toLowerCase().includes("application/json") ?? false;
        if (recovery && (!response.ok || !isJson)) {
          await response.body?.cancel();
          throw new AppServerTransportError("server_error", "Recovery unavailable", response.status);
        }
        const result = await readBoundedJson(
          response,
          options.maxResponseBytes === undefined ? APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES : options.maxResponseBytes,
          recovery || envelope.method === "git/commit" ? 0 : options.responsePreviewLimit ?? 120,
        );
        if (result === undefined) {
          throw new AppServerTransportError(
            "invalid_response",
            "App Server returned invalid JSON",
            response.status,
          );
        }
        const { payload, preview } = result;
        if (!isJson && (envelope.method === "git/commit" || isHostedLifecycleMethod(envelope.method) || isThreadInputMethod(envelope.method))) {
          throw new AppServerTransportError(
            "invalid_response",
            response.ok ? "Expected JSON response" : "Unexpected non-JSON error response",
            response.status,
            undefined,
            undefined,
            preview,
          );
        }
        if (payload === undefined) {
          throw new AppServerTransportError(
            "invalid_response",
            response.headers.get("content-type")?.toLowerCase().includes("application/json")
              ? "Malformed JSON error response"
              : "Unexpected non-JSON error response",
            response.status,
            undefined,
            undefined,
            preview,
          );
        }
        if (!response.ok) {
          if (
            response.status === 409 &&
            options.acceptThreadInputConflict &&
            isThreadInputMethod(envelope.method) &&
            envelope.method !== "thread/input/list" &&
            isValidThreadInputConflict(payload, envelope)
          ) {
            return { payload, metadata: responseMetadata };
          }
          const failure = AppServerFailureResponseSchema.safeParse(payload);
          if (
            failure.success &&
            failure.data.protocolVersion === envelope.protocolVersion &&
            failure.data.method === envelope.method
          ) {
            return { payload, metadata: responseMetadata };
          }
          const genericError = AppServerErrorSchema.safeParse(payload);
          if (genericError.success) {
            throw new AppServerTransportError(
              "server_error",
              genericError.data.message,
              response.status,
              genericError.data.code,
              payload,
            );
          }
          throw new AppServerTransportError(
            "transport",
            "App Server request failed",
            response.status,
            undefined,
            payload,
          );
        }
        return { payload, metadata: responseMetadata };
      } catch (error) {
        if (recovery) throw new AppServerTransportError("transport", "Recovery unavailable");
        if (error instanceof AppServerTransportError) throw error;
        if (timedOut) {
          throw new AppServerTransportError("timeout", "App Server request timed out");
        }
        if (options.signal?.aborted || signal?.aborted) {
          throw new AppServerTransportError("aborted", "App Server request was aborted");
        }
        throw new AppServerTransportError("transport", "App Server is unreachable", undefined, undefined, error);
      } finally {
        if (timeout !== null) clearTimeout(timeout);
        options.signal?.removeEventListener("abort", abort);
        signal?.removeEventListener("abort", abort);
      }
    };

  return {
    request: async (envelope, _serializedEnvelope, signal): Promise<unknown> =>
      (await performRequest(envelope, { signal })).payload,
    requestWithMetadata: (envelope, serializedEnvelope, onResponse, beforeSend) =>
      performRequest(envelope, { serializedEnvelope, onResponse, beforeSend }),
  };
}

function isHostedLifecycleMethod(method: AppServerRequest["method"]): boolean {
  return method === "turn/interrupt" || method === "turn/lifecycleEvents" ||
    method === "turn/lifecycleEventChunk" || method === "turn/diff" || method === "turn/commitReview" ||
    method === "turn/approval" || method === "turn/permissions" || method === "turn/compact";
}

function isThreadInputMethod(method: AppServerRequest["method"]): boolean {
  return method === "turn/steer" || method === "turn/resume" ||
    method.startsWith("thread/input/");
}

function isValidThreadInputConflict(payload: unknown, envelope: AppServerRequest): boolean {
  const parsed = AppServerResponseSchema.safeParse(payload);
  if (!parsed.success || !parsed.data.ok || parsed.data.method !== envelope.method) return false;
  return typeof parsed.data.result === "object" && parsed.data.result !== null &&
    "status" in parsed.data.result && parsed.data.result.status === "conflict";
}

async function readBoundedJson(
  response: Response,
  maxResponseBytes: number | null,
  responsePreviewLimit: number,
): Promise<{ payload: unknown | undefined; preview: string } | undefined> {
  const declaredLength = response.headers.get("content-length");
  if (maxResponseBytes !== null && declaredLength && Number(declaredLength) > maxResponseBytes) {
    await response.body?.cancel();
    throw new AppServerTransportError("transport", "App Server response is too large", response.status);
  }
  if (!response.body) return undefined;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (maxResponseBytes !== null && totalBytes > maxResponseBytes) {
        await reader.cancel();
        throw new AppServerTransportError("transport", "App Server response is too large", response.status);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const text = new TextDecoder().decode(bytes);
    const preview = text.trim().slice(0, responsePreviewLimit);
    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      return { payload: undefined, preview };
    }
    return { payload, preview };
  } catch {
    return { payload: undefined, preview: "" };
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new TypeError("App Server base URL must be an absolute HTTP URL");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new TypeError("App Server base URL must be an absolute HTTP URL");
  }
  return parsed.toString().replace(/\/+$/, "");
}
