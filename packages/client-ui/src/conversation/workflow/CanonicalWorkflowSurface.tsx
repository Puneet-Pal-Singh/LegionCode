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
  const agents = useSubagents(projection.turnId, precedingActivity ? undefined : projection.delegations);
  const expandWorkflow = useDevicePreference("expandWorkflow");
  const [override, setOverride] = useState<boolean>();
  const expanded = turnDisclosure?.expanded ?? override ?? expandWorkflow;
  const items = precedingActivity ?? projection.items;
  const edits = useMemo(() => settledEdits(projection), [projection]);
  const activity = useMemo(() => {
    if (!edits?.size) return groupToolActivity(items, activityStart);
    return groupToolActivity(items.slice(activityStart).filter(item => {
      const edit = edits.get(item.itemId);
      return !edit || edit.operations[0]?.itemId === item.itemId;
    }));
  }, [items, activityStart, edits]);
  const hasTools = Boolean(terminal) && projection.items.some(isCollapsibleOperation);
  const collapsible = Boolean(terminal && (hasTools || terminal.state !== "completed"));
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
  const title = resolveWorkflowTitle(projection, duration);

  const canExpand = hasTools || activity.length > visible.length;
  if (!showLive && !showSummary && !imageActivity && !segments.length && !agents?.length) return null;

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
        projection={projection}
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
      {agents?.length ? <SubagentActivity agents={agents} /> : null}
    </section>
  );
});
