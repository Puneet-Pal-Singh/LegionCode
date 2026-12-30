import { randomUUID } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { validateCloudflareDevIsolation } from "../gates/check-cloudflare-dev-isolation.mjs";
import { nativeDevRequiredSecrets } from "./native-cloud-deployment-observation.mjs";
import { readJsonc } from "./local-wrangler-config.mjs";
import { readNativeDevOciPublicationReceipt } from "./native-dev-oci-publication-journal.mjs";
import { NATIVE_DEV_OCI_REPOSITORY, verifyNativeDevOciReleasePackage } from "./native-oci-publisher.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const devConfigPath = resolve(root, "apps/secure-agent-api/wrangler.dev.jsonc");
const accountPattern = /^[a-f0-9]{32}(?![\s\S])/u;
const applicationPattern = /^[A-Za-z0-9_-]{1,128}(?![\s\S])/u;
const sha256Pattern = /^[a-f0-9]{64}(?![\s\S])/u;
const nativeContainer = {
  name: NATIVE_DEV_OCI_REPOSITORY,
  class_name: "NativeSandbox",
  images: { sandbox: { dockerfile: "./Dockerfile" } },
  scheduling_policy: "durable_object",
};

function requireDevConfig(values) {
  if (validateCloudflareDevIsolation().length !== 0) throw new Error("NATIVE_DEV_ISOLATION_FAILED");
  const config = readJsonc(devConfigPath);
  const placement = {
    NATIVE_PLACEMENT_ACCOUNT_ID: values["account-id"],
    NATIVE_PLACEMENT_APPLICATION_ID: values["application-id"],
    NATIVE_DEPLOYMENT_RECEIPT_PUBLIC_KEY: values["receipt-public-key"],
  };
  const native = config.containers?.filter(entry =>
    entry.name === nativeContainer.name || entry.class_name === nativeContainer.class_name);
  const binding = config.durable_objects?.bindings?.filter(entry =>
    entry.name === "NativeSandbox" || entry.class_name === "NativeSandbox");
  const originalNative = native?.[0];
  const nativeSettings = Object.entries(nativeContainer);
  if (config.name !== "legioncode-api-dev" || config.env !== undefined ||
      config.vars?.ENVIRONMENT !== "development" || config.version_metadata?.binding !== "CF_VERSION_METADATA" ||
      native?.length !== 1 || Object.keys(originalNative).length !== nativeSettings.length ||
      nativeSettings.some(([key, value]) => !isDeepStrictEqual(originalNative[key], value)) ||
      binding?.length !== 1 || binding[0].name !== "NativeSandbox" || binding[0].class_name !== "NativeSandbox" ||
      binding[0].script_name !== undefined ||
      (config.account_id !== undefined && config.account_id !== values["account-id"]) ||
      nativeDevRequiredSecrets.some(name => Object.hasOwn(config.vars, name)) ||
      Object.entries(placement).some(([key, value]) => config.vars[key] !== undefined && config.vars[key] !== value)) {
    throw new Error("NATIVE_DEV_CONFIG_SCOPE_MISMATCH");
  }
  return { config, native: originalNative, placement };
}

function writeTemporaryConfig(config) {
  // Wrangler resolves the entry point and Sandbox Dockerfile relative to this directory.
  const path = resolve(dirname(devConfigPath), `.wrangler-native-dev-${randomUUID()}.jsonc`);
  const fd = openSync(path, "wx", 0o600);
  try {
    try { writeFileSync(fd, `${JSON.stringify(config, null, 2)}\n`); }
    finally { closeSync(fd); }
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
  return path;
}

async function main() {
  const required = [
    "package-directory", "state-directory", "source-commit", "oci-tar-sha256", "source-receipt-sha256",
    "account-id", "application-id", "registry-repository", "receipt-public-key",
  ];
  const { values } = parseArgs({ options: {
    ...Object.fromEntries(required.map(name => [name, { type: "string" }])),
    help: { type: "boolean" },
  } });
  if (values.help) {
    process.stdout.write("Usage: node scripts/local-dev/prepare-native-dev-wrangler.mjs " +
      required.map(name => "--" + name + " <value>").join(" ") + "\n" +
      `Use the verified OCI artifact, the authorized ${NATIVE_DEV_OCI_REPOSITORY} repository and existing Native placement. ` +
      "The state directory must contain the original confirmed registry publication. Supply the Ed25519 public key as raw hex. " +
      "Supply NATIVE_PLACEMENT_READ_TOKEN via Wrangler --secrets-file at deployment if absent. " +
      "Prints the path of a temporary config beside Secure's wrangler.dev.jsonc.\n");
    return;
  }
  const repository = values["registry-repository"];
  if (required.some(name => !values[name]) ||
      !accountPattern.test(values["account-id"]) || !applicationPattern.test(values["application-id"]) ||
      !sha256Pattern.test(values["receipt-public-key"]) || repository !== NATIVE_DEV_OCI_REPOSITORY) {
    throw new Error("NATIVE_DEV_INPUT_REQUIRED");
  }

  const verified = await verifyNativeDevOciReleasePackage({
    repositoryRoot: root, packageDirectory: values["package-directory"], expectedSourceCommit: values["source-commit"],
    expectedArchiveSha256: values["oci-tar-sha256"], expectedSourceReceiptSha256: values["source-receipt-sha256"],
  });
  try {
    const account = values["account-id"];
    const publication = readNativeDevOciPublicationReceipt({
      stateDirectory: values["state-directory"], accountId: account, repository,
      archiveSha256: verified.archiveSha256, sourceReceiptSha256: verified.sourceReceiptSha256,
      imageDigest: verified.imageDigest, sourceCommit: verified.sourceCommit,
    });
    if (["helperSha256", "policySourceSha256", "workflowRunId", "workflowRunAttempt"].some(key => publication[key] !== verified[key])) {
      throw new Error("NATIVE_DEV_PUBLICATION_PACKAGE_MISMATCH");
    }
    const { config, native, placement } = requireDevConfig(values);
    config.account_id = account;
    Object.assign(config.vars, placement);
    // Require both secrets at upload so a missing binding cannot replace
    // a working development service with an unusable signed checkout.
    config.secrets = { ...config.secrets, required: [
      ...new Set([...(config.secrets?.required ?? []), ...nativeDevRequiredSecrets]),
    ] };
    native.images.sandbox = { image: publication.image };
    process.stdout.write(`${writeTemporaryConfig(config)}\n`);
  } finally {
    verified.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const code = error instanceof Error && /^(?:NATIVE_DEV|OCI)_[A-Z0-9_]+$/u.test(error.message)
      ? error.message : "NATIVE_DEV_WRANGLER_CONFIG_FAILED";
    console.error(code);
    process.exitCode = 1;
  });
}
