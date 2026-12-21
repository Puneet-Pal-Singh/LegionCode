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
  const segments = useMemo(() => {
    if (showActivity) return groupToolActivity(projection.items, projection.turnDiff, activityStart);
    // A reply is part of the conversation even when the work is collapsed.
    // Earlier activity is already rendered before its steering message.
    return groupToolActivity(projection.items.filter((item, index) =>
      index >= activityStart && item.kind === "user_input_request" && item.request?.state === "answered",
    ));
  }, [showActivity, projection.items, projection.turnDiff, activityStart]);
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
        collapsible={Boolean(terminal)}
        onToggle={() => setOverride(!expanded)}
      />
      {imageActivity}
      {showActivity || segments.length > 0 ? (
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
