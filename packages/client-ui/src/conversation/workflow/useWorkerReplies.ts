import { useEffect, useMemo, useState } from "react";
import { DelegationIdSchema, RunAttemptIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

// Only the open detail panel owns private text. Never enrich workflow projections.
export function useWorkerReplies(agent: Subagent) {
  const reader = useSubagentWorkspace()?.reader;
  const { turnId, attemptId, delegationId, report } = agent;
  const { completedTasks, childTurnId, status, attemptEnded, provider, replies } = report;
  const ids = completedTasks?.map(task => task.childTurnId) ?? [];
  if (status === "completed" && childTurnId && !replies.some(reply => reply.childTurnId === childTurnId)) {
    ids.push(childTurnId);
  }
  const generations = JSON.stringify(ids.slice(-16));
  const [revision, refresh] = useState(0);
  // Reconcile the last read at parent settlement
  // even if that first read is still in flight. Replay object churn is irrelevant.
  const query = useMemo(() => {
    if (!reader || provider !== "native" || !turnId || !attemptId || !delegationId || generations === "[]") return;
    return { reader, turnId, attemptId, delegationId, generations, attemptEnded, revision };
  }, [reader, provider, turnId, attemptId, delegationId, generations, attemptEnded, revision]);
  const [result, setResult] = useState<{ query: typeof query; texts?: Map<string, string>; issue?: string }>();
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load(target: NonNullable<typeof query>) {
      const childTurnIds = z.array(z.string()).parse(JSON.parse(target.generations));
      const response = await target.reader.readWorkerReplies({
        turnId: TurnIdSchema.parse(target.turnId),
        runAttemptId: RunAttemptIdSchema.parse(target.attemptId),
        delegationId: DelegationIdSchema.parse(target.delegationId),
        childTurnIds,
      }, signal);
      const texts = new Map(response.replies.map(r => [r.childTurnId, r.text]));
      if (!signal.aborted) setResult({ query, texts,
        issue: texts.size < childTurnIds.length ? "A worker reply is unavailable." : undefined });
    }
    void load(query).catch(() => {
      if (!signal.aborted) setResult({ query, issue: "Couldn’t load worker replies." });
    });
    return () => controller.abort();
  }, [query]);
  const current = query && result?.query === query ? result : undefined;
  return { saved: current?.texts, issue: current?.issue, loading: !!query && !current,
    retry: () => refresh(value => value + 1) };
}
