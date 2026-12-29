import { useEffect, useState, useRef, type SetStateAction } from "react";
import { GitCommitDialogView, GitCommitSelectionControl, readDevicePreferences } from "@legioncode/client-ui";
import { useGitReview } from "./useGitReview";
import type { PreparedCommit } from "../../hooks/useGitCommit";
import { generateCommitMessage, hasUnstagedChanges, matchesReviewedSelection, type ReviewedSelection } from "./reviewFileMappers";
import { LiveCommitFiles } from "./LiveCommitFiles";
import { useCommitDiffReview } from "./useCommitDiffReview";
import { useAuth } from "../../contexts/AuthContext";
import { useGitHub } from "../github/GitHubContextProvider";

// The shared view also supports other hosts' remote actions. This launcher
// has authority only for a local commit on the reviewed checkout.
const commitOnly = {
  stepOptions: [{ id: "commit", label: "Commit", detail: "Reviewed staged changes only", enabled: true }],
  nextStep: "commit", setNextStep: () => {},
  requiresBranchInput: false, defaultBranch: "", branchName: "", setBranchName: () => {},
  requiresPullRequestInput: false, repo: false,
  pullRequestTitle: "", setPullRequestTitle: () => {},
  pullRequestBody: "", setPullRequestBody: () => {},
  flowSuccess: null,
} as const;

const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface StagedReview {
  selection: ReviewedSelection;
  draft: string;
  evidence?: PreparedCommit;
  acknowledged?: boolean;
}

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
    confirmationState,
    stopConfirmation,
    commitMessage,
    setCommitMessage,
    stageError,
    commitError,
    commitErrorCode,
    commitErrorMetadata,
  } = useGitReview();
  const { user } = useAuth();
  const [includeUnstaged, setIncludeUnstaged] = useState(false);
  const diffReview = useCommitDiffReview();
  const [review, setReview] = useState<"invalidated" | StagedReview | null>(null);
  const submitting = useRef(false);
  const [useCustomAuthor, setUseCustomAuthor] = useState(false);
  const [submittingFlow, setSubmittingFlow] = useState(false);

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
  const errorMessage = commitError ?? statusError ?? stageError;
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
  const authorFormVisible = useCustomAuthor || requiresAuthorInput || !resolvedCommitIdentity;
  const author = authorFormVisible
    ? { name: authorName.trim(), email: authorEmail.trim() }
    : { name: resolvedCommitIdentity.authorName, email: resolvedCommitIdentity.authorEmail };
  const validAuthor = !!user && author.name.length > 0 && SIMPLE_EMAIL_PATTERN.test(author.email);
  // Pin both the displayed identity and the inputs that selected it. A change
  // during preparation must invalidate the response even before it arrives.
  const draft = JSON.stringify([user?.id, workspaceCommitIdentity, sessionCommitIdentity,
    authorFormVisible, authorName, authorEmail, commitMessage]);
  const ready = reviewSource.kind === "live_git" && status?.gitAvailable && status.canReviewCommit &&
    !statusLoading && !statusError;
  const reviewed = review && review !== "invalidated" ? review : null;
  const evidence = reviewed?.evidence;
  const current = reviewed && reviewed.draft === draft && status?.gitAvailable && status.canReviewCommit &&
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
    : stagedCount > 0 && !mixed && validAuthor && (!reviewed || (current && evidence && reviewed.acknowledged));
  const confirming = confirmationState === "confirming" || confirmationState === "checking";
  const canContinue = !submittingFlow && !confirming &&
    (pendingReceipt ? reviewSource.kind === "live_git" : ready && diffReview.ready && validSelection);

  const handleContinue = async () => {
    if (!canContinue || submitting.current) return;
    submitting.current = true;
    setSubmittingFlow(true);
    try {
      if (pendingReceipt) {
        if (await submitCommit({ kind: "lookup" }) === "committed") onClose();
        return;
      }
      if (includeUnstaged) {
        if (readDevicePreferences().confirmUnstaged &&
            !window.confirm("Stage all listed unstaged changes for review?")) return;
        if (await stageAll()) setIncludeUnstaged(false);
        return;
      }
      if (!status?.gitAvailable) return;
      if (!evidence) {
        const selection = { paths: new Set(stagedFiles), branch: status.branch, head: status.headSha ?? null };
        const message = commitMessage.trim() ||
          generateCommitMessage(status.files.filter(file => selection.paths.has(file.path)));
        setReview({ selection, draft });
        const prepared = await submitCommit({ kind: "prepare", selection, message, author });
        setReview(previous => {
          if (!previous || previous === "invalidated" || previous.selection !== selection) return previous;
          return prepared && prepared !== "committed" ? { ...previous, evidence: prepared } : null;
        });
        return;
      }
      if (!current || !reviewed?.acknowledged || evidence.expiresAt <= Date.now()) {
        setReview("invalidated");
        return;
      }
      setReview(null);
      if (await submitCommit({ kind: "confirm", prepared: evidence }) === "committed") onClose();
    } finally {
      submitting.current = false;
      setSubmittingFlow(false);
    }
  };

  return (
    <GitCommitDialogView
      controlsDisabled={submittingFlow || !!reviewed || !!pendingReceipt}
      onClose={() => { if (!submittingFlow) onClose(); }}
      branchLabel={status?.branch || "No branch"}
      totalChanges={totalChanges}
      additions={additions}
      deletions={deletions}
      includeUnstaged={includeUnstaged}
      setIncludeUnstaged={setIncludeUnstaged}
      primaryActionLabel={confirmationState === "committed" ? "Done" :
        pendingReceipt ? "Check original receipt" : includeUnstaged ? "Stage for review" :
        evidence ? "Confirm commit" : "Review staged changes"}
      selectionControl={
        <div className="space-y-2 text-sm">
          {pendingReceipt && <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="min-w-0 flex-1">
              {confirmationState === "committed" ? "Commit confirmed." :
                confirmationState === "checking" ? "Stop requested. Checking the original receipt…" :
                confirming ? "Confirming commit. Stop cannot undo a commit already in progress." :
                "Check the original receipt. This cancels an unused confirmation and cannot commit again."}
            </p>
            {confirming && <button type="button" className="rounded border px-3 py-2"
              disabled={confirmationState === "checking"} onClick={stopConfirmation}>
              Stop confirmation
            </button>}
          </div>}
          {!pendingReceipt && !reviewed && (unstagedCount > 0 || includeUnstaged) && (
            <GitCommitSelectionControl
              included={includeUnstaged}
              onChange={include => {
                setReview(null);
                setIncludeUnstaged(include);
              }}
              detail="Stage the listed unstaged edits, then review before committing."
              disabled={!ready || submittingFlow}
            />
          )}
          {statusError && <button type="button" onClick={() => void refetch()}>Retry status</button>}
          {!pendingReceipt && <>
            {review === "invalidated" && <p role="status">Review expired or changed. Review the staged changes again.</p>}
            {mixed && <p>Partially staged files must be fully staged or unstaged before committing.</p>}
            {status && <LiveCommitFiles files={status.files} review={diffReview} />}
            {evidence && current && (
              <section aria-label="Exact staged commit">
                <p>Review the exact author, subject and complete before and after contents. Escapes show hidden characters.</p>
                <pre tabIndex={0} className="my-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 p-3 text-xs">{evidence.text}</pre>
                <label className="my-3 flex items-center gap-2">
                  <input type="checkbox" checked={!!reviewed?.acknowledged} disabled={submittingFlow}
                    onChange={event => {
                      const acknowledged = event.currentTarget.checked;
                      setReview(previous => previous && previous !== "invalidated" && previous.evidence === evidence
                        ? { ...previous, acknowledged } : previous);
                    }} />
                  I reviewed the complete staged changes, author and commit message.
                </label>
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
      {...commitOnly} currentBranch={status?.branch ?? ""} errorMessage={errorMessage}
      handleContinue={handleContinue} canContinue={Boolean(canContinue)}
      submittingFlow={submittingFlow}
    />
  );
}
