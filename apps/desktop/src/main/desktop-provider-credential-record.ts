import { safeStorage } from "electron";
import { z } from "zod";
import { openPrivate, sealPrivate } from "./protected-storage";
import { randomUUID } from "node:crypto";
import { ProviderIdSchema, type ProviderId } from "@repo/shared-types";
import {
  RuntimeCredentialReferenceSchema,
  RuntimeProviderCredentialSchema,
  sameRuntimeCredentialReference,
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

const sealedValue = z.object({ encrypted: z.string().min(1).base64() }).strict();
const payload = z.object({ reference: RuntimeCredentialReferenceSchema, credential: RuntimeProviderCredentialSchema }).strict();

export function sealCredential(root: string, reference: RuntimeCredentialReference, credential: RuntimeProviderCredential) {
  const bytes = sealPrivate(root, "provider", JSON.stringify({ reference, credential }));
  return JSON.stringify({ encrypted: bytes.toString("base64") });
}

export function openCredential(root: string, reference: RuntimeCredentialReference, stored: unknown) {
  if (typeof stored !== "string") throw credentialStoreUnavailable();
  const { encrypted } = sealedValue.parse(JSON.parse(stored));
  return validatePayload(reference, openPrivate(root, "provider", Buffer.from(encrypted, "base64")));
}

// Only the explicit Mac restore may open a pre-v2 record with Electron safeStorage.
export function openPreviousMacCredential(reference: RuntimeCredentialReference, stored: unknown) {
  if (process.platform !== "darwin" || typeof stored !== "string" || !safeStorage.isEncryptionAvailable())
    throw credentialStoreUnavailable();
  const { encrypted } = sealedValue.parse(JSON.parse(stored));
  return validatePayload(reference, safeStorage.decryptString(Buffer.from(encrypted, "base64")));
}

function validatePayload(reference: RuntimeCredentialReference, decoded: string) {
  const record = payload.parse(JSON.parse(decoded));
  if (!sameRuntimeCredentialReference(reference, record.reference)) throw credentialStoreUnavailable();
  return parseCredentialValue(reference.providerId, record.credential);
}
