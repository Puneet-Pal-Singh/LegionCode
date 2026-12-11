import { useMemo, useState, type ReactNode } from "react";
import {
  groupToolActivity,
  type LifecycleProjection,
  type TurnWorkflowProjection,
} from "@legioncode/sdk";
import { providerAgents } from "./ProviderDelegationRoster.js";
import { usePublishSubagents, useSubagentWorkspace } from "./SubagentWorkspace.js";
import { WorkflowDisclosure } from "./WorkflowDisclosure.js";
import { WorkflowSummaryButton } from "./WorkflowSummaryButton.js";
import {
  formatTurnDuration,
  resolveWorkflowTitle,
  useWorkflowClock,
} from "./workflowPresentation.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";

interface CanonicalWorkflowSurfaceProps {
  projection: TurnWorkflowProjection & Pick<LifecycleProjection, "runtimeAttempt">;
  subagents?: ReactNode;
  activityStart?: number;
  onArtifactOpen?: ArtifactOpenHandler;
}

// Only Native turns subscribe to their inspector's accepted graph. The graph
// stays mounted when collapsed so the count follows the same attempt as the tab.
function NativeWorkflowTitle({ projection, duration, attemptId }: {
  projection: TurnWorkflowProjection;
  duration: string;
  attemptId: string;
}) {
  const count = useSubagentWorkspace()?.groupSize(attemptId);
  return resolveWorkflowTitle(projection, duration, count);
}

export function CanonicalWorkflowSurface({
  projection,
  subagents,
  activityStart = 0,
  onArtifactOpen,
}: CanonicalWorkflowSurfaceProps) {
  const terminal = projection.terminal;
  const [expanded, setExpanded] = useState(false);
  const now = useWorkflowClock(Boolean(terminal));
  // A silent provider is not evidence that a child finished or is still active.
  const reports = useMemo(() => terminal ? projection.delegations?.map((report) =>
    report.status === "working" ? { ...report, status: "unknown" as const } : report,
  ) : projection.delegations, [projection.delegations, terminal]);
  const agents = useMemo(() => providerAgents(reports ?? []), [reports]);
  usePublishSubagents(projection.turnId, agents);
  const segments = useMemo(
    () => {
      const activity = activityStart ? projection.items.slice(activityStart) : projection.items;
      const items = projection.nativeSubagentSpawnWorkerId && subagents
        ? activity.filter((item) => item.toolName !== "subagent_spawn" && item.toolName !== "subagent_wait")
        : activity;
      return groupToolActivity(items, projection.turnDiff, reports);
    },
    [projection.items, activityStart, projection.turnDiff, reports, projection.nativeSubagentSpawnWorkerId, subagents],
  );
  const duration = formatTurnDuration(
    projection.startedAt,
    projection.settledAt,
    now,
  );
  const title = subagents && projection.runtimeAttempt
    ? <NativeWorkflowTitle projection={projection} duration={duration} attemptId={projection.runtimeAttempt.runAttemptId} />
    : resolveWorkflowTitle(projection, duration);

  return (
    <section
      aria-label="Canonical workflow"
      data-testid="canonical-workflow"
      data-phase={projection.phase}
      data-terminal-state={terminal?.state ?? undefined}
      className="max-w-full"
      onFocusCapture={terminal ? undefined : () => setExpanded(true)}
    >
      <WorkflowSummaryButton
        expanded={expanded}
        phase={projection.phase}
        title={title}
        collapsible={Boolean(terminal)}
        onToggle={() => setExpanded((current) => !current)}
      />
      {!terminal || expanded ? (
        <WorkflowDisclosure
          projection={projection}
          segments={segments}
          turnDiff={projection.turnDiff}
          onArtifactOpen={onArtifactOpen}
        />
      ) : null}
      {subagents && <div hidden={Boolean(terminal) && !expanded} className="mt-1">{subagents}</div>}
    </section>
  );
}
