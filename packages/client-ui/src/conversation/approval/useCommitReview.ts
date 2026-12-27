import { useEffect, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import { TurnIdSchema } from "@repo/platform-protocol";
import { acknowledgeCommitReview, CommitPageSchema, CommitReviewSchema, REVIEW_PAGE_SIZE,
  type CommitReview } from "@repo/shared-types";

type Reader = Pick<AppServerClient, "getCommitReview">;
type Loaded = { client: Reader; key: string; text: string; acknowledgment?: string };

export async function loadCommitReview(client: Reader, turn: string, review: CommitReview, signal: AbortSignal) {
  const turnId = TurnIdSchema.parse(turn);
  const { nonce, approvalId } = review;
  let text = "";
  let length: number | undefined;
  do {
    signal.throwIfAborted();
    const offset = text.length;
    const page = CommitPageSchema.parse(await client.getCommitReview({ turnId, approvalId, nonce, offset }));
    length ??= page.length;
    if (page.nonce !== nonce || page.turnId !== turnId || page.approvalId !== approvalId ||
        page.offset !== offset || length !== page.length || page.text.length !== Math.min(REVIEW_PAGE_SIZE, length - offset))
      throw new Error("Incomplete commit review");
    text += page.text;
  } while (text.length < length);
  signal.throwIfAborted();
  return { text, acknowledgment: await acknowledgeCommitReview(review, text) };
}

// Never merge transient content into the workflow projection or a saved request.
export function useCommitReview(client: Reader, turn: string | undefined, approval?: {
  approvalId: string; metadata?: Readonly<Record<string, unknown>>;
} | null) {
  const commit = approval?.metadata?.toolName === "git_commit";
  const parsed = CommitReviewSchema.safeParse(commit ? approval?.metadata?.commitReview : null);
  const key = parsed.success && parsed.data.approvalId === approval?.approvalId ? JSON.stringify(parsed.data) : "";
  const [loaded, setLoaded] = useState<Loaded>();
  useEffect(() => {
    setLoaded(undefined);
    if (!key || !turn) return;
    const review = CommitReviewSchema.parse(JSON.parse(key));
    const stop = new AbortController();
    const expire = () => {
      stop.abort();
      setLoaded({ key, client, text: "Review expired. Deny and request a fresh review." });
    };
    if (review.expiresAt <= Date.now()) { expire(); return; }
    const timer = setTimeout(expire, review.expiresAt - Date.now());
    void loadCommitReview(client, turn, review, stop.signal).then(result => {
      if (!stop.signal.aborted) setLoaded({ ...result, key, client });
    }, () => {
      if (!stop.signal.aborted) setLoaded({ key, client, text: "Complete review unavailable. Reopen the active turn or deny and request a new review." });
    });
    return () => { stop.abort(); clearTimeout(timer); };
  }, [client, turn, key]);
  if (!commit) return null;
  if (loaded && loaded.key === key && loaded.client === client) return loaded;
  return { key, client, text: key ? "Loading the complete staged review…" : "Invalid review. Deny and request a new review.", acknowledgment: undefined };
}
