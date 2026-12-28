import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openNativeDevOciPublicationJournal } from "./native-dev-oci-publication-journal.mjs";
import {
  NATIVE_DEV_OCI_REPOSITORY, publishNativeDevOciImage, verifyNativeDevOciReleasePackage,
} from "./native-oci-publisher.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const registryHost = "registry.cloudflare.com";
const issuer = "https://api.cloudflare.com/client/v4";
const accountPattern = /^[a-f0-9]{32}(?![\s\S])/u;
const bearerPattern = /^[\x21-\x7e]{1,4096}(?![\s\S])/u;
const usernamePattern = /^[\x21-\x39\x3b-\x7e]{1,128}(?![\s\S])/u;
const passwordPattern = /^[\x20-\x7e]{1,16384}(?![\s\S])/u;
const credentialLifetimeMinutes = 15;
const credentialSafetyMs = 30_000;
const responseLimit = 32 * 1024;

/** The provider credential is account-scoped. Only the fixed Dev publisher
 * receives it, and the original credential request is never retried. */
export async function acquireNativeDevRegistryCredential({ accountId, token, journal }, fetchImpl = fetch) {
  const intent = journal.readIntent();
  if (typeof accountId !== "string" || !accountPattern.test(accountId) ||
      typeof token !== "string" || !bearerPattern.test(token) || intent.accountId !== accountId ||
      intent.repository !== NATIVE_DEV_OCI_REPOSITORY || intent.phase !== "prepared" || intent.pendingAction !== undefined) {
    throw new Error("OCI_DEV_REGISTRY_ISSUER_SCOPE_INVALID");
  }
  const url = `${issuer}/accounts/${accountId}/containers/registries/${registryHost}/credentials`;
  let password;
  try {
    journal.recordIntent({ phase: "credential-pending", pendingAction: { method: "POST", kind: "credential" } });
    const expiresAt = Date.now() + credentialLifetimeMinutes * 60_000 - credentialSafetyMs;
    const signal = AbortSignal.timeout(15_000);
    const response = await fetchImpl(url, {
      method: "POST", redirect: "manual", credentials: "omit", signal,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ expiration_minutes: credentialLifetimeMinutes, permissions: ["pull", "push"] }),
    });
    if (response.url !== url || response.redirected || ![200, 201].includes(response.status) ||
        response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      await response.body?.cancel();
      throw new Error("OCI_DEV_REGISTRY_CREDENTIAL_UNKNOWN");
    }
    const envelope = await readIssuerReply(response.body);
    const credential = envelope?.result;
    if (signal.aborted || envelope?.success !== true || !Array.isArray(envelope.errors) || envelope.errors.length !== 0 ||
        credential?.account_id !== accountId || credential.registry_host !== registryHost ||
        typeof credential.username !== "string" || !usernamePattern.test(credential.username) ||
        typeof credential.password !== "string" || !passwordPattern.test(credential.password)) {
      throw new Error("OCI_DEV_REGISTRY_CREDENTIAL_UNKNOWN");
    }
    password = Buffer.from(credential.password, "ascii");
    journal.recordIntent({ phase: "prepared", pendingAction: undefined });
    return { accountId, registryHost, username: credential.username, password, expiresAt };
  } catch {
    password?.fill(0);
    throw new Error("OCI_DEV_REGISTRY_CREDENTIAL_UNKNOWN");
  }
}

async function readIssuerReply(body) {
  if (!body) throw new Error("OCI_DEV_REGISTRY_CREDENTIAL_UNKNOWN");
  const reader = body.getReader();
  const bytes = Buffer.alloc(responseLimit);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > responseLimit - offset) throw new Error("OCI_DEV_REGISTRY_CREDENTIAL_UNKNOWN");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
  } finally {
    bytes.fill(0);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function main() {
  const required = ["package-directory", "state-directory", "source-commit", "oci-tar-sha256", "source-receipt-sha256", "account-id"];
  const { values } = parseArgs({ options: {
    ...Object.fromEntries(required.map(name => [name, { type: "string" }])),
    help: { type: "boolean" }, publish: { type: "boolean" },
  } });
  if (values.help) {
    process.stdout.write("Usage: node scripts/local-dev/publish-native-dev-oci.mjs --publish " +
      required.map(name => `--${name} <value>`).join(" ") + "\n" +
      `Publishes to ${NATIVE_DEV_OCI_REPOSITORY} in the authorized Dev account. ` +
      "Use independent OCI and source receipt digests, the dedicated owner-only state directory, and the authorized NATIVE_RELEASE_REGISTRY_ISSUER_TOKEN.\n");
    return;
  }
  const accountId = values["account-id"];
  const token = process.env.NATIVE_RELEASE_REGISTRY_ISSUER_TOKEN;
  if (!values.publish || required.some(name => !values[name]) || !accountPattern.test(accountId) ||
      !token || !bearerPattern.test(token)) throw new Error("OCI_DEV_PUBLISH_AUTHORIZATION_REQUIRED");
  const verifiedPackage = await verifyNativeDevOciReleasePackage({
    repositoryRoot, packageDirectory: values["package-directory"], expectedSourceCommit: values["source-commit"],
    expectedArchiveSha256: values["oci-tar-sha256"], expectedSourceReceiptSha256: values["source-receipt-sha256"],
  });
  let journal;
  try {
    const repository = NATIVE_DEV_OCI_REPOSITORY;
    const tag = `source-${verifiedPackage.sourceCommit}-${randomUUID().replaceAll("-", "")}`;
    journal = openNativeDevOciPublicationJournal({
      stateDirectory: values["state-directory"], accountId, repository, tag, sourceCommit: verifiedPackage.sourceCommit,
      imageDigest: verifiedPackage.imageDigest, archiveSha256: verifiedPackage.archiveSha256,
      sourceReceiptSha256: verifiedPackage.sourceReceiptSha256,
    });
    const receipt = await publishNativeDevOciImage({
      verifiedPackage, accountId, repository, tag, readIntent: journal.readIntent, recordIntent: journal.recordIntent,
      acquireCredential: () => acquireNativeDevRegistryCredential({ accountId, token, journal }),
    });
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
  } finally {
    try { journal?.close(); } finally { verifiedPackage.close(); }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const code = error instanceof Error && /^(?:OCI|NATIVE_DEV)_[A-Z0-9_]+$/u.test(error.message)
      ? error.message : "OCI_DEV_PUBLICATION_FAILED";
    console.error(code);
    process.exitCode = 1;
  });
}
