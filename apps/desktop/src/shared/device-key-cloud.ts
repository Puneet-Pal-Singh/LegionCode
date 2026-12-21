import { z } from "zod";
import { RunIdSchema, WorkspaceScopeIdSchema } from "@repo/platform-protocol";
import { CLOUD_PROVIDER_KEY_STORAGE_CONSENT, ProviderIdSchema } from "@repo/shared-types";
import { HostedRequestScopeSchema } from "./hosted-request";

export const DEVICE_KEY_CLOUD_CHANNEL = "desktop:use-device-key-in-cloud";
export const DeviceKeyCloudRequest = z.object({
  scope: HostedRequestScopeSchema.omit({ expectedWorkspaceId: true }),
  workspaceId: WorkspaceScopeIdSchema,
  runId: RunIdSchema.optional(),
  providerId: ProviderIdSchema,
  cloudStorageConsent: z.literal(CLOUD_PROVIDER_KEY_STORAGE_CONSENT),
}).strict();
export const DeviceKeyCloudReceipt = DeviceKeyCloudRequest.pick({ workspaceId: true, providerId: true })
  .extend({ credentialId: z.string().uuid() }).nullable();
export type DeviceKeyCloudInput = z.input<typeof DeviceKeyCloudRequest>;
export type DeviceKeyCloudResult = z.output<typeof DeviceKeyCloudReceipt>;
