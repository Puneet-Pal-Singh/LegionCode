import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import { WorkerApprovalScopeSchema, type WorkerApprovalReview } from "@repo/platform-protocol";
import { useLayoutEffect, useRef, useState } from "react";

export interface WorkerReviewSource {
  client: AppServerClient;
  projection: LifecycleProjection;
}

export function useWorkerReview(source?: WorkerReviewSource) {
  const client = source?.client;
  const projection = source?.projection;
  const pending = projection?.pendingApproval;
  const marker = pending?.metadata?.workerReview;
  const parsed = WorkerApprovalScopeSchema.safeParse(marker);
  const scope = parsed.data;
  const attempt = projection?.runtimeAttempt ?? projection?.recovery;
  const valid = scope && !projection?.terminal && scope.turnId === projection?.turnId &&
    scope.threadId === attempt?.threadId && scope.runAttemptId === attempt.runAttemptId &&
    scope.approvalId === pending?.approvalId && scope.itemId === pending.itemId;
  const key = valid ? JSON.stringify(scope) : undefined;
  const active = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{
    client: AppServerClient; key: string; review?: WorkerApprovalReview; failed?: boolean;
  }>();
  useLayoutEffect(() => {
    setResult(undefined);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [client, key]);
  const current = result && result.client === client && result.key === key ? result : undefined;
  async function load() {
    if (!client || !scope || !key || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setResult({ client, key });
    try {
      const review = await client.readWorkerApproval(scope, controller.signal);
      if (!controller.signal.aborted) setResult({ client, key, review });
    } catch {
      if (!controller.signal.aborted) setResult({ client, key, failed: true });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  return { privateAction: marker !== undefined, review: current?.review,
    details: current?.review ? <PrivateDetails review={current.review} /> : (
      <div className="mt-2 text-zinc-300">
        {(!key || current?.failed) && <p role="alert">Private details unavailable. You can deny or stop.</p>}
        {key && <button type="button" className="underline" disabled={!!current && !current.failed}
          onClick={() => void load()}>{current?.failed ? "Retry review" : current ? "Loading…" : "Review private action"}</button>}
      </div>
    ) };
}

function PrivateDetails({ review }: { review: WorkerApprovalReview }) {
  const text = JSON.stringify(review.action, null, 2).replace(/[\p{Cf}\u007f-\u009f\u2028\u2029]/gu,
    char => "\\u{" + char.codePointAt(0)?.toString(16) + "}");
  return <div className="mt-2">
    <p>Worker {review.scope.delegationId}</p>
    <p>Turn {review.scope.childTurnId} · Call {review.scope.toolCallId}</p>
    <pre dir="ltr" className="whitespace-pre-wrap break-all rounded-lg bg-black/40 p-3 text-zinc-200">{text}</pre>
  </div>;
}
