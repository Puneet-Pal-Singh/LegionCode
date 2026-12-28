import { useLayoutEffect, useRef, useState } from "react";
import {
  acknowledgeCommitReview, displayCommitReview, HostedCommitPayloadSchema,
  type GitMutationErrorCode, type GitMutationErrorMetadata, type HostedCommitPayload, type HostedCommitResult,
} from "@repo/shared-types";
import { commitGitChanges } from "../services/api/gitOperations.js";
import { isGitMutationError } from "../services/api/appServerClient.js";
import type { ReviewedSelection } from "../components/git/reviewFileMappers";

interface GitCommitErrorState {
  code?: GitMutationErrorCode;
  metadata?: GitMutationErrorMetadata;
}

export interface PreparedCommit {
  selection: ReviewedSelection;
  expiresAt: number;
  text: string;
  confirmation: Extract<HostedCommitPayload, { kind: "confirm" }>;
}

export type CommitAction =
  | { kind: "prepare"; selection: ReviewedSelection; message: string; author: { name: string; email: string } }
  | { kind: "confirm"; prepared: PreparedCommit }
  | { kind: "lookup" };

// Stop must reach the review owner even when the original transport ignores abort.
function confirmOrStop(
  runId: string, sessionId: string, payload: PreparedCommit["confirmation"],
  signal: AbortSignal, rememberSuccess: (id: string) => void,
) {
  const { operationId } = payload;
  async function cancelOrLookup(): Promise<HostedCommitResult> {
    // Neither request inherits the aborted publication signal. Only a confirmed
    // cancellation proves Git did not start. Otherwise recover by operation ID.
    const cancellation = await commitGitChanges({ runId, sessionId, payload: { ...payload, kind: "cancel" } })
      .catch(() => ({ kind: "unknown" as const, operationId }));
    if (cancellation.kind === "conflict") return cancellation;
    return commitGitChanges({ runId, sessionId, payload: { kind: "lookup", operationId } });
  }
  const recovery = new Promise<HostedCommitResult>(resolve => {
    signal.addEventListener("abort", () => {
      cancelOrLookup().then(resolve, () => resolve({ kind: "unknown", operationId }));
    }, { once: true });
  });
  const confirmation = commitGitChanges({ runId, sessionId, payload }, signal).then(result => {
    if (signal.aborted && result.kind === "unknown") return recovery;
    // An inconclusive lookup may finish before a successful confirmation.
    if (result.kind === "committed" && result.operationId === operationId) rememberSuccess(operationId);
    return result;
  }, error => {
    if (signal.aborted) return recovery;
    throw error;
  });
  return Promise.race([confirmation, recovery]);
}

// The provider is keyed by session and run. Only a receipt locator survives
// closing the dialog or reloading the tab during a publication.
export function useGitCommit(runId?: string, sessionId?: string) {
  const key = "legioncode:git-receipt:" + JSON.stringify([sessionId, runId]);
  const [pendingReceipt, setPendingReceipt] = useState(() => {
    try { return window.sessionStorage.getItem(key); } catch { return null; }
  });
  const busy = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [confirmation, setConfirmation] = useState<AbortController | "checking" | null>(null);
  const [verified, setVerified] = useState<string | null>(null);
  const receiptConfirmed = !!pendingReceipt && pendingReceipt === verified;
  const [error, setError] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<GitCommitErrorState | null>(null);

  async function commit(action: CommitAction): Promise<PreparedCommit | "committed" | null> {
    if (busy.current || !runId || !sessionId) return null;
    busy.current = true;
    setError(null);
    setErrorState(null);
    let dispatched = false;
    try {
      const pending = window.sessionStorage.getItem(key);
      if (pending !== pendingReceipt || (action.kind === "lookup") !== !!pending) {
        setPendingReceipt(pending);
        throw new Error("Receipt state changed");
      }
      if (action.kind === "prepare") {
        const { selection, message, author } = action;
        const intent = { files: [...selection.paths], message };
        const payload = HostedCommitPayloadSchema.parse({ kind: "prepare", intent, author });
        const result = await commitGitChanges({ runId, sessionId, payload });
        if (result.kind !== "prepared") throw new Error("Missing evidence");
        const { operationId, detail } = result;
        const { review } = detail;
        const paths = new Set(selection.paths);
        if (detail.message !== message || detail.ref !== "refs/heads/" + selection.branch ||
            detail.head !== (selection.head ?? "unborn") ||
            detail.author.name !== author.name || detail.author.email !== author.email ||
            detail.files.length !== paths.size || detail.files.some(file => !paths.delete(file.path)) ||
            review.expiresAt <= Date.now()) throw new Error("Review changed");
        const text = displayCommitReview(detail);
        const acknowledgment = await acknowledgeCommitReview(review, text);
        return { selection, text, expiresAt: review.expiresAt,
          confirmation: { kind: "confirm", operationId, intent, acknowledgment } };
      }

      let result: HostedCommitResult;
      if (action.kind === "confirm") {
        if (action.prepared.expiresAt <= Date.now()) throw new Error("Expired review");
        const payload = action.prepared.confirmation;
        const controller = new AbortController();
        window.sessionStorage.setItem(key, payload.operationId);
        setPendingReceipt(payload.operationId);
        setConfirmation(controller);
        dispatched = true;
        result = await confirmOrStop(runId, sessionId, payload, controller.signal, setVerified);
      } else {
        if (receiptConfirmed) {
          window.sessionStorage.removeItem(key);
          setPendingReceipt(null);
          return "committed";
        }
        const payload = HostedCommitPayloadSchema.parse({ kind: "lookup", operationId: pending });
        dispatched = true;
        result = await commitGitChanges({ runId, sessionId, payload });
      }
      // A replacement provider may already be recovering this operation.
      if (!mounted.current) return null;
      if (result.kind !== "committed" && result.kind !== "conflict") throw new Error("Unconfirmed");
      if (window.sessionStorage.getItem(key) !== result.operationId) throw new Error("Receipt state changed");
      window.sessionStorage.removeItem(key);
      setPendingReceipt(null);
      if (result.kind === "committed") return "committed";
      setError("No commit was made. Review the current staged changes again.");
    } catch (err) {
      if (!mounted.current) return null;
      // Only a first delivery rejected before dispatch to Secure is definitive.
      // A failed lookup says nothing about the earlier publication.
      if (action.kind === "confirm" && dispatched && isGitMutationError(err) &&
          (err.code === "GIT_SELECTION_TOO_LARGE" || err.code === "COMMIT_REVIEW_UNAVAILABLE") &&
          window.sessionStorage.getItem(key) === action.prepared.confirmation.operationId) {
        window.sessionStorage.removeItem(key);
        setPendingReceipt(null);
        setError(err.message);
      } else if (dispatched) {
        setError("Commit outcome unknown. Check the original receipt before continuing.");
      } else if (isGitMutationError(err)) {
        setErrorState({ code: err.code, metadata: err.metadata });
        setError(err.message);
      } else {
        setError("Review unavailable. Check tab storage, the one-line subject and the current staged text files.");
      }
    } finally {
      setConfirmation(null);
      busy.current = false;
    }
    return null;
  }

  function stopConfirmation() {
    if (!confirmation || confirmation === "checking" || confirmation.signal.aborted) return;
    setConfirmation("checking");
    confirmation.abort();
  }

  const confirmationState: "checking" | "confirming" | "committed" | null = confirmation === "checking" ? "checking" :
    confirmation ? "confirming" : receiptConfirmed ? "committed" : null;
  return {
    commit, pendingReceipt, error: receiptConfirmed ? null : error, errorState,
    confirmationState, stopConfirmation,
  };
}
