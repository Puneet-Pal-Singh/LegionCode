import type {
  NativeArtifactGitDispatch,
  NativeArtifactGitStepResult,
  NativeCheckoutGitIdentity,
  NativeReviewedPackReference,
} from "@repo/worker-protocol/private/native-checkout-bootstrap";
import type { GitCommandExecutionResult } from "@repo/git-service/executor";

/**
 * A single already-reserved checkout operation supplies the physical executor.
 * Each command uses the exact owner-selected checkout and no user process,
 * provider credential, network, repository hook or Git signing program.
 */
export async function executeNativeArtifactGitStep(
  dispatch: NativeArtifactGitDispatch,
  branch: string,
  physical: {
    readIdentity(): Promise<NativeCheckoutGitIdentity>;
    run(args: readonly string[], refMutation?: true): Promise<GitCommandExecutionResult>;
    retainReviewedPack?(commitSha: string, parentSha: string): Promise<NativeReviewedPackReference | undefined>;
  },
): Promise<NativeArtifactGitStepResult> {
  const plan = dispatch.plan;
  const initial = await physical.readIdentity();
  const compare = () => verifyTip(physical, branch, plan.expectedOld);
  if (initial.branch !== branch || initial.tipSha !== plan.expectedOld) throw unavailable();

  const run = async (args: readonly string[], refMutation?: true) => {
    const result = await physical.run([
      "--no-pager",
      "--no-replace-objects",
      "--git-dir=.git",
      "-c", "core.hooksPath=/dev/null",
      "-c", "commit.gpgSign=false",
      ...args,
    ], refMutation);
    if (result.indexPublication || result.artifactConflict) throw unavailable();
    return result;
  };
  const readLine = async (args: readonly string[]) => {
    const result = await run(args);
    if (result.exitCode !== 0 || result.stderr !== "" ||
        !result.stdout.endsWith("\n") || result.stdout.slice(0, -1).includes("\n"))
      throw unavailable();
    return result.stdout.slice(0, -1);
  };
  if (await readLine(["rev-parse", "--verify", `${plan.expectedOld}^{tree}`]) !== plan.startTree ||
      await readLine(["cat-file", "-t", plan.terminalTree]) !== "tree") throw unavailable();
  const verifyCandidate = async (candidate: string) => {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(candidate) ||
        candidate.length !== plan.expectedOld.length || candidate === plan.expectedOld ||
        await readLine(["rev-parse", "--verify", `${candidate}^{tree}`]) !== plan.terminalTree ||
        await readLine(["show", "--no-notes", "--no-show-signature", "-s", "--format=%P", candidate]) !== plan.expectedOld)
      throw unavailable();
  };

  if (dispatch.phase === "candidate") {
    await compare();
    const candidateSha = await readLine([
      "-c", `user.name=${plan.authorName}`,
      "-c", `user.email=${plan.authorEmail}`,
      "commit-tree", plan.terminalTree, "-p", plan.expectedOld, "-m", plan.message,
    ]);
    await verifyCandidate(candidateSha);
    const reviewedPack = await physical.retainReviewedPack?.(candidateSha, plan.expectedOld);
    await compare();
    return { phase: "candidate", candidateSha, ...(reviewedPack ? { reviewedPack } : {}) };
  }

  await verifyCandidate(dispatch.candidateSha);
  await compare();
  const update = await run([
    "update-ref", "--no-deref", "-m", "LegionCode saved turn", `refs/heads/${branch}`,
    dispatch.candidateSha, plan.expectedOld,
  ], true);
  const identity = await physical.readIdentity();
  if (identity.branch !== branch) throw unavailable();
  if (identity.tipSha === dispatch.candidateSha) return { phase: "ref", outcome: "committed", identity };
  if (update.exitCode !== 0 && identity.tipSha === plan.expectedOld)
    return { phase: "ref", outcome: "unchanged", identity };
  throw unavailable();
}

async function verifyTip(
  physical: { readIdentity(): Promise<NativeCheckoutGitIdentity> },
  branch: string,
  expected: string,
): Promise<void> {
  const identity = await physical.readIdentity();
  if (identity.branch !== branch || identity.tipSha !== expected) throw unavailable();
}

function unavailable(): Error {
  return new Error("NATIVE_ARTIFACT_GIT_OUTCOME_UNAVAILABLE");
}
