import { CLOUD_PROVIDER_KEY_STORAGE_CONSENT } from "@repo/shared-types";
import type { ProviderAuditEvent, ProviderCredentialRecord } from "./types.js";

export function providerKeyConsentAudit(
  record: ProviderCredentialRecord,
  consent: typeof CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
): ProviderAuditEvent {
  if (consent !== CLOUD_PROVIDER_KEY_STORAGE_CONSENT) throw new Error("Cloud key storage consent is required");
  return {
    eventType: "connect",
    status: "success",
    providerId: record.providerId,
    credentialId: record.credentialId,
    metadataJson: JSON.stringify({
      cloudStorageConsent: consent,
      tokenMaterialVersion: record.tokenMaterialVersion,
    }),
  };
}
