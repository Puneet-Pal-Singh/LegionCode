import { GitServiceError, createGitCommandFailedError } from "./errors.js";
import { validateBranchNamePolicy } from "./refs.js";
import type { GitCommandExecutionResult } from "./executor.js";
import type { GitDiffFile } from "./types.js";

type ReadGit = (args: readonly string[]) => Promise<GitCommandExecutionResult>;
const MAX_REVIEW_REFS = 4096;
const objectId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u;

/** Only anchored local branches and remote-tracking refs may enter review. */
export function validateReviewRef(ref: string): string {
  const branch = ref.match(/^refs\/(?:heads\/|remotes\/[^/]+\/)(.+)$/u)?.[1];
  if (!branch || ref.length > 512) throw new GitServiceError("malformed_status_output", "Invalid comparison ref");
  return validateBranchNamePolicy(ref);
}

export async function listReviewRefs(read: ReadGit) {
  const args = ["for-each-ref", `--count=${MAX_REVIEW_REFS + 1}`, "--format=%(refname)%00%(symref)", "refs/heads", "refs/remotes"];
  const result = await read(args);
  if (result.exitCode !== 0) throw createGitCommandFailedError(args, result.exitCode, result.stderr);
  const lines = result.stdout.trimEnd().split("\n").filter(Boolean);
  const refs = lines.slice(0, MAX_REVIEW_REFS).flatMap((line) => {
    const [ref, symbolic] = line.split("\0");
    if (!ref || symbolic) return [];
    return [validateReviewRef(ref)];
  });
  return { refs, truncated: lines.length > MAX_REVIEW_REFS };
}

export async function resolveReviewBase(read: ReadGit, head: string | null, comparisonRef?: string) {
  if (!head || !objectId.test(head)) return null;
  let refs: string[];
  if (comparisonRef) {
    refs = [validateReviewRef(comparisonRef)];
  } else {
    const defaultRemote = await read(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
    const defaultRef = defaultRemote.stdout.trim();
    refs = ["refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"];
    if (defaultRemote.exitCode === 0 && defaultRef.startsWith("refs/remotes/origin/")) {
      try {
        refs.unshift(validateReviewRef(defaultRef));
      } catch (error) {
        // A malformed optional default must not prevent trying the conventional branches.
        if (!(error instanceof GitServiceError)) throw error;
      }
    }
  }
  for (const ref of new Set(refs)) {
    const resolved = await read(["rev-parse", "--verify", "--quiet", `${validateReviewRef(ref)}^{commit}`]);
    const tip = resolved.stdout.trim();
    if (resolved.exitCode !== 0 || !objectId.test(tip)) continue;
    const shared = await read(["merge-base", tip, head]);
    const commit = shared.stdout.trim();
    if (shared.exitCode === 0 && objectId.test(commit)) {
      return { commit, ref: ref.replace(/^refs\/(?:remotes|heads)\//u, "") };
    }
  }
  return null;
}

export async function readBranchReviewFiles(read: ReadGit, commit: string): Promise<GitDiffFile[]> {
  if (!objectId.test(commit)) throw new GitServiceError("malformed_status_output", "Invalid comparison commit");
  const compare = async (format: "--name-status" | "--numstat") => {
    // A rename is represented by its two paths so the lazy per-file patch uses the same comparison.
    const args = ["diff", "--no-renames", format, "-z", commit, "--"];
    const result = await read(args);
    if (result.exitCode !== 0) throw createGitCommandFailedError(args, result.exitCode, result.stderr);
    return result.stdout.split("\0").filter(Boolean);
  };
  const names = await compare("--name-status");
  const stats = new Map((await compare("--numstat")).map((entry) => {
    const [additions, deletions] = entry.split("\t", 2);
    const path = entry.slice((additions?.length ?? 0) + (deletions?.length ?? 0) + 2);
    return [path, { additions: Number(additions) || 0, deletions: Number(deletions) || 0 }] as const;
  }));
  const files: GitDiffFile[] = [];
  for (let index = 0; index < names.length; index += 2) {
    const [code, path] = [names[index], names[index + 1]];
    if (!path || !code || !/^[ADMTU]$/u.test(code)) {
      throw new GitServiceError("malformed_status_output", "Invalid branch comparison status");
    }
    files.push({
      path, previousPath: null,
      status: code === "A" ? "added" : code === "D" ? "deleted" : "modified",
      ...stats.get(path) ?? { additions: 0, deletions: 0 },
    });
  }
  return files;
}
