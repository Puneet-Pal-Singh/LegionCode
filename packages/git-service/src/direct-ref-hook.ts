// Git calls "prepared" with the ref locks held and can still abort publication.
// Keep the repository hook's stdin intact. Its work counts against the deadline.
export const DIRECT_REF_HOOK = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "guard.json"), "utf8"));
// Both configured and filesystem hooks can start another Git process.
// A configured pre-commit can even run before the publisher is recorded.
// Only the pinned process may present a candidate or affect its outcome.
let publisher = false;
try {
  const pid = fs.readFileSync(path.join(__dirname, "publisher"), "utf8");
  if (!/^[1-9][0-9]*$/.test(pid)) process.exit(1);
  publisher = pid === String(process.ppid);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const fail = kind => {
  if (publisher) fs.writeFileSync(path.join(__dirname, kind), "reference-transaction", { mode: 0o600 });
  process.exit(1);
};
const prepared = process.argv[2] === "prepared";
const checkDeadline = () => {
  if (!Number.isSafeInteger(config.selection.expiresAt) || Date.now() >= config.selection.expiresAt)
    fail("conflict");
};
const checkLock = () => {
  const lock = fs.lstatSync(config.lockPath);
  if (lock.dev !== config.lockDev || lock.ino !== config.lockIno) fail("conflict");
};
const input = fs.readFileSync(0);
const ref = "refs/heads/" + config.branchName;
const rows = input.toString("utf8").split("\n");
// Git can remove AUTO_MERGE after publishing HEAD. This separate pseudoref
// cleanup has no candidate and must still reach the original hook.
const zero = "0".repeat(config.commitTree.length);
const cleanup = input.equals(Buffer.from(zero + " " + zero + " AUTO_MERGE\n"));
if (prepared && !cleanup && publisher) checkDeadline();
if (config.originalHooks !== "/dev/null") {
  const original = path.join(config.originalHooks, "reference-transaction");
  let executable = true;
  try { fs.accessSync(original, fs.constants.X_OK); }
  catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EACCES") fail("failure");
    executable = false;
  }
  if (executable) {
    const result = spawnSync(original, process.argv.slice(2), { input, stdio: ["pipe", "inherit", "inherit"] });
    if (result.error || result.status !== 0) fail("failure");
  }
}
if (!prepared || cleanup) process.exit(0);
if (rows.pop() !== "" || !rows.length) fail("conflict");
if (!publisher) {
  // A retained hook directory from an uncertain outcome is not an active commit.
  checkLock();
  // A mixed transaction cannot use an independent ref to move HEAD or
  // the guarded branch. Git supplies fully qualified ref names here.
  for (const row of rows) {
    const fields = row.split(" ");
    if (fields.length !== 3 || !fields[2].startsWith("refs/") || fields[2] === ref)
      fail("conflict");
  }
  process.exit(0);
}
const old = config.beforeHead.startsWith("unborn:") ? zero : config.beforeHead;
if (rows.length > 2) fail("conflict");
const refs = new Set();
let candidate;
for (const row of rows) {
  const fields = row.split(" ");
  const [before, after, target] = fields;
  // Git may omit the old value on the symbolic HEAD notification. The
  // named branch update below is mandatory and always needs the exact old ID.
  const expectedOld = before === old || (target === "HEAD" && before === zero);
  if (fields.length !== 3 || !expectedOld || !/^[0-9a-f]+$/.test(after) ||
      after.length !== old.length || (candidate && candidate !== after) ||
      (target !== ref && target !== "HEAD") || refs.has(target)) fail("conflict");
  refs.add(target);
  candidate = after;
}
if (!refs.has(ref)) fail("conflict");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
env.GIT_OPTIONAL_LOCKS = "0";
const git = args => {
  const result = spawnSync("git", ["--no-replace-objects", "--work-tree=" + config.cwd, ...args],
    { cwd: config.cwd, env, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0 || result.stderr.length) fail("conflict");
  return result.stdout;
};
if (!git(["symbolic-ref", "-q", "HEAD"]).equals(Buffer.from(ref + "\n"))) fail("conflict");
const commit = git(["cat-file", "commit", candidate]);
const boundary = commit.indexOf("\n\n");
if (boundary < 0 || !commit.subarray(boundary + 2).equals(Buffer.from(config.message + "\n"))) fail("conflict");
const headerBytes = commit.subarray(0, boundary);
const text = headerBytes.toString("utf8");
if (!headerBytes.equals(Buffer.from(text))) fail("conflict");
const headers = text.split("\n");
const parents = headers.filter(line => line.startsWith("parent "));
if (headers[0] !== "tree " + config.commitTree ||
    (config.beforeHead.startsWith("unborn:") ? parents.length !== 0 :
      parents.length !== 1 || parents[0] !== "parent " + old)) fail("conflict");
for (const key of ["author", "committer"]) {
  const fields = headers.filter(line => line.startsWith(key + " "));
  if (fields.length !== 1 || fields[0].replace(/ [0-9]+ [+-][0-9]{4}$/, "") !== key + " " + config.identity)
    fail("conflict");
}
if (!git(config.probe).equals(Buffer.from(config.selection.status))) fail("conflict");
checkLock();
fs.writeFileSync(path.join(__dirname, "candidate"), candidate, { flag: "wx", mode: 0o600 });
checkDeadline();
`;
