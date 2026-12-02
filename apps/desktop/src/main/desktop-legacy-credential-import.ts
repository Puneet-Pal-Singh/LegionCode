import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type Stats } from "node:fs";
import { ProviderIdSchema, type ProviderId } from "@repo/shared-types";
import { z } from "zod";
import {
  credentialStoreUnavailable,
  newCredentialReference,
  parseCredentialProvider,
  parseCredentialReference,
  parseCredentialValue,
} from "./desktop-provider-credential-record";

const MAX_VAULT_BYTES = 128 * 1024;
const ciphertextSchema = z.string().min(1).max(32_768).regex(/^[A-Za-z0-9+/]+=*$/);
const vaultSchema = z.discriminatedUnion("version", [
  z.object({ version: z.literal(1), credentials: z.record(ProviderIdSchema, ciphertextSchema) }).strict(),
  z.object({
    version: z.literal(2),
    credentials: z.record(ProviderIdSchema, z.object({
      ciphertext: ciphertextSchema,
      connectionId: z.string(),
      ownerGeneration: z.number(),
      tokenMaterialVersion: z.number(),
    }).strict()),
  }).strict(),
]);

export type LegacyCredentialDecrypt = (ciphertext: Buffer) => string;

function isLegacyVaultFile(file: Stats): boolean {
  const uid = process.getuid?.();
  return file.isFile() && file.nlink === 1 && file.size > 0 && file.size <= MAX_VAULT_BYTES &&
    (uid === undefined || file.uid === uid);
}

/** Settings can offer import without opening the file or contacting the key store. */
export function hasLegacyCredentialFile(path: string): boolean {
  try {
    return isLegacyVaultFile(lstatSync(path));
  } catch {
    return false;
  }
}

function readLegacyVault(path: string): Buffer | null {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    if (!isLegacyVaultFile(fstatSync(descriptor))) throw credentialStoreUnavailable();
    const bytes = Buffer.alloc(MAX_VAULT_BYTES + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, null);
      if (count === 0) return bytes.subarray(0, offset);
      offset += count;
    }
    throw credentialStoreUnavailable();
  } finally {
    closeSync(descriptor);
  }
}

function fingerprint(contents: Buffer): string {
  return createHash("sha256").update(contents).digest("hex");
}

export function readLegacyCredentials(
  path: string,
  decrypt: LegacyCredentialDecrypt,
  include: (providerId: ProviderId) => boolean,
) {
  const contents = readLegacyVault(path);
  if (!contents) return { sourceHash: null, records: [] };
  const vault = vaultSchema.parse(JSON.parse(contents.toString("utf8")));
  const records = Object.entries(vault.credentials).flatMap(([rawProviderId, entry]) => {
    const providerId = parseCredentialProvider(rawProviderId);
    if (!include(providerId)) return [];
    const reference = typeof entry === "string"
      ? newCredentialReference(providerId)
      : parseCredentialReference({
        providerId,
        connectionId: entry.connectionId,
        ownerGeneration: entry.ownerGeneration,
        tokenMaterialVersion: entry.tokenMaterialVersion,
      });
    const ciphertext = typeof entry === "string" ? entry : entry.ciphertext;
    const value: unknown = JSON.parse(decrypt(Buffer.from(ciphertext, "base64")));
    return [{ reference, credential: parseCredentialValue(providerId, value) }];
  });
  return { sourceHash: fingerprint(contents), records };
}
