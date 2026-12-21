import { memo, useMemo, useState, type ReactNode } from "react";
import {
  groupToolActivity,
  type TurnWorkflowProjection,
} from "@legioncode/sdk";
import { useDevicePreference } from "../../settings/devicePreferences.js";
import { WorkflowDisclosure } from "./WorkflowDisclosure.js";
import { WorkflowSummaryButton } from "./WorkflowSummaryButton.js";
import {
  formatTurnDuration,
  resolveWorkflowTitle,
  useWorkflowClock,
} from "./workflowPresentation.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";

interface CanonicalWorkflowSurfaceProps {
  projection: TurnWorkflowProjection;
  activityStart?: number;
  imageActivity?: ReactNode;
  onArtifactOpen?: ArtifactOpenHandler;
}

export const CanonicalWorkflowSurface = memo(function CanonicalWorkflowSurface({
  projection,
  activityStart = 0,
  imageActivity,
  onArtifactOpen,
}: CanonicalWorkflowSurfaceProps) {
  const terminal = projection.terminal;
  const expandWorkflow = useDevicePreference("expandWorkflow");
  const [override, setOverride] = useState<boolean>();
  const expanded = override ?? expandWorkflow;
  const activity = useMemo(() => groupToolActivity(projection.items, projection.turnDiff, activityStart),
    [projection.items, projection.turnDiff, activityStart]);
  const hasTools = activity.some(segment => segment.children.some(item =>
    item.kind === "tool_call" || item.kind === "command_execution" || item.kind === "file_change" ||
    item.kind === "user_input_request" || item.kind === "approval_request"));
  const showSummary = hasTools || Boolean(terminal && terminal.state !== "completed");
  const now = useWorkflowClock(!hasTools || Boolean(terminal));
  const showActivity = !showSummary || !terminal || expanded;
  // Answered questions remain in chat. Only offer a toggle for rows it can hide.
  const answers = useMemo(() => activity.filter(segment => segment.children.length === 1 &&
    segment.children[0]?.kind === "user_input_request" && segment.children[0].request?.state === "answered"),
    [activity]);
  const segments = showActivity ? activity : answers;
  const showLive = hasTools && !terminal && !projection.assistantText.trim() &&
    !segments.some(segment => segment.children[0]?.kind === "context_compaction" && segment.children[0].status === "active");
  const duration = formatTurnDuration(
    projection.startedAt,
    projection.settledAt,
    now,
  );
  const title = resolveWorkflowTitle(projection, segments, duration);

  if (!showSummary && !imageActivity && !segments.length) return null;

  return (
    <section
      aria-label="Canonical workflow"
      data-testid="canonical-workflow"
      data-phase={projection.phase}
      data-terminal-state={terminal?.state ?? undefined}
      className="max-w-full"
    >
      {showSummary ? <WorkflowSummaryButton
        expanded={expanded}
        phase={projection.phase}
        title={title}
        collapsible={Boolean(terminal) && activity.length > answers.length}
        onToggle={() => setOverride(!expanded)}
      /> : null}
      {imageActivity}
      {showLive || segments.length > 0 ? (
        <WorkflowDisclosure
          showThinkingState={showLive}
          segments={segments}
          turnDiff={projection.turnDiff}
          onArtifactOpen={onArtifactOpen}
        />
      ) : null}
    </section>
  );
});
