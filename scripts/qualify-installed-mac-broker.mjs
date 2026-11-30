import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const repository = "Puneet-Pal-Singh/LegionCode";
const source = "d63e3e82302dd9b0d0823fd3d5778a000632d3c7";
const archiveDigest = "4850ec08d94a0bb1f1a7b72bd1e011fceedfd6ba998ca8f8ede22a1ccf7a2ef3";
const label = "dev.legioncode.desktop.native-host";
const app = "/Library/Application Support/LegionCode/Applications/LegionCode Desktop.app";
const helpers = join(app, "Contents/Resources/native");
const installer = "/Library/PrivilegedHelperTools/" + label + "-installer";
const packageId = "dev.legioncode.desktop.native-setup";
const receiptFile = "native-setup-candidate.json";

let phase = "preflight";
let stop = false;
process.on("SIGINT", () => { stop = true; });
process.on("SIGTERM", () => { stop = true; });

function requireCondition(condition) {
  if (!condition) throw new Error("qualification gate failed");
}

function fail() {
  console.error("installed_broker_qualification=fail phase=" + phase);
  process.exit(1);
}

// The outer deadline bounds hung transport or stdio. Exiting cannot attest
// physical closure or authorize a second invocation.
const watchdog = setTimeout(fail, 15 * 60_000);
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

function command(file, args, { timeout = 30_000, output, statuses = [0], quiet = false } = {}) {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(file, args, {
      stdio: ["ignore", output ?? (quiet ? "ignore" : "pipe"), "pipe"],
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" },
    });
    const limit = 65_536;
    const chunks = [];
    let bytes = 0;
    let failed = false;
    const abort = () => {
      if (failed) return;
      failed = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(abort, timeout);
    child.on("error", abort);
    child.stdout?.on("error", abort);
    child.stderr.on("error", abort);
    child.stderr.resume();
    child.stdout?.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > limit) abort();
      if (!failed) chunks.push(chunk);
    });
    // A successful exit event alone cannot release original stdout or stderr.
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (failed || !statuses.includes(code) || signal !== null) {
        reject(new Error("operation unconfirmed"));
      } else {
        resolveCommand(Buffer.concat(chunks).toString("utf8"));
      }
    });
  });
}

async function absent(path) {
  try {
    await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error("pre-existing path");
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function extract(archive, directory, filename) {
  // Extract to an exclusive ordinary file. ZIP paths never reach the filesystem.
  const member = await open(join(directory, filename), "wx", 0o600);
  try {
    await command("/usr/bin/unzip", ["-p", archive, filename], { output: member.fd, timeout: 120_000 });
  } finally {
    await member.close();
  }
}

async function preflight() {
  requireCondition(process.platform === "darwin" && process.env.GITHUB_ACTIONS === "true" &&
    process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.GITHUB_REPOSITORY === repository &&
    process.env.GITHUB_REF === "refs/heads/codex/feat-hosted-mac-installed-broker-qualification" &&
    process.env.GITHUB_EVENT_NAME === "push" && process.env.GITHUB_RUN_ATTEMPT === "1");
  const uid = process.getuid();
  const home = userInfo().homedir;
  requireCondition(uid >= 501 && process.geteuid() === uid && (await stat("/dev/console")).uid === uid &&
    process.env.HOME === home && await realpath(home) === home && (await lstat(home)).uid === uid);
  await command("/bin/launchctl", ["print", "gui/" + uid], { quiet: true });
  await command("/usr/bin/sudo", ["-n", "-k", "/usr/bin/true"], { quiet: true });
  for (const path of [
    "/Library/Application Support/LegionCode",
    "/Applications/LegionCode Desktop.app",
    "/private/var/legioncode-native-work",
    "/Library/PrivilegedHelperTools/" + label,
    installer,
    "/Library/LaunchDaemons/" + label + ".plist",
    join(home, "Library/Application Support/LegionCode"),
  ]) await absent(path);
  await command("/bin/launchctl", ["print", "system/" + label], { statuses: [113], quiet: true });
  await command("/usr/sbin/pkgutil", ["--pkg-info", packageId], { statuses: [1], quiet: true });
  return { uid, home };
}

async function verifyPackage(directory, readNativePreviewReceipt) {
  const metadata = JSON.parse(await readFile(join(directory, "artifact.json"), "utf8"));
  const run = metadata.workflow_run;
  requireCondition(metadata.id === 15409475848 && metadata.name === "legioncode-desktop-native-setup-candidate" &&
    metadata.expired === false && metadata.digest === "sha256:" + archiveDigest &&
    run.id === 46482057979 && run.repository_id === 1141281713 && run.head_repository_id === 1141281713 &&
    run.head_branch === "codex/057-desktop-integrated" && run.head_sha === source);

  const archive = join(directory, "original.zip");
  requireCondition((await lstat(archive)).isFile() && await sha256(archive) === archiveDigest);
  requireCondition(["arm64", "x64"].includes(process.arch));
  const name = "LegionCode-Native-Setup-Candidate-" + process.arch + ".pkg";
  const members = (await command("/usr/bin/unzip", ["-Z1", archive])).split("\n");
  requireCondition(members.pop() === "" && members.length === 2 &&
    members.includes(receiptFile) && members.includes(name));
  await extract(archive, directory, receiptFile);
  const receipt = await readNativePreviewReceipt(directory);
  requireCondition(receipt.architecture === process.arch);
  const receiptDigest = await sha256(join(directory, receiptFile));
  await extract(archive, directory, name);
  const pkg = join(directory, name);
  const pkgDigest = await sha256(pkg);
  requireCondition(pkgDigest === receipt.sha256);

  // d63 produces an unsigned PKG containing an ad-hoc-sealed app. GitHub's
  // fixed archive digest authenticates the unsigned envelope; never reseal it.
  const signature = await command("/usr/sbin/pkgutil", ["--check-signature", pkg], { statuses: [0, 1] });
  requireCondition(/^\s*Status: no signature\s*$/mu.test(signature));
  return { pkg, pkgDigest, receiptDigest, installerDigest: receipt.installerSHA256 };
}

async function loadPinnedSource() {
  const root = await realpath(resolve("desktop-source"));
  requireCondition((await command("/usr/bin/git", ["-C", root, "rev-parse", "HEAD"])).trim() === source);
  requireCondition(await command("/usr/bin/git", ["-C", root, "status", "--porcelain", "--untracked-files=all"]) === "");
  const desktop = pathToFileURL(join(root, "packages/execution-engine/src/runtime/desktop/"));
  const modules = new Set([
    "./MacHostBrokerProtocol.js", "./NativeFilesystemBridge.js", "./NativePrivateFileTransaction.js",
  ]);
  // Load the exact checked-in TypeScript graph with Node's type transform.
  // The hook only resolves its three extensionful runtime imports.
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(desktop.href)) {
        if (modules.has(specifier)) {
          return nextResolve(new URL(specifier.replace(/\.js$/u, ".ts"), desktop).href, context);
        }
        requireCondition(specifier.startsWith("node:"));
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const client = await import(new URL("MacHostBrokerClient.ts", desktop).href);
    const receipt = await import(pathToFileURL(join(root, "apps/desktop/scripts/preview-native-receipt.mjs")).href);
    return { ...client, ...receipt };
  } finally {
    hook.deregister();
  }
}

async function assertNamespace(path, handle, uid) {
  const held = await handle.stat({ bigint: true });
  const named = await lstat(path, { bigint: true });
  requireCondition(held.isDirectory() && held.uid === BigInt(uid) && (held.mode & 0o7777n) === 0o700n &&
    named.dev === held.dev && named.ino === held.ino && !named.isSymbolicLink() && await realpath(path) === path);
}

async function observe(client, initial, generation) {
  requireCondition(initial.state !== "not_started" && initial.generation === generation);
  const identity = { generation, qualificationId: initial.qualificationId };
  const deadline = performance.now() + 5 * 60_000;
  let cancelDeadline;
  let observation = initial;
  while (observation.state === "running" || observation.state === "awaiting_bridge") {
    if (cancelDeadline === undefined && (stop || performance.now() >= deadline)) {
      cancelDeadline = performance.now() + 60_000;
      observation = await client.cancel(identity);
    } else {
      requireCondition(cancelDeadline === undefined || performance.now() < cancelDeadline);
      await delay(250);
      observation = await client.status(identity);
    }
  }
  // Only the C owner's passed/cancelled results are positive terminal
  // outcomes. A lost reply, unknown or not_started remains unconfirmed.
  return { observation, interrupted: stop || cancelDeadline !== undefined || performance.now() >= deadline };
}

async function main() {
  const { uid, home } = await preflight();
  const support = join(home, "Library/Application Support");
  requireCondition(await realpath(support) === support);
  const node = await realpath(process.execPath);
  const npm = await realpath(join(dirname(node), "../lib/node_modules/npm"));
  phase = "provenance";
  const api = await loadPinnedSource();
  const directory = await realpath(join(process.env.RUNNER_TEMP, "legioncode-qualification"));
  const artifact = await verifyPackage(directory, api.readNativePreviewReceipt);

  phase = "install";
  requireCondition(!stop);
  await command("/usr/bin/sudo", ["-n", "/usr/sbin/installer", "-pkg", artifact.pkg, "-target", "/"],
    { timeout: 180_000, quiet: true });
  await command("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures", app], { quiet: true });
  const appInstaller = join(helpers, "legioncode-native-installer");
  requireCondition(await sha256(appInstaller) === artifact.installerDigest &&
    await sha256(installer) === artifact.installerDigest);
  await command("/bin/launchctl", ["print", "system/" + label], { quiet: true });

  phase = "toolchain";
  requireCondition(!stop);
  requireCondition(await command(appInstaller, ["--inspect-toolchain", node, npm]) === "");

  phase = "namespace";
  const parent = join(support, "LegionCode");
  await mkdir(parent, { mode: 0o700 });
  const path = join(parent, "native-workspace-writers-v1");
  await mkdir(path, { mode: 0o700 });
  const namespace = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await assertNamespace(path, namespace, uid);
    phase = "configure_unconfirmed";
    requireCondition(!stop && (await stat("/dev/console")).uid === uid);
    let permit = /^LC_NATIVE_SETUP_V1:([a-f0-9]{64})\n(?![\s\S])/u.exec(
      await command("/usr/bin/sudo", ["-n", installer, "--configure", String(uid), path, node, npm],
        { timeout: 180_000 }));
    requireCondition(permit);

    phase = "broker_describe";
    const bridgePath = join(helpers, "legioncode-host-broker");
    const descriptor = await api.readInstalledMacHostBrokerDescriptor({ trustedReaderPath: bridgePath });
    requireCondition(descriptor.state === "configured" && descriptor.options.bridgePath === bridgePath);
    const client = api.MacHostBrokerSetupClient.create(descriptor.options);
    const description = await client.describe();
    requireCondition(description.state === "available" && description.generation === descriptor.generation &&
      description.configurationSHA256 === descriptor.configurationSHA256);
    await assertNamespace(path, namespace, uid);

    phase = "qualification_unconfirmed";
    requireCondition(!stop);
    const original = client.start({
      generation: descriptor.generation, setupPermitId: permit[1], namespaceDirectory: namespace,
    });
    permit = undefined;
    const { observation, interrupted } = await observe(client, await original, descriptor.generation);
    if (observation.state === "cancelled") phase = "qualification_cancelled";
    requireCondition(observation.state === "passed");
    phase = "qualification_readiness";
    const ready = await api.MacHostBrokerClient.connect(descriptor.options);
    requireCondition(!interrupted && !stop && ready.generation === descriptor.generation &&
      /^[a-f0-9]{64}$/u.test(observation.receiptSHA256) && !/^0+$/u.test(observation.receiptSHA256));
    phase = "namespace_close";
    await namespace.close();
    requireCondition(!stop);
    console.log("installed_broker_qualification=pass source=" + source +
      " archive_sha256=" + archiveDigest + " pkg_sha256=" + artifact.pkgDigest +
      " artifact_receipt_sha256=" + artifact.receiptDigest + " broker_receipt_sha256=" + observation.receiptSHA256 +
      " generation=" + ready.generation);
  } finally {
    if (namespace.fd !== -1) await namespace.close();
  }
}

try {
  await main();
  clearTimeout(watchdog);
} catch {
  fail();
}
