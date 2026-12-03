import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { ProviderIdSchema } from "@repo/shared-types";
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
const vaultSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  credentials: z.record(ProviderIdSchema, z.unknown()),
}).strict();
const v2EntrySchema = z.object({
  ciphertext: ciphertextSchema,
  connectionId: z.string(),
  ownerGeneration: z.number(),
  tokenMaterialVersion: z.number(),
}).strict();

export type LegacyCredentialDecrypt = (ciphertext: Buffer) => string;

function readLegacyVault(path: string): Buffer | null {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const file = fstatSync(descriptor);
    const uid = process.getuid?.();
    if (!file.isFile() || file.size > MAX_VAULT_BYTES || (uid !== undefined && file.uid !== uid)) {
      throw credentialStoreUnavailable();
    }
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
  settled: ReadonlySet<string>,
  expectedHash?: string,
) {
  const contents = readLegacyVault(path);
  const sourceHash = contents ? fingerprint(contents) : null;
  if (expectedHash !== undefined && sourceHash !== expectedHash) throw credentialStoreUnavailable();
  const vault = contents ? vaultSchema.parse(JSON.parse(contents.toString("utf8"))) : null;
  const records = [];
  const pending = [];
  for (const [rawProviderId, rawEntry] of Object.entries(vault?.credentials ?? {})) {
    if (settled.has(rawProviderId)) continue;
    const providerId = parseCredentialProvider(rawProviderId);
    try {
      const entry = vault?.version === 1 ? ciphertextSchema.parse(rawEntry) : v2EntrySchema.parse(rawEntry);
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
      records.push({ reference, credential: parseCredentialValue(providerId, value) });
    } catch {
      pending.push(providerId);
    }
  }
  return { sourceHash, records, pending };
}

export function retireLegacyCredentials(path: string, sourceHash: string | null): void {
  if (sourceHash === null) return;
  try {
    // A restored or downgraded profile may have a different vault. Retire only the imported file.
    const contents = readLegacyVault(path);
    if (contents && fingerprint(contents) === sourceHash) unlinkSync(path);
  } catch {
    // SQLite already owns the saved connections. Retry cleanup the next time it opens.
  }
}
