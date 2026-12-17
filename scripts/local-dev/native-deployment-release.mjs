import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, readSync } from "node:fs";
import { devNull } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  encodeNativeDeploymentClaims, encodeNativeRuntimePolicy,
  NATIVE_DEPLOYMENT_MAX_LIFETIME_MS, NATIVE_PRODUCT_RUNTIME_POLICY,
} from "../../apps/secure-agent-api/src/core/NativeDeploymentWire.mjs";
import { observeNativeDevDeployment } from "./native-cloud-deployment-observation.mjs";
import { publishNativeDevDeploymentReceipt, reconcileNativeDevDeploymentReceipt } from "./native-deployment-receipt-storage.mjs";
import { verifyNativeOciPackage } from "./native-oci-publisher.mjs";

const sha256 = /^[a-f0-9]{64}(?![\s\S])/u;
const dockerignore = "apps/secure-agent-api/.dockerignore";
const repoComponent = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";
const registryRepoName = new RegExp(`^${repoComponent}(?:/${repoComponent})*(?![\\s\\S])`, "u");
const maxKeyBytes = 4_096;

/** Produces a receipt only after comparing the independently verified archive
 * and the currently deployed Native app. The Worker measures the guest policy. */
export async function createNativeDevDeploymentReceipt(options) {
  const { receipt } = await prepareNativeDevDeploymentReceipt(options);
  return receipt;
}

async function prepareNativeDevDeploymentReceipt({
  packageDirectory, repositoryRoot, expectedSourceCommit, expectedArchiveSha256,
  expectedSourceReceiptSha256, accountId, applicationId, workerVersionId,
  registryRepository, authorization, signingKeyPath,
}) {
  if (typeof registryRepository !== "string" || registryRepository.length > 180 || !registryRepoName.test(registryRepository) ||
      typeof expectedArchiveSha256 !== "string" || !sha256.test(expectedArchiveSha256) ||
      typeof expectedSourceReceiptSha256 !== "string" || !sha256.test(expectedSourceReceiptSha256)) {
    throw new Error("NATIVE_RELEASE_REVIEW_PINS_REQUIRED");
  }
  const verified = await verifyNativeOciPackage({ packageDirectory, repositoryRoot, expectedSourceCommit });
  try {
    if (verified.archiveSha256 !== expectedArchiveSha256 || verified.sourceReceiptSha256 !== expectedSourceReceiptSha256) {
      throw new Error("NATIVE_RELEASE_PACKAGE_MISMATCH");
    }
    confirmBuildContextFilter(repositoryRoot, verified.sourceCommit);
    const imageReference = `registry.cloudflare.com/${accountId}/${registryRepository}@${verified.imageDigest}`;
    const deployment = await observeNativeDevDeployment({ accountId, applicationId, workerVersionId, imageReference, authorization });
    const issuedAt = Date.now();
    const policySha256 = createHash("sha256").update(encodeNativeRuntimePolicy(NATIVE_PRODUCT_RUNTIME_POLICY)).digest("hex");
    const claims = Object.freeze({
      version: 1,
      workerVersionId: deployment.workerVersionId,
      accountId: deployment.accountId,
      applicationId: deployment.applicationId,
      namespaceId: deployment.namespaceId,
      imageReference: deployment.imageReference,
      imageDigest: verified.imageDigest,
      sourceCommit: verified.sourceCommit,
      sourceReceiptSha256: verified.sourceReceiptSha256,
      helperSha256: verified.helperSha256,
      policySha256,
      policySourceSha256: verified.policySourceSha256,
      issuedAt,
      expiresAt: issuedAt + NATIVE_DEPLOYMENT_MAX_LIFETIME_MS,
    });
    const signingKey = readReleaseKey(signingKeyPath);
    const publicKey = createPublicKey(signingKey).export({ format: "jwk" }).x;
    if (typeof publicKey !== "string" || Buffer.from(publicKey, "base64url").toString("hex") !== deployment.receiptPublicKey) {
      throw new Error("NATIVE_RELEASE_TRUST_ANCHOR_MISMATCH");
    }
    const signature = sign(null, encodeNativeDeploymentClaims(claims), signingKey).toString("hex");
    return { receipt: Object.freeze({ claims, signature }), receiptPublicKey: deployment.receiptPublicKey };
  } finally {
    verified.close();
  }
}

function confirmBuildContextFilter(repositoryRoot, sourceCommit) {
  // The original package receipt predates hashing the build context filter.
  const read = (ref) => execFileSync("git", ["-C", repositoryRoot, "ls-tree", ref, "--", dockerignore], {
    encoding: "utf8", maxBuffer: 4096, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull },
  });
  try {
    const source = read(sourceCommit);
    if (/^100644 blob [a-f0-9]{40}\t/u.test(source) && source === read("HEAD")) return;
  } catch {
    throw new Error("NATIVE_RELEASE_CONTEXT_FILTER_MISMATCH");
  }
  throw new Error("NATIVE_RELEASE_CONTEXT_FILTER_MISMATCH");
}

function readReleaseKey(path) {
  let fd;
  const bytes = Buffer.alloc(maxKeyBytes + 1);
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid?.() ||
        (before.mode & 0o077) !== 0 || before.size <= 0 || before.size > maxKeyBytes) {
      throw new Error("NATIVE_RELEASE_SIGNING_KEY_UNAVAILABLE");
    }
    let total = 0;
    while (total < bytes.length) {
      const count = readSync(fd, bytes, total, bytes.length - total, null);
      if (count === 0) break;
      total += count;
    }
    const after = fstatSync(fd);
    if (total !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs || after.mode !== before.mode || after.nlink !== 1) {
      throw new Error("NATIVE_RELEASE_SIGNING_KEY_UNAVAILABLE");
    }
    const key = createPrivateKey(bytes.subarray(0, total));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("NATIVE_RELEASE_SIGNING_KEY_UNAVAILABLE");
    return key;
  } catch {
    throw new Error("NATIVE_RELEASE_SIGNING_KEY_UNAVAILABLE");
  } finally {
    bytes.fill(0);
    if (fd !== undefined) closeSync(fd);
  }
}

async function main() {
  const required = [
    "package-directory", "source-commit", "oci-tar-sha256", "source-receipt-sha256", "registry-repository",
    "account-id", "application-id", "worker-version-id", "signing-key-file",
  ];
  const options = {
    ...Object.fromEntries(required.map(name => [name, { type: "string" }])),
    help: { type: "boolean" }, publish: { type: "boolean" }, "previous-etag": { type: "string" },
    reconcile: { type: "boolean" }, "write-id": { type: "string" }, "receipt-sha256": { type: "string" },
  };
  const { values } = parseArgs({ options });
  if (values.help) {
    const command = "node scripts/local-dev/native-deployment-release.mjs";
    process.stdout.write(`Usage: ${command} ` +
      required.map(name => "--" + name + " <value>").join(" ") + " [--publish [--previous-etag <quoted-etag>]]\n" +
      `       ${command} --reconcile --account-id <id> --worker-version-id <id> --write-id <id> --receipt-sha256 <sha256>\n` +
      "Use OCI and receipt digests from the independent package verifier, a read-only CLOUDFLARE_API_TOKEN, and an owner-only Ed25519 private key file. The signed receipt is written to stdout by default.\n" +
      "For --publish or read-only --reconcile, use development R2 credentials in NATIVE_RELEASE_R2_ACCESS_KEY_ID and NATIVE_RELEASE_R2_SECRET_ACCESS_KEY, with NATIVE_RELEASE_R2_SESSION_TOKEN for temporary credentials.\n");
    return;
  }
  if (values.reconcile) {
    const allowed = ["reconcile", "account-id", "worker-version-id", "write-id", "receipt-sha256"];
    if (Object.keys(values).some(name => !allowed.includes(name)) || allowed.some(name => !values[name])) {
      throw new Error("NATIVE_RELEASE_INPUT_REQUIRED");
    }
    const confirmed = await reconcileNativeDevDeploymentReceipt({
      accountId: values["account-id"], workerVersionId: values["worker-version-id"], writeId: values["write-id"],
      receiptSha256: values["receipt-sha256"], s3Credentials: readR2Credentials(),
    });
    process.stdout.write(`${JSON.stringify(confirmed)}\n`);
    return;
  }
  if (required.some(name => !values[name]) || !process.env.CLOUDFLARE_API_TOKEN ||
      (!values.publish && values["previous-etag"] !== undefined) ||
      values["write-id"] !== undefined || values["receipt-sha256"] !== undefined) {
    throw new Error("NATIVE_RELEASE_INPUT_REQUIRED");
  }
  const s3Credentials = values.publish ? readR2Credentials() : undefined;
  const { receipt, receiptPublicKey } = await prepareNativeDevDeploymentReceipt({
    packageDirectory: values["package-directory"],
    repositoryRoot: resolve(fileURLToPath(new URL("../../", import.meta.url))),
    expectedSourceCommit: values["source-commit"],
    expectedArchiveSha256: values["oci-tar-sha256"],
    expectedSourceReceiptSha256: values["source-receipt-sha256"],
    registryRepository: values["registry-repository"],
    accountId: values["account-id"],
    applicationId: values["application-id"],
    workerVersionId: values["worker-version-id"],
    signingKeyPath: values["signing-key-file"],
    authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
  });
  const output = s3Credentials ? await publishNativeDevDeploymentReceipt({
    receipt, receiptPublicKey, previousEtag: values["previous-etag"], s3Credentials,
  }) : receipt;
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

function readR2Credentials() {
  const accessKeyId = process.env.NATIVE_RELEASE_R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.NATIVE_RELEASE_R2_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) throw new Error("NATIVE_RELEASE_R2_CREDENTIALS_REQUIRED");
  return { accessKeyId, secretAccessKey, sessionToken: process.env.NATIVE_RELEASE_R2_SESSION_TOKEN };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const code = error instanceof Error && /^(?:NATIVE|OCI)_[A-Z0-9_]+$/u.test(error.message)
      ? error.message : "NATIVE_RELEASE_RECEIPT_FAILED";
    if (code === "NATIVE_RELEASE_R2_WRITE_UNCONFIRMED" && error.locator) {
      console.error(JSON.stringify({ code, ...error.locator }));
    } else {
      console.error(code);
    }
    process.exitCode = 1;
  });
}
