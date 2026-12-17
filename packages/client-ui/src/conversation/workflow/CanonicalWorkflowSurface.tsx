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
  const now = useWorkflowClock(Boolean(terminal));
  const showActivity = !terminal || expanded;
  const activity = useMemo(() => groupToolActivity(projection.items, projection.turnDiff, activityStart),
    [projection.items, projection.turnDiff, activityStart]);
  // Answered questions remain in chat. Only offer a toggle for rows it can hide.
  const answers = useMemo(() => activity.filter(segment => segment.children.length === 1 &&
    segment.children[0]?.kind === "user_input_request" && segment.children[0].request?.state === "answered"),
    [activity]);
  const segments = showActivity ? activity : answers;
  const showLive = !terminal && !projection.assistantText.trim();
  const duration = formatTurnDuration(
    projection.startedAt,
    projection.settledAt,
    now,
  );
  const title = resolveWorkflowTitle(projection, segments, duration);

  return (
    <section
      aria-label="Canonical workflow"
      data-testid="canonical-workflow"
      data-phase={projection.phase}
      data-terminal-state={terminal?.state ?? undefined}
      className="max-w-full"
    >
      <WorkflowSummaryButton
        expanded={expanded}
        phase={projection.phase}
        title={title}
        collapsible={Boolean(terminal) && activity.length > answers.length}
        onToggle={() => setOverride(!expanded)}
      />
      {imageActivity}
      {showLive || segments.length > 0 ? (
        <WorkflowDisclosure
          projection={projection}
          segments={segments}
          turnDiff={projection.turnDiff}
          onArtifactOpen={onArtifactOpen}
        />
      ) : null}
    </section>
  );
});
