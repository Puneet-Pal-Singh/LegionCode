import { SubagentActivity } from "./SubagentActivity.js";
import { useSubagents } from "./SubagentWorkspace.js";
import { memo, useMemo, useState, type ReactNode } from "react";
import {
  groupToolActivity,
  pullRequestAttachment,
  isCollapsibleOperation,
  type TurnWorkflowProjection,
} from "@legioncode/sdk";
import { useDevicePreference } from "../../settings/devicePreferences.js";
import { settledEdits, WorkflowEdits } from "./workflowEdits.js";
import { AttachedPullRequest } from "./ToolCallInspector.js";
import { type LifecycleProjection } from "@legioncode/sdk";
import { useSubagentWorkspace } from "./SubagentWorkspace.js";
import { WorkflowDisclosure } from "./WorkflowDisclosure.js";
import { WorkflowSummaryButton } from "./WorkflowSummaryButton.js";
import {
  formatTurnDuration,
  resolveWorkflowTitle,
  withoutSubagentTools,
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
  projection: TurnWorkflowProjection & Partial<Pick<LifecycleProjection, "runtimeAttempt">>;
  subagents?: ReactNode;
  activityStart?: number;
  live: boolean;
  imageActivity?: ReactNode;
  onArtifactOpen?: ArtifactOpenHandler;
}

// Only Native turns subscribe to their inspector's accepted graph. The graph
// stays mounted when collapsed so the count follows the same attempt as the tab.
function NativeWorkflowTitle({ projection, duration, attemptId }: {
  projection: TurnWorkflowProjection;
  duration: string;
  attemptId: string;
}) {
  const count = useSubagentWorkspace()?.agents.filter(agent => agent.attemptId === attemptId).length;
  return resolveWorkflowTitle(projection, duration, count);
}

export const CanonicalWorkflowSurface = memo(function CanonicalWorkflowSurface({
  projection,
  subagents,
  activityStart = 0,
  turnDisclosure,
  precedingActivity,
  live,
  imageActivity,
  onArtifactOpen,
}: CanonicalWorkflowSurfaceProps) {
  const terminal = projection.terminal;
  const agents = useSubagents(projection.turnId, precedingActivity ? undefined : projection.delegations);
  const expandWorkflow = useDevicePreference("expandWorkflow");
  const [override, setOverride] = useState<boolean>();
  const expanded = turnDisclosure?.expanded ?? override ?? expandWorkflow;
  const hideControls = Boolean(projection.nativeSubagentSpawnWorkerId && (subagents || precedingActivity));
  const items = precedingActivity ?? projection.items;
  const edits = useMemo(() => settledEdits(projection), [projection]);
  const activity = useMemo(() => {
    if (!edits?.size && !hideControls) return groupToolActivity(items, activityStart);
    const slice = items.slice(activityStart);
    const visible = hideControls ? withoutSubagentTools(slice) : slice;
    if (!edits?.size) return groupToolActivity(visible);
    return groupToolActivity(visible.filter(item => {
      const edit = edits.get(item.itemId);
      return !edit || edit.operations[0]?.itemId === item.itemId;
    }));
  }, [items, activityStart, edits, hideControls]);
  const hasTools = Boolean(terminal) && projection.items.some(isCollapsibleOperation);
  const hasAgents = Boolean(subagents || projection.nativeSubagentSpawnWorkerId || projection.delegations?.length);
  const collapsible = Boolean(terminal && (hasTools || hasAgents || terminal.state !== "completed"));
  const showSummary = collapsible && (!turnDisclosure || turnDisclosure.first);
  // Preserve the discussion when work is folded, including the assistant
  // update that led to each steer. Leave the final answer to its own surface.
  const visible = useMemo(() => {
    const progress = precedingActivity && activity.filter(segment => segment.children[0]?.kind === "commentary").at(-1);
    return activity.filter(segment => segment === progress || segment.children.some(item =>
      item.request?.state === "pending" || (item.kind === "user_input_request" && item.request?.state === "answered")));
  }, [activity, precedingActivity]);
  const segments = !collapsible || expanded ? activity : visible;
  const attachments = useMemo(() => {
    const links = new Map<string, { label: string; url: string }>();
    if (showSummary) for (const item of projection.items) {
      const attachment = pullRequestAttachment(item);
      if (attachment) links.set(attachment.url.toLowerCase(), attachment);
    }
    return [...links.values()];
  }, [projection.items, showSummary]);
  const showLive = live && !terminal &&
    !segments.some(segment => segment.children[0]?.kind === "context_compaction" && segment.children[0].status === "active");
  const duration = formatTurnDuration(
    projection.startedAt,
    projection.settledAt,
    Date.now(),
  );
  const title = subagents && projection.runtimeAttempt
    ? <NativeWorkflowTitle projection={projection} duration={duration} attemptId={projection.runtimeAttempt.runAttemptId} />
    : resolveWorkflowTitle(projection, duration);

  const canExpand = hasTools || hasAgents || activity.length > visible.length;
  if (!showLive && !showSummary && !imageActivity && !segments.length && !subagents && !agents?.length) return null;

  return (
    <section
      aria-label="Canonical workflow"
      data-testid={precedingActivity ? undefined : "canonical-workflow"}
      data-phase={projection.phase}
      data-terminal-state={terminal?.state ?? undefined}
      className="max-w-full"
      onFocusCapture={terminal ? undefined : () => setOverride(true)}
    >
      {showSummary ? <WorkflowSummaryButton
        expanded={expanded}
        phase={projection.phase}
        title={title}
        collapsible={canExpand}
        onToggle={turnDisclosure?.onToggle ?? (() => setOverride(!expanded))}
      /> : null}
      {attachments.map(attachment => <AttachedPullRequest key={attachment.url} attachment={attachment} />)}
      {imageActivity}
      {showLive || segments.length > 0 ? (
        <WorkflowEdits.Provider value={edits}>
          <WorkflowDisclosure
            showThinkingState={showLive}
            streamingAnswer={Boolean(projection.assistantText.trim())}
            segments={segments}
            onArtifactOpen={onArtifactOpen}
          />
        </WorkflowEdits.Provider>
      ) : null}
      {subagents || agents?.length ? (
        <div hidden={collapsible && !expanded}>
          {subagents}
          {agents?.length ? <SubagentActivity agents={agents} /> : null}
        </div>
      ) : null}
    </section>
  );
});
