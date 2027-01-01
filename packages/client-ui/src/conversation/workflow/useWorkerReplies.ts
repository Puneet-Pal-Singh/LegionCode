import { useEffect, useMemo, useState } from "react";
import { DelegationIdSchema, RunAttemptIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { useWorkerReplyReader, type Subagent } from "./SubagentWorkspace.js";

type SavedReply = { text: string; truncated: boolean | null; unconfirmed: boolean };

// Only the open detail panel owns private text. Never enrich workflow projections.
export function useWorkerReplies(agent: Subagent) {
  const hosted = useWorkerReplyReader();
  const reader = agent.localRoot ? agent.localReplyReader : agent.threadId ? hosted : undefined;
  const { turnId, attemptId, delegationId, report } = agent;
  const { completedTasks, childTurnId, status, attemptEnded, provider, replies } = report;
  // Replay retains up to 16 completed assignments in addition to the current one.
  const ids = new Set(agent.localReplyReader ? [] : completedTasks?.map(task => task.childTurnId));
  if (childTurnId) {
    ids.delete(childTurnId);
    if (status === "completed" && (!agent.localReplyReader ||
        (report.parentDelegationId && childTurnId === delegationId + "_1"))) ids.add(childTurnId);
  }
  for (const reply of replies) {
    if (reply.childTurnId) ids.delete(reply.childTurnId);
  }
  const generations = JSON.stringify([...ids].slice(-17));
  const [revision, refresh] = useState(0);
  // A follow-up can confirm an earlier reply without changing the completed IDs.
  // Reconcile on generation changes and parent settlement, even during a read.
  const query = useMemo(() => {
    if (!reader || provider !== "native" || !turnId || !attemptId || !delegationId || generations === "[]") return;
    return { reader, turnId, attemptId, delegationId, childTurnId, generations, attemptEnded, revision };
  }, [reader, provider, turnId, attemptId, delegationId, childTurnId, generations, attemptEnded, revision]);
  const [result, setResult] = useState<{ query: typeof query; texts?: Map<string, SavedReply>; issue?: string }>();
  useEffect(() => {
    setResult(undefined);
    if (!query) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load(target: NonNullable<typeof query>) {
      const childTurnIds = z.array(z.string()).parse(JSON.parse(target.generations));
      const scope = {
        turnId: TurnIdSchema.parse(target.turnId),
        runAttemptId: RunAttemptIdSchema.parse(target.attemptId),
        delegationId: DelegationIdSchema.parse(target.delegationId),
      };
      const texts = new Map<string, SavedReply>();
      // The endpoint accepts at most 16 unique generations per read.
      for (let start = 0; start < childTurnIds.length; start += 16) {
        signal.throwIfAborted();
        const page = await target.reader.readWorkerReplies({
          ...scope, childTurnIds: childTurnIds.slice(start, start + 16),
        }, signal);
        signal.throwIfAborted();
        for (const reply of page.replies) texts.set(reply.childTurnId, {
          text: reply.text, truncated: reply.truncated, unconfirmed: reply.unconfirmed,
        });
      }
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
