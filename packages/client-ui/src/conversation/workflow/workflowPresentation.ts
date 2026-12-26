import {
  type TurnWorkflowProjection,
  type WorkflowItem,
} from "@legioncode/sdk";

import { useState, useEffect } from "react";
export function useWorkflowClock(settled: boolean, intervalMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (settled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [settled, intervalMs]);

  return now;
}

export function formatTurnDuration(
  startedAt: string | null,
  settledAt: string | null,
  now: number,
): string {
  if (!startedAt) return "0s";
  const end = settledAt ? Date.parse(settledAt) : now;
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "0s";
  const seconds = Math.max(0, Math.round((end - start) / 1_000));
  return formatElapsedTime(seconds);
}

export function formatElapsedTime(seconds: number): string {
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function hasDeliveredAnswer(projection: TurnWorkflowProjection): boolean {
  if (!projection.assistantText.trim()) return false;
  const answer = projection.items.filter(item => item.kind === "assistant_message").at(-1);
  return answer?.status === "completed";
}

export function resolveWorkflowTitle(
  projection: TurnWorkflowProjection,
  duration: string,
  count = projection.delegations?.length ?? 0,
): string {
  const subagents = count ? ` · ${count} ${count === 1 ? "subagent" : "subagents"}` : "";
  const terminal = projection.terminal;
  if (terminal) {
    if (terminal.state === "completed" || (terminal.state !== "interrupted" && hasDeliveredAnswer(projection))) return `Worked for ${duration}${subagents}`;
    if (terminal.state === "interrupted") return `Stopped after ${duration}${subagents}`;
    return `Failed after ${duration}${subagents}`;
  }

  return `Working for ${duration}${subagents}`;
}

// Delegated tasks have one inspector per turn, including when a follow-up
// splits the ordinary tool history around a user message.
export function withoutSubagentTools(items: readonly WorkflowItem[]) {
  return items.filter((item) => item.toolName !== "subagent_spawn" && item.toolName !== "subagent_wait");
}

export function itemDisplayText(item: WorkflowItem): string | null {
  if (item.kind === "commentary") {
    return item.text.trim() || item.detail?.trim() || null;
  }
  const candidates = [
    item.safeSummary,
    item.detail,
    item.text,
    item.inputSummary,
    item.outputSummary,
  ];
  return candidates.find((candidate) => candidate?.trim()) ?? null;
}
