import { randomUUID } from "node:crypto";
import { app } from "electron";
import { createAppServerClient } from "@legioncode/sdk";
import { AXIS_PROVIDER_ID, findBuiltinProvider, isLaunchSupportedProvider } from "@repo/shared-types";
import { DeviceKeyCloudReceipt, DeviceKeyCloudRequest } from "../shared/device-key-cloud";
import type { DesktopProviderCredentialStore } from "./desktop-provider-credential-store";
import type { DesktopHostedAppServer } from "./hosted-app-server";

export async function useDeviceKeyInCloud(
  value: unknown, store: DesktopProviderCredentialStore,
  server: DesktopHostedAppServer, assertCurrent: (owner: string) => void,
) {
  const { providerId, workspaceId, runId, scope, cloudStorageConsent } = DeviceKeyCloudRequest.parse(value);
  assertCurrent(scope.accountId);
  const provider = findBuiltinProvider(providerId);
  if (!provider || providerId === AXIS_PROVIDER_ID || !isLaunchSupportedProvider(provider) ||
      !provider.authModes.includes("api_key")) throw new Error("Unsupported provider");
  const reference = await store.captureRuntimeCredentialReference(providerId);
  if (!reference) throw new Error("Device key unavailable");

  // This transport stays in main. The renderer cannot supply a URL, a secret or an arbitrary envelope.
  const client = createAppServerClient({
    clientId: "legioncode-desktop-hosted", clientVersion: app.getVersion(),
    transport: {
      request: async (envelope, serializedEnvelope) => {
        assertCurrent(scope.accountId);
        const response = await server.request({
          requestId: randomUUID(), scope: { ...scope, expectedWorkspaceId: workspaceId },
          serializedEnvelope: serializedEnvelope ?? JSON.stringify(envelope),
        }, () => {});
        if (!response.ok) throw new Error("Cloud request failed");
        return response.payload;
      },
    },
  });
  const { workspaces } = await client.listHostedWorkspaces();
  const target = workspaces.find(({ workspace }) => workspace.id === workspaceId &&
    workspace.status === "active" && workspace.userId === scope.accountId);
  if (!target) throw new Error("No matching Cloud workspace");
  const [preferences, credentials] = await Promise.all([
    client.readProviderPreferences(runId), client.listProviderCredentials(runId),
  ]);
  if (preferences.userId !== scope.accountId || preferences.workspaceId !== workspaceId ||
      credentials.some(key => key.userId !== scope.accountId || key.workspaceId !== workspaceId ||
        (key.providerId === providerId && key.deletedAt === null))) throw new Error("Cloud destination changed");
  assertCurrent(scope.accountId);
  const lease = await store.acquireRuntimeCredentialLease(reference);
  assertCurrent(scope.accountId);
  if (!lease.credential || !lease.canDeliver()) throw new Error("Device key changed");
  const saved = await client.connectProviderCredential(runId, {
    providerId, secret: lease.credential.apiKey, config: lease.credential.connectionConfig, cloudStorageConsent,
  });
  assertCurrent(scope.accountId);
  if (saved.workspaceId !== workspaceId || saved.userId !== scope.accountId || saved.providerId !== providerId ||
      saved.deletedAt !== null || saved.status !== "connected") throw new Error("Unexpected Cloud key receipt");
  return DeviceKeyCloudReceipt.parse({ workspaceId, providerId, credentialId: saved.credentialId });
}
