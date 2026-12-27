import {
  APP_SERVER_PROTOCOL_VERSION,
  AppServerResponseSchema,
  type AppServerRequest,
} from "@legioncode/app-server/protocol";
import {
  DesktopCodexSignInStatusSchema,
  LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID,
  type DesktopCodexSignInStatus,
  type DesktopLocalCodexConnectionRequest,
  type DesktopLocalCodexConnectionResult,
} from "../shared/desktop-api";

interface LocalCodexConnectionPorts {
  request(request: AppServerRequest): Promise<unknown>;
  readSignIn(): Promise<DesktopCodexSignInStatus>;
  isCurrent(): boolean;
  withCurrentWorkspace<T>(operation: () => Promise<T>): Promise<T>;
}

/** Save the verified standalone profile through the same writer as other harnesses. */
export async function saveLocalCodexConnection(
  scope: DesktopLocalCodexConnectionRequest,
  ports: LocalCodexConnectionPorts,
): Promise<DesktopLocalCodexConnectionResult> {
  const { environmentId, workspaceId, grantedAt } = scope;
  const protocolVersion = APP_SERVER_PROTOCOL_VERSION;

  async function workspaceMatches() {
    if (!ports.isCurrent()) return false;
    const response = AppServerResponseSchema.parse(await ports.request({
      method: "workspace/current",
      protocolVersion,
      params: {},
    }));
    if (response.method !== "workspace/current" || !response.ok) {
      throw new Error("Local workspace status is unavailable");
    }
    const grant = response.result.grant;
    return ports.isCurrent() && grant?.workspaceId === workspaceId &&
      grant.grantedAt === grantedAt && grant.readiness === "ready" &&
      grant.capabilities.includes("git");
  }

  try {
    if (!await workspaceMatches()) return { state: "workspace_changed" };
    const signIn = DesktopCodexSignInStatusSchema.parse(await ports.readSignIn());

    return await ports.withCurrentWorkspace(async () => {
      if (!await workspaceMatches()) return { state: "workspace_changed" };
      if (signIn.state !== "chatgpt") return { state: "sign_in_required", signIn };
      const response = AppServerResponseSchema.parse(await ports.request({
        method: "harness/setup",
        protocolVersion,
        params: {
          workspaceId,
          environmentId,
          harness: "codex",
          connectionId: LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID,
          // The SQLite writer scopes this receipt by actor, environment and workspace.
          clientCommandId: `${LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID}:${grantedAt}`,
        },
      }));
      if (!await workspaceMatches()) return { state: "workspace_changed" };
      if (response.method !== "harness/setup" || !response.ok) {
        return { state: "unavailable" };
      }
      const { instance } = response.result;
      if (instance.workspaceId !== workspaceId || instance.environmentId !== environmentId ||
          instance.harness !== "codex" || instance.connectionId !== LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID ||
          instance.state === "ready") {
        return { state: "unavailable" };
      }
      return { state: "saved", instance };
    });
  } catch {
    return { state: "unavailable" };
  }
}
