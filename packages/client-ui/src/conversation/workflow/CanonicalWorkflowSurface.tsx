import { useMemo, useState } from "react";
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
  onArtifactOpen?: ArtifactOpenHandler;
}

export function CanonicalWorkflowSurface({
  projection,
  activityStart = 0,
  onArtifactOpen,
}: CanonicalWorkflowSurfaceProps) {
  const terminal = projection.terminal;
  const expandWorkflow = useDevicePreference("expandWorkflow");
  const [override, setOverride] = useState<boolean>();
  const expanded = override ?? expandWorkflow;
  const now = useWorkflowClock(Boolean(terminal));
  const segments = useMemo(
    () => groupToolActivity(activityStart ? projection.items.slice(activityStart) : projection.items, projection.turnDiff),
    [projection.items, projection.turnDiff, activityStart],
  );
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
      {!terminal || expanded ? (
        <WorkflowDisclosure
          projection={projection}
          segments={segments}
          turnDiff={projection.turnDiff}
          onArtifactOpen={onArtifactOpen}
        />
      ) : null}
    </section>
  );
}
