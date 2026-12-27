import { useRef, useState } from "react";
import {
  acknowledgeCommitReview, displayCommitReview, HostedCommitPayloadSchema,
  type GitMutationErrorCode, type GitMutationErrorMetadata, type HostedCommitPayload,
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
  | { kind: "prepare"; selection: ReviewedSelection; message: string; author?: { name: string; email: string } }
  | { kind: "confirm"; prepared: PreparedCommit }
  | { kind: "lookup" };

// The provider is keyed by session and run. Only a receipt locator survives
// closing the dialog or reloading the tab during a publication.
export function useGitCommit(runId?: string, sessionId?: string) {
  const key = "legioncode:git-receipt:" + JSON.stringify([sessionId, runId]);
  const [pendingReceipt, setPendingReceipt] = useState(() => {
    try { return window.sessionStorage.getItem(key); } catch { return null; }
  });
  const busy = useRef(false);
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
            (author && (detail.author.name !== author.name || detail.author.email !== author.email)) ||
            detail.files.length !== paths.size || detail.files.some(file => !paths.delete(file.path)) ||
            review.expiresAt <= Date.now()) throw new Error("Review changed");
        const text = displayCommitReview(detail);
        const acknowledgment = await acknowledgeCommitReview(review, text);
        return { selection, text, expiresAt: review.expiresAt,
          confirmation: { kind: "confirm", operationId, intent, acknowledgment } };
      }

      const payload = action.kind === "lookup"
        ? HostedCommitPayloadSchema.parse({ kind: "lookup", operationId: pending })
        : action.prepared.confirmation;
      if (action.kind === "confirm") {
        if (action.prepared.expiresAt <= Date.now()) throw new Error("Expired review");
        window.sessionStorage.setItem(key, action.prepared.confirmation.operationId);
        setPendingReceipt(action.prepared.confirmation.operationId);
      }
      dispatched = true;
      const result = await commitGitChanges({ runId, sessionId, payload });
      if (result.kind !== "committed" && result.kind !== "conflict") throw new Error("Unconfirmed");
      window.sessionStorage.removeItem(key);
      setPendingReceipt(null);
      if (result.kind === "committed") return "committed";
      setError("No commit was made. Review the current staged changes again.");
    } catch (err) {
      // Only a first delivery rejected before dispatch to Secure is definitive.
      // A failed lookup says nothing about the earlier publication.
      if (action.kind === "confirm" && dispatched && isGitMutationError(err) &&
          (err.code === "GIT_SELECTION_TOO_LARGE" || err.code === "COMMIT_REVIEW_UNAVAILABLE")) {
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
      busy.current = false;
    }
    return null;
  }

  return { commit, pendingReceipt, error, errorState };
}
