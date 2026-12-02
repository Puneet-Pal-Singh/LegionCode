import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type Stats } from "node:fs";
import { ProviderIdSchema, type ProviderId } from "@repo/shared-types";
import { z } from "zod";
import {
  credentialStoreUnavailable,
  newCredentialReference,
  parseCredentialReference,
  parseCredentialValue,
} from "./desktop-provider-credential-record";
import type { RuntimeCredentialReference, RuntimeProviderCredential } from "./runtime-credentials";

const MAX_VAULT_BYTES = 128 * 1024;
const ciphertextSchema = z.string().min(1).max(32_768).regex(/^[A-Za-z0-9+/]+=*$/);
const v2EntrySchema = z.object({
  ciphertext: ciphertextSchema,
  connectionId: z.string(),
  ownerGeneration: z.number(),
  tokenMaterialVersion: z.number(),
}).strict();
const vaultSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  credentials: z.custom<Record<string, unknown>>(
    (value) => typeof value === "object" && value !== null && !Array.isArray(value),
  ),
}).strict();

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
  openDecrypt: () => LegacyCredentialDecrypt,
  include: (providerId: ProviderId) => boolean,
) {
  const contents = readLegacyVault(path);
  if (!contents) return null;
  const vault = vaultSchema.parse(JSON.parse(contents.toString("utf8")));
  const candidates: { reference: RuntimeCredentialReference; ciphertext: string }[] = [];
  let remaining = 0;
  for (const [rawProviderId, entry] of Object.entries(vault.credentials)) {
    const provider = ProviderIdSchema.safeParse(rawProviderId);
    if (!provider.success) {
      remaining += 1;
      continue;
    }
    const providerId = provider.data;
    if (!include(providerId)) continue;
    try {
      if (vault.version === 1) {
        candidates.push({
          reference: newCredentialReference(providerId),
          ciphertext: ciphertextSchema.parse(entry),
        });
      } else {
        const { ciphertext, ...identity } = v2EntrySchema.parse(entry);
        candidates.push({ reference: parseCredentialReference({ providerId, ...identity }), ciphertext });
      }
    } catch {
      remaining += 1;
    }
  }

  const records: { reference: RuntimeCredentialReference; credential: RuntimeProviderCredential }[] = [];
  const sourceHash = fingerprint(contents);
  if (!candidates.length) return { sourceHash, records, remaining };

  let decrypt: LegacyCredentialDecrypt;
  try {
    decrypt = openDecrypt();
  } catch {
    // An unavailable OS key store and a denied prompt can have the same shape.
    // Do not attempt individual reads again until the user repeats the action.
    return { sourceHash, records, remaining: remaining + candidates.length };
  }
  for (const { reference, ciphertext } of candidates) {
    try {
      const value: unknown = JSON.parse(decrypt(Buffer.from(ciphertext, "base64")));
      records.push({ reference, credential: parseCredentialValue(reference.providerId, value) });
    } catch {
      // A corrupt ciphertext or an opaque decrypt error cannot invalidate an
      // independently validated key from the same explicit import.
      remaining += 1;
    }
  }
  return { sourceHash, records, remaining };
}
