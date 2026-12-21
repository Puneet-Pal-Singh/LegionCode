import {
  AXIS_PROVIDER_ID,
  CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
  getLaunchSupportedProviders,
  type BYOKCredential,
  type ProviderRegistryEntry,
} from "@repo/shared-types";
import type { DeviceKeyCloudInput } from "../../shared/device-key-cloud";

export type DeviceKeyInventory = {
  ids: readonly string[];
  error?: string;
};

/** The renderer only receives provider IDs. Device storage may be locked while Cloud works. */
export async function readDeviceProviders(): Promise<DeviceKeyInventory> {
  try {
    const result = await window.desktop.credential({ operation: "list" });
    if (!Array.isArray(result)) throw new Error("Unexpected credential response.");
    return { ids: result.filter(item => item.status === "present").map(item => item.providerId) };
  } catch {
    return { ids: [], error: "Couldn’t read saved device keys. Check access in Local settings." };
  }
}

export function deviceProvidersForCloud({ catalog, savedKeys, device }: {
  catalog: ProviderRegistryEntry[];
  savedKeys: BYOKCredential[];
  device?: DeviceKeyInventory;
}) {
  if (!device?.ids.length) return [];
  // A disconnected or revoked Cloud key must be handled explicitly, never replaced here.
  return getLaunchSupportedProviders(catalog).filter(entry =>
    entry.providerId !== AXIS_PROVIDER_ID && entry.authModes.includes("api_key") &&
    device.ids.includes(entry.providerId) && !savedKeys.some(key => key.providerId === entry.providerId));
}

/** Native confirmation, secret access and the authenticated upload all happen in main. */
type DeviceKeyTarget = DeviceKeyCloudInput["scope"] & Pick<DeviceKeyCloudInput, "workspaceId" | "runId">;

export async function confirmDeviceKeyCopy(binding: DeviceKeyTarget, providerId: string) {
  const { target, accountId, generation, workspaceId, runId } = binding;
  const receipt = await window.desktop.useDeviceKeyInCloud({
    scope: { target, accountId, generation }, workspaceId, ...(runId ? { runId } : {}),
    providerId, cloudStorageConsent: CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
  });
  if (receipt === null) return null;
  if (receipt.providerId !== providerId || receipt.workspaceId !== workspaceId || !receipt.credentialId)
    throw new Error("The Cloud key did not match the selected workspace and provider.");
  return receipt.credentialId;
}
