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
} from "./workflowPresentation.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";

export interface TurnDisclosure {
  first: boolean;
  expanded: boolean;
  onToggle: () => void;
}

interface CanonicalWorkflowSurfaceProps {
  turnDisclosure?: TurnDisclosure;
  precedingActivity?: TurnWorkflowProjection["items"];
  projection: TurnWorkflowProjection;
  activityStart?: number;
  live: boolean;
  imageActivity?: ReactNode;
  onArtifactOpen?: ArtifactOpenHandler;
}

export const CanonicalWorkflowSurface = memo(function CanonicalWorkflowSurface({
  projection,
  activityStart = 0,
  turnDisclosure,
  precedingActivity,
  live,
  imageActivity,
  onArtifactOpen,
}: CanonicalWorkflowSurfaceProps) {
  const terminal = projection.terminal;
  const expandWorkflow = useDevicePreference("expandWorkflow");
  const [override, setOverride] = useState<boolean>();
  const expanded = turnDisclosure?.expanded ?? override ?? expandWorkflow;
  const items = precedingActivity ?? projection.items;
  const activity = useMemo(() => groupToolActivity(items, null, activityStart), [items, activityStart]);
  const hasTools = Boolean(terminal) && projection.items.some(item =>
    (item.kind === "tool_call" && !(item.toolName === "tool_discover" && item.status === "completed")) ||
    item.kind === "command_execution" || item.kind === "file_change" || item.kind === "approval_request" ||
    (item.kind === "user_input_request" && item.request?.state !== "answered"));
  const collapsible = Boolean(terminal && (hasTools || terminal.state !== "completed"));
  const showSummary = collapsible && (!turnDisclosure || turnDisclosure.first);
  // Preserve the discussion when work is folded, including the assistant
  // update that led to each steer. Leave the final answer to its own surface.
  const visible = useMemo(() => {
    const progress = precedingActivity && activity.filter(segment => segment.children[0]?.kind === "commentary").at(-1);
    return activity.filter(segment => segment === progress || segment.children.some(item =>
      item.request?.state === "pending" || (item.kind === "user_input_request" && item.request?.state === "answered")));
  }, [activity, precedingActivity]);
  const segments = !collapsible || expanded ? activity : visible;
  const showLive = live && !terminal &&
    !segments.some(segment => segment.children[0]?.kind === "context_compaction" && segment.children[0].status === "active");
  const duration = formatTurnDuration(
    projection.startedAt,
    projection.settledAt,
    Date.now(),
  );
  const title = resolveWorkflowTitle(projection, duration);

  if (!showLive && !showSummary && !imageActivity && !segments.length) return null;

  return (
    <section
      aria-label="Canonical workflow"
      data-testid={precedingActivity ? undefined : "canonical-workflow"}
      data-phase={projection.phase}
      data-terminal-state={terminal?.state ?? undefined}
      className="max-w-full"
    >
      {showSummary ? <WorkflowSummaryButton
        expanded={expanded}
        phase={projection.phase}
        title={title}
        collapsible={hasTools || activity.length > visible.length}
        onToggle={turnDisclosure?.onToggle ?? (() => setOverride(!expanded))}
      /> : null}
      {imageActivity}
      {showLive || segments.length > 0 ? (
        <WorkflowDisclosure
          showThinkingState={showLive}
          streamingAnswer={Boolean(projection.assistantText.trim())}
          segments={segments}
          onArtifactOpen={onArtifactOpen}
        />
      ) : null}
    </section>
  );
});
