import type { AppServerRequest } from "@legioncode/app-server/protocol";
import { AppServerTransportError, cloudCheckoutTimeoutMs, createAppServerHttpTransport } from "@legioncode/sdk";
import {
  assertHostedHarnessScope,
  CancelHostedDraftSchema,
  sameHostedScope,
  type HostedRequestScope,
  HostedRequestSchema,
  HostedRequestResultSchema,
  HostedResponseMetadataSchema,
  hostedRequestHeaders,
  isCancelableHostedRequest,
  parseHostedEnvelope,
  type HostedRequestResult,
  type HostedResponseEvent,
  type HostedResponseMetadata,
} from "../shared/hosted-request";
import type { DesktopHostedAccount } from "./hosted-account";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

const BRAIN = DESKTOP_HOSTED_TARGET.brainOrigin;

// Use the SDK method budgets for harness calls. Preserve unbounded hosted streams.
function hostedTimeout(method: AppServerRequest["method"]): number | null | undefined {
  switch (method) {
    // The SDK bounds team admission and status reads separately from generation.
    case "harness/team/read":
    case "harness/team/command":
    case "harness/selection/read":
    case "harness/selection/select":
    case "harness/generate":
      return undefined;
    default:
      return null;
  }
}

/** HTTP adaptation only; hosted authentication, admission and runtime remain canonical. */
export class DesktopHostedAppServer {
  private readonly pending = new Set<string>();

  private readonly cancelable = new Map<string, { scope: HostedRequestScope; controller: AbortController }>();

  cancelDraft(value: unknown) {
    const input = CancelHostedDraftSchema.parse(value);
    const pending = this.cancelable.get(input.requestId);
    if (pending && sameHostedScope(pending.scope, input.scope)) pending.controller.abort();
  }

  constructor(private readonly account: Pick<DesktopHostedAccount, "runWithScopeCheck">) {}

  async request(value: unknown, onResponse: (event: HostedResponseEvent) => void): Promise<HostedRequestResult> {
    const input = HostedRequestSchema.parse(value);
    const request = parseHostedEnvelope(input.serializedEnvelope);
    assertHostedHarnessScope(request, input.scope);
    const expectedWorkspaceId = input.scope.expectedWorkspaceId;
    let metadata: HostedResponseMetadata | null = null;
    let invalidMetadata = false;
    if (this.pending.has(input.requestId) || this.pending.size >= 64) throw new Error("Hosted request is already pending or unavailable");
    this.pending.add(input.requestId);
    const controller = isCancelableHostedRequest(request.method) ? new AbortController() : undefined;
    if (controller) this.cancelable.set(input.requestId, { scope: input.scope, controller });
    try {
      return await this.account.runWithScopeCheck(input.scope, async (session, assertCurrent) => {
        controller?.signal.throwIfAborted();
        // Foreground polling waits for the previous read before scheduling another.
        const listing = request.method === "session/list" || request.method === "workspace/list";
        const transport = createAppServerHttpTransport({
          baseUrl: BRAIN, credentials: "include",
          timeoutMs: listing ? 30_000 : cloudCheckoutTimeoutMs(request) ?? hostedTimeout(request.method),
          prepareRequest: () => assertCurrent,
          signal: controller?.signal,
          acceptThreadInputConflict: true,
          requestHeaders: (envelope) => ({
            ...hostedRequestHeaders(envelope.method),
            ...(expectedWorkspaceId ? { "X-Workspace-Id": expectedWorkspaceId } : {}),
          }),
          fetchImpl: (url, options) => {
            if (url !== `${BRAIN}/app-server/request`) throw new Error("Hosted endpoint is unavailable");
            return session.fetch(url, options);
          },
        });
        const result = await transport.requestWithMetadata!(request, input.serializedEnvelope, (observed) => {
          assertCurrent();
          const parsed = HostedResponseMetadataSchema.safeParse({
            status: observed.status,
            runId: observed.headers.get("X-Run-Id"),
            threadId: observed.headers.get("X-Thread-Id"),
            turnId: observed.headers.get("X-Turn-Id"),
            runAttemptId: observed.headers.get("X-Run-Attempt-Id"),
          });
          if (!parsed.success) { invalidMetadata = true; return; }
          metadata = parsed.data;
          // A destroyed renderer or failed notification never abandons the original body read.
          try { onResponse({ requestId: input.requestId, scope: input.scope, metadata }); } catch { /* Result includes the same receipt. */ }
        });
        if (invalidMetadata) throw new Error("Hosted response metadata was invalid");
        controller?.signal.throwIfAborted();
        // The IPC result schema includes the complete App Server response.
        const verified = HostedRequestResultSchema.parse({
          requestId: input.requestId, scope: input.scope, ok: true, payload: result.payload, metadata,
        });
        if (!verified.ok) throw new Error("Hosted response was invalid");
        const response = verified.payload;
        if (response.method !== request.method) throw new Error("Hosted response method mismatch");
        if (response.ok && (response.method === "harness/selection/read" || response.method === "harness/selection/select") &&
            (request.method === "harness/selection/read" || request.method === "harness/selection/select")) {
          const { workspaceId, environmentId, sessionId, threadId } = request.params;
          const receipt = response.result;
          if (receipt.workspaceId !== workspaceId || receipt.environmentId !== environmentId ||
              receipt.sessionId !== sessionId || receipt.threadId !== threadId)
            throw new Error("Hosted selection response scope mismatch");
        }
        if (request.method === "session/pullRequests" && response.ok && response.method === "session/pullRequests" &&
            response.result.sessionId !== request.params.sessionId)
          throw new Error("Hosted pull request response session mismatch");
        return verified;
      });
    } catch (error) {
      return HostedRequestResultSchema.parse({
        requestId: input.requestId, scope: input.scope, ok: false, metadata,
        error: {
          code: error instanceof AppServerTransportError ? error.code : "transport",
          message: "Hosted App Server request failed",
          ...(error instanceof AppServerTransportError && error.statusCode !== undefined ? { statusCode: error.statusCode } : {}),
        },
      });
    } finally {
      // The original SDK request, including body settlement and scope recheck, has returned.
      this.cancelable.delete(input.requestId);
      this.pending.delete(input.requestId);
    }
  }
}
