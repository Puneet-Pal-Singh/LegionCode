// Installed in the private transaction directory. Run the repository hook
// first, then check the entire proposed tree against the selected entries.
export const GUARDED_COMMIT_HOOK = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "guard.json"), "utf8"));
const name = path.basename(process.argv[1]);
const original = path.join(config.originalHooks, name);
const fail = (message, code = 1) => {
  fs.appendFileSync(path.join(__dirname, "failure"), name + ": " + message + "\n");
  process.stderr.write("legion-artifact-guard-conflict: " + message + "\n");
  process.exit(code);
};
try {
  fs.accessSync(original, fs.constants.X_OK);
  const result = spawnSync(original, process.argv.slice(2), { stdio: "inherit", env: process.env });
  if (result.error || result.status !== 0) fail("Repository hook failed", result.status || 1);
} catch (error) {
  if (error.code !== "ENOENT" && error.code !== "EACCES") fail("Repository hook could not be inspected");
}
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
const currentIndex = path.resolve(process.env.GIT_INDEX_FILE || config.index);
if (path.dirname(currentIndex) !== path.dirname(config.index)) fail("Repository hook received an unexpected index context");
environment.GIT_INDEX_FILE = currentIndex;
environment.GIT_OPTIONAL_LOCKS = "0";
const git = args => spawnSync("git", ["--work-tree=" + config.cwd, "-c", "core.fsmonitor=false", ...args], { cwd: config.cwd, env: environment, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
const tree = git(["write-tree"]);
if (tree.status !== 0 || tree.stdout !== config.commitTree + "\n") {
  fail("Repository hook changed the selected commit tree");
}
if (name !== "post-commit") {
  if (config.probe) {
    environment.GIT_INDEX_FILE = config.savedIndex;
    const selected = git(config.probe);
    if (selected.status !== 0 || selected.stderr || selected.stdout !== config.selection.status) {
      fail("Selected files changed during commit");
    }
  }
  const branch = git(["symbolic-ref", "-q", "HEAD"]);
  const head = git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  const matches = config.beforeHead.startsWith("unborn:")
    ? head.status === 1 && head.stdout === ""
    : head.status === 0 && head.stdout === config.beforeHead + "\n";
  if (!matches || branch.status !== 0 || branch.stdout !== "refs/heads/" + config.branchName + "\n") {
    fail("Repository HEAD changed during commit");
  }
}
`;
