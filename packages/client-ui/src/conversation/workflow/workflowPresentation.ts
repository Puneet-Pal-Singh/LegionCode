import {
  type TurnWorkflowProjection,
  type WorkflowItem,
} from "@legioncode/sdk";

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
): string {
  const terminal = projection.terminal;
  if (terminal) {
    if (terminal.state === "interrupted") return `Stopped after ${duration}`;
    if (terminal.state === "completed" || hasDeliveredAnswer(projection)) return `Worked for ${duration}`;
    return `Failed after ${duration}`;
  }

  return "";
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
