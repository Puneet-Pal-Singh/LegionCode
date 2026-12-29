import { linuxGitSupervisor } from "./host-git-process.js";

// Fixed operation executed only under the ordinary Build reservation. Git
// writes objects and indexes in a disposable repository, never the checkout.
export function failedWorkspaceRunnerArgs(baseCommitSha: string, baseTreeSha: string): string[] {
  if (![baseCommitSha, baseTreeSha].every(id => /^[a-f0-9]{40}$/.test(id)))
    throw new Error("Invalid recovery base");
  return ["-e", capture, baseCommitSha, baseTreeSha];
}

const capture = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const [base, baseTree] = process.argv.slice(1);
const cwd = process.cwd();
const deadline = Date.now() + 24000;
const requireSafe = value => { if (!value) throw new Error("Workspace capture unavailable"); };
const decode = bytes => new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes);
const scratch = fs.mkdtempSync("/tmp/failed-workspace-");
const index = path.join(scratch, "index");
const real = path.join(cwd, ".git");
function git(args, dir = scratch, stdin, absent = false) {
  const timeoutMs = deadline - Date.now();
  requireSafe(timeoutMs > 0);
  const request = {
    cwd, timeoutMs, readOnlyProbe: true, protectedSnapshot: true, protectedSnapshotRead: true,
    args: ["--no-replace-objects", "--git-dir=" + dir, "--work-tree=" + cwd,
      "-c", "protocol.allow=never", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
  };
  const result = spawnSync("python3", ["-I", "-c", ${JSON.stringify(linuxGitSupervisor(false))}, JSON.stringify(request)], {
    cwd, input: stdin, stdio: ["pipe", "pipe", "pipe", "pipe"], maxBuffer: 5000000,
  });
  requireSafe(!result.error && result.status === (absent ? 1 : 0) &&
    result.output[3].toString() === "quiescent" && !result.stderr.length);
  return decode(result.stdout);
}
function regular(file) {
  const stat = fs.lstatSync(file);
  requireSafe(stat.isFile() && stat.nlink === 1 && stat.size <= 5000000);
  return fs.readFileSync(file);
}
function observe() {
  requireSafe(!fs.existsSync(".git/index.lock") &&
    git(["symbolic-ref", "HEAD"], real) === "refs/heads/task/" + path.basename(cwd) + "\n");
  const head = git(["rev-parse", "--verify", "HEAD^{commit}"], real).trim();
  requireSafe(/^[0-9a-f]{40}$/.test(head));
  return head;
}
function paths(output) {
  return output.split("\0").filter(Boolean);
}
function safePath(file) {
  requireSafe(file.length <= 512 && file.split("/").every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)) &&
    !/(secret|password|credential|token|private|auth|passwd|keychain|(^|\/)(?:local|internal|global|plans?|architecture|research)\/|\.env|\.pem|\.key|id_rsa|^env\b)/i.test(file) &&
    /\.(?:[cm]?[jt]sx?|py|rs|go|java|css|html|md|txt|json|c|cpp|h)$/.test(file));
}
function edition(treeSha) {
  requireSafe(/^[0-9a-f]{40}$/.test(treeSha));
  // Unchanged links stay in the base. Both sides of every delta must be
  // ordinary files or absent, including deletions and type changes.
  const delta = paths(git(["diff", "--no-renames", "--ignore-submodules=none", "--raw", "-z", base, treeSha]));
  const names = [];
  for (let i = 0; i < delta.length; i += 2) {
    requireSafe(/^:(?:000000|100644|100755) (?:000000|100644|100755) /.test(delta[i]));
    safePath(delta[i + 1]);
    names.push(delta[i + 1]);
  }
  if (names.length) requireSafe(!git(["check-ignore", "--no-index", "-z", "--stdin"], scratch, names.join("\0") + "\0", true));
  const patch = git(["diff", "--no-ext-diff", "--no-textconv", "--full-index", "--no-renames", base, treeSha]);
  requireSafe(!/^(Binary files |GIT binary patch|.* 1[26]0000\b)/m.test(patch));
  // Inside a hunk, even lines starting with --- or +++ are file content.
  let inHunk = false;
  const content = patch.split("\n").filter(line => {
    if (line.startsWith("diff --git ")) inHunk = false;
    if (line.startsWith("@@ ")) inHunk = true;
    return inHunk && /^[ +\-]/.test(line);
  });
  requireSafe(!/PRIVATE KEY|bearer\s+\S+|:\/\/[^\s/]+:[^\s/]+@|(?:password|passwd|secret|token|api[_-]?key|authorization|credential|access[_-]?key|cookie)\s*["']?\s*[:=]|[a-z0-9+/_=-]{32,}/im.test(
    content.join("\n")));
  git(["read-tree", base]);
  if (patch) git(["apply", "--cached", "--whitespace=nowarn", "-"], scratch, patch);
  requireSafe(git(["write-tree"]) === treeSha + "\n");
  return { treeSha, patch };
}
try {
  for (const dir of [".git", ".git/objects", ".git/objects/info", ".git/objects/pack"])
    requireSafe(fs.lstatSync(dir).isDirectory());
  // A template-free git init can omit info and its optional exclude file.
  const info = fs.lstatSync(".git/info", { throwIfNoEntry: false });
  requireSafe(!info || info.isDirectory());
  for (const name of ["commondir", "gitdir", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "objects/info/alternates", "objects/info/http-alternates", "info/grafts", "info/attributes"])
    requireSafe(!fs.existsSync(path.join(real, name)));
  regular(".git/config");
  regular(".git/HEAD");
  requireSafe(!git(["config", "--no-includes", "--name-only", "--get-regexp",
    "^(include|includeif|filter|extensions|core[.](worktree|sparsecheckout|autocrlf|attributesfile|excludesfile)|diff[.])"], real, undefined, true));
  const observedHeadSha = observe();
  const original = regular(".git/index");
  fs.mkdirSync(scratch + "/objects/info", {recursive:true});
  fs.mkdirSync(scratch + "/refs");
  fs.mkdirSync(scratch + "/info");
  fs.writeFileSync(scratch + "/HEAD", base + "\n");
  fs.writeFileSync(scratch + "/objects/info/alternates", real + "/objects\n");
  if (fs.existsSync(".git/info/exclude")) fs.writeFileSync(scratch + "/info/exclude", regular(".git/info/exclude"));
  fs.writeFileSync(index, original);
  requireSafe(git(["rev-parse", "--verify", base + "^{tree}"]) === baseTree + "\n");
  const head = git(["rev-parse", "--verify", observedHeadSha + "^{tree}"]).trim();
  if (observedHeadSha !== base) git(["merge-base", "--is-ancestor", base, observedHeadSha]);
  requireSafe(!git(["ls-files", "--unmerged"]) &&
    paths(git(["ls-files", "-v", "-z"])).every(entry => entry.startsWith("H ")));
  for (const entry of paths(git(["ls-files", "--stage", "-z"]))) {
    requireSafe(/^(100644|100755|120000|160000) /.test(entry));
    if (!entry.startsWith("160000 ")) continue;
    // Ordinary pinned checkouts leave gitlinks empty. Never inspect a nested repository.
    let dir = cwd;
    for (const part of entry.slice(entry.indexOf("\t") + 1).split("/")) {
      dir = path.join(dir, part);
      requireSafe(fs.lstatSync(dir).isDirectory());
    }
    requireSafe(fs.readdirSync(dir).length === 0);
  }
  const added = new Set(paths(git(["ls-files", "--others", "--exclude-standard", "-z", "--", ".", ":(exclude).legioncode"])));
  const staged = git(["write-tree"]).trim();
  requireSafe(!git(["diff", "--cached", "--ita-invisible-in-index", "--name-only", staged]));
  git(["read-tree", staged]);
  const modified = paths(git(["ls-files", "--modified", "-z"]));
  const changes = [];
  let bytes = 0;
  for (const file of [...modified, ...added]) {
    safePath(file);
    let current = cwd;
    for (const part of file.split("/")) {
      current = path.join(current, part);
      let stat;
      try { stat = fs.lstatSync(current); }
      catch (err) {
        if (err.code !== "ENOENT" || added.has(file)) throw err;
        changes.push("0 " + "0".repeat(40) + "\t" + file);
        break;
      }
      if (current !== path.join(cwd, file)) {
        requireSafe(stat.isDirectory());
        continue;
      }
      const data = regular(current);
      requireSafe(!decode(data).includes("\0"));
      bytes += data.length;
      requireSafe(bytes <= 5000000);
      const blob = git(["hash-object", "-w", "--no-filters", "--stdin"], scratch, data).trim();
      changes.push((stat.mode & 0o100 ? "100755 " : "100644 ") + blob + "\t" + file);
    }
  }
  if (changes.length) git(["update-index", "-z", "--index-info"], scratch, changes.join("\0") + "\0");
  const worktree = git(["write-tree"]).trim();
  const editions = { head: edition(head), index: edition(staged), worktree: edition(worktree) };
  requireSafe(observe() === observedHeadSha && original.equals(regular(".git/index")));
  const output = JSON.stringify({baseCommitSha:base, baseTreeSha:baseTree, observedHeadSha, editions});
  // Reserve space for the v1 envelope (version, binding, capturedAt and capture key).
  requireSafe(Buffer.byteLength(output) + 256 <= 5000000);
  process.stdout.write(output);
} catch {
  process.exitCode = 1;
} finally {
  fs.rmSync(scratch, {recursive:true});
}
`;
