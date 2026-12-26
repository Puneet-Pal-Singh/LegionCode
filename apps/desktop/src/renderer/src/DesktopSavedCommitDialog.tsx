import {
  ChangeItem,
  readDevicePreferences,
  pullRequestDefaults,
  useDevicePreferences,
  PickerModal,
  useModalFocus,
  GitCommitDialogView,
  GitCommitSelectionControl,
  type CommitNextStep,
} from "@legioncode/client-ui";
import { AppServerClientError, type AppServerClient } from "@legioncode/sdk";
import {
  CommitTurnArtifactRequestSchema,
  CommitTurnArtifactResponseSchema,
  type CommitTurnArtifactResponse,
  type ReadTurnArtifactCommitResponse,
  type TurnDiffPayload,
} from "@repo/platform-protocol";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DesktopLocalPublicationPreflightRejection } from "../../shared/local-publication";
import type {
  DesktopSavedReviewScope,
  DesktopSavedReviewTurn,
} from "./useDesktopSavedReviewSelection";

export interface DesktopSavedCommitDialogProps {
  isOpen: boolean;
  onClose: () => void;
  client: Pick<AppServerClient, "commitTurnArtifact"> & Partial<Pick<AppServerClient, "readTurnArtifactCommit">>;
  selection: DesktopSavedReviewTurn | null;
  diff: TurnDiffPayload | null;
  scope: Pick<
    DesktopSavedReviewScope,
    "workspaceId" | "threadId" | "grantedAt" | "readiness"
  > | null;
  availability: { available: true } | { available: false; reason: string };
  onCommitted?: (receipt: CommitTurnArtifactResponse) => void;
  publication?: DesktopSavedPublication;
  publicationScope?: string | null;
}

export type DesktopSavedPublicationResult =
  | { status: "published"; number: number; url: string; commitSha: string }
  | { status: "cancelled" }
  | DesktopLocalPublicationPreflightRejection
  | { status: "unavailable" }
  | { status: "collision" }
  | { status: "pushed"; operationId: string }
  | { status: "indeterminate"; operationId: string };

type PublicationInput = {
  repository: string;
  baseBranch: string;
  title: string;
  body: string;
};

export interface DesktopSavedPublication {
  readRecorded(receipt: CommitTurnArtifactResponse): Promise<DesktopSavedPublicationResult | null>;
  publish(receipt: CommitTurnArtifactResponse, input: PublicationInput): Promise<DesktopSavedPublicationResult>;
  reconcile(operationId: string): Promise<DesktopSavedPublicationResult>;
}

type ReconcileTarget = Extract<DesktopSavedPublicationResult, { status: "pushed" | "indeterminate" }>;
type PublicationEvidence = DesktopSavedPublicationResult
  | { status: "publishing" }
  | { status: "reconciling" }
  | { status: "unconfirmed" };

type ConfirmedAttemptEvidence = {
  status: "confirmed";
  receipt: CommitTurnArtifactResponse;
  commitSummary: string;
  formKey: number;
  publication?: { scope: string; value: PublicationEvidence };
};

type AttemptEvidence =
  | { status: "unconfirmed" }
  | ConfirmedAttemptEvidence;

function sameCommit(a: CommitTurnArtifactResponse, b: CommitTurnArtifactResponse): boolean {
  return a.turnId === b.turnId && a.artifactId === b.artifactId &&
    a.commitSha === b.commitSha && a.branchName === b.branchName;
}

function savedCommitRejection(error: unknown): string | null {
  if (!(error instanceof AppServerClientError) || error.code !== "server_error" ||
      error.method !== "git/commitTurnArtifact" || !error.serverError ||
      !("operationCode" in error.serverError)) return null;
  const { code, statusCode, operationCode } = error.serverError;
  if (code === "invalid_request" && statusCode === 400) {
    if (operationCode === "artifact_selection_invalid") return "Choose files from the saved turn changes.";
    if (operationCode === "commit_identity_required") return "Enter a valid commit author and email.";
  }
  if (code === "conflict" && statusCode === 409) {
    if (operationCode === "artifact_unavailable") return "The saved changes are unavailable. Reopen the turn review.";
    if (operationCode === "workspace_unavailable") return "The workspace cannot accept this commit. Check workspace access and wait for active work to finish.";
    if (operationCode === "artifact_conflict" || operationCode === "git_artifact_conflict")
      return "The saved changes conflict with the current repository. Review the workspace before committing.";
  }
  if (code === "server_unavailable" && statusCode === 503) {
    if (operationCode === "identity_mismatch") return "The saved changes could not be verified. Reopen the turn review.";
    if (operationCode === "git_commit_preparation_timeout")
      return "Preparing the saved changes took too long. You can try committing again.";
  }
  return null;
}

/** Mutation over the selected immutable evidence supplied by the one review owner.
 * Keep this adapter mounted while closed so an uncertain command cannot be retried
 * merely by reopening the same target. The server derives all artifact/Git scope.
 */
export function DesktopSavedCommitDialog(props: DesktopSavedCommitDialogProps) {
  // Delivery bookkeeping only, retained across temporary read loading/null.
  const attempts = useRef(
    new Map<
      DesktopSavedCommitDialogProps["client"],
      Map<string, AttemptEvidence>
    >(),
  );
  const formSequence = useRef(0);
  const [, refreshEvidence] = useState(0);
  const currentPublicationScope = useRef(props.publicationScope);
  useLayoutEffect(() => { currentPublicationScope.current = props.publicationScope; }, [props.publicationScope]);
  const { scope, selection, diff } = props;
  if (
    !scope ||
    scope.readiness !== "ready" ||
    !selection ||
    !diff ||
    selection.workspaceId !== scope.workspaceId ||
    selection.threadId !== scope.threadId ||
    diff.turnId !== selection.turnId ||
    diff.startSnapshot.turnId !== selection.turnId ||
    diff.terminalSnapshot.turnId !== selection.turnId
  )
    return null;
  const identity = JSON.stringify([
    scope.workspaceId,
    scope.threadId,
    scope.grantedAt,
    selection.turnId,
    diff.startSnapshot.snapshotKey,
    diff.startSnapshot.treeId,
    diff.startSnapshot.headSha,
    diff.terminalSnapshot.snapshotKey,
    diff.terminalSnapshot.treeId,
    diff.terminalSnapshot.headSha,
  ]);
  let byTarget = attempts.current.get(props.client);
  if (!byTarget) {
    byTarget = new Map();
    attempts.current.set(props.client, byTarget);
  }
  const records = byTarget;
  return (
    <SelectedSavedCommit
      key={identity}
      {...props}
      selection={selection}
      diff={diff}
      identity={identity}
      evidence={records.get(identity)}
      markUnconfirmed={() => {
        const record: AttemptEvidence = { status: "unconfirmed" };
        records.set(identity, record);
        refreshEvidence((value) => value + 1);
        return record;
      }}
      confirm={(record, receipt, commitSummary) => {
        if (records.get(identity) !== record) return;
        records.set(identity, { status: "confirmed", receipt, commitSummary, formKey: ++formSequence.current });
        refreshEvidence((value) => value + 1);
      }}
      recover={(receipt) => {
        const original = records.get(identity);
        if (original?.status === "confirmed") {
          if (!sameCommit(original.receipt, receipt)) return false;
          if (original.receipt.cleanupStatus === receipt.cleanupStatus) return true;
          records.set(identity, { ...original, receipt });
        } else {
          records.set(identity, {
            status: "confirmed", receipt, commitSummary: "", formKey: ++formSequence.current,
          });
        }
        refreshEvidence((value) => value + 1);
        return true;
      }}
      recordPublication={(receipt, previous, next) => {
        const publicationScope = props.publicationScope;
        if (!publicationScope || currentPublicationScope.current !== publicationScope) return false;
        const record = records.get(identity);
        if (record?.status !== "confirmed" || record.receipt !== receipt) return false;
        const existing = record.publication?.scope === publicationScope ? record.publication.value : undefined;
        if (existing !== previous) return false;
        records.set(identity, { ...record, publication: { scope: publicationScope, value: next } });
        refreshEvidence((value) => value + 1);
        return true;
      }}
      recordRejection={(record) => {
        if (records.get(identity) !== record) return;
        records.delete(identity);
        refreshEvidence((value) => value + 1);
      }}
    />
  );
}

function SelectedSavedCommit({
  isOpen,
  onClose,
  client,
  scope,
  selection,
  diff,
  availability,
  onCommitted,
  publication,
  publicationScope,
  identity,
  evidence,
  markUnconfirmed,
  confirm,
  recover,
  recordPublication,
  recordRejection,
}: DesktopSavedCommitDialogProps & {
  selection: DesktopSavedReviewTurn;
  diff: TurnDiffPayload;
  identity: string;
  evidence: AttemptEvidence | undefined;
  markUnconfirmed: () => AttemptEvidence;
  confirm: (
    record: AttemptEvidence,
    receipt: CommitTurnArtifactResponse,
    commitSummary: string,
  ) => void;
  recover: (receipt: CommitTurnArtifactResponse) => boolean;
  recordPublication: (
    receipt: CommitTurnArtifactResponse,
    previous: PublicationEvidence | undefined,
    next: PublicationEvidence,
  ) => boolean;
  recordRejection: (record: AttemptEvidence) => void;
}) {
  // The dialog can stay mounted while a turn is selected. Respect changed
  // defaults until the user starts a selection for this particular turn.
  const { commitAllChanges } = useDevicePreferences();
  const [includeOverride, setIncludeOverride] = useState<boolean>();
  const includeAll = includeOverride ?? commitAllChanges;
  const [selectedPaths, setPaths] = useState<Set<string>>();
  const paths = useMemo(() => selectedPaths ??
    new Set(commitAllChanges ? diff.files.map(file => file.path) : []), [selectedPaths, commitAllChanges, diff.files]);
  function setIncludeAll(value: boolean | ((previous: boolean) => boolean)) {
    setIncludeOverride(previous => typeof value === "function" ? value(previous ?? commitAllChanges) : value);
    setPaths(previous => previous ?? paths);
  }
  const [message, setMessage] = useState("");
  const [authorName, setAuthorName] = useState("");
  const [authorEmail, setAuthorEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [readRevision, checkReceipt] = useState(0);
  const [receiptRead, setReceiptRead] = useState<{
    client: typeof client;
    revision: number;
    value: ReadTurnArtifactCommitResponse | "error";
  } | null>(null);
  const outcome = receiptRead?.client === client && receiptRead.revision === readRevision
    ? receiptRead.value : null;
  const uncertain = evidence?.status === "unconfirmed" || (outcome !== "error" && outcome?.status === "unconfirmed");
  const confirmedReceipt =
    evidence?.status === "confirmed" ? evidence.receipt : null;
  const [error, setError] = useState<string | null>(null);
  const [nextStep, setNextStep] = useState<CommitNextStep>("commit");
  const command = useRef(false);
  const mounted = useRef(false);
  const restoreReceipt = useRef(recover);
  const active = useRef({
    client,
    identity,
    publication,
    available: availability.available,
    isOpen,
  });
  useLayoutEffect(() => {
    active.current = {
      client,
      identity,
      publication,
      available: availability.available,
      isOpen,
    };
  }, [client, identity, publication, availability.available, isOpen]);
  useLayoutEffect(() => { restoreReceipt.current = recover; }, [recover]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const grantedAt = scope?.grantedAt;
  useLayoutEffect(() => {
    setReceiptRead(null);
    if (!isOpen || !availability.available || !grantedAt) return;
    if (!client.readTurnArtifactCommit) {
      setReceiptRead({ client, revision: readRevision, value: "error" });
      return;
    }
    let current = true;
    void client.readTurnArtifactCommit({ turnId: selection.turnId, grantedAt }).then((result) => {
      if (!current) return;
      if (result.status === "recorded" && (result.receipt.turnId !== selection.turnId ||
          !restoreReceipt.current(result.receipt))) {
        setReceiptRead({ client, revision: readRevision, value: "error" });
        return;
      }
      setReceiptRead({ client, revision: readRevision, value: result });
    }).catch(() => {
      if (current) setReceiptRead({ client, revision: readRevision, value: "error" });
    });
    return () => { current = false; };
  }, [availability.available, client, grantedAt, isOpen, readRevision, selection.turnId]);
  const canStartCommit = outcome !== "error" && outcome?.status === "unrecorded" && !evidence;
  const canPublish = outcome !== "error" && outcome?.status === "recorded" && outcome.canPublish &&
    confirmedReceipt !== null && sameCommit(confirmedReceipt, outcome.receipt);
  const originalClosed = outcome !== "error" && outcome?.status === "recorded" &&
    outcome.receipt.cleanupStatus === "closed";
  let receiptNotice: string | null = null;
  if (!availability.available) receiptNotice = availability.reason;
  else if (!busy && outcome === null) receiptNotice = "Checking saved commit status…";
  else if (outcome === "error") receiptNotice = "The saved commit status could not be checked.";
  else if (confirmedReceipt && originalClosed && !canPublish)
    receiptNotice = "This commit has no verified parent for publication.";
  else if (confirmedReceipt && !canPublish)
    receiptNotice = "The commit is known. Its saved publication evidence is not available yet.";
  else if (uncertain && !busy)
    receiptNotice = "The earlier commit outcome is unconfirmed. Check its saved status.";
  const request = CommitTurnArtifactRequestSchema.safeParse({
    turnId: selection.turnId,
    includeCleanupStatus: true,
    selection: includeAll
      ? { kind: "all" }
      : { kind: "paths", paths: [...paths] },
    message,
    author: { name: authorName, email: authorEmail },
  });
  const locked = busy || uncertain || confirmedReceipt !== null;
  const publicationPlanned = Boolean(publication && !confirmedReceipt);
  const stepOptions = useMemo(() => {
    const commitOption = {
      id: "commit" as const,
      label: "Commit",
      detail: publicationPlanned
        ? "You can publish after the commit and workspace cleanup are confirmed"
        : "Selected saved changes only",
      enabled: true,
    };
    if (publicationPlanned) return [commitOption];
    return [
      commitOption,
      {
        id: "commit-and-push" as const,
        label: "Commit and push",
        detail: "Push is unavailable in this Desktop environment",
        enabled: false,
      },
      {
        id: "commit-and-pr" as const,
        label: "Commit and create PR",
        detail:
          "Pull request creation is unavailable in this Desktop environment",
        enabled: false,
      },
    ];
  }, [publicationPlanned]);
  const counts = (field: "additions" | "deletions") =>
    diff.files.some((file) => file[field] === null)
      ? null
      : diff.files.reduce((sum, file) => sum + (file[field] ?? 0), 0);

  const commit = async () => {
    if (confirmedReceipt) {
      onClose();
      return;
    }
    if (
      !request.success ||
      !isOpen ||
      !availability.available ||
      command.current ||
      !canStartCommit ||
      nextStep !== "commit"
    )
      return;
    const captured = active.current;
    if (
      captured.client !== client ||
      captured.identity !== identity ||
      !captured.available ||
      !captured.isOpen
    )
      return;
    command.current = true;
    setBusy(true);
    const delivery = markUnconfirmed();
    setError(null);
    let receipt: CommitTurnArtifactResponse;
    try {
      receipt = CommitTurnArtifactResponseSchema.parse(
        await client.commitTurnArtifact(request.data),
      );
      if (receipt.turnId !== selection.turnId)
        throw new Error("Commit receipt belongs to another turn");
      confirm(delivery, receipt, request.data.message);
    } catch (failure) {
      const rejection = savedCommitRejection(failure);
      if (rejection) recordRejection(delivery);
      if (mounted.current)
        setError(
          rejection ?? "The commit outcome could not be confirmed. Automatic retry is disabled. Inspect the repository before another commit.",
        );
      return;
    } finally {
      if (mounted.current) {
        setBusy(false);
        checkReceipt((revision) => revision + 1);
      }
      command.current = false;
    }
    if (
      mounted.current &&
      active.current.client === captured.client &&
      active.current.identity === captured.identity &&
      active.current.available
    ) onCommitted?.(receipt);
  };
  if (!isOpen) return null;

  if (publication && publicationScope && evidence?.status === "confirmed" && canPublish) {
    const previous = evidence.publication?.scope === publicationScope ? evidence.publication.value : undefined;
    return (
      <PickerModal layer="dialog" backdrop={false}>
        <SavedCommitFocusFrame onClose={onClose} label="Publish saved commit">
          <SavedPublicationDialog
            key={`${evidence.formKey}:${publicationScope}`}
            evidence={evidence}
            previous={previous}
            publication={publication}
            availability={availability}
            onClose={onClose}
            isCurrent={() => {
              const current = active.current;
              return mounted.current && current.client === client && current.identity === identity &&
                current.publication === publication && current.isOpen && current.available;
            }}
            updateEvidence={(previous, next) => recordPublication(evidence.receipt, previous, next)}
          />
        </SavedCommitFocusFrame>
      </PickerModal>
    );
  }

  return (
    <PickerModal layer="dialog" backdrop={false}>
      <SavedCommitFocusFrame onClose={onClose}>
        <GitCommitDialogView
          onClose={onClose}
          controlsDisabled={locked}
          branchLabel="Resolved by the saved-change commit"
          totalChanges={diff.files.length}
          additions={counts("additions")}
          deletions={counts("deletions")}
          includeUnstaged={includeAll}
          setIncludeUnstaged={setIncludeAll}
          selectionControl={
            <div className="space-y-3">
              <GitCommitSelectionControl
                included={includeAll}
                onChange={setIncludeAll}
                disabled={locked}
                label="Include all saved changes"
                detail="Commit immutable changes from this selected settled turn"
              />
              {!includeAll ? (
                <div
                  role="group"
                  aria-label="Saved paths to commit"
                  className="ui-surface-section max-h-60 overflow-y-auto"
                >
                  {diff.files.map((file) => (
                    <ChangeItem
                      key={file.path}
                      file={file}
                      depth={0}
                      isSelected={paths.has(file.path)}
                      pressed={paths.has(file.path)}
                      disabled={locked}
                      showFullPath
                      onSelect={() => {
                        if (!locked) {
                          setIncludeOverride(false);
                          setPaths((previous) => {
                            const next = new Set(previous ?? paths);
                            if (next.has(file.path)) next.delete(file.path);
                            else next.add(file.path);
                            return next;
                          });
                        }
                      }}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          }
          resolvedCommitIdentity={null}
          authorFormVisible
          requiresAuthorInput
          setUseCustomAuthor={() => {}}
          authorName={authorName}
          authorEmail={authorEmail}
          setAuthorName={setAuthorName}
          setAuthorEmail={setAuthorEmail}
          commitMessage={message}
          setCommitMessage={setMessage}
          messagePlaceholder="Describe these saved changes"
          stepOptions={stepOptions}
          nextStep={nextStep}
          setNextStep={setNextStep}
          requiresBranchInput={false}
          currentBranch=""
          defaultBranch=""
          branchName=""
          setBranchName={() => {}}
          requiresPullRequestInput={false}
          repo={false}
          pullRequestTitle=""
          setPullRequestTitle={() => {}}
          pullRequestBody=""
          setPullRequestBody={() => {}}
          flowSuccess={
            confirmedReceipt
              ? { kind: "commit", branch: confirmedReceipt.branchName }
              : null
          }
          errorMessage={error ?? receiptNotice}
          handleContinue={commit}
          canContinue={
            Boolean(confirmedReceipt) ||
            (availability.available &&
              request.success &&
              canStartCommit &&
              !locked &&
              diff.files.length > 0 && (includeAll || paths.size > 0))
          }
          submittingFlow={busy}
        />
        {confirmedReceipt || (availability.available && (uncertain || outcome === "error")) ? (
          <div className="flex flex-wrap items-center gap-3 px-6 pb-4 text-sm text-zinc-300">
            {confirmedReceipt ? <code className="break-all">{confirmedReceipt.commitSha}</code> : null}
            {!originalClosed && availability.available ? (
              <button type="button" className="underline underline-offset-2" disabled={busy || outcome === null}
                onClick={() => { setError(null); checkReceipt((revision) => revision + 1); }}>
                Check saved commit
              </button>
            ) : null}
          </div>
        ) : null}
      </SavedCommitFocusFrame>
    </PickerModal>
  );
}

function SavedPublicationDialog({ evidence, previous, publication, availability, onClose, isCurrent, updateEvidence }: {
  evidence: ConfirmedAttemptEvidence;
  previous: PublicationEvidence | undefined;
  publication: DesktopSavedPublication;
  availability: DesktopSavedCommitDialogProps["availability"];
  onClose: () => void;
  isCurrent: () => boolean;
  updateEvidence: (previous: PublicationEvidence | undefined, next: PublicationEvidence) => boolean;
}) {
  const { receipt } = evidence;
  const [repository, setRepository] = useState("");
  const [defaults] = useState(() => {
    const settings = readDevicePreferences();
    return { base: settings.pullRequestBase, ...pullRequestDefaults(settings, evidence.commitSummary, "desktop") };
  });
  const [baseBranch, setBaseBranch] = useState<string>(defaults.base);
  const [title, setTitle] = useState(defaults.title);
  const [body, setBody] = useState(defaults.body);
  const [lookupFinished, setLookupFinished] = useState(false);
  const publicationActions = useRef({ isCurrent, updateEvidence });
  useLayoutEffect(() => { publicationActions.current = { isCurrent, updateEvidence }; }, [isCurrent, updateEvidence]);
  useEffect(() => {
    if (previous) return;
    let current = true;
    void publication.readRecorded(receipt).then((result) => {
      if (!current || !publicationActions.current.isCurrent() || !result ||
          result.status === "unavailable" || result.status === "cancelled" ||
          result.status === "preflight-rejected") return;
      const evidence = result.status === "published" && result.commitSha !== receipt.commitSha
        ? { status: "unconfirmed" } as const : result;
      publicationActions.current.updateEvidence(undefined, evidence);
    }).catch(() => undefined).finally(() => {
      if (current) setLookupFinished(true);
    });
    return () => { current = false; };
  }, [previous, publication, receipt]);
  const checkingReceipt = !previous && !lookupFinished;
  const canEdit = !checkingReceipt &&
    (!previous || previous.status === "cancelled" || previous.status === "preflight-rejected");
  const reconcileTarget = previous?.status === "pushed" || previous?.status === "indeterminate"
    ? previous : null;
  const input = {
    repository: repository.trim(), baseBranch: baseBranch.trim(), title: title.trim(), body: body.trim(),
  };
  const canPublish = canEdit && /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/u.test(input.repository) &&
    Boolean(input.baseBranch && input.title);
  const busy = checkingReceipt || previous?.status === "publishing" || previous?.status === "reconciling";

  const publish = async () => {
    if (!canPublish || !isCurrent()) return;
    const pending: PublicationEvidence = { status: "publishing" };
    if (!updateEvidence(previous, pending)) return;
    try {
      const result = await publication.publish(receipt, input);
      updateEvidence(pending, result.status === "published" && result.commitSha !== receipt.commitSha
        ? { status: "unconfirmed" } : result);
    } catch {
      updateEvidence(pending, { status: "unconfirmed" });
    }
  };

  const actionLabel = reconcileTarget ? "Check GitHub status" : "Publish draft pull request";
  const pendingLabel = previous?.status === "publishing" ? "Publishing…" : "Checking…";

  const reconcile = async (target: ReconcileTarget) => {
    if (!isCurrent()) return;
    const pending: PublicationEvidence = { status: "reconciling" };
    if (!updateEvidence(target, pending)) return;
    try {
      const result = await publication.reconcile(target.operationId);
      const stillReconcilable = (result.status === "pushed" || result.status === "indeterminate") &&
        result.operationId === target.operationId;
      // A failed read cannot make the original write safe to repeat.
      const matchesReviewedCommit = result.status === "published" && result.commitSha === receipt.commitSha;
      const next = matchesReviewedCommit || result.status === "collision" ||
        (stillReconcilable && (target.status === "indeterminate" || result.status === "pushed"))
        ? result : target;
      updateEvidence(pending, next);
    } catch {
      updateEvidence(pending, target);
    }
  };

  return (
    <div className="ui-overlay absolute inset-0 z-30 flex items-center justify-center px-4 py-4 sm:px-6 sm:py-6">
      <form
        className="ui-surface-modal flex max-h-full w-full max-w-xl flex-col overflow-hidden"
        onSubmit={(event) => {
          event.preventDefault();
          if (reconcileTarget) void reconcile(reconcileTarget);
          else void publish();
        }}
      >
        <div className="space-y-1 px-6 py-5">
          <h2 className="text-2xl font-semibold text-white">Publish saved commit</h2>
          <p className="text-sm text-zinc-400">Commit <code>{receipt.commitSha.slice(0, 12)}</code></p>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto border-t border-zinc-800 px-6 py-5">
          {canEdit ? (
            <>
              <label className="block space-y-2 text-sm text-zinc-300">
                <span>GitHub repository</span>
                <input required value={repository} onChange={(event) => setRepository(event.target.value)}
                  maxLength={256} placeholder="owner/name" className="ui-input w-full px-4 py-2.5" />
              </label>
              <label className="block space-y-2 text-sm text-zinc-300">
                <span>Base branch</span>
                <input required value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)}
                  maxLength={240} className="ui-input w-full px-4 py-2.5" />
              </label>
              <label className="block space-y-2 text-sm text-zinc-300">
                <span>Pull request title</span>
                <input required value={title} onChange={(event) => setTitle(event.target.value)}
                  maxLength={240} className="ui-input w-full px-4 py-2.5" />
              </label>
              <label className="block space-y-2 text-sm text-zinc-300">
                <span>Description (optional)</span>
                <textarea value={body} onChange={(event) => setBody(event.target.value)}
                  maxLength={10_000} className="ui-input min-h-24 w-full px-4 py-2.5" />
              </label>
            </>
          ) : null}
          {previous ? <SavedPublicationStatus evidence={previous} /> : null}
          {!availability.available ? <p role="status" className="text-sm text-zinc-400">{availability.reason}</p> : null}
          <div className="flex flex-wrap items-center justify-end gap-4">
            <button type="button" onClick={onClose} className="rounded-full border border-zinc-700 px-5 py-2.5 text-sm text-zinc-200 hover:border-zinc-500">
              Close
            </button>
            {canEdit || reconcileTarget || busy ? (
              <button
                type="submit"
                disabled={!availability.available || (!canPublish && !reconcileTarget)}
                className="rounded-full bg-white px-5 py-2.5 text-sm font-medium text-black hover:bg-zinc-200 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
              >
                {busy ? pendingLabel : actionLabel}
              </button>
            ) : null}
          </div>
        </div>
      </form>
    </div>
  );
}

function SavedPublicationStatus({ evidence }: { evidence: PublicationEvidence }) {
  if (evidence.status === "published") {
    return (
      <div role="status" className="ui-surface-section space-y-2 px-4 py-3 text-sm text-zinc-200">
        <p>Draft pull request #{evidence.number} created.</p>
        <input readOnly aria-label="Pull request URL" value={evidence.url} className="ui-input w-full px-3 py-2" />
        <code className="block break-all">{evidence.commitSha}</code>
      </div>
    );
  }
  if (evidence.status === "preflight-rejected") {
    const messages = {
      "repository-unavailable": "Verify the GitHub repository and your push access, then try again.",
      "base-unavailable": "Verify the base branch in that repository, then try again.",
      "base-mismatch": "Choose a base branch whose latest commit is the parent of your saved commit.",
    };
    return <p role="status" className="text-sm text-zinc-300">{messages[evidence.reason]}</p>;
  }
  const messages = {
    publishing: "Publishing the reviewed commit to GitHub…",
    reconciling: "Checking the original publication on GitHub…",
    cancelled: "Publication cancelled.",
    unavailable: "GitHub publication is unavailable for this commit.",
    collision: "The GitHub destination conflicts with this publication.",
    pushed: "The commit was pushed. Draft pull request creation is unconfirmed.",
    indeterminate: "Publication outcome is unconfirmed. Check the original operation on GitHub.",
    unconfirmed: "The publication outcome could not be confirmed. Check GitHub for the reviewed commit and pull request.",
  };
  return <p role="status" className="text-sm text-zinc-300">{messages[evidence.status]}</p>;
}

/** Focus lives below the portal owner so background inertness clears before restore. */
function SavedCommitFocusFrame({ onClose, children, label = "Commit saved changes" }: {
  onClose: () => void;
  children: ReactNode;
  label?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus({ isOpen: true, modalRef: dialogRef, onClose });
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={label}
      tabIndex={-1} className="contents">
      {children}
    </div>
  );
}
