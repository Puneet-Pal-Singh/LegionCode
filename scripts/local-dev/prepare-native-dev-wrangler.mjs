import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { validateCloudflareDevIsolation } from "../gates/check-cloudflare-dev-isolation.mjs";
import { readJsonc } from "./local-wrangler-config.mjs";
import { verifyNativeOciPackage } from "./native-oci-publisher.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const devConfigPath = resolve(root, "apps/secure-agent-api/wrangler.dev.jsonc");
const accountPattern = /^[a-f0-9]{32}(?![\s\S])/u;
const applicationPattern = /^[A-Za-z0-9_-]{1,128}(?![\s\S])/u;
const sourcePattern = /^[a-f0-9]{40}(?![\s\S])/u;
const sha256Pattern = /^[a-f0-9]{64}(?![\s\S])/u;
const repoComponent = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";
const repoPattern = new RegExp(`^${repoComponent}(?:/${repoComponent})*(?![\\s\\S])`, "u");
const contextFilterPath = "apps/secure-agent-api/.dockerignore";
const nativeContainer = {
  name: "legioncode-api-native-sandbox-dev",
  class_name: "NativeSandbox",
  image: "./Dockerfile",
  instance_type: "basic",
  max_instances: 1,
  scheduling_policy: "default",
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
      nativeSettings.some(([key, value]) => originalNative[key] !== value) ||
      binding?.length !== 1 || binding[0].name !== "NativeSandbox" || binding[0].class_name !== "NativeSandbox" ||
      binding[0].script_name !== undefined ||
      (config.account_id !== undefined && config.account_id !== values["account-id"]) ||
      Object.entries(placement).some(([key, value]) => config.vars[key] !== undefined && config.vars[key] !== value)) {
    throw new Error("NATIVE_DEV_CONFIG_SCOPE_MISMATCH");
  }
  return { config, native: originalNative, placement };
}

function requireMatchingContextFilter(sourceCommit) {
  const read = ref => execFileSync("git", ["ls-tree", ref, "--", contextFilterPath], {
    cwd: root, encoding: "utf8", maxBuffer: 4096, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull },
  });
  const source = read(sourceCommit);
  if (!/^100644 blob [a-f0-9]{40}\t/u.test(source) || source !== read("HEAD")) {
    throw new Error("NATIVE_DEV_CONTEXT_FILTER_MISMATCH");
  }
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
    "package-directory", "source-commit", "oci-tar-sha256", "source-receipt-sha256",
    "account-id", "application-id", "registry-repository", "receipt-public-key",
  ];
  const { values } = parseArgs({ options: {
    ...Object.fromEntries(required.map(name => [name, { type: "string" }])),
    help: { type: "boolean" },
  } });
  if (values.help) {
    process.stdout.write("Usage: node scripts/local-dev/prepare-native-dev-wrangler.mjs " +
      required.map(name => "--" + name + " <value>").join(" ") + "\n" +
      "Use the verified OCI artifact and an authorized Dev registry repository and existing Native placement. " +
      "Supply the Ed25519 public key as raw hex. Prints the path of a temporary config beside Secure's wrangler.dev.jsonc.\n");
    return;
  }
  const repository = values["registry-repository"];
  if (required.some(name => !values[name]) || !sourcePattern.test(values["source-commit"]) ||
      !sha256Pattern.test(values["oci-tar-sha256"]) || !sha256Pattern.test(values["source-receipt-sha256"]) ||
      !accountPattern.test(values["account-id"]) || !applicationPattern.test(values["application-id"]) ||
      !sha256Pattern.test(values["receipt-public-key"]) || repository.length > 180 || !repoPattern.test(repository) ||
      repository.startsWith("legioncode-nq-")) throw new Error("NATIVE_DEV_INPUT_REQUIRED");

  const verified = await verifyNativeOciPackage({
    repositoryRoot: root, packageDirectory: values["package-directory"], expectedSourceCommit: values["source-commit"],
  });
  try {
    if (verified.archiveSha256 !== values["oci-tar-sha256"] ||
        verified.sourceReceiptSha256 !== values["source-receipt-sha256"]) throw new Error("NATIVE_DEV_PACKAGE_MISMATCH");
    requireMatchingContextFilter(verified.sourceCommit);
    const { config, native, placement } = requireDevConfig(values);
    const account = values["account-id"];
    config.account_id = account;
    Object.assign(config.vars, placement);
    native.image = `registry.cloudflare.com/${account}/${repository}@${verified.imageDigest}`;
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
