import { AppServerResponseSchema } from "@legioncode/app-server/protocol";
import { AppServerTransportError, createAppServerHttpTransport } from "@legioncode/sdk";
import { WorkspaceScopeIdSchema } from "@repo/platform-protocol";
import {
  CancelHostedDraftSchema,
  sameHostedScope,
  type HostedRequestScope,
  HostedRequestSchema,
  HostedRequestResultSchema,
  HostedResponseMetadataSchema,
  hostedRequestHeaders,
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

  private readonly drafts = new Map<string, { scope: HostedRequestScope; controller: AbortController }>();

  cancelDraft(value: unknown) {
    const input = CancelHostedDraftSchema.parse(value);
    const pending = this.drafts.get(input.requestId);
    if (pending && sameHostedScope(pending.scope, input.scope)) pending.controller.abort();
  }

  constructor(private readonly account: Pick<DesktopHostedAccount, "run">) {}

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
    const controller = request.method === "harness/generate" ? new AbortController() : undefined;
    if (controller) this.drafts.set(input.requestId, { scope: input.scope, controller });
    try {
      const payload = await this.account.run(input.scope, async (session) => {
        const transport = createAppServerHttpTransport({
          baseUrl: BRAIN, credentials: "include", timeoutMs: controller ? 300_000 : null,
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
        const response = AppServerResponseSchema.parse(result.payload);
        if (response.method !== request.method) throw new Error("Hosted response method mismatch");
        if (request.method === "session/pullRequests" && response.ok && response.method === "session/pullRequests" &&
            response.result.sessionId !== request.params.sessionId)
          throw new Error("Hosted pull request response session mismatch");
        return response;
      });
      return HostedRequestResultSchema.parse({ requestId: input.requestId, scope: input.scope, ok: true, payload, metadata });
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
      this.drafts.delete(input.requestId);
      this.pending.delete(input.requestId);
    }
  }
}
