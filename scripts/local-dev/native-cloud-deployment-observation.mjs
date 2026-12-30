import { NATIVE_DEV_OCI_REPOSITORY } from "./native-oci-publisher.mjs";

export const nativeDevRequiredSecrets = Object.freeze([
  "INTERNAL_RUNTIME_EVENT_SECRET", "NATIVE_PLACEMENT_READ_TOKEN",
]);

const WORKER_NAME = "legioncode-api-dev";
const APPLICATION_NAME = NATIVE_DEV_OCI_REPOSITORY;
const ARTIFACT_BUCKET = "legioncode-artifacts-dev";
const NATIVE_BINDING = "NativeSandbox";
const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const MAX_RESPONSE_BYTES = 512 * 1024;
const OBSERVATION_TIMEOUT_MS = 20_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/u;
const accountOrNamespace = /^[a-f0-9]{32}(?![\s\S])/u;
const ed25519PublicKey = /^[a-f0-9]{64}(?![\s\S])/u;
const applicationIdentifier = /^[A-Za-z0-9_-]{1,128}(?![\s\S])/u;
const bearerHeader = /^Bearer [\x21-\x7e]{1,4096}(?![\s\S])/u;
const digestImage = /^sha256:[a-f0-9]{64}(?![\s\S])/u;

/** Observe the development control plane before signing a release. The
 * deployment and application reads do not attest any running guest. */
export async function observeNativeDevDeployment(input, fetchImpl = fetch) {
  try {
    const { accountId, applicationId, workerVersionId, imageReference, authorization } = input;
    const imagePrefix = `registry.cloudflare.com/${accountId}/${NATIVE_DEV_OCI_REPOSITORY}@`;
    if (!matches(accountId, accountOrNamespace) || !matches(applicationId, applicationIdentifier) ||
        !matches(workerVersionId, uuid) || !matches(authorization, bearerHeader) ||
        typeof imageReference !== "string" || !imageReference.startsWith(imagePrefix) ||
        !digestImage.test(imageReference.slice(imagePrefix.length))) throw unavailable();

    const signal = AbortSignal.timeout(OBSERVATION_TIMEOUT_MS);
    const accountPath = "/accounts/" + accountId;
    const workerPath = accountPath + "/workers/scripts/" + WORKER_NAME;
    const deploymentPath = workerPath + "/deployments";
    const applicationPath = accountPath + "/containers/applications/" + applicationId;
    const get = (resource) => readCloudflareResult(resource, authorization, signal, fetchImpl);

    const deployment = readLatestDeployment(await get(deploymentPath), workerVersionId);
    const worker = readReleaseBindings(await get(workerPath + "/versions/" + workerVersionId), {
      workerVersionId, accountId, applicationId, imageReference,
    });
    const expected = { accountId, applicationId, namespaceId: worker.namespaceId };
    const application = readNativeApplication(await get(applicationPath), expected);

    const latestApplication = readNativeApplication(await get(applicationPath), expected);
    const latestDeployment = readLatestDeployment(await get(deploymentPath), workerVersionId);
    if (latestDeployment.id !== deployment.id || latestDeployment.createdOn !== deployment.createdOn ||
        latestApplication.updatedAt !== application.updatedAt) throw unavailable();
    signal.throwIfAborted();

    return Object.freeze({
      accountId: latestApplication.accountId,
      applicationId: latestApplication.id,
      namespaceId: worker.namespaceId,
      workerVersionId: worker.versionId,
      imageReference: worker.imageReference,
      receiptPublicKey: worker.receiptPublicKey,
    });
  } catch {
    throw unavailable();
  }
}

function readLatestDeployment(result, workerVersionId) {
  // Cloudflare specifies the first entry as the deployment serving traffic.
  const deployment = Array.isArray(result.deployments) ? result.deployments[0] : undefined;
  if (!isRecord(deployment) || !matches(deployment.id, uuid) || !isTimestamp(deployment.created_on) ||
      deployment.strategy !== "percentage" || !Array.isArray(deployment.versions) ||
      deployment.versions.length !== 1) throw unavailable();
  const [version] = deployment.versions;
  if (!isRecord(version) || version.version_id !== workerVersionId || version.percentage !== 100) throw unavailable();
  return { id: deployment.id, createdOn: deployment.created_on };
}

function readReleaseBindings(result, { workerVersionId, accountId, applicationId, imageReference }) {
  const bindings = result.resources?.bindings;
  if (result.id !== workerVersionId || !Array.isArray(bindings) || !bindings.every(isRecord)) throw unavailable();
  const nativeBindings = bindings.filter(binding => binding.name === NATIVE_BINDING ||
    (binding.type === "durable_object_namespace" && binding.class_name === NATIVE_BINDING));
  const [binding] = nativeBindings;
  if (nativeBindings.length !== 1 || binding.name !== NATIVE_BINDING || binding.class_name !== NATIVE_BINDING ||
      binding.type !== "durable_object_namespace" ||
      (binding.script_name !== undefined && binding.script_name !== WORKER_NAME) ||
      !matches(binding.namespace_id, accountOrNamespace)) throw unavailable();
  requireBinding(bindings, "CF_VERSION_METADATA", "version_metadata");
  // Check the exact version being signed, including inherited bindings.
  for (const name of nativeDevRequiredSecrets) requireBinding(bindings, name, "secret_text");
  const artifacts = requireBinding(bindings, "ARTIFACTS", "r2_bucket");
  const placementAccount = requireBinding(bindings, "NATIVE_PLACEMENT_ACCOUNT_ID", "plain_text");
  const placementApplication = requireBinding(bindings, "NATIVE_PLACEMENT_APPLICATION_ID", "plain_text");
  const key = requireBinding(bindings, "NATIVE_DEPLOYMENT_RECEIPT_PUBLIC_KEY", "plain_text");
  if (artifacts.bucket_name !== ARTIFACT_BUCKET ||
      artifacts.jurisdiction !== undefined || placementAccount.text !== accountId ||
      placementApplication.text !== applicationId || !matches(key.text, ed25519PublicKey)) throw unavailable();
  // Durable Object scheduling pins the image on the immutable Worker version.
  // The application owns the namespace, while start() selects the live profile.
  const containers = result.resources.script_runtime?.containers;
  if (!Array.isArray(containers) || !containers.every(isRecord)) throw unavailable();
  const candidates = containers.filter(entry => entry.name === APPLICATION_NAME ||
    entry.class_name === NATIVE_BINDING);
  const [native] = candidates;
  if (candidates.length !== 1 || native.class_name !== NATIVE_BINDING || native.name !== APPLICATION_NAME ||
      Object.keys(native).length !== 3 || !isRecord(native.images) || Object.keys(native.images).length !== 1 ||
      native.images.sandbox !== imageReference) throw unavailable();
  return {
    versionId: result.id, namespaceId: binding.namespace_id,
    receiptPublicKey: key.text, imageReference: native.images.sandbox,
  };
}

function requireBinding(bindings, name, type) {
  const matching = bindings.filter(binding => binding.name === name);
  if (matching.length !== 1 || matching[0].type !== type) throw unavailable();
  return matching[0];
}

function readNativeApplication(result, expected) {
  const configuration = result.configuration;
  if (result.id !== expected.applicationId || result.account_id !== expected.accountId ||
      result.name !== APPLICATION_NAME || result.scheduling_policy !== "durable_object" ||
      result.durable_objects?.namespace_id !== expected.namespaceId ||
      result.id !== expected.namespaceId || !isRecord(configuration) || Object.keys(configuration).length !== 0 ||
      !isTimestamp(result.updated_at) || result.active_rollout_id !== undefined) throw unavailable();
  return { id: result.id, accountId: result.account_id, updatedAt: result.updated_at };
}

async function readCloudflareResult(resource, authorization, signal, fetchImpl) {
  signal.throwIfAborted();
  const url = CLOUDFLARE_API + resource;
  const response = await fetchImpl(url, {
    method: "GET",
    credentials: "omit",
    redirect: "manual",
    cache: "no-store",
    headers: { Accept: "application/json", Authorization: authorization },
    signal,
  });
  const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (response.status !== 200 || response.redirected || response.url !== url || mediaType !== "application/json") {
    await response.body?.cancel();
    throw unavailable();
  }
  const payload = JSON.parse(await readBounded(response.body, signal));
  if (!isRecord(payload) || payload.success !== true || !Array.isArray(payload.errors) ||
      payload.errors.length !== 0 || !isRecord(payload.result)) throw unavailable();
  return payload.result;
}

async function readBounded(body, signal) {
  if (!body) throw unavailable();
  const bytes = new Uint8Array(MAX_RESPONSE_BYTES);
  const reader = body.getReader();
  let offset = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.byteLength - offset) throw unavailable();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    signal.throwIfAborted();
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } catch {
    await reader.cancel().catch(() => undefined);
    throw unavailable();
  } finally {
    reader.releaseLock();
  }
}

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTimestamp(value) {
  return matches(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?![\s\S])/u) &&
    Number.isFinite(Date.parse(value));
}

function unavailable() {
  return new Error("NATIVE_CLOUD_DEPLOYMENT_OBSERVATION_UNAVAILABLE");
}
