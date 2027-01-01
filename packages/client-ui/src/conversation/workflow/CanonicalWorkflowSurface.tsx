import { SubagentActivity } from "./SubagentActivity.js";
import { LocalCheckoutApproval, useLocalCheckoutApproval } from "./ParentApproval.js";
import { WorkflowRequestsActive } from "./WorkflowRequestRow.js";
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
  workerActivity?: ReactNode;
  showSubagents?: boolean;
  activityStart?: number;
  live: boolean;
  imageActivity?: ReactNode;
  onArtifactOpen?: ArtifactOpenHandler;
}

// A steer can place the summary and inspector in different activity slices.
function useLocalRoster(turnId: string, attemptId: string) {
  return useSubagentWorkspace()?.agents.filter(agent =>
    agent.localRoot?.turnId === turnId && agent.localRoot.runAttemptId === attemptId);
}

function NativeWorkflowTitle({ projection, duration, attemptId }: {
  projection: TurnWorkflowProjection;
  duration: string;
  attemptId: string;
}) {
  const count = useLocalRoster(projection.turnId, attemptId)?.length;
  return resolveWorkflowTitle(projection, duration, count);
}

// Keep the local graph, commands and drafts mounted under the stable workflow
// key. Only the inline activity moves into its pre-steer segment.
function EarlierLocalActivity({ turnId, attempt }: { turnId: string; attempt: string }) {
  const agents = useLocalRoster(turnId, attempt);
  return agents?.length ? <SubagentActivity agents={agents} /> : null;
}

export const CanonicalWorkflowSurface = memo(function CanonicalWorkflowSurface({
  projection,
  subagents,
  workerActivity,
  activityStart = 0,
  turnDisclosure,
  precedingActivity,
  showSubagents = !precedingActivity,
  live,
  imageActivity,
  onArtifactOpen,
}: CanonicalWorkflowSurfaceProps) {
  const terminal = projection.terminal;
  const agents = useSubagents(projection, showSubagents);
  const checkoutApproval = useLocalCheckoutApproval(projection);
  const local = precedingActivity && showSubagents && projection.nativeSubagentSpawnWorkerId && projection.runtimeAttempt
    ? <EarlierLocalActivity turnId={projection.turnId} attempt={projection.runtimeAttempt.runAttemptId} /> : subagents;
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
  const collapsible = Boolean(terminal && (workerActivity || hasTools || hasAgents || terminal.state !== "completed"));
  const showSummary = collapsible && (!turnDisclosure || turnDisclosure.first);
  // Preserve the discussion when work is folded, including the assistant
  // update that led to each steer. Leave the final answer to its own surface.
  const visible = useMemo(() => {
    const progress = precedingActivity && activity.filter(segment => segment.children[0]?.kind === "commentary").at(-1);
    return activity.filter(segment => segment === progress || segment.children.some(item =>
      !item.request?.form?.chatExchange && (item.request?.state === "pending" ||
        (item.kind === "user_input_request" && item.request?.state === "answered"))));
  }, [activity, precedingActivity]);
  const segments = !collapsible || expanded ? activity : visible;
  // Keep the group where delegation began as later parent commentary and
  // operations arrive. Only the trailing disclosure owns live thinking.
  const anchor = agents?.[0]?.report.firstSequence ?? (local
    ? items.find(item => item.toolName === "subagent_spawn")?.sequence : undefined);
  const [before, after] = useMemo(() => {
    if (anchor === undefined) return [[], segments] as const;
    const index = segments.findIndex(segment =>
      (segment.children[0]?.sequence ?? segment.reasoning?.sequence ?? 0) > anchor);
    return index < 0 ? [segments, []] as const : [segments.slice(0, index), segments.slice(index)] as const;
  }, [segments, anchor]);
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
  const title = projection.nativeSubagentSpawnWorkerId && projection.runtimeAttempt
    ? <NativeWorkflowTitle projection={projection} duration={duration} attemptId={projection.runtimeAttempt.runAttemptId} />
    : resolveWorkflowTitle(projection, duration, agents?.length);

  const canExpand = Boolean(workerActivity) || hasTools || hasAgents || activity.length > visible.length;
  if (!showLive && !showSummary && !imageActivity && !segments.length && !workerActivity && !local && !agents?.length) return null;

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
        projection={projection}
        title={title}
        collapsible={canExpand}
        onToggle={turnDisclosure?.onToggle ?? (() => setOverride(!expanded))}
      /> : null}
      {attachments.map(attachment => <AttachedPullRequest key={attachment.url} attachment={attachment} />)}
      {imageActivity}
      <WorkflowRequestsActive.Provider value={live && !terminal}>
      <WorkflowEdits.Provider value={edits}>
        {before.length > 0 ? (
          <WorkflowDisclosure showThinkingState={false} segments={before} onArtifactOpen={onArtifactOpen} />
        ) : null}
        {local || agents?.length ? (
          <div hidden={collapsible && !expanded}>
            <LocalCheckoutApproval.Provider value={checkoutApproval}>{local}</LocalCheckoutApproval.Provider>
            {agents?.length ? <SubagentActivity agents={agents} /> : null}
          </div>
        ) : null}
        {showLive || after.length > 0 ? (
          <WorkflowDisclosure
            showThinkingState={showLive}
            streamingAnswer={Boolean(projection.assistantText.trim())}
            segments={after}
            onArtifactOpen={onArtifactOpen}
          />
        ) : null}
        {(!collapsible || expanded) && workerActivity}
      </WorkflowEdits.Provider>
      </WorkflowRequestsActive.Provider>
    </section>
  );
});
