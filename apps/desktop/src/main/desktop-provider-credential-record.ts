import { randomUUID } from "node:crypto";
import { ProviderIdSchema, type ProviderId } from "@repo/shared-types";
import {
  RuntimeCredentialReferenceSchema,
  RuntimeProviderCredentialSchema,
  type RuntimeCredentialReference,
  type RuntimeProviderCredential,
} from "./runtime-credentials";

export function credentialStoreUnavailable(): Error {
  return new Error("Protected provider credentials are unavailable");
}

export function parseCredentialProvider(value: unknown): ProviderId {
  const provider = ProviderIdSchema.safeParse(value);
  if (!provider.success) throw credentialStoreUnavailable();
  return provider.data;
}

export function parseCredentialReference(value: unknown): RuntimeCredentialReference {
  const reference = RuntimeCredentialReferenceSchema.safeParse(value);
  if (!reference.success) throw credentialStoreUnavailable();
  return reference.data;
}

export function parseCredentialValue(providerId: ProviderId, value: unknown): RuntimeProviderCredential {
  const credential = RuntimeProviderCredentialSchema.safeParse(value);
  if (!credential.success || (credential.data.connectionConfig && credential.data.connectionConfig.providerId !== providerId)) {
    throw credentialStoreUnavailable();
  }
  return credential.data;
}

export function newCredentialReference(providerId: ProviderId): RuntimeCredentialReference {
  return { providerId, connectionId: randomUUID(), ownerGeneration: 1, tokenMaterialVersion: 1 };
}
