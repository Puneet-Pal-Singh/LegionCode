import { COMMIT_HOOK_FAILURE, guardedCommitHook } from "./commit-hook.js";
import { DIRECT_REF_HOOK } from "./direct-ref-hook.js";
import { GitServiceError } from "./errors.js";
import { STAGED_SELECTION_ARGS } from "./staged-selection.js";
import {
  gitCommandEnvironment,
  linuxGitSupervisor,
} from "./host-git-process.js";
import type {
  GitCommandExecutionInput,
  GitCommandExecutionResult,
} from "./executor.js";

// At most 64 KiB per argument even for four-byte Unicode scalars. Leave
// headroom under Linux ARG_MAX for the runner, environment and Git's argv.
const selectionChunk = /.{1,16384}/gsu;
const maxSelectionBytes = 1024 * 1024;
// The Linux supervisor reserves these exits for output, timeout, descendant
// and containment failures. None establishes a repository hook refusal.
const supervisionFailures = [123, 124, 125, 126];

/** Fixed source shared by the remote host runner and in-process OS callback runner. */
const transactionBody = (selection: boolean) => String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const prepareEnvironment = ${gitCommandEnvironment.toString()};
const linuxSupervisor = ${JSON.stringify(linuxGitSupervisor(selection))};
const provided = { ...input.environment };
if (input.trustedAuthEnvironment) {
  for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) provided[key] = process.env[key];
}
const environment = prepareEnvironment(process.env, provided);
delete environment.GIT_INDEX_FILE;
const protectedSnapshot = Boolean(input.protectedSnapshot || input.protectedSnapshotRead);
if (protectedSnapshot && process.platform !== "linux")
  return { exitCode: 126, stdout: "", stderr: "Protected Git snapshot requires Linux containment" };
if (input.reviewedPack || protectedSnapshot) {
  // Native checkout metadata is protected from the tool process. Refuse any
  // linked storage or alternate object graph before reading it as the owner.
  for (const name of [".git", ".git/objects", ".git/objects/info", ".git/objects/pack", ".git/info"]) {
    try {
      const stat = fs.lstatSync(path.join(input.cwd, name));
      if (stat.isDirectory() && stat.uid === 0 && !(stat.mode & 0o022)) continue;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    return { exitCode: 1, stdout: "", stderr: "Protected Git pack storage is unavailable" };
  }
  for (const name of [".git/objects/info/alternates", ".git/objects/info/http-alternates", ".git/info/grafts"]) {
    try {
      const stat = fs.lstatSync(path.join(input.cwd, name));
      if (!stat.isFile() || stat.uid !== 0 || stat.nlink !== 1 || (stat.mode & 0o022) || stat.size !== 0)
        return { exitCode: 1, stdout: "", stderr: "Protected Git pack has external dependencies" };
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}
const deadline = Date.now() + (input.timeoutMs || 30000);
let quiescenceProven = true;
// No Mac pre-HEAD hook policy has been proved. Reject before any lock or staging.
if (input.indexTransaction && process.platform !== "linux") {
  return { exitCode: 126, stdout: "", stderr: "Selected commits are unavailable: pre-HEAD OS hook policy is not proved" };
}
if (input.indexTransaction?.expectedTerminalTreeId !== undefined && input.indexTransaction.expectedBranchRef !== undefined) {
  return { exitCode: 126, stdout: "", stderr: "Explicit artifact branch publication is unavailable in the Linux porcelain transaction" };
}
const run = async (args, index, inspection = false, stdin = input.stdin) => {
  const remaining = inspection ? 5000 : deadline - Date.now();
  if (remaining <= 0) return { exitCode: 124, stdout: "", stderr: "Git transaction timed out" };
  const discovery = (args.length === 2 && args[0] === "rev-parse" && args[1] === "--show-toplevel") || args[0] === "init";
  const gitArgs = ["-c", "maintenance.auto=false", "-c", "gc.auto=0", ...(input.readOnlyProbe ? ["-c", "core.fsmonitor=false"] : []), ...(discovery ? args : ["--work-tree=.", ...args])];
  if (input.readOnlyProbe) environment.GIT_OPTIONAL_LOCKS = "0";
  const request = { cwd: input.cwd, args: gitArgs, environment, indexFile: index, timeoutMs: remaining, stdin };
  if (typeof executeContainedGit === "function") {
    try {
      const result = await executeContainedGit(request);
      if (result.quiescent !== true) throw new Error("Canonical Git OS runner did not prove quiescence");
      return result;
    } catch (error) {
      quiescenceProven = false;
      return { exitCode: 1, stdout: "", stderr: error.message, indexPublication: "indeterminate" };
    }
  }
  if (process.platform !== "linux") return { exitCode: 126, stdout: "", stderr: "Git containment unavailable: canonical OS execution port required" };
  return await new Promise((resolve, reject) => {
    const wire = {
      cwd: input.cwd, args: gitArgs, indexFile: index, timeoutMs: remaining,
      readOnlyProbe: input.readOnlyProbe, trustedAuthEnvironment: environment.GIT_CONFIG_COUNT === "1",
      reviewedPack: input.reviewedPack, protectedSnapshot, protectedSnapshotRead: input.protectedSnapshotRead,
    };
    const child = spawn("python3", ["-I", "-c", linuxSupervisor, ${selection ? `...JSON.stringify(wire).match(${selectionChunk})` : "JSON.stringify(wire)"}], {
      cwd: input.cwd, env: environment,
      stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe", "pipe"],
    });
    let inputFailed = false;
    if (stdin !== undefined) {
      child.stdin.once("error", () => { inputFailed = true; });
      child.stdin.end(stdin);
    }
    let stdout = "", stderr = "", proof = "";
    const pack = [];
    const snapshotOutput = [];
    child.stdio[3].on("data", data => { proof += data; });
    if (!input.reviewedPack && !protectedSnapshot) child.stdout.setEncoding("utf8");
    child.stdout.on("data", data => {
      if (input.reviewedPack) pack.push(data);
      else if (protectedSnapshot) snapshotOutput.push(data);
      else stdout += data;
    });
    child.stderr.on("data", data => { stderr += data; });
    child.once("error", reject);
    // Only the subreaper decides timeout and exits after waitpid reports ECHILD.
    child.once("close", code => {
      if (proof !== "quiescent" && code !== 126) {
        quiescenceProven = false;
        resolve({ exitCode: code || 1, stdout, stderr: "Git descendant quiescence could not be established", indexPublication: "indeterminate" });
      } else if (inputFailed && code === 0) {
        resolve({ exitCode: 1, stdout: "", stderr: "Git input did not close cleanly" });
      } else if (protectedSnapshot && code === 0) {
        try {
          stdout = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(snapshotOutput));
          resolve({ exitCode: 0, stdout, stderr });
        } catch {
          resolve({ exitCode: 1, stdout: "", stderr: "Protected Git snapshot output is not UTF-8" });
        }
      } else resolve({ exitCode: code ?? 1, stdout: input.reviewedPack && code === 0 ? Buffer.concat(pack).toString("base64") : stdout, stderr });
    });
  });
};
if (protectedSnapshot) {
  for (const name of ["config", "config.worktree"]) {
    let stat;
    try { stat = fs.lstatSync(path.join(input.cwd, ".git", name)); }
    catch (error) { if (error.code === "ENOENT" && name === "config.worktree") continue; throw error; }
    if (!stat.isFile() || stat.uid !== 0 || stat.nlink !== 1 || (stat.mode & 0o022))
      return { exitCode: 1, stdout: "", stderr: "Protected Git snapshot configuration is unavailable" };
  }
  for (const name of ["commondir", "gitdir"]) {
    try {
      fs.lstatSync(path.join(input.cwd, ".git", name));
      return { exitCode: 1, stdout: "", stderr: "Protected Git snapshot requires standalone metadata" };
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  const fixed = [
    "--no-pager", "--no-replace-objects", "--git-dir=.git",
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
    "-c", "protocol.allow=never", "-c", "submodule.recurse=false",
  ];
  const step = (args, index) => run([...fixed, ...args], index);
  const required = async (args, index) => {
    const result = await step(args, index);
    if (result.exitCode !== 0 || result.stderr !== "" || result.indexPublication || result.artifactConflict)
      throw new Error("Protected Git snapshot step failed");
    return result.stdout;
  };
  // Do not resolve configuration includes or run checkout-supplied filters.
  const config = await step(["config", "--no-includes", "--name-only", "--get-regexp", "^(include\\.path|includeif\\..*\\.path|filter\\..*\\.(clean|process|required))$"]);
  if (config.exitCode !== 1 || config.stdout !== "" || config.stderr !== "" || config.indexPublication) return {
    exitCode: 1, stdout: "", stderr: "Protected Git snapshot does not support configuration includes or checkout filters",
    ...(config.indexPublication ? { indexPublication: config.indexPublication } : {}),
  };
  if (input.protectedSnapshotRead) return await step(input.args);
  const expectedHead = input.protectedSnapshot.expectedHead;
  const matchesHead = async () => await required(["rev-parse", "--verify", "HEAD^{commit}"]) === expectedHead + "\n";
  if (!await matchesHead()) return {
    exitCode: 1, stdout: "", stderr: "Protected Git snapshot HEAD changed",
  };
  const tracked = await required(["ls-tree", "-r", "-z", expectedHead, "--"]);
  if (tracked.split("\0").some(entry => entry.startsWith("160000 "))) return {
    exitCode: 1, stdout: "", stderr: "Protected Git snapshot does not support submodule entries",
  };
  // The original Secure owner excludes concurrent workspace writers. Reject
  // nested Git metadata before Git itself can inspect any of the worktree.
  const pendingDirectories = [input.cwd];
  let entries = 0;
  while (pendingDirectories.length > 0) {
    const parent = pendingDirectories.pop();
    const children = fs.opendirSync(parent);
    try {
      for (let child = children.readSync(); child !== null; child = children.readSync()) {
        if (++entries > 200000 || Date.now() >= deadline)
          return { exitCode: 1, stdout: "", stderr: "Protected Git snapshot directory inspection exceeded its bound" };
        if (child.name.toLowerCase() === ".git") {
          if (parent === input.cwd && child.name === ".git" && child.isDirectory()) continue;
          return { exitCode: 1, stdout: "", stderr: "Protected Git snapshot does not support nested Git metadata" };
        }
        if (child.isDirectory()) pendingDirectories.push(path.join(parent, child.name));
      }
    } finally {
      children.closeSync();
    }
  }
  const directory = fs.mkdtempSync(path.join(input.cwd, ".git", "legion-snapshot-"));
  const identity = fs.lstatSync(directory);
  const index = path.join(directory, "index");
  try {
    await required(["read-tree", expectedHead], index);
    await required(["add", "--all", "--", "."], index);
    const staged = await required(["ls-files", "--stage", "-z"], index);
    if (staged.split("\0").some(entry => entry.startsWith("160000 ")))
      throw new Error("Protected Git snapshot does not support submodule entries");
    const tree = await required(["write-tree"], index);
    const treeSha = tree.slice(0, -1);
    if (!tree.endsWith("\n") || treeSha.length !== expectedHead.length || !/^[a-f0-9]+$/.test(treeSha) ||
        !await matchesHead())
      throw new Error("Protected Git snapshot did not settle against its original HEAD");
    return { exitCode: 0, stdout: JSON.stringify({ headSha: expectedHead, treeSha }), stderr: "" };
  } catch (error) {
    return {
      exitCode: 1, stdout: "", stderr: error.message,
      ...(!quiescenceProven ? { indexPublication: "indeterminate" } : {}),
    };
  } finally {
    if (quiescenceProven) {
      const current = fs.lstatSync(directory);
      if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino)
        throw new Error("Protected Git snapshot temporary index changed identity");
      fs.rmSync(directory, { recursive: true });
    }
  }
}
if (!input.indexTransaction) {
  let index;
  if (input.environment?.GIT_INDEX_FILE) {
    const actual = await run(["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    if (actual.exitCode !== 0) return actual;
    const candidate = path.resolve(input.cwd, input.environment.GIT_INDEX_FILE);
    if (path.dirname(candidate) !== path.dirname(actual.stdout.trim()) || !path.basename(candidate).startsWith("index.legioncode-")) {
      return { exitCode: 1, stdout: "", stderr: "Untrusted Git index override" };
    }
    try { if (fs.lstatSync(candidate).isSymbolicLink()) return { exitCode: 1, stdout: "", stderr: "Git index override cannot be a symlink" }; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    index = candidate;
  }
  return await run([
    ...(input.literalPathspecs ? ["--literal-pathspecs"] : []),
    ...(input.preserveBlankContext ? ["-c", "diff.suppressBlankEmpty=false"] : []),
    ...input.args,
  ], index);
}
  let lockPath, lockFd, lockIdentity, directory, committed = false, published = false;
  let result;
  const required = async (args, index) => {
    const value = await run(args, index);
    if (value.exitCode !== 0) throw Object.assign(new Error(value.stderr || value.stdout || "Git command failed"), { result: value });
    return value.stdout.trim();
  };
  const ownsLock = () => {
    try { const current = fs.lstatSync(lockPath); return current.dev === lockIdentity.dev && current.ino === lockIdentity.ino; }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
  };
  try {
    const indexPath = await required(["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    lockPath = indexPath + ".lock";
    try { lockFd = fs.openSync(lockPath, "wx", 0o600); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      return { exitCode: 1, stdout: "", stderr: "Git index is locked. Wait for the active Git operation to finish, then review staging again." };
    }
    lockIdentity = fs.fstatSync(lockFd);
    directory = fs.mkdtempSync(path.join(path.dirname(indexPath), "legion-index-"));
    fs.chmodSync(directory, 0o700);
    const privateIndex = path.join(directory, "index");
    try { fs.copyFileSync(indexPath, privateIndex, fs.constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== "ENOENT") throw error; await required(["read-tree", "--empty"], privateIndex); }
    const guard = input.indexTransaction;
    const direct = guard.expectedTerminalTreeId === undefined;
    const selection = guard.expectedSelection;
    const probe = direct ? [...${JSON.stringify(STAGED_SELECTION_ARGS)}, ...guard.paths] : undefined;
    const headState = async () => {
      const head = await run(["rev-parse", "--verify", "HEAD"], undefined, true);
      if (head.exitCode === 0 && /^[a-f0-9]{40,64}$/.test(head.stdout.trim())) return head.stdout.trim();
      const symbolic = await run(["symbolic-ref", "HEAD"], undefined, true);
      if (head.exitCode === 128 && symbolic.exitCode === 0) {
        const missing = await run(["show-ref", "--verify", "--quiet", symbolic.stdout.trim()], undefined, true);
        if (missing.exitCode === 1) return "unborn:" + symbolic.stdout.trim();
      }
      throw new Error("Cannot establish Git HEAD state");
    };
    const beforeHead = await headState();
    let beforeTree = beforeHead;
    const branchName = await required(["branch", "--show-current"]);
    if (!branchName) throw new Error("Git commit requires a named branch");${selection ? String.raw`
    // Check before write-tree, hook setup or commit. Only the branch OID may
    // differ from the exact reviewed selection in the locked index copy.
    if (direct && guard.parentCheckId && selection && selection.head !== beforeHead &&
        selection.runId === input.runId && selection.filesystemRoot === input.cwd &&
        selection.branchName === branchName && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(beforeHead) &&
        selection.head.length === beforeHead.length && selection.status.startsWith("# branch.oid " + selection.head + "\0")) {
      const selected = await run(probe, privateIndex);
      if (selected.exitCode === 0 && !selected.stderr &&
          selected.stdout === selection.status.replace("# branch.oid " + selection.head, "# branch.oid " + beforeHead) &&
          await headState() === beforeHead && await required(["symbolic-ref", "--no-recurse", "HEAD"]) === "refs/heads/" + branchName &&
          Date.now() < Math.min(deadline, selection.expiresAt) && quiescenceProven && ownsLock())
        return { exitCode: 1, stdout: "", stderr: "", lockedParentMismatch: guard.parentCheckId };
    }` : ""}
    const commitIndex = path.join(directory, "commit-index");
    const hooks = path.join(directory, "guarded-hooks");
    const hookFailed = () => fs.existsSync(path.join(hooks, "failure"));
    const guardConflict = () => fs.existsSync(path.join(hooks, "conflict"));
    let commitArgs, commitTree;
    // Direct commits consume the locked staged snapshot only. Saved artifacts
    // retain their own immutable source, independent of current staging.
    const terminalTree = direct ? await required(["write-tree"], privateIndex) : guard.expectedTerminalTreeId;
    {
      const conflict = () => {
        const stderr = direct ? "Staged selection changed" : "Immutable artifact content conflict";
        throw Object.assign(new Error(stderr), { result: { exitCode: 1, stdout: "", stderr, artifactConflict: true } });
      };
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(terminalTree)) conflict();
      if (direct) {
        if (!selection || selection.head !== beforeHead || selection.branchName !== branchName) conflict();${selection ? String.raw`
        if (selection.runId !== input.runId || selection.filesystemRoot !== input.cwd ||
            !Number.isSafeInteger(selection.expiresAt) || Date.now() >= selection.expiresAt) conflict();
        // Older Git silently ignores reference-transaction. Reject before commit.
        const version = /^git version (\d+)\.(\d+)\./.exec(await required(["--version"]));
        if (!version || Number(version[1]) < 2 || (version[1] === "2" && Number(version[2]) < 28))
          throw new Error("Direct commits require Git reference-transaction hook support");` : ""}
        const selected = await run(probe, privateIndex);
        if (selected.exitCode !== 0 || selected.stderr || selected.stdout !== selection.status) conflict();
      }
      if (guard.expectedHeadSha && beforeHead !== guard.expectedHeadSha) conflict();
      // Keep the unborn sentinel for ref-state detection, never use it as a
      // treeish in immutable-content or hook changed-path comparisons.
      if (beforeHead.startsWith("unborn:")) beforeTree = await required(["mktree"]);
      // Preserve native partial-commit refusal during an unfinished Git operation.
      for (const state of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
        const statePath = await required(["rev-parse", "--path-format=absolute", "--git-path", state]);
        if (fs.existsSync(statePath)) conflict();
      }
      for (const tree of [beforeTree, terminalTree, guard.expectedBaselineTreeId].filter(Boolean)) {
        const leaves = await required(["--literal-pathspecs", "ls-tree", "-z", tree, "--", ...guard.paths]);
        if (leaves.split("\0").some(entry => entry.startsWith("040000 "))) conflict();
      }
      if (guard.expectedBaselineTreeId) {
        const baseline = await run(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--quiet", beforeTree, guard.expectedBaselineTreeId, "--", ...guard.paths]);
        if (baseline.exitCode === 1) conflict();
        if (baseline.exitCode !== 0) throw Object.assign(new Error(baseline.stderr), { result: baseline });
      }
      // Only the chosen tree supplies selected blobs, modes and deletions.
      const savedIndex = path.join(directory, "artifact-index");
      await required(["read-tree", terminalTree], savedIndex);
      const selectedStaging = await run(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--cached", "--name-only", "-z", beforeTree, "--", ...guard.paths], privateIndex);
      if (selectedStaging.exitCode !== 0) throw Object.assign(new Error(selectedStaging.stderr), { result: selectedStaging });
      const stagedPaths = selectedStaging.stdout.split("\0").filter(Boolean);
      if (stagedPaths.some(candidate => !guard.paths.includes(candidate))) conflict();
      if (direct && guard.paths.some(candidate => !stagedPaths.includes(candidate))) conflict();
      if (!direct && stagedPaths.length) {
        const matches = await run(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--cached", "--quiet", terminalTree, "--", ...stagedPaths], privateIndex);
        if (matches.exitCode === 1) conflict();
        if (matches.exitCode !== 0) throw Object.assign(new Error(matches.stderr), { result: matches });
      }
      const entries = await run(["--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...guard.paths], savedIndex);
      if (entries.exitCode !== 0) throw Object.assign(new Error(entries.stderr), { result: entries });
      await required(["read-tree", beforeHead.startsWith("unborn:") ? "--empty" : beforeHead], commitIndex);
      for (const selectedIndex of direct ? [commitIndex] : [commitIndex, privateIndex]) {
        await required(["--literal-pathspecs", "update-index", "--force-remove", "--", ...guard.paths], selectedIndex);
        const installed = await run(["update-index", "-z", "--index-info"], selectedIndex, false, entries.stdout);
        if (installed.exitCode !== 0) throw Object.assign(new Error(installed.stderr), { result: installed });
      }
      // Reject implicit removals (including file/directory collisions) before
      // any repository hook runs. Rename folding can hide a removed path.
      commitTree = await required(["write-tree"], commitIndex);
      const changed = await run(["diff", "--no-renames", "--ignore-submodules=none", "--name-only", "-z", beforeTree, commitTree, "--"]);
      if (changed.exitCode !== 0 || changed.stdout.split("\0").filter(Boolean).some(candidate => !guard.paths.includes(candidate))) conflict();
      const exact = await run(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--quiet", terminalTree, commitTree, "--", ...guard.paths]);
      if (exact.exitCode !== 0) conflict();
      // Recheck against a fresh index without cached stat or assume-unchanged flags.
      if (direct) {
        const fresh = await run(probe, savedIndex);
        if (fresh.exitCode !== 0 || fresh.stderr || fresh.stdout !== selection.status) conflict();
      }
      const args = input.args;
      if (args[0] !== "-c" || !args[1].startsWith("user.name=") ||
          args[2] !== "-c" || !args[3].startsWith("user.email=") ||
          args[4] !== "--literal-pathspecs" || args[5] !== "commit" || !guard.paths.length) conflict();
      if (direct) {
        if (args.length !== 8 || args[6] !== "-m") conflict();
        commitArgs = args;
      } else {
        if (args.length !== 10 + guard.paths.length || args[6] !== "--only" ||
            args[7] !== "-m" || args[9] !== "--" ||
            guard.paths.some((candidate, i) => args[10 + i] !== candidate)) conflict();
        commitArgs = [...args.slice(0, 6), "-m", args[8]];
      }
      {
        // Whitespace can be part of core.hooksPath. Strip only Git's line terminator.
        const resolved = await run(["rev-parse", "--path-format=absolute", "--git-path", "hooks"]);
        if (resolved.exitCode !== 0 || !resolved.stdout.endsWith("\n") || !path.isAbsolute(resolved.stdout)) {
          throw new Error("Cannot resolve the repository hooks directory");
        }
        const originalHooks = resolved.stdout.slice(0, -1);
        fs.mkdirSync(hooks, { mode: 0o700 });
        fs.writeFileSync(path.join(hooks, "package.json"), JSON.stringify({ type: "commonjs" }), { mode: 0o600 });
        fs.writeFileSync(path.join(hooks, "guard.json"), JSON.stringify({ originalHooks, cwd: input.cwd, index: commitIndex, commitTree, beforeHead, branchName, probe, savedIndex, selection${selection ? `,
          identity: args[1].slice("user.name=".length) + " <" + args[3].slice("user.email=".length) + ">",
          message: args[7], lockPath, lockDev: lockIdentity.dev, lockIno: lockIdentity.ino` : ""} }), { mode: 0o600 });
        const wrapper = ${JSON.stringify(guardedCommitHook(selection))};
        for (const name of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "reference-transaction", "post-index-change"]) fs.writeFileSync(path.join(hooks, name), ${selection ? `name === "reference-transaction" ? ${JSON.stringify(DIRECT_REF_HOOK)} : ` : ""}wrapper, { mode: 0o700 });
        commitArgs = ["-c", "core.hooksPath=" + hooks, ...commitArgs];
      }
    }
    result = await run(commitArgs, commitIndex);
    if (result.exitCode !== 0) {
      if (hookFailed()) {
        result = { ...result, stdout: "", stderr: ${JSON.stringify(COMMIT_HOOK_FAILURE)} };
      } else if (guardConflict()) {
        result = { ...result, stdout: "", stderr: "Commit guard conflict", artifactConflict: true };
      }
      let unchanged = false;
      try { unchanged = (await headState()) === beforeHead && (await required(["branch", "--show-current"])) === branchName; } catch {}
      if (!unchanged${selection ? ` || !quiescenceProven || result.indexPublication ||
          ${JSON.stringify(supervisionFailures)}.includes(result.exitCode)` : ""}) {
        committed = true;
        result = { ...result, artifactConflict: undefined, indexPublication: "indeterminate" };
      }${selection ? ` else if (hookFailed() && !result.artifactConflict && ownsLock()) {
        result = { ...result, commitRefusal: "hook" };
      }` : ""}
    }
    if (result.exitCode === 0) {
      committed = true;
      const commitSha = await headState();
      if (commitSha.startsWith("unborn:")) throw new Error("Git did not produce a commit");${selection ? `
      if (fs.readFileSync(path.join(hooks, "candidate"), "utf8") !== commitSha)
        throw new Error("Direct commit did not match the prepared ref update");` : ""}
      result = { ...result, commitSha, branchName };
      {
        const actual = await run(["show", "-s", "--no-notes", "--format=%T%x00%P", commitSha, "--"], undefined, true);
        const parent = beforeHead.startsWith("unborn:") ? "" : beforeHead;
        const branch = await run(["branch", "--show-current"], undefined, true);
        const finalIndex = await run(["write-tree"], commitIndex, true);
        if (actual.exitCode !== 0 || actual.stdout !== commitTree + "\0" + parent + "\n" ||
            branch.exitCode !== 0 || branch.stdout !== branchName + "\n" ||
            finalIndex.exitCode !== 0 || finalIndex.stdout !== commitTree + "\n" ||
            hookFailed() || guardConflict()) {
          throw new Error("Git commit or hook outcome requires inspection");
        }
      }
      if (!quiescenceProven) throw new Error("Git descendant quiescence could not be established");
      if (!ownsLock()) throw new Error("Git index lock ownership changed before publication");
      // The real index already has exactly the staged entries just committed.
      // Leave its bytes and flags intact, including all unrelated selections.
      if (direct) {
        fs.unlinkSync(lockPath);
      } else {
        fs.writeFileSync(lockFd, fs.readFileSync(privateIndex));
        fs.fsyncSync(lockFd);
        fs.renameSync(lockPath, indexPath);
      }
      published = true;
    }
  } catch (error) {
    result = error.result || { exitCode: 1, stdout: "", stderr: error.message };
    if (committed) result = { ...result, indexPublication: "indeterminate" };
  } finally {
    if (lockFd !== undefined) {
      if (!published && quiescenceProven && ownsLock()) fs.unlinkSync(lockPath);
      fs.closeSync(lockFd);
    }
    // Keep the private index as recovery evidence if HEAD advanced but publication failed.
    if (directory && quiescenceProven && (!committed || published)) fs.rmSync(directory, { recursive: true, force: true });
  }
  return result;
`;

const transactionScript = (selection: boolean, inspectIndex = false) => `
(async (input, executeContainedGit) => { ${inspectIndex ? restoreIndexProbe : transactionBody(selection)} })(JSON.parse(${selection ? 'process.argv.slice(1).join("")' : "process.argv[1]"}))
.then(result => process.stdout.write(JSON.stringify(result)))
.catch(error => {
  process.stdout.write(JSON.stringify({ exitCode: 1, stdout: "", stderr: error.message, indexPublication: "indeterminate" }));
  process.exitCode = 1;
});
`.replace(/^\s*\/\/.*$/gm, "").replace(/\r?\n/g, " ");

export function gitIndexTransactionHostSource(): string {
  return `return (async () => { ${transactionBody(false)} })();`;
}

export function gitCommandRunnerEnvironment(
  input: GitCommandExecutionInput,
): Record<string, string> {
  const environment = gitCommandEnvironment({}, input.environment);
  delete environment.GIT_INDEX_FILE;
  return environment;
}

export function gitCommandRunnerArgs(
  input: GitCommandExecutionInput,
): string[] {
  const environment = gitCommandEnvironment({}, input.environment);
  // Only immutable blob IDs may travel on stdin for a staged review.
  if (input.stdin !== undefined && input.readOnlyProbe === true && !input.indexTransaction &&
      JSON.stringify(input.args) === '["--no-replace-objects","cat-file","--batch"]' &&
      input.stdin.endsWith("\n") && input.stdin.slice(0, -1).split("\n").every(id => /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(id)))
    return gitRunnerArgs({ cwd: input.cwd, args: input.args, readOnlyProbe: true, stdin: input.stdin }, input.args);
  if (input.stdin !== undefined)
    throw new Error("Git host runner stdin requires a contained host callback");
  const wire = {
    ...input,
    reviewedPack: undefined,
    environment: environment.GIT_INDEX_FILE
      ? { GIT_INDEX_FILE: environment.GIT_INDEX_FILE }
      : undefined,
    trustedAuthEnvironment: environment.GIT_CONFIG_COUNT === "1",
  };
  // Preserve the signed checkout and artifact command bytes. Only direct
  // staging, unstaging, selection probes and their guarded commit use chunks.
  const { args, indexTransaction } = input;
  const selection = indexTransaction
    ? indexTransaction.expectedSelection !== undefined && indexTransaction.expectedTerminalTreeId === undefined
    : args[0] === "--literal-pathspecs" && (
        (args[1] === "add" && args[2] === "--") ||
        (args[1] === "reset" && args[2] === "HEAD" && args[3] === "--") ||
        STAGED_SELECTION_ARGS.every((arg, i) => args[i] === arg)
      );
  if (selection) {
    // Git and the hook receive separate path arguments. Include their pointer
    // table in the budget even when the serialized request has tiny paths.
    const argv = indexTransaction ? [...args, ...indexTransaction.paths] : args;
    if (argv.some(arg => /[\uD800-\uDFFF]/u.test(arg))) {
      throw new GitServiceError("invalid_git_input", "Git selection contains invalid Unicode.");
    }
    return gitRunnerArgs(wire, argv);
  }
  return gitRunnerArgs(wire);
}

/** Private original-checkout export, never a general stdin or binary tool. */
export function gitReviewedPackRunnerArgs(input: {
  cwd: string; commitSha: string; parentSha: string; timeoutMs: number;
}): string[] {
  const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u;
  if (!/^\/home\/sandbox\/checkouts\/(?!\.{1,2}$)[A-Za-z0-9_.-]+(?![\s\S])/u.test(input.cwd) ||
      !oid.test(input.commitSha) || !oid.test(input.parentSha) ||
      input.commitSha.length !== input.parentSha.length || input.commitSha === input.parentSha ||
      !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0 || input.timeoutMs > 30_000)
    throw new Error("Invalid protected reviewed pack request");
  return gitRunnerArgs({
    cwd: input.cwd, timeoutMs: input.timeoutMs, readOnlyProbe: true, reviewedPack: true,
    args: ["--no-replace-objects", "--git-dir=.git", "-c", "core.hooksPath=/dev/null",
      "-c", "protocol.allow=never", "pack-objects", "--stdout", "--revs", "--threads=1", "--window=0",
      "--no-sparse", "--no-use-bitmap-index", "--no-reuse-delta"],
    stdin: `--shallow ${input.parentSha}\n${input.commitSha}\n^${input.parentSha}\n`,
  });
}

/** Fixed checkout snapshot for the original qualified Linux metadata owner. */
export function gitProtectedWorktreeSnapshotRunnerArgs(input: {
  cwd: string;
  expectedHead: string;
  timeoutMs: number;
}): string[] {
  if (!validProtectedSnapshotLocation(input) || !snapshotObjectId.test(input.expectedHead))
    throw new Error("Invalid protected worktree snapshot request");
  return gitRunnerArgs({
    cwd: input.cwd, timeoutMs: input.timeoutMs, readOnlyProbe: true,
    protectedSnapshot: { expectedHead: input.expectedHead },
  });
}

/** Fixed read-only commands for an already captured pair of protected trees. */
export function gitProtectedWorktreeDiffRunnerArgs(input: {
  cwd: string;
  args: readonly string[];
  timeoutMs: number;
}): string[] {
  const typeProbe = input.args.length === 3 && input.args[0] === "cat-file" &&
    input.args[1] === "-t" && snapshotObjectId.test(input.args[2]!);
  const [start, terminal, delimiter] = input.args.slice(-3);
  const diffMode = JSON.stringify(input.args.slice(0, -3));
  const validDiff = delimiter === "--" && start !== undefined && terminal !== undefined &&
    snapshotObjectId.test(start) && snapshotObjectId.test(terminal) && start.length === terminal.length &&
    [
      ["diff", "--no-ext-diff", "--no-textconv", "--name-status", "--find-renames"],
      ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "--find-renames"],
      ["diff", "--no-textconv", "--no-ext-diff", "--find-renames", "--binary"],
    ].some((mode) => diffMode === JSON.stringify(mode));
  if (!validProtectedSnapshotLocation(input) || (!typeProbe && !validDiff))
    throw new Error("Invalid protected worktree diff request");
  const { cwd, args, timeoutMs } = input;
  return gitRunnerArgs({ cwd, args, timeoutMs, readOnlyProbe: true, protectedSnapshotRead: true });
}

const snapshotObjectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u;

const checkoutRootPattern = /^\/home\/sandbox\/checkouts\/(?!\.{1,2}$)[A-Za-z0-9_.-]+(?![\s\S])/u;

function validProtectedSnapshotLocation(input: { cwd: string; timeoutMs: number }): boolean {
  return checkoutRootPattern.test(input.cwd) &&
    Number.isSafeInteger(input.timeoutMs) && input.timeoutMs > 0 && input.timeoutMs <= 30_000;
}

// Inspect the real index without taking, removing or following a writer's lock.
// Directory timestamps change when snapshot capture creates its private index.
const restoreIndexProbe = String.raw`
const fs = require("node:fs");
const root = input.cwd + "/.git";
const stat = name => fs.lstatSync(name, { bigint: true });
const uid = BigInt(process.geteuid());
if (process.platform !== "linux" || fs.realpathSync(root) !== root)
  throw new Error("Restore requires a physical Git directory");
const dir = stat(root);
if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o022n))
  throw new Error("Restore Git directory ownership unavailable");
for (const name of ["commondir", "gitdir", "index.lock"]) {
  if (fs.lstatSync(root + "/" + name, { throwIfNoEntry: false }))
    throw new Error("Restore index is locked or redirected");
}
const index = stat(root + "/index");
if (!index.isFile() || index.nlink !== 1n || index.uid !== uid || (index.mode & 0o022n))
  throw new Error("Restore index ownership unavailable");
const identity = [dir.dev, dir.ino, index.dev, index.ino, index.size, index.ctimeNs];
return { exitCode: 0, stdout: identity.join(":"), stderr: "" };
`;

export function gitRestoreIndexRunnerArgs(cwd: string): string[] {
  if (!checkoutRootPattern.test(cwd))
    throw new Error("Invalid restore checkout location");
  return ["-e", transactionScript(false, true), JSON.stringify({ cwd })];
}

function gitRunnerArgs(wire: unknown, selectionArgs?: readonly string[]): string[] {
  const script = transactionScript(selectionArgs !== undefined);
  const json = JSON.stringify(wire);
  if (!selectionArgs) return ["-e", script, json];
  const encoder = new TextEncoder();
  if (encoder.encode(json).byteLength + selectionArgs.length * 8 > maxSelectionBytes ||
      selectionArgs.some(arg => encoder.encode(arg).byteLength > 64 * 1024)) {
    throw new GitServiceError("invalid_git_input", "Git selection exceeds the command size limit. Select fewer files or shorten the commit details.", {
      reason: "git.selection_too_large",
    });
  }
  // End option parsing before any chunk that might begin with a dash.
  return ["-e", script, "--", ...json.match(selectionChunk)!];
}

export function gitIndexTransactionArgs(
  input: GitCommandExecutionInput,
): string[] {
  if (!input.indexTransaction || !input.args.includes("commit")) {
    throw new Error(
      "Git index transactions require a canonical commit operation",
    );
  }
  return gitCommandRunnerArgs(input);
}

export function parseGitIndexTransactionResult(
  stdout: string,
): GitCommandExecutionResult {
  const value: unknown = JSON.parse(stdout);
  if (
    typeof value !== "object" ||
    value === null ||
    !("exitCode" in value) ||
    typeof value.exitCode !== "number" ||
    !("stdout" in value) ||
    typeof value.stdout !== "string" ||
    !("stderr" in value) ||
    typeof value.stderr !== "string" ||
    ("lockedParentMismatch" in value && (typeof value.lockedParentMismatch !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.lockedParentMismatch) ||
      Object.keys(value).length !== 4 || value.exitCode !== 1 || value.stdout !== "" || value.stderr !== "")) ||
    ("artifactConflict" in value && value.artifactConflict !== true) ||
    ("commitRefusal" in value && (value.commitRefusal !== "hook" ||
      !Number.isInteger(value.exitCode) || value.exitCode <= 0 || value.exitCode > 255 ||
      supervisionFailures.includes(value.exitCode) || "indexPublication" in value ||
      "artifactConflict" in value || "commitSha" in value || "branchName" in value)) ||
    ("indexPublication" in value &&
      value.indexPublication !== "indeterminate") ||
    ("commitSha" in value && typeof value.commitSha !== "string") ||
    ("branchName" in value && typeof value.branchName !== "string")
  ) {
    throw new Error("Git index transaction returned an invalid result");
  }
  return value as GitCommandExecutionResult;
}
