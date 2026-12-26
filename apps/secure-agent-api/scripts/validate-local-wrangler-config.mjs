import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  durableObjectConfiguration,
  sandboxCapacity,
  hasWorkerIdentityParity,
  readJsonc,
} from "../../../scripts/local-dev/local-wrangler-config.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const appDirectory = path.resolve(scriptDirectory, "..");
const localConfigPath = path.join(appDirectory, "wrangler.local.jsonc");
const defaultConfigPath = path.join(appDirectory, "wrangler.jsonc");
export const LOCAL_WRANGLER_CONFIG_REMEDIATION =
  "Secure runtime local development is blocked: reconcile wrangler.local.jsonc with the tracked Worker name, bindings, migrations, sandbox image and capacity while preserving private options.";

/** @typedef {{ canonical: string, local: string }} SecureRuntimeConfigPaths */

export function validateSecureRuntimeLocalCapacity(
  paths = { canonical: defaultConfigPath, local: localConfigPath },
) {
  let canonicalConfig;
  let localConfig;
  try {
    canonicalConfig = readJsonc(paths.canonical);
    localConfig = readJsonc(paths.local);
  } catch (error) {
    throw new Error(LOCAL_WRANGLER_CONFIG_REMEDIATION, { cause: error });
  }

  if (
    !hasWorkerIdentityParity(canonicalConfig, localConfig) ||
    JSON.stringify(durableObjectConfiguration(localConfig)) !==
      JSON.stringify(durableObjectConfiguration(canonicalConfig))
  ) {
    throw new Error(LOCAL_WRANGLER_CONFIG_REMEDIATION);
  }

  const localCapacity = sandboxCapacity(localConfig);
  const defaultCapacity = sandboxCapacity(canonicalConfig);
  if (!localCapacity || !defaultCapacity) {
    throw new Error(LOCAL_WRANGLER_CONFIG_REMEDIATION);
  }

  if (localCapacity !== defaultCapacity) {
    throw new Error(
      `Secure runtime local SANDBOX_MAX_INSTANCES (${localCapacity}) must match the canonical default (${defaultCapacity}). Update apps/secure-agent-api/wrangler.local.jsonc before starting local workers.`,
    );
  }
  if (localCapacity < 2) {
    throw new Error(
      `Secure runtime local SANDBOX_MAX_INSTANCES must allow parallel runs; received ${localCapacity}.`,
    );
  }

  return localCapacity;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const capacity = validateSecureRuntimeLocalCapacity();
    console.log(
      `[secure-runtime/dev] local parallel capacity verified: ${capacity}`,
    );
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : LOCAL_WRANGLER_CONFIG_REMEDIATION,
    );
    process.exitCode = 1;
  }
}
