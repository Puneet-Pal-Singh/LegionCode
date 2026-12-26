import { z } from "zod";
import { decryptToken, encryptToken } from "@legioncode/github-bridge";
import { AppServerOperationError } from "@legioncode/app-server/server";
import type { CloudAccess, CloudEnvironmentCatalog, CloudEnvironmentChange } from "@repo/platform-protocol";
import type { Env } from "../../types/ai";

export const SecretVault = z.record(z.string().uuid(), z.object({
  version: z.string(), ciphertext: z.string(), iv: z.string(), tag: z.string(),
}).strict());
type Vault = z.infer<typeof SecretVault>;
type Secret = CloudAccess["secrets"][number];
type Save = Extract<CloudEnvironmentChange, { action: "save" }>;

function invalid() {
  return new AppServerOperationError(409, "conflict", "Re-enter changed or unavailable HTTP secrets before saving or rebuilding.");
}

async function encryptionKey(env: Env, version: string, user: string, id: string, secret: Secret) {
  const master = version === (env.BYOK_CREDENTIAL_ENCRYPTION_KEY_VERSION || "v1")
    ? env.BYOK_CREDENTIAL_ENCRYPTION_KEY
    : version === env.BYOK_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS_VERSION ? env.BYOK_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS : undefined;
  if (!master?.trim()) throw invalid();
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(master), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const context = JSON.stringify(["legioncode:http-secret:v1", user, id, secret.ref, secret.key, secret.scope, secret.domains]);
  const bytes = await crypto.subtle.sign("HMAC", key, encoder.encode(context));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

// Only server-assigned references can survive a metadata-only edit. Binding the
// host list prevents an existing credential being redirected to another host.
export async function sealSecrets(env: Env, user: string, id: string, vault: Vault, change: Save, previous?: CloudAccess) {
  const writes = new Map(change.secretWrites?.map(item => [item.key, item.value]));
  if (writes.size !== (change.secretWrites?.length ?? 0)) throw invalid();
  for (const secret of change.draft.access?.secrets ?? []) {
    const value = writes.get(secret.key);
    if (value !== undefined) {
      writes.delete(secret.key);
      secret.ref = crypto.randomUUID();
      const version = env.BYOK_CREDENTIAL_ENCRYPTION_KEY_VERSION || "v1";
      vault[secret.ref] = { version, ...await encryptToken(value, await encryptionKey(env, version, user, id, secret)) };
    } else if (!secret.ref || !vault[secret.ref] ||
        !previous?.secrets.some(old => JSON.stringify(old) === JSON.stringify(secret))) throw invalid();
  }
  if (writes.size) throw invalid();
}

export function retainSecrets(catalog: CloudEnvironmentCatalog, vault: Vault) {
  const retained = new Set(catalog.environments.flatMap(item => [item.draft, item.published]
    .flatMap(def => def?.access?.secrets.map(secret => secret.ref) ?? [])));
  for (const ref of Object.keys(vault)) if (!retained.has(ref)) delete vault[ref];
}

export async function resolveSecrets(env: Env, user: string, id: string, vault: Vault, access: CloudAccess) {
  return Promise.all(access.secrets.map(async secret => {
    const encrypted = secret.ref && vault[secret.ref];
    if (!encrypted) throw invalid();
    const value = await decryptToken(encrypted, await encryptionKey(env, encrypted.version, user, id, secret));
    return { key: secret.key, value };
  }));
}
