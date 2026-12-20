import type { ActiveWorkflowTraceProjection } from "@legioncode/sdk";
import { WorkflowRequestRow } from "./WorkflowRequestRow.js";
import { WebSearchSources } from "./WebSearchSources.js";
import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  Pencil,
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
  toolIntegrationName,
  buildSegmentTitle,
  type ToolActivitySegment,
  type WorkflowItem,
} from "@legioncode/sdk";
import { createPortal } from "react-dom";
import { useViewportPopoverPosition } from "../../hooks/useViewportPopoverPosition.js";
import { cn } from "../../classnames.js";
import { MarkdownMessageContent } from "../chat-message/MessageContent.js";
import { itemDisplayText } from "./workflowPresentation.js";
import type { TurnDiffPayload } from "@legioncode/sdk";
import type { ArtifactOpenHandler } from "../artifactOpen.js";
import { parseReadFileOutput } from "@legioncode/sdk";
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
  turnDiff: TurnDiffPayload | null;
  showThinkingState: boolean;
  onArtifactOpen?: ArtifactOpenHandler;
}

export const WorkflowTimeline = memo(function WorkflowTimeline({
  segments,
  turnDiff,
  showThinkingState,
  onArtifactOpen,
}: WorkflowTimelineProps) {
  const activeTrace = showThinkingState
    ? buildActiveWorkflowTrace(segments)
    : null;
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
            turnDiff={turnDiff}
            onArtifactOpen={onArtifactOpen}
          />
        ),
      )}
      {showThinkingState ? (
        <ActiveWorkflowTrace
          key="active-workflow-trace"
          title={activeTrace?.title ?? "Thinking"}
          state={activeTrace?.state ?? "thinking"}
          children={activeTrace?.children ?? []}
          turnDiff={turnDiff}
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
  turnDiff,
  onArtifactOpen,
}: {
  title: string;
  state: ActiveWorkflowTraceProjection["state"];
  children: readonly WorkflowItem[];
  turnDiff: TurnDiffPayload | null;
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const running = children.find(item => item.status === "active" &&
    (item.kind === "tool_call" || item.kind === "command_execution" || item.kind === "file_change"));
  if (state === "thinking" && !children.length) {
    return <div role="status" className={WORKFLOW_CADENCE}>
      <span data-testid="active-workflow-title" className="turn-lifecycle-shimmer">{title}</span>
    </div>;
  }
  return (
    <ActivityDisclosure
      title={title}
      active={state === "thinking" || state === "tool"}
      icon={
        state === "thinking"
          ? null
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
      {() => children.map((item) => (
        <WorkflowItemRow
          key={item.itemId}
          item={item}
          turnDiff={turnDiff}
          nested
          onArtifactOpen={onArtifactOpen}
        />
      ))}
    </ActivityDisclosure>
  );
}

function WorkflowSegment({
  segment,
  turnDiff,
  onArtifactOpen,
}: {
  segment: ToolActivitySegment;
  turnDiff: TurnDiffPayload | null;
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !followRef.current) return;
    viewport.scrollTop = viewport.scrollHeight;
  }, [segment.children.length]);

  const commentary =
    segment.children.length === 1 && segment.children[0]?.kind === "commentary"
      ? segment.children[0]
      : null;
  const reasoning =
    segment.children.length === 1 && segment.children[0]?.kind === "reasoning"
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

  if (reasoning) {
    return (
      <div className="py-2.5 text-[length:var(--lc-text-body)] leading-7 text-zinc-100">
        <div
          className={
            reasoning.status === "active" ? "turn-lifecycle-shimmer" : undefined
          }
        >
          <MarkdownMessageContent content={itemDisplayText(reasoning) ?? ""} />
        </div>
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
            {itemDisplayText(segment.reasoning) ?? "Thinking"}
          </span>
        </div>
      ) : null}
      {segment.children.length > 0 ? (
        segment.isActive || segment.reasoning || segment.children.length > 1 ? (
          <ActivityDisclosure
            title={buildSegmentTitle(segment)}
            icon={toolIcon(segment.children.find(item => item.status === "active") ?? segment.children[0])}
            active={segment.isActive}
            hasChildren
            defaultExpanded={false}
          >
            {() => (
              <div
                ref={viewportRef}
                onScroll={(event) => {
                  const viewport = event.currentTarget;
                  followRef.current =
                    viewport.scrollHeight -
                      viewport.scrollTop -
                      viewport.clientHeight <
                    24;
                }}
                className="max-h-[60dvh] overflow-y-auto px-1"
              >
                {segment.children.map((item) => (
                  <WorkflowItemRow
                    key={item.itemId}
                    item={item}
                    turnDiff={turnDiff}
                    nested
                    onArtifactOpen={onArtifactOpen}
                  />
                ))}
              </div>
            )}
          </ActivityDisclosure>
        ) : (
          <WorkflowItemRow
            item={segment.children[0]!}
            turnDiff={turnDiff}
            onArtifactOpen={onArtifactOpen}
          />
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

const WorkflowItemRow = memo(function WorkflowItemRow({
  item,
  turnDiff,
  reasoning = false,
  onArtifactOpen,
  nested = false,
}: {
  item: WorkflowItem;
  turnDiff: TurnDiffPayload | null;
  reasoning?: boolean;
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
  const isCommentary = item.kind === "commentary";
  const isInspectable =
    !isCommentary &&
    item.kind !== "reasoning" &&
    item.kind !== "assistant_message" &&
    item.kind !== "user_message";
  const edited = item.toolFamily === "edit" && item.status === "completed" && Boolean(item.filePath);
  const file = item.filePath && (edited || (item.toolFamily === "read" && item.status === "completed" && item.toolName !== "list_files"))
    ? fileName(item.filePath) : null;
  const label = reasoning
    ? (item.safeSummary ?? "Thinking")
    : resolveItemLabel(item);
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
  const opensFile = Boolean(file && !edited && onArtifactOpen);
  const command = item.toolFamily === "shell";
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
              if (
                opensFile &&
                item.filePath &&
                onArtifactOpen
              ) {
                const parsed = parseReadFileOutput(item.outputContent ?? "");
                onArtifactOpen(
                  item.filePath,
                  parsed?.content ?? item.outputContent ?? "",
                  {
                    refreshFromWorkspace:
                      parsed?.returnedLines === 0 ||
                      !item.outputContent?.trim(),
                    startingLineNumber: parsed ? parsed.offset + 1 : 1,
                  },
                );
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
              {edited && expanded ? item.editChange === "created" ? "Created file" : "Edited file"
                : file ? <>
                  {label.slice(0, -file.length)}
                  <span ref={filename} onMouseEnter={() => setShowPath(true)} onMouseLeave={() => setShowPath(false)}
                    className="underline decoration-1 decoration-dotted decoration-zinc-500/60 underline-offset-2 hover:decoration-zinc-400">
                    {file}
                  </span>
                  {showPath && item.filePath && <FilePathHint anchor={filename} id={pathId} path={item.filePath} />}
                </>
                : label}
            </span>
            {edited && !expanded && <EditCounts item={item} />}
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
      {expanded && edited ? (
        <InlineEditPreview item={item} turnDiff={turnDiff} />
      ) : null}
      {expanded && item.webSearchResults && (
        <WebSearchSources results={item.webSearchResults} />
      )}
      {expanded &&
      command ? (
        <InlineShellOutput item={item} />
      ) : null}
      {expanded && !item.webSearchResults && !edited && !command && <ToolResult content={result} />}
      {item.kind === "plan" && item.planSteps.length > 0 ? (
        <div className="ml-6 text-zinc-500">
          {item.planSteps.filter((step) => step.status === "completed").length}/
          {item.planSteps.length} steps
        </div>
      ) : null}
    </div>
  );
});

function InlineShellOutput({ item }: { item: WorkflowItem }) {
  const output = item.outputContent || item.outputSummary || item.detail || item.text;

  return (
    <div
      role="region"
      aria-label="Command details"
      className="mt-2 overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-[length:var(--lc-text-meta)] leading-relaxed text-zinc-400"
    >
      <div className="mb-2">{item.toolName === "bash" ? "bash" : item.toolName === "run_executable" ? "Executable" : "Shell"}</div>
      <div tabIndex={0} className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono">
        {item.command && (
          <div className="text-zinc-200">
            <span className="mr-2 text-zinc-400">$</span>
            {item.command}
          </div>
        )}
        {output && <pre className="mt-1 whitespace-pre-wrap break-words">{output}</pre>}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1 capitalize">
        {item.status === "completed" ? <><Check aria-hidden="true" className="size-4" />Success</> : item.status}
      </div>
    </div>
  );
}

function resolveItemLabel(item: WorkflowItem): string {
  const target = item.filePath && item.status === "completed" ? fileName(item.filePath) : item.filePath ?? item.inputSummary;
  const integration = toolIntegrationName(item);
  if (integration) {
    const action = item.toolFamily === "mcp" ? item.inputSummary?.split(" / ")[1]?.replaceAll("_", " ") : item.safeSummary;
    return `${integration} · ${action || "Integration"}${item.status === "failed" ? " failed" : ""}`;
  }
  if (item.status === "declined" || item.status === "interrupted") {
    return item.toolFamily === "edit" && target ? `Edit ${target}` : item.command || item.safeSummary || "Tool call";
  }
  if (item.toolName === "list_files") {
    const directory = target && target !== "." ? ` in ${target}` : "";
    return item.status === "failed" ? `Listing failed${directory}` :
      `${item.status === "active" ? "Listing" : "Listed"} files${directory}`;
  }
  if (item.status === "failed" && item.toolFamily !== "shell") {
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
  if (item.toolFamily === "shell") {
    const command = item.command?.trim() || item.inputSummary;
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
  if (item?.toolName === "list_files") return Folder;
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
