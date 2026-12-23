import { gitCommandOutput } from "./gitCommandOutput.js";
import type { ActiveWorkflowTraceProjection } from "@legioncode/sdk";
import { activityRows } from "./activityRows.js";
import { WorkflowRequestRow } from "./WorkflowRequestRow.js";
import { WebSearchSources } from "./WebSearchSources.js";
import { memo, useId, useRef, useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  Pencil,
  Paperclip,
  Folder,
  Github,
  Cloud,
  GitBranch,
  Globe,
  Images,
  Monitor,
  Search,
  Square,
  SquareTerminal,
  ListCollapse,
  Wrench,
  ChevronRight,
  Hand,
  ListChecks,
  type LucideIcon,
} from "lucide-react";
import {
  buildActiveWorkflowTrace,
  checkoutGitCommand,
  integrationInvocation,
  toolIntegrationName,
  pullRequestAttachment,
  buildSegmentTitle,
  type ToolActivitySegment,
  type WorkflowItem,
} from "@legioncode/sdk";
import { createPortal } from "react-dom";
import { useViewportPopoverPosition } from "../../hooks/useViewportPopoverPosition.js";
import { cn } from "../../classnames.js";
import { MarkdownMessageContent } from "../chat-message/MessageContent.js";
import { itemDisplayText } from "./workflowPresentation.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";
import { parseReadFileOutput } from "@legioncode/sdk";
import { ToolCallInspector, AttachedPullRequest } from "./ToolCallInspector.js";
import { EditCounts, fileName, InlineEditPreview, ToolResult } from "./WorkflowToolDetails.js";

const WORKFLOW_CADENCE = "min-h-10 py-2 text-[length:var(--lc-text-body)] font-normal leading-6";

function FilePathHint({ anchor, id, path }: {
  anchor: React.RefObject<HTMLSpanElement | null>;
  id: string;
  path: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const style = useViewportPopoverPosition(true, anchor, panel, { placement: "above", align: "auto", gap: 6 });
  return createPortal(
    <div ref={panel} id={id} role="tooltip" style={style}
      className="pointer-events-none fixed z-50 w-max max-w-xs whitespace-normal rounded-xl bg-zinc-800 px-3 py-1.5 text-center font-mono text-xs font-medium leading-4 text-zinc-100 shadow-lg [overflow-wrap:anywhere]">
      {path}
    </div>, document.body,
  );
}

interface WorkflowTimelineProps {
  segments: readonly ToolActivitySegment[];
  showThinkingState: boolean;
  streamingAnswer?: boolean;
  onArtifactOpen?: ArtifactOpenHandler;
}

export const WorkflowTimeline = memo(function WorkflowTimeline({
  segments,
  showThinkingState,
  streamingAnswer,
  onArtifactOpen,
}: WorkflowTimelineProps) {
  const trace = showThinkingState ? buildActiveWorkflowTrace(segments) : null;
  // Preserve the open tool history as the answer streams. A plain answer
  // needs no extra Thinking placeholder once the first text arrives.
  const activeTrace = streamingAnswer && !trace?.children.length ? null : trace;
  const consumed = activeTrace?.consumedSegmentKeys.length
    ? new Set(activeTrace.consumedSegmentKeys)
    : null;
  return (
    <div className="min-w-0 space-y-2" data-testid="workflow-tool-viewport">
      {segments.map((segment) =>
        consumed?.has(segment.key) ? null : (
          <WorkflowSegment
            key={segment.key}
            segment={segment}
            onArtifactOpen={onArtifactOpen}
          />
        ),
      )}
      {activeTrace ? (
        <ActiveWorkflowTrace
          key="active-workflow-trace"
          title={activeTrace.title}
          state={activeTrace.state}
          children={activeTrace.children}
          onArtifactOpen={onArtifactOpen}
        />
      ) : null}
    </div>
  );
});

function ActiveWorkflowTrace({
  title,
  state,
  children,
  onArtifactOpen,
}: {
  title: string;
  state: ActiveWorkflowTraceProjection["state"];
  children: readonly WorkflowItem[];
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const running = children.find(item => item.status === "active" &&
    (item.kind === "tool_call" || item.kind === "command_execution" || item.kind === "file_change"));
  const lastTool = children.filter(item => item.kind !== "approval_request").at(-1);
  return (
    <ActivityDisclosure
      title={title}
      active={state === "thinking" || state === "tool"}
      icon={
        state === "thinking"
          ? lastTool ? toolIcon(lastTool) : null
          : state === "waiting_for_approval"
            ? Hand
            : state === "waiting_for_user_input"
              ? ListChecks
              : toolIcon(running)
      }
      hasChildren={children.length > 0}
      defaultExpanded={false}
      titleTestId="active-workflow-title"
      state={state}
    >
      {() => <ActivityRows items={children} onArtifactOpen={onArtifactOpen} />}
    </ActivityDisclosure>
  );
}

function WorkflowSegment({
  segment,
  onArtifactOpen,
}: {
  segment: ToolActivitySegment;
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const commentary =
    segment.children.length === 1 && segment.children[0]?.kind === "commentary"
      ? segment.children[0]
      : null;
  const request =
    segment.children.length === 1 &&
    (segment.children[0]?.kind === "approval_request" ||
      segment.children[0]?.kind === "user_input_request")
      ? segment.children[0]
      : null;

  const item = segment.children[0];
  if (item?.kind === "context_compaction") {
    return (
      <div role="status" className={cn(WORKFLOW_CADENCE, "flex items-center gap-2",
        item.status === "failed" ? "text-red-400" : "text-zinc-400")}>
        <ListCollapse size={16} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 break-words">
          {item.text}
          {item.status === "active" ? <span className="turn-lifecycle-shimmer"> · This can take a few minutes</span> : null}
        </span>
      </div>
    );
  }

  if (request)
    return (
      <WorkflowRequestRow item={request} className={WORKFLOW_CADENCE} />
    );

  if (commentary) {
    return (
      <div className="py-2.5 text-[length:var(--lc-text-body)] leading-7 text-zinc-100">
        <MarkdownMessageContent content={itemDisplayText(commentary) ?? ""} isReply />
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {segment.reasoning && segment.children.length === 0 ? (
        <div className="text-[length:var(--lc-text-body)] leading-7 text-zinc-100">
          <span
            className={segment.isActive ? "turn-lifecycle-shimmer" : undefined}
          >
            {segment.reasoning.kind === "reasoning" ? buildSegmentTitle(segment) : itemDisplayText(segment.reasoning)}
          </span>
        </div>
      ) : null}
      {segment.children.length > 0 ? (
        segment.isActive || segment.reasoning || segment.children.length > 1 ? (
          <ActivityDisclosure
            title={buildSegmentTitle(segment)}
            icon={toolIcon(segment.children.find(item => item.status === "active") ?? segment.children.find(item => item.kind !== "approval_request"))}
            active={segment.isActive}
            hasChildren
            defaultExpanded={false}
          >
            {() => (
              <div className="px-1">
                <ActivityRows items={segment.children} onArtifactOpen={onArtifactOpen} />
              </div>
            )}
          </ActivityDisclosure>
        ) : (
          <ActivityRows items={segment.children} onArtifactOpen={onArtifactOpen} nested={false} />
        )
      ) : null}
    </div>
  );
}

function ActivityDisclosure({
  title,
  active,
  hasChildren,
  defaultExpanded = false,
  titleTestId,
  state,
  icon: Icon = Wrench,
  children,
}: {
  title: string;
  active: boolean;
  hasChildren: boolean;
  defaultExpanded?: boolean;
  titleTestId?: string;
  state?: ActiveWorkflowTraceProjection["state"];
  icon?: LucideIcon | null;
  children: () => ReactNode;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <div>
      <button
        type="button"
        aria-expanded={hasChildren ? expanded : undefined}
        aria-disabled={!hasChildren}
        tabIndex={hasChildren ? 0 : -1}
        data-testid="activity-disclosure-row"
        data-state={state}
        onClick={() => {
          if (hasChildren) setExpanded((current) => !current);
        }}
        className={cn(
          "group flex max-w-full items-center gap-2.5 text-left text-zinc-400 transition hover:text-zinc-100",
          WORKFLOW_CADENCE,
        )}
      >
        {Icon ? <Icon className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
        <span
          key="activity-title"
          data-testid={titleTestId}
          className={cn(
            "min-w-0 truncate first-letter:uppercase",
            active && "turn-lifecycle-shimmer",
          )}
          title={title}
          role={state ? "status" : undefined}
        >
          {title}
        </span>
        {hasChildren ? (
          <ChevronRight
            data-testid="activity-disclosure-chevron"
            className={cn(
              "h-3.5 w-3.5 transition-transform",
              expanded && "rotate-90",
            )}
            aria-hidden="true"
          />
        ) : null}
      </button>
      {hasChildren && expanded ? (
        <div className="ml-2 min-w-0 border-l border-zinc-800 pl-4">{children()}</div>
      ) : null}
    </div>
  );
}

function ActivityRows({ items, onArtifactOpen, nested = true }: {
  items: readonly WorkflowItem[];
  onArtifactOpen?: ArtifactOpenHandler;
  nested?: boolean;
}) {
  return activityRows(items).map(row => {
    const first = row.items[0];
    if (row.kind === "approval") {
      return (
        <ActivityDisclosure key={first.itemId} active={false} hasChildren icon={Hand}
          title={row.items.length === 1 ? "1 approval" : `${row.items.length} approvals`}>
          {() => row.items.map(receipt => <WorkflowRequestRow key={receipt.itemId} item={receipt} className={WORKFLOW_CADENCE} />)}
        </ActivityDisclosure>
      );
    }
    if (row.kind === "search" || row.kind === "list") {
      const list = row.kind === "list";
      const targets = new Set(row.items.map(item => list ? item.filePath || item.inputSummary || "."
        : [item.inputSummary, item.filePath].filter(Boolean).join(" in ")));
      const label = list ? "Listed files" : "Searched files";
      const detail = [...targets].join(", ");
      return (
        <div key={first.itemId} className={cn(WORKFLOW_CADENCE, "flex items-center gap-2.5 text-zinc-400")}>
          <WorkflowStatusIcon item={first} />
          <span className="truncate" title={detail}>
            {label}{detail && detail !== "." && targets.size <= 3 ? ` ${list ? "in" : "for"} ${detail}` : ""}
          </span>
        </div>
      );
    }
    return <WorkflowItemRow key={first.itemId} item={first} operations={row.items} nested={nested}
      onArtifactOpen={onArtifactOpen} />;
  });
}

function openRead(item: WorkflowItem, open: ArtifactOpenHandler) {
  if (!item.filePath) return;
  const parsed = parseReadFileOutput(item.outputContent ?? "");
  open(item.filePath, parsed?.content ?? item.outputContent ?? "", {
    refreshFromWorkspace: parsed?.returnedLines === 0 || !item.outputContent?.trim(),
    startingLineNumber: parsed ? parsed.offset + 1 : 1,
  });
}

function ReadRanges({ items, onArtifactOpen }: {
  items: readonly WorkflowItem[];
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  return <div className="ml-6 flex flex-wrap gap-3 text-[length:var(--lc-text-meta)] text-zinc-400">
    {items.map((item, index) => {
      const range = parseReadFileOutput(item.outputContent ?? "");
      const label = range?.returnedLines ? `Lines ${range.offset + 1}–${range.offset + range.returnedLines}` : `Read ${index + 1}`;
      return onArtifactOpen ? (
        <button key={item.itemId} type="button" onClick={() => openRead(item, onArtifactOpen)}
          className="underline decoration-dotted underline-offset-2 hover:text-white">{label}</button>
      ) : (
        <details key={item.itemId}><summary>{label}</summary><ToolResult content={range?.content ?? item.outputContent ?? "No saved excerpt."} /></details>
      );
    })}
  </div>;
}

const WorkflowItemRow = memo(function WorkflowItemRow({
  item,
  operations,
  onArtifactOpen,
  nested = false,
}: {
  item: WorkflowItem;
  operations: readonly WorkflowItem[];
  onArtifactOpen?: ArtifactOpenHandler;
  nested?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showPath, setShowPath] = useState(false);
  const pathId = useId();
  const filename = useRef<HTMLSpanElement>(null);
  const text = itemDisplayText(item);
  if (item.kind === "approval_request" || item.kind === "user_input_request") {
    return (
      <WorkflowRequestRow
        item={item}
        className={WORKFLOW_CADENCE}
      />
    );
  }
  const attachment = pullRequestAttachment(item);
  const isCommentary = item.kind === "commentary";
  const isInspectable =
    !isCommentary &&
    item.kind !== "reasoning" &&
    item.kind !== "assistant_message" &&
    item.kind !== "user_message";
  const edited = item.toolFamily === "edit" && item.status === "completed" && Boolean(item.filePath);
  const file = item.filePath && (edited || (item.toolFamily === "read" && item.status === "completed" && item.toolName !== "list_files"))
    ? fileName(item.filePath) : null;
  const git = checkoutGitCommand(item);
  const label = resolveItemLabel(item, git);
  const grouped = operations.length > 1;
  const isWebSearch = item.toolFamily === "web" && item.toolName === "web_search";
  const sourceCount = item.webSearchResults?.length;
  const sourcesLabel = sourceCount === undefined
    ? null
    : `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`;
  const detailLines = [
    item.detail,
    item.inputSummary,
    item.outputSummary,
    item.text,
  ].filter(
    (value, index, values): value is string =>
      Boolean(value?.trim()) &&
      value !== label &&
      values.indexOf(value) === index,
  );
  const opensFile = Boolean(file && !edited && !grouped && onArtifactOpen);
  const command = item.kind === "command_execution" || item.toolFamily === "shell" || Boolean(git);
  const invocation = expanded && !grouped && !command &&
    (item.status === "completed" || item.status === "failed") ? integrationInvocation(item) : null;
  const result = item.outputContent || detailLines.join("\n") || "No recorded output.";

  return (
    <div
      data-item-id={item.itemId}
      data-item-status={item.status}
      className={WORKFLOW_CADENCE}
    >
      <div className="grid grid-cols-[16px_minmax(0,1fr)] items-center gap-2.5 text-zinc-400">
        <WorkflowStatusIcon item={item} />
        {isInspectable ? (
          <button
            type="button"
            aria-describedby={file && showPath ? pathId : undefined}
            onFocus={file ? event => setShowPath(event.currentTarget.matches(":focus-visible")) : undefined}
            onBlur={() => setShowPath(false)}
            onKeyDown={event => { if (event.key === "Escape" && showPath) {
              event.preventDefault();
              setShowPath(false);
            } }}
            aria-expanded={opensFile ? undefined : expanded}
            aria-label={
              isWebSearch
                ? [label, item.status, sourcesLabel].filter(Boolean).join(", ")
                : opensFile ? `Open ${item.filePath}` : `View details for ${label}`
            }
            onClick={() => {
              setShowPath(false);
              if (opensFile && onArtifactOpen) {
                openRead(item, onArtifactOpen);
                return;
              }
              setExpanded((current) => !current);
            }}
            className="group/call flex min-w-0 items-center text-left transition-colors hover:text-zinc-100 focus-visible:text-zinc-100"
          >
            <span title={file ? undefined : label} className={cn(
              "truncate",
              item.status === "active" && "turn-lifecycle-shimmer",
            )}>
              {file ? <>
                  {label.slice(0, -file.length)}
                  <span ref={filename} onMouseEnter={() => setShowPath(true)} onMouseLeave={() => setShowPath(false)}
                    className="underline decoration-1 decoration-dotted decoration-zinc-500/60 underline-offset-2 hover:decoration-zinc-400">
                    {file}
                  </span>
                  {showPath && item.filePath && <FilePathHint anchor={filename} id={pathId} path={item.filePath} />}
                </>
                : label}
            </span>
            {grouped && !edited && <span className="ml-2 shrink-0 text-[length:var(--lc-text-meta)] tabular-nums text-zinc-500">
              {operations.length} reads
            </span>}
            {edited && !expanded && <EditCounts operations={operations} />}
            {item.status === "declined" ||
            item.status === "interrupted" ? (
              <span className="ml-2 shrink-0">{item.status}</span>
            ) : null}
            {sourcesLabel && (
              <span className="ml-2 whitespace-nowrap text-[length:var(--lc-text-meta)] tabular-nums text-zinc-500">
                {sourcesLabel}
              </span>
            )}
            {!opensFile && <ChevronRight
              className={cn(
                "ml-1 h-3.5 w-3.5 shrink-0 transition",
                nested && !expanded && "opacity-0 group-hover/call:opacity-100 group-focus-visible/call:opacity-100",
                expanded && "rotate-90",
              )}
              aria-hidden="true"
            />}
          </button>
        ) : (
          <div className="min-w-0 text-zinc-100">
            {isCommentary ? (
              <div className="py-1 text-[length:var(--lc-text-body)] leading-7">
                <MarkdownMessageContent content={text ?? ""} isReply />
              </div>
            ) : (
              <span>{label}</span>
            )}
          </div>
        )}
      </div>
      {expanded && attachment && <AttachedPullRequest attachment={attachment} />}
      {expanded && edited && <InlineEditPreview operations={operations} />}
      {expanded && grouped && !edited && <ReadRanges items={operations} onArtifactOpen={onArtifactOpen} />}
      {expanded && item.webSearchResults && (
        <WebSearchSources results={item.webSearchResults} />
      )}
      {expanded && command && <InlineShellOutput item={item} git={git} />}
      {expanded && !invocation && !grouped && !item.webSearchResults && !edited && !command && (
        <ToolResult content={item.status === "failed" && item.outputSummary ? item.outputSummary : result}
          failed={item.status === "failed"} />
      )}
      {invocation && <ToolCallInspector item={item} invocation={invocation} />}
      {item.kind === "plan" && item.planSteps.length > 0 ? (
        <div className="ml-6 text-zinc-500">
          {item.planSteps.filter((step) => step.status === "completed").length}/
          {item.planSteps.length} steps
        </div>
      ) : null}
    </div>
  );
});

function InlineShellOutput({ item, git }: { item: WorkflowItem; git: string | null }) {
  const command = git ?? item.command;
  const output = git ? gitCommandOutput(item) : item.outputContent || item.outputSummary || item.text;
  const error = item.status === "failed" && item.outputSummary !== output ? item.outputSummary : null;

  return (
    <div
      role="region"
      aria-label="Command details"
      className="mt-2 overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-[length:var(--lc-text-meta)] leading-relaxed text-zinc-400"
    >
      {item.workingDirectory && <div className="mb-2">Working directory · <code>{item.workingDirectory}</code></div>}
      <div tabIndex={0} className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono">
        {command ? (
          <div className="text-zinc-200" title={git ? "Git service command equivalent" : undefined}>
            <span className="mr-2 text-zinc-400">$</span>
            {command}
          </div>
        ) : item.toolName !== "shell_session" && <div>Command unavailable</div>}
        {output && <pre className="mt-1 whitespace-pre-wrap break-words">{output}</pre>}
        {error && <pre className="mt-1 whitespace-pre-wrap break-words text-red-300">{error}</pre>}
        {item.outputTruncated && <div>Output truncated</div>}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1 capitalize">
        {item.exitCode !== undefined && <span className="mr-auto normal-case">Exit code {item.exitCode}</span>}
        {item.commandStatus === "running" ? "Continued in session" :
          item.commandStatus === "stopping" ? "Stop requested" :
          item.commandStatus === "stopped" ? "Stopped" :
          item.status === "completed" ? <><Check aria-hidden="true" className="size-4" />Success</> : item.status}
      </div>
    </div>
  );
}

function resolveItemLabel(item: WorkflowItem, git: string | null): string {
  const target = item.filePath && item.status === "completed" ? fileName(item.filePath) : item.filePath ?? item.inputSummary;
  if (pullRequestAttachment(item)) return "Attached artifact";
  if (item.toolName === "github_pr_attach")
    return item.status === "active" ? "Attaching artifact" : "Artifact not attached";
  if (item.toolName === "github_pr_merge" || item.toolName === "github_pr_update") {
    const merge = item.toolName === "github_pr_merge";
    const target = item.integrationTarget ? " " + item.integrationTarget : "";
    const action = item.status === "completed" ? (merge ? "Merged" : "Updated")
      : item.status === "active" ? (merge ? "Merging" : "Updating")
      : (merge ? "Merge" : "Update");
    const outcome = item.status === "completed" || item.status === "active" ? "" : " · " + item.status;
    return action + " pull request" + target + outcome;
  }
  const integration = toolIntegrationName(item);
  if (integration) {
    const action = item.toolFamily === "mcp" ? item.inputSummary?.split(" / ")[1]?.replaceAll("_", " ")
      : item.safeSummary || item.toolName?.replace(/^github_/u, "").replaceAll("_", " ");
    const subject = item.integrationTarget ? " " + item.integrationTarget : "";
    return `${integration} · ${action || "Integration"}${subject}${item.status === "failed" ? " failed" : ""}`;
  }
  if (item.status === "declined" || item.status === "interrupted") {
    return item.toolFamily === "edit" && target ? `Edit ${target}` : git || item.command || item.safeSummary || "Tool call";
  }
  if (item.toolName === "list_files") {
    const directory = target && target !== "." ? ` in ${target}` : "";
    return item.status === "failed" ? `Listing failed${directory}` :
      `${item.status === "active" ? "Listing" : "Listed"} files${directory}`;
  }
  if (item.status === "failed" && item.toolFamily !== "shell" && !git) {
    const action = item.toolFamily === "read" ? "Read" : item.toolFamily === "edit" ? "Edit"
      : item.toolFamily === "search" ? "Search" : "Tool";
    const subject = target || item.safeSummary || item.toolName;
    return subject ? `${action} failed (${subject})` : `${action} failed`;
  }
  if (target && item.toolFamily === "read") {
    return `${item.status === "active" ? "Reading" : "Read"} ${target}`;
  }
  if (target && item.toolFamily === "edit") {
    if (item.editChange === "created") {
      return `${item.status === "active" ? "Creating" : "Created"} ${target}`;
    }
    return `${item.status === "active" ? "Editing" : "Edited"} ${target}`;
  }
  if (item.toolFamily === "shell" || git) {
    if (item.toolName === "shell_session") {
      if (item.status === "failed") return "Command session failed";
      switch (item.commandStatus) {
        case "stopped": return "Stopped command";
        case "stopping": return "Stopping command";
        case "exited": return "Command finished";
        case "running": return "Checked command output";
        default: return item.inputSummary || "Check command output";
      }
    }
    const command = git || item.commandLabel || item.command?.trim() ||
      (item.toolName === "run_executable" ? null : item.inputSummary);
    if (item.commandStatus === "running") return `Started ${command || "command"}`;
    if (item.status === "failed") return command ? `Command failed (${command})` : "Command failed";
    return `${item.status === "active" ? "Running" : "Ran"} ${command || "command"}`;
  }
  if (item.toolFamily === "search" && item.inputSummary) {
    const directory = target && target !== "." && item.filePath && item.inputSummary !== item.filePath ? ` in ${target}` : "";
    return `${item.status === "active" ? "Searching" : "Searched"} for ${item.inputSummary}${directory}`;
  }
  if (item.toolFamily === "web" && item.inputSummary) {
    return `${item.status === "active" ? "Searching" : "Searched"} the web for ${item.inputSummary}`;
  }
  if (item.toolFamily === "image") {
    return (
      item.safeSummary ??
      (item.status === "active" ? "Viewing images" : "Viewed images")
    );
  }
  return item.safeSummary ?? item.toolFamily ?? humanizeKind(item.kind);
}

function WorkflowStatusIcon({ item }: { item: WorkflowItem }) {
  const Icon = item.status === "interrupted" ? Square : toolIcon(item);
  return <Icon aria-hidden="true" className={cn("size-4", item.status === "active" && "motion-safe:animate-pulse")} />;
}

function toolIcon(item?: WorkflowItem): LucideIcon {
  if (item?.toolName === "github_pr_attach") return Paperclip;
  if (item?.toolName === "list_files") return Folder;
  if (item && checkoutGitCommand(item)) return SquareTerminal;
  const integration = item && toolIntegrationName(item);
  if (integration === "GitHub") return Github;
  if (integration === "Cloud Environment") return Cloud;
  switch (item?.toolFamily) {
    case "read":
      return BookOpen;
    case "search":
      return Search;
    case "edit":
      return Pencil;
    case "shell":
      return SquareTerminal;
    case "git":
      return GitBranch;
    case "web":
      return Globe;
    case "browser":
      return Monitor;
    case "image":
      return Images;
    default:
      return Wrench;
  }
}

function humanizeKind(kind: WorkflowItem["kind"]): string {
  return kind.replaceAll("_", " ");
}
