import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, closeSync, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const architecture = "amd64";
const archive = "https://archive.ubuntu.com/ubuntu";
const packages = [
  { packageName: "libquadmath0", version: "12.3.0-1ubuntu1~22.04.3", pool: "g/gcc-12", historical: true },
  { packageName: "libpython3.10-minimal", version: "3.10.12-1~22.04.16", pool: "p/python3.10", historical: true },
  { packageName: "libpython3-stdlib", version: "3.10.6-1~22.04.1", pool: "p/python3-defaults" },
  { packageName: "netcat-openbsd", version: "1.218-4ubuntu1", pool: "n/netcat-openbsd" },
];
const cache = "/var/cache/apt/archives";
const fail = code => { throw new Error(code); };
const env = { PATH: process.env.PATH, LC_ALL: "C" };

function signedPackageMetadata(packageName, version, filename) {
  // The preceding signed apt-get update is the sole package/hash authority.
  const result = spawnSync("apt-cache", ["show", `${packageName}:${architecture}=${version}`], { env, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0 || result.signal !== null || result.stdout.includes("\r")) fail("APT_SNAPSHOT_METADATA_UNAVAILABLE");
  const required = ["Package", "Version", "Architecture", "Filename", "Size", "SHA256"];
  const matching = new Map();
  for (const stanza of result.stdout.trim().split(/\n\n+/)) {
    const fields = new Map();
    let previous;
    for (const line of stanza.split("\n")) {
      if (/^[ \t]/.test(line)) {
        if (required.includes(previous)) fail("APT_SNAPSHOT_METADATA_CONTINUATION");
        continue;
      }
      const field = /^([A-Za-z0-9-]+):(?: (.*))?$/.exec(line);
      if (!field) fail("APT_SNAPSHOT_METADATA_MALFORMED");
      previous = field[1];
      if (!required.includes(previous)) continue;
      if (fields.has(previous)) fail("APT_SNAPSHOT_METADATA_DUPLICATE");
      fields.set(previous, field[2]);
    }
    if (required.some(name => !fields.has(name)) || fields.get("Package") !== packageName || fields.get("Version") !== version || fields.get("Architecture") !== architecture || fields.get("Filename") !== filename || !/^[1-9][0-9]*$/.test(fields.get("Size")) || !/^[a-f0-9]{64}$/.test(fields.get("SHA256"))) fail("APT_SNAPSHOT_METADATA_MISMATCH");
    const size = Number(fields.get("Size"));
    if (!Number.isSafeInteger(size) || size > 2 * 1024 * 1024) fail("APT_SNAPSHOT_PACKAGE_SIZE_LIMIT");
    const metadata = { size, sha256: fields.get("SHA256") };
    matching.set(JSON.stringify(metadata), metadata);
  }
  // Duplicate repository records must agree on one exact size/hash tuple.
  if (matching.size !== 1) fail("APT_SNAPSHOT_METADATA_CONFLICT");
  return matching.values().next().value;
}

function receive(url, metadata, packageName) {
  // Node's buffer cap also bounds chunked responses on older curl versions.
  // Reserve only the three HTTP status bytes in addition to the signed size.
  const result = spawnSync("curl", ["--disable", "--proto", "=https", "--path-as-is", "--max-redirs", "0", "--fail", "--silent", "--show-error", "--connect-timeout", "20", "--max-time", "180", "--max-filesize", String(metadata.size), "--header", "Accept-Encoding: identity", "--write-out", "%{stderr}%{http_code}", url], { env, stdio: ["ignore", "pipe", "pipe"], maxBuffer: metadata.size + 3, timeout: 200_000, killSignal: "SIGKILL" });
  if (result.error || result.status !== 0 || result.signal !== null || !Buffer.isBuffer(result.stdout) || !Buffer.isBuffer(result.stderr) || !result.stderr.equals(Buffer.from("200")) || result.stdout.length !== metadata.size) {
    const diagnostic = {
      package: packageName,
      httpStatus: Buffer.isBuffer(result.stderr) ? /([1-5][0-9]{2})$/.exec(result.stderr.toString("ascii"))?.[1] ?? null : null,
      exitCode: result.status,
      receivedBytes: Buffer.isBuffer(result.stdout) ? result.stdout.length : null,
      expectedBytes: metadata.size,
      processError: result.error?.code === "ENOBUFS" ? "buffer_limit" :
        result.error?.code === "ETIMEDOUT" ? "timeout" : result.error ? "unavailable" : null,
    };
    console.error(JSON.stringify(diagnostic));
    fail("APT_SNAPSHOT_PACKAGE_TRANSFER_FAILED");
  }
  if (createHash("sha256").update(result.stdout).digest("hex") !== metadata.sha256) fail("APT_SNAPSHOT_PACKAGE_CHECKSUM_MISMATCH");
  return result.stdout;
}

function stage(archiveName, bytes) {
  const temporaryDirectory = mkdtempSync(join(cache, ".legioncode-prefetch-"));
  const temporary = join(temporaryDirectory, archiveName);
  const fd = openSync(temporary, constants.O_NOFOLLOW | constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600);
  try {
    writeFileSync(fd, bytes);
    const held = fstatSync(fd);
    const current = lstatSync(temporary);
    if (!held.isFile() || held.size !== bytes.length || held.nlink !== 1 || held.dev !== current.dev || held.ino !== current.ino) fail("APT_SNAPSHOT_CACHE_WRITE_MISMATCH");
    fchmodSync(fd, 0o644);
    fsyncSync(fd);
    // Atomic, no-clobber placement under APT's canonical package_version_arch
    // cache name. No dpkg invocation or change to normal APT installation.
    linkSync(temporary, join(cache, archiveName));
  } finally {
    closeSync(fd);
    unlinkSync(temporary);
    rmdirSync(temporaryDirectory);
  }
}

function main() {
  const snapshot = process.argv[2];
  if (process.platform !== "linux" || process.getuid?.() !== 0 || process.argv.length !== 3 || !/^[0-9]{8}T[0-9]{6}Z$/.test(snapshot)) fail("APT_SNAPSHOT_PREFETCH_SCOPE_INVALID");
  const directory = lstatSync(cache);
  if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== 0) fail("APT_SNAPSHOT_CACHE_UNAVAILABLE");

  // APT still resolves and installs the signed set. Prefetch only the
  // known failing bodies, with one bounded transfer at a time.
  for (const { packageName, version, pool, historical } of packages) {
    const archiveName = `${packageName}_${version}_${architecture}.deb`;
    const filename = `pool/main/${pool}/${archiveName}`;
    const metadata = signedPackageMetadata(packageName, version, filename);
    // The live archive has dropped the historical binary. Request its
    // literal filename, including "~", from the same snapshot.
    const origin = historical ? `https://snapshot.ubuntu.com/ubuntu/${snapshot}` : archive;
    const bytes = receive(`${origin}/${filename}`, metadata, packageName);
    stage(archiveName, bytes);
    console.log(JSON.stringify({ package: packageName, version, architecture, size: metadata.size, sha256: metadata.sha256, snapshot, verified: true }));
  }
}

try { main(); } catch (error) {
  console.error(error instanceof Error && /^APT_SNAPSHOT_[A-Z_]+$/.test(error.message) ? error.message : "APT_SNAPSHOT_PREFETCH_FAILED");
  process.exitCode = 1;
}
