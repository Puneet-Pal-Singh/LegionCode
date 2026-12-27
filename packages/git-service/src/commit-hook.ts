export const COMMIT_HOOK_FAILURE = "A repository hook rejected the commit or failed to run. Check the repository hooks before retrying.";

// Installed in the private transaction directory. Run the repository hook
// first, then check the entire proposed tree against the selected entries.
export const guardedCommitHook = (direct: boolean) => String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "guard.json"), "utf8"));
const name = path.basename(process.argv[1]);
const original = path.join(config.originalHooks, name);
const fail = kind => {
  fs.writeFileSync(path.join(__dirname, kind), name, { mode: 0o600 });
  process.exit(1);
};
${direct ? `// Pin the Git process that will publish the commit. Git invokes configured
// hooks itself, so a marker passed only to filesystem hooks misses their children.
if (name === "pre-commit") {
  fs.writeFileSync(path.join(__dirname, "publisher"), String(process.ppid), { flag: "wx", mode: 0o600 });
}
` : ""}// Git disables repository hooks at /dev/null. Keep the transaction guards active.
let executable = config.originalHooks !== "/dev/null";
try {
  if (executable) fs.accessSync(original, fs.constants.X_OK);
} catch (error) {
  if (error.code !== "ENOENT" && error.code !== "EACCES") fail("failure");
  executable = false;
}
if (executable) {
  // Preserve Git's phase argument and the complete ref update stream on stdin.
  const result = spawnSync(original, process.argv.slice(2), { stdio: "inherit" });
  if (result.error || result.status !== 0) fail("failure");
}
// Ref transactions can already hold locks or have advanced HEAD. Index
// notifications may run during index writes. Neither is a tree guard point.
if (name === "reference-transaction" || name === "post-index-change") process.exit(0);
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
const currentIndex = path.resolve(process.env.GIT_INDEX_FILE || config.index);
if (path.dirname(currentIndex) !== path.dirname(config.index)) fail("conflict");
environment.GIT_INDEX_FILE = currentIndex;
environment.GIT_OPTIONAL_LOCKS = "0";
const git = args => spawnSync("git", ["--work-tree=" + config.cwd, "-c", "core.fsmonitor=false", ...args], { cwd: config.cwd, env: environment, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
const tree = git(["write-tree"]);
if (tree.status !== 0 || tree.stdout !== config.commitTree + "\n") {
  fail("conflict");
}
if (name !== "post-commit") {
  if (config.probe) {
    environment.GIT_INDEX_FILE = config.savedIndex;
    const selected = git(config.probe);
    if (selected.status !== 0 || selected.stderr || selected.stdout !== config.selection.status) {
      fail("conflict");
    }
  }
  const branch = git(["symbolic-ref", "-q", "HEAD"]);
  const head = git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  const matches = config.beforeHead.startsWith("unborn:")
    ? head.status === 1 && head.stdout === ""
    : head.status === 0 && head.stdout === config.beforeHead + "\n";
  if (!matches || branch.status !== 0 || branch.stdout !== "refs/heads/" + config.branchName + "\n") {
    fail("conflict");
  }
}
`;
