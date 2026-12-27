import { useEffect, useMemo, useState, useRef, type SetStateAction } from "react";
import { Github, Sparkles, Upload } from "lucide-react";
import {
  GitCommitDialogView,
  GitCommitSelectionControl,
  pullRequestDefaults,
  readDevicePreferences,
  type CommitNextStep,
  type GitFlowSuccessState,
} from "@legioncode/client-ui";
import { useGitReview } from "./useGitReview";
import type { PreparedCommit } from "../../hooks/useGitCommit";
import { generateCommitMessage, hasUnstagedChanges, matchesReviewedSelection, type ReviewedSelection } from "./reviewFileMappers";
import { LiveCommitFiles } from "./LiveCommitFiles";
import { useCommitDiffReview } from "./useCommitDiffReview";
import { useAuth } from "../../contexts/AuthContext";
import { useGitHub } from "../github/GitHubContextProvider";
import { useRunContext } from "../../hooks/useRunContext";
import { selectWorkspace } from "../../services/api/workspaceSelection";
import { saveSessionBranchPreference } from "../../lib/session-branch-preference";
import { createGitPullRequest } from "../../services/api/gitOperations";

const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface GitCommitDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function GitCommitDialog({ isOpen, onClose }: GitCommitDialogProps) {
  const { repo } = useGitHub();
  return isOpen ? <OpenGitCommitDialog key={repo?.full_name} onClose={onClose} /> : null;
}

// Follow suggestions until the field has an explicit value, including a deliberate blank.
function useSuggestedText(suggestion: string) {
  const [edited, setEdited] = useState<string>();
  const change = (value: SetStateAction<string>) => {
    setEdited(previous => typeof value === "function" ? value(previous ?? suggestion) : value);
  };
  return [edited ?? suggestion, change] as const;
}

function OpenGitCommitDialog({ onClose }: Pick<GitCommitDialogProps, "onClose">) {
  const {
    status,
    statusLoading,
    statusError,
    reviewSource,
    refetch,
    stagedFiles,
    stageAll,
    submitCommit,
    pendingReceipt,
    createBranch,
    pushBranch,
    commitMessage,
    setCommitMessage,
    stageError,
    commitError,
    commitErrorCode,
    commitErrorMetadata,
  } = useGitReview();
  const { user } = useAuth();
  const { repo, switchBranch } = useGitHub();
  const { runId, sessionId } = useRunContext();
  const sessionIdRef = useRef(sessionId);
  const runIdRef = useRef(runId);
  const repoFullNameRef = useRef(repo?.full_name ?? null);
  const isMountedRef = useRef(false);
  sessionIdRef.current = sessionId;
  runIdRef.current = runId;
  repoFullNameRef.current = repo?.full_name ?? null;
  const [includeUnstaged, setIncludeUnstaged] = useState(false);
  const diffReview = useCommitDiffReview();
  const [review, setReview] = useState<"invalidated" | { selection: ReviewedSelection; evidence?: PreparedCommit } | null>(null);
  const submitting = useRef(false);
  const [nextStep, setNextStep] = useState<CommitNextStep>("commit");
  const [useCustomAuthor, setUseCustomAuthor] = useState(false);
  const [preferences] = useState(readDevicePreferences);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [flowSuccess, setFlowSuccess] = useState<GitFlowSuccessState | null>(
    null,
  );
  const [submittingFlow, setSubmittingFlow] = useState(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submittingFlow) {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, submittingFlow]);

  const totalChanges = status?.files.length ?? 0;
  const stagedCount = stagedFiles.size;
  const unstagedCount = status?.files.filter(hasUnstagedChanges).length ?? 0;
  const mixed = status?.files.some(file => file.isPartiallyStaged);
  const additions =
    status?.files.reduce((sum, file) => sum + file.additions, 0) ?? 0;
  const deletions =
    status?.files.reduce((sum, file) => sum + file.deletions, 0) ?? 0;
  const errorMessage = statusError ?? flowError ?? stageError ?? commitError;
  const sessionCommitIdentity = user?.commitIdentity;
  const workspaceCommitIdentity = status?.commitIdentity ?? null;
  const backendIdentityPrompt = commitErrorMetadata?.commitIdentity;
  const resolvedCommitIdentity =
    workspaceCommitIdentity ??
    (sessionCommitIdentity?.state === "ready"
      ? sessionCommitIdentity.identity
      : null);
  const suggestedAuthorName =
    backendIdentityPrompt?.state === "requires_input"
      ? backendIdentityPrompt.suggestedAuthorName
      : sessionCommitIdentity?.state === "requires_input"
        ? sessionCommitIdentity.suggestedAuthorName
        : (resolvedCommitIdentity?.authorName ??
          user?.name ??
          user?.login ??
          "");
  const suggestedAuthorEmail =
    backendIdentityPrompt?.state === "requires_input"
      ? backendIdentityPrompt.suggestedAuthorEmail
      : sessionCommitIdentity?.state === "requires_input"
        ? sessionCommitIdentity.suggestedAuthorEmail
        : (resolvedCommitIdentity?.authorEmail ?? user?.email ?? "");
  const requiresAuthorInput =
    !workspaceCommitIdentity &&
    (sessionCommitIdentity?.state === "requires_input" ||
      commitErrorCode === "COMMIT_IDENTITY_REQUIRED" ||
      commitErrorCode === "COMMIT_IDENTITY_INCOMPLETE");
  const [authorName, setAuthorName] = useSuggestedText(suggestedAuthorName);
  const [authorEmail, setAuthorEmail] = useSuggestedText(suggestedAuthorEmail);
  const authorFormVisible = useCustomAuthor || requiresAuthorInput;
  const hasValidAuthorOverride =
    !authorFormVisible ||
    (authorName.trim().length > 0 &&
      SIMPLE_EMAIL_PATTERN.test(authorEmail.trim()));
  const defaultBranch = repo?.default_branch?.trim() || "main";
  const currentBranch = status?.branch?.trim() || defaultBranch;
  const fallbackMessage = resolveFlowMessage(commitMessage, totalChanges);
  const defaults = pullRequestDefaults(preferences, fallbackMessage, "web");
  const [branchName, setBranchName] = useSuggestedText(
    buildSuggestedBranchName(currentBranch, defaultBranch, fallbackMessage, preferences.branchPrefix),
  );
  const [pullRequestTitle, setPullRequestTitle] = useSuggestedText(defaults.title);
  const [pullRequestBody, setPullRequestBody] = useSuggestedText(defaults.body);
  const normalizedBranchName = branchName.trim();
  const requiresBranchInput = nextStep !== "commit";
  const requiresPullRequestInput = nextStep === "commit-and-pr";
  const hasValidBranchInput =
    !requiresBranchInput || normalizedBranchName.length > 0;
  const hasValidPullRequestInput =
    !requiresPullRequestInput ||
    (repo !== null && pullRequestTitle.trim().length > 0);
  const ready = reviewSource.kind === "live_git" && status?.gitAvailable && status.canReviewCommit &&
    !statusLoading && !statusError;
  const reviewed = review && review !== "invalidated" ? review : null;
  const evidence = reviewed?.evidence;
  const current = reviewed && status?.gitAvailable && status.canReviewCommit &&
    matchesReviewedSelection(reviewed.selection, status, stagedFiles) &&
    diffReview.ready && !statusError && reviewSource.kind === "live_git";
  useEffect(() => {
    // A later return to the same paths must not revive an invalidated review.
    if (reviewed && !current) setReview("invalidated");
  }, [current, reviewed]);
  useEffect(() => {
    if (!evidence) return;
    const timer = window.setTimeout(() => setReview("invalidated"), Math.max(0, evidence.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [evidence]);
  const validSelection = includeUnstaged
    ? unstagedCount > 0
    : stagedCount > 0 && !mixed && (!reviewed || (current && evidence)) &&
      hasValidAuthorOverride && hasValidBranchInput && hasValidPullRequestInput;
  const canContinue = !submittingFlow && (flowSuccess !== null ||
    (pendingReceipt ? reviewSource.kind === "live_git" : ready && diffReview.ready && validSelection));

  const stepOptions = useMemo(
    () => [
      {
        id: "commit" as const,
        label: "Commit",
        detail:
          includeUnstaged && unstagedCount > 0
            ? `Includes ${unstagedCount} unstaged`
            : "Staged changes only",
        enabled: true,
        icon: Sparkles,
      },
      {
        id: "commit-and-push" as const,
        label: "Commit and push",
        detail: repo
          ? "Create or use a branch, then push it"
          : "Select a GitHub repo first",
        enabled: Boolean(user && repo),
        icon: Upload,
      },
      {
        id: "commit-and-pr" as const,
        label: "Commit and create PR",
        detail: repo
          ? `Push branch and open PR to ${defaultBranch}`
          : "Select a GitHub repo first",
        enabled: Boolean(user && repo),
        icon: Github,
      },
    ],
    [defaultBranch, includeUnstaged, repo, unstagedCount, user],
  );

  const handleContinue = async () => {
    if (!canContinue || submitting.current) return;
    if (flowSuccess) {
      onClose();
      return;
    }

    if (pendingReceipt) {
      submitting.current = true;
      setSubmittingFlow(true);
      try {
        if (await submitCommit({ kind: "lookup" }) === "committed") onClose();
      } finally {
        submitting.current = false;
        setSubmittingFlow(false);
      }
      return;
    }

    if (includeUnstaged) {
      if (readDevicePreferences().confirmUnstaged &&
          !window.confirm("Stage all listed unstaged changes for review?")) return;
      submitting.current = true;
      setSubmittingFlow(true);
      setFlowError(null);
      try {
        if (await stageAll()) {
          setIncludeUnstaged(false);
        }
      } finally {
        submitting.current = false;
        setSubmittingFlow(false);
      }
      return;
    }

    if (!status?.gitAvailable) return;
    if (!evidence) {
      const selection = { paths: new Set(stagedFiles), branch: status.branch, head: status.headSha ?? null };
      const message = commitMessage.trim() ||
        generateCommitMessage(status.files.filter(file => selection.paths.has(file.path)));
      const author = authorFormVisible ? { name: authorName.trim(), email: authorEmail.trim() } : undefined;
      submitting.current = true;
      setSubmittingFlow(true);
      setFlowError(null);
      setReview({ selection });
      try {
        const prepared = await submitCommit({ kind: "prepare", selection, message, author });
        setReview(previous => {
          if (!previous || previous === "invalidated" || previous.selection !== selection) return previous;
          return prepared && prepared !== "committed" ? { selection, evidence: prepared } : null;
        });
      } finally {
        submitting.current = false;
        setSubmittingFlow(false);
      }
      return;
    }
    if (!current || evidence.expiresAt <= Date.now()) {
      setReview("invalidated");
      return;
    }
    submitting.current = true;
    setReview(null);
    // A successful commit clears the editor before the push finishes.
    // Preserve the exact branch and PR fields the user reviewed.
    if (requiresBranchInput) setBranchName(branchName);
    if (requiresPullRequestInput) {
      setPullRequestTitle(pullRequestTitle);
      setPullRequestBody(pullRequestBody);
    }
    setFlowError(null);
    setFlowSuccess(null);
    setSubmittingFlow(true);

    try {
      const result = await submitCommit({ kind: "confirm", prepared: evidence });
      if (result !== "committed" || !isMountedRef.current || sessionIdRef.current !== sessionId ||
          runIdRef.current !== runId || repoFullNameRef.current !== (repo?.full_name ?? null)) return;

      if (nextStep === "commit") {
        onClose();
        return;
      }

      const requestedBranch = normalizedBranchName || currentBranch;
      let activeBranch = requestedBranch;
      if (requestedBranch !== currentBranch) {
        activeBranch = await createBranch(requestedBranch);
      }

      activeBranch = await pushBranch(activeBranch);
      await persistSessionBranch(
        sessionId,
        repo,
        activeBranch,
        switchBranch,
        () => isMountedRef.current && sessionIdRef.current === sessionId && runIdRef.current === runId && repoFullNameRef.current === repo?.full_name,
      );

      if (nextStep === "commit-and-push") {
        setFlowSuccess({
          kind: nextStep,
          branch: activeBranch,
        });
        return;
      }

      if (!repo) {
        throw new Error(
          "Select a GitHub repository before creating a pull request.",
        );
      }
      if (!runId) {
        throw new Error("No run context available for pull request creation.");
      }

      const pullRequestResult = await createGitPullRequest({
        runId,
        sessionId: sessionId ?? undefined,
        payload: {
          owner: repo.owner.login,
          repo: repo.name,
          title: pullRequestTitle.trim(),
          body: normalizeOptionalText(pullRequestBody),
          base: defaultBranch,
        },
      });
      const pullRequest = pullRequestResult.pullRequest;
      setFlowSuccess({
        kind: nextStep,
        branch: activeBranch,
        pullRequestUrl: pullRequest.url,
        pullRequestNumber: pullRequest.number,
      });
    } catch (error) {
      setFlowError(
        error instanceof Error
          ? error.message
          : "Git flow failed unexpectedly.",
      );
    } finally {
      submitting.current = false;
      setSubmittingFlow(false);
    }
  };

  return (
    <GitCommitDialogView
      controlsDisabled={submittingFlow || !!reviewed || !!pendingReceipt || flowSuccess !== null}
      onClose={() => { if (!submittingFlow) onClose(); }}
      branchLabel={status?.branch || "No branch"}
      totalChanges={totalChanges}
      additions={additions}
      deletions={deletions}
      includeUnstaged={includeUnstaged}
      setIncludeUnstaged={setIncludeUnstaged}
      primaryActionLabel={pendingReceipt ? "Check original receipt" : includeUnstaged ? "Stage for review" :
        !evidence ? "Review staged changes" : nextStep === "commit" ? "Confirm commit" :
          nextStep === "commit-and-push" ? "Confirm commit and push" : "Confirm commit and create PR"}
      selectionControl={
        <div className="space-y-2 text-sm">
          {pendingReceipt && <p role="status">Check the original receipt. This cancels an unused confirmation and cannot commit again.</p>}
          {!pendingReceipt && !reviewed && (unstagedCount > 0 || includeUnstaged) && (
            <GitCommitSelectionControl
              included={includeUnstaged}
              onChange={include => {
                setReview(null);
                setIncludeUnstaged(include);
              }}
              detail="Stage the listed unstaged edits, then review before committing."
              disabled={!ready || submittingFlow || !!flowSuccess}
            />
          )}
          {statusError && <button type="button" onClick={() => void refetch()}>Retry status</button>}
          {!pendingReceipt && !flowSuccess && <>
            {review === "invalidated" && <p role="status">Review expired or changed. Review the staged changes again.</p>}
            {mixed && <p>Partially staged files must be fully staged or unstaged before committing.</p>}
            {status && <LiveCommitFiles files={status.files} review={diffReview} />}
            {evidence && current && (
              <section aria-label="Exact staged commit">
                <p>Review the exact author, subject and complete before and after contents. Escapes show hidden characters.</p>
                <pre tabIndex={0} className="my-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 p-3 text-xs">{evidence.text}</pre>
                <button type="button" className="underline" disabled={submittingFlow} onClick={() => setReview(null)}>
                  Discard review and edit
                </button>
              </section>
            )}
          </>}
        </div>
      }
      resolvedCommitIdentity={resolvedCommitIdentity}
      authorFormVisible={authorFormVisible}
      requiresAuthorInput={requiresAuthorInput}
      setUseCustomAuthor={setUseCustomAuthor}
      authorName={authorName} authorEmail={authorEmail}
      setAuthorName={setAuthorName} setAuthorEmail={setAuthorEmail}
      commitMessage={commitMessage} setCommitMessage={setCommitMessage}
      stepOptions={stepOptions} nextStep={nextStep} setNextStep={setNextStep}
      requiresBranchInput={requiresBranchInput}
      currentBranch={currentBranch} defaultBranch={defaultBranch}
      branchName={branchName} setBranchName={setBranchName}
      requiresPullRequestInput={requiresPullRequestInput} repo={Boolean(repo)}
      pullRequestTitle={pullRequestTitle} setPullRequestTitle={setPullRequestTitle}
      pullRequestBody={pullRequestBody} setPullRequestBody={setPullRequestBody}
      flowSuccess={flowSuccess} errorMessage={errorMessage}
      handleContinue={handleContinue} canContinue={Boolean(canContinue)}
      submittingFlow={submittingFlow}
    />
  );
}

function normalizeOptionalText(value: string): string | undefined {
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
}

function resolveFlowMessage(
  commitMessage: string,
  changedFilesCount: number,
): string {
  const normalizedMessage = commitMessage.trim();
  if (normalizedMessage.length > 0) {
    return normalizedMessage;
  }

  if (changedFilesCount <= 0) {
    return "chore(review): update workspace";
  }

  if (changedFilesCount === 1) {
    return "chore(review): update changed file";
  }

  return `chore(review): update ${changedFilesCount} files`;
}

function buildSuggestedBranchName(
  currentBranch: string,
  defaultBranch: string,
  message: string,
  prefix: ReturnType<typeof readDevicePreferences>["branchPrefix"],
): string {
  if (currentBranch && currentBranch !== defaultBranch) {
    return currentBranch;
  }

  const slug = slugifyBranchSegment(message || "legioncode-update");
  const suggestion = prefix === "none" ? slug : `${prefix}/${slug}`;
  return suggestion === defaultBranch ? `${suggestion}-update` : suggestion;
}

function slugifyBranchSegment(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  return normalized.length > 0 ? normalized : "legioncode-update";
}

async function persistSessionBranch(
  sessionId: string | null,
  repo: {
    owner: { login: string };
    name: string;
    full_name: string;
  } | null,
  branch: string,
  switchBranch: (branchName: string) => void,
  isCurrentTarget: () => boolean,
): Promise<void> {
  if (!isCurrentTarget()) return;
  if (repo) await selectWorkspace(repo, branch);
  if (!isCurrentTarget()) return;
  if (sessionId && repo) saveSessionBranchPreference(sessionId, repo.full_name, branch);
  switchBranch(branch);
}
