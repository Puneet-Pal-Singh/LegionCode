import {
  AppServerRequestSchema,
  assertLocalAppServerRequestBudget,
  type AppServerRequest,
} from "@legioncode/app-server/protocol";

import { LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID } from "../shared/desktop-api";

export type TrustedFrameFacts = {
  senderFrameRoutingId: number | undefined;
  mainFrameRoutingId: number | undefined;
  senderFrameUrl: string | undefined;
  expectedRendererUrl: string | undefined;
  hasDesktopWindow: boolean;
};

export function assertTrustedDesktopFrame(facts: TrustedFrameFacts): void {
  if (
    !facts.hasDesktopWindow ||
    facts.mainFrameRoutingId === undefined ||
    facts.senderFrameRoutingId === undefined ||
    facts.senderFrameRoutingId !== facts.mainFrameRoutingId ||
    facts.senderFrameUrl === undefined ||
    facts.senderFrameUrl !== facts.expectedRendererUrl
  ) {
    throw new Error("Untrusted Desktop renderer");
  }
}

export class WorkspaceSelectionTokens<Selection = import("@repo/platform-protocol").GrantLocalWorkspaceRequest> {
  private readonly selections = new Map<
    string,
    { value: Selection; senderId: number; expiresAt: number; timer?: ReturnType<typeof setTimeout> }
  >();

  constructor(private readonly discard?: (value: Selection) => void) {}

  issue(
    token: string,
    value: Selection,
    senderId: number,
    expiresAt: number,
  ): void {
    this.clearForSender(senderId);
    const timer = this.discard && setTimeout(() => {
      if (this.selections.get(token)?.timer === timer) this.remove(token, true);
    }, Math.max(0, expiresAt - Date.now())).unref();
    this.selections.set(token, { value, senderId, expiresAt, timer });
  }

  consume(token: string, senderId: number, now = Date.now()): Selection | null {
    const selection = this.selections.get(token);
    if (!selection || selection.senderId !== senderId) return null;
    const expired = selection.expiresAt <= now;
    this.remove(token, expired);
    if (expired) return null;
    return selection.value;
  }

  clearForSender(senderId: number): void {
    for (const [token, selection] of this.selections) {
      if (selection.senderId === senderId) this.remove(token, true);
    }
  }

  clear(): void {
    for (const token of this.selections.keys()) this.remove(token, true);
  }

  private remove(token: string, discard: boolean): void {
    const selection = this.selections.get(token);
    if (!selection) return;
    this.selections.delete(token);
    clearTimeout(selection.timer);
    if (discard) this.discard?.(selection.value);
  }
}

export function resolveDesktopAppServerRequest(
  value: unknown,
  senderId: number,
  selections: WorkspaceSelectionTokens,
): AppServerRequest {
  const request = AppServerRequestSchema.parse(value);
  assertLocalAppServerRequestBudget(request);
  if (request.method === "harness/setup" &&
      request.params.connectionId === LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID) {
    throw new Error("The standalone Codex profile requires verified connection setup");
  }
  if (request.method !== "workspace/grant") return request;
  if (!("selectionToken" in request.params)) {
    throw new Error("Desktop workspace grants require a picker selection");
  }

  const selection = selections.consume(request.params.selectionToken, senderId);
  if (!selection) throw new Error("Workspace selection is expired or unavailable");

  return AppServerRequestSchema.parse({
    ...request,
    params: selection,
  });
}
