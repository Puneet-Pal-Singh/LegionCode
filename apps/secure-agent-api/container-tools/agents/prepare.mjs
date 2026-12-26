import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { promisify } from "node:util";
import { join } from "node:path";

// Download just the selected runtime in a fresh Linux sandbox before delivering
// a credential. Keep vendor archives out of the shared workspace base image.
const releases = new Map([
  ["codex", {
    url: "https://registry.npmjs.org/@openai/codex/-/codex-0.167.0-linux-x64.tgz",
    integrity: "FNc7danfUng9Sp6w+Fh7kofNHHZpA6VMyNKWsWrS3OwHly69gywTWeiuwrUPXpJSho8Df4xqRsHfHRPzj7zYQg==",
    binary: "package/vendor/x86_64-unknown-linux-musl/bin/codex",
  }],
  ["opencode", {
    url: "https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.2.5.tgz",
    integrity: "BkHAfTqNsg/qphyHNrnH+DGkOxZsGjamNpM5DvwoEvz7ZAPNw8mEbMXGTCDOAH+/+40Eqeie6KNZBZZQwPCjaA==",
    binary: "package/bin/opencode",
  }],
  ["claude", {
    url: "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.318.tgz",
    integrity: "GX+7CUng2R5f7SsA2w0LaXlH2f62fRCFD/Z2SUexoeH3B0KfulKQt5DtY9NeD2Yp3VEBz6/k/xWSbGPUi6NV2A==",
    binary: "package/claude",
  }],
  ["antigravity", {
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-x64/cli_linux_x64.tar.gz",
    integrity: Buffer.from("c1a8daa2fba8a7e03d2281c524bf48ff8f76d83d8f91b8dda24d9638b913eed3c98a83bc7b2d3e46ca285ce908bc363ac0d04332a37b53ffa24bab989f892c26", "hex").toString("base64"),
    binary: "antigravity",
  }],
]);

const release = releases.get(process.argv[2]);
if (!release) throw new Error("Unknown agent");
const directory = await mkdtemp("/tmp/legion-agent-");
const archive = join(directory, "download.tgz");
const response = await fetch(release.url, { redirect: "error", signal: AbortSignal.timeout(90_000) });
if (!response.ok || !response.body) throw new Error("Agent download failed");
const digest = createHash("sha512");
let size = 0;
await pipeline(response.body, new Transform({
  transform(chunk, _, callback) {
    size += chunk.length;
    if (size > 256 * 1024 * 1024) return callback(new Error("Archive too large"));
    digest.update(chunk);
    callback(null, chunk);
  },
}), createWriteStream(archive, { mode: 0o600, flags: "wx" }));
if (digest.digest("base64") !== release.integrity) throw new Error("Agent verification failed");
await promisify(execFile)("tar", ["--no-same-owner", "-xzf", archive], { cwd: directory, timeout: 30_000 });
await rm(archive);
const binary = join(directory, release.binary);
await promisify(execFile)("test", ["-x", binary]);
await symlink(binary, "/tmp/legion-agent");
