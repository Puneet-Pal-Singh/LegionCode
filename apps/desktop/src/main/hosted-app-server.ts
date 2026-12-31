import { createAppServerClient, AppServerTransportError, cloudCheckoutTimeoutMs, createAppServerHttpTransport } from "@legioncode/sdk";
import { type CloseDeviceSlot, WorkspaceScopeIdSchema } from "@repo/platform-protocol";
import {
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

/** HTTP adaptation only; hosted authentication, admission and runtime remain canonical. */
export class DesktopHostedAppServer {
  private readonly pending = new Set<string>();

  private readonly cancelable = new Map<string, { scope: HostedRequestScope; controller: AbortController }>();

  cancelDraft(value: unknown) {
    const input = CancelHostedDraftSchema.parse(value);
    const pending = this.cancelable.get(input.requestId);
    if (pending && sameHostedScope(pending.scope, input.scope)) pending.controller.abort();
  }

  constructor(private readonly account: Pick<DesktopHostedAccount, "run">) {}

  async closeSlot(slot: CloseDeviceSlot, scope: HostedRequestScope, clientVersion: string) {
    if (scope.accountId !== slot.dispatch.owner) throw new Error("Cloud account changed");
    return createAppServerClient({
      clientId: "legioncode-desktop-hosted", clientVersion,
      transport: {
        request: async (envelope, serialized) => {
          const result = await this.request({
            requestId: crypto.randomUUID(), scope: { ...scope, expectedWorkspaceId: slot.workspaceId },
            serializedEnvelope: serialized ?? JSON.stringify(envelope),
          }, () => {});
          if (!result.ok) throw new Error("Worker closure unavailable");
          return result.payload;
        },
      },
    }).closeDeviceSlot(slot);
  }

  async request(value: unknown, onResponse: (event: HostedResponseEvent) => void): Promise<HostedRequestResult> {
    const input = HostedRequestSchema.parse(value);
    const request = parseHostedEnvelope(input.serializedEnvelope);
    const expectedWorkspaceId = input.scope.expectedWorkspaceId;
    switch (request.method) {
      case "harness/connections/list":
      case "harness/setup":
      case "harness/status":
      case "harness/models":
      case "harness/generate":
        if (request.params.workspaceId !== expectedWorkspaceId || !WorkspaceScopeIdSchema.safeParse(expectedWorkspaceId).success) {
          throw new Error("Hosted agent settings require the current workspace");
        }
        break;
    }
    let metadata: HostedResponseMetadata | null = null;
    let invalidMetadata = false;
    if (this.pending.has(input.requestId) || this.pending.size >= 64) throw new Error("Hosted request is already pending or unavailable");
    this.pending.add(input.requestId);
    const controller = isCancelableHostedRequest(request.method) ? new AbortController() : undefined;
    if (controller) this.cancelable.set(input.requestId, { scope: input.scope, controller });
    try {
      return await this.account.run(input.scope, async (session) => {
        controller?.signal.throwIfAborted();
        // Foreground polling waits for the previous read before scheduling another.
        const listing = request.method === "session/list" || request.method === "workspace/list";
        const transport = createAppServerHttpTransport({
          baseUrl: BRAIN, credentials: "include",
          timeoutMs: request.method === "turn/userInput" && "review" in request.params &&
            request.params.review === "close-device-slot" ? 15_000 : listing ? 30_000 : request.method === "harness/generate" ? 300_000 : cloudCheckoutTimeoutMs(request) ?? null,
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
